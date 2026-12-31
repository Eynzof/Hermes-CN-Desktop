import { isDemoMode } from "@/demo/flag";
import { formatOperationError } from "@/lib/error-normalizer";
import { httpStatusOf, isRouteUnsupportedError } from "@/lib/http-error";
import { runtime } from "@/lib/runtime";
import { withProfileQuery } from "@/lib/session-profile";
import { fetchJSON, putJSON } from "@/lib/transport";
import { MutationOkResponse } from "@hermes/protocol";

const DISMISS_STORAGE_PREFIX = "hermes.external-core-language-prompt.v1:";

const CHINESE_LANGUAGE_IDS = new Set([
  "zh",
  "zh-cn",
  "zh-hans",
  "zh-sg",
  "zh-hant",
  "zh-tw",
  "zh-hk",
  "zh-mo",
  "chinese",
  "mandarin",
  "traditional-chinese",
]);

export type ManagedLanguageReconcileResult =
  | { status: "skipped"; reason: "not_managed" | "backend_not_ready" | "demo" | "cached" }
  | { status: "already_set"; language: string }
  | { status: "updated"; language: "zh" }
  | { status: "unsupported" }
  | { status: "managed_readonly" }
  | { status: "error" };

export interface ExternalCoreLanguageProbe {
  shouldPrompt: boolean;
  currentLanguage: string | null;
}

const reconciledManagedKeys = new Set<string>();
const inFlightManaged = new Map<string, Promise<ManagedLanguageReconcileResult>>();

function normalizeLanguageToken(value: unknown): string {
  return typeof value === "string" ? value.trim().toLowerCase().replace(/_/g, "-") : "";
}

export function isChineseLanguageId(value: unknown): boolean {
  const token = normalizeLanguageToken(value);
  if (!token) return false;
  return CHINESE_LANGUAGE_IDS.has(token) || token.startsWith("zh-");
}

function readRawDisplayLanguage(rawConfig: unknown): string | null {
  if (!rawConfig || typeof rawConfig !== "object") return null;
  const display = (rawConfig as Record<string, unknown>).display;
  if (!display || typeof display !== "object") return null;
  const lang = (display as Record<string, unknown>).language;
  if (typeof lang !== "string") return null;
  const trimmed = lang.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function withQueryParam(path: string, key: string, value: string): string {
  const sep = path.includes("?") ? "&" : "?";
  return `${path}${sep}${encodeURIComponent(key)}=${encodeURIComponent(value)}`;
}

function currentConnectionScope(): string {
  const mode = runtime.getConnectionMode();
  const win = typeof window !== "undefined" ? window.__HERMES_RUNTIME__ : undefined;
  const target = (win?.dashboardApiBaseUrl ?? win?.apiBaseUrl ?? "default").trim() || "default";
  return `${mode}:${target}`;
}

function managedReconcileKey(profile: string): string {
  return `${currentConnectionScope()}|${profile.trim() || "default"}`;
}

export function getExternalCoreLanguageScopeKey(profile: string): string {
  return `${DISMISS_STORAGE_PREFIX}${currentConnectionScope()}|${profile.trim() || "default"}`;
}

export function isExternalCoreLanguagePromptDismissed(profile: string): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(getExternalCoreLanguageScopeKey(profile)) === "1";
  } catch {
    return false;
  }
}

export function dismissExternalCoreLanguagePrompt(profile: string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(getExternalCoreLanguageScopeKey(profile), "1");
  } catch {
    // Storage unavailable (private/restricted WebView); fail silently.
  }
}

/**
 * Idempotently seeds `display.language: "zh"` for managed Desktop profiles ONLY when
 * `display.language` is absent on disk (`GET /api/config?include_defaults=false`).
 * Explicit user choices (including `"en"`) are never overwritten.
 */
export async function reconcileManagedCoreLanguage(
  profile: string,
  options?: { force?: boolean; signal?: AbortSignal },
): Promise<ManagedLanguageReconcileResult> {
  if (isDemoMode()) return { status: "skipped", reason: "demo" };
  if (!runtime.isManaged()) return { status: "skipped", reason: "not_managed" };
  if (!runtime.isBackendReady()) return { status: "skipped", reason: "backend_not_ready" };

  const normalizedProfile = profile.trim() || "default";
  const key = managedReconcileKey(normalizedProfile);
  if (options?.force) {
    reconciledManagedKeys.delete(key);
  }
  if (reconciledManagedKeys.has(key)) {
    return { status: "skipped", reason: "cached" };
  }
  const existing = inFlightManaged.get(key);
  if (existing) return existing;

  const task = (async (): Promise<ManagedLanguageReconcileResult> => {
    try {
      const getUrl = withQueryParam(
        withProfileQuery("/api/config", normalizedProfile),
        "include_defaults",
        "false",
      );
      const rawConfig = await fetchJSON<Record<string, unknown>>(getUrl, {
        signal: options?.signal,
      });
      const existingLang = readRawDisplayLanguage(rawConfig);
      if (existingLang) {
        reconciledManagedKeys.add(key);
        return { status: "already_set", language: existingLang };
      }

      const putUrl = withQueryParam(
        withProfileQuery("/api/config", normalizedProfile),
        "preserve_language",
        "true",
      );
      await putJSON(
        putUrl,
        { config: { display: { language: "zh" } } },
        MutationOkResponse,
      );
      reconciledManagedKeys.add(key);
      return { status: "updated", language: "zh" };
    } catch (error) {
      if (isRouteUnsupportedError(error)) {
        reconciledManagedKeys.add(key);
        return { status: "unsupported" };
      }
      if (httpStatusOf(error) === 409) {
        // Enterprise read-only managed config: Core's HERMES_DESKTOP_MANAGED=1 backstop applies.
        reconciledManagedKeys.add(key);
        return { status: "managed_readonly" };
      }
      return { status: "error" };
    } finally {
      inFlightManaged.delete(key);
    }
  })();

  inFlightManaged.set(key, task);
  return task;
}

/**
 * Probes an attached external (local or remote) Core without mutating it.
 * Prompts the user at most once per `(connectionMode, targetUrl, profile)` scope
 * when the external Core is unset (defaults to English) or set to a non-Chinese language.
 */
export async function probeExternalCoreLanguage(
  profile: string,
  options?: { signal?: AbortSignal },
): Promise<ExternalCoreLanguageProbe> {
  if (isDemoMode() || !runtime.isAttached() || !runtime.isBackendReady()) {
    return { shouldPrompt: false, currentLanguage: null };
  }
  const normalizedProfile = profile.trim() || "default";
  if (isExternalCoreLanguagePromptDismissed(normalizedProfile)) {
    return { shouldPrompt: false, currentLanguage: null };
  }
  try {
    const getUrl = withQueryParam(
      withProfileQuery("/api/config", normalizedProfile),
      "include_defaults",
      "false",
    );
    const rawConfig = await fetchJSON<Record<string, unknown>>(getUrl, {
      signal: options?.signal,
    });
    const currentLanguage = readRawDisplayLanguage(rawConfig);
    if (isChineseLanguageId(currentLanguage)) {
      return { shouldPrompt: false, currentLanguage };
    }
    return { shouldPrompt: true, currentLanguage };
  } catch {
    return { shouldPrompt: false, currentLanguage: null };
  }
}

export async function applyExternalCoreChineseLanguage(
  profile: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const normalizedProfile = profile.trim() || "default";
  try {
    const putUrl = withQueryParam(
      withProfileQuery("/api/config", normalizedProfile),
      "preserve_language",
      "true",
    );
    await putJSON(
      putUrl,
      { config: { display: { language: "zh" } } },
      MutationOkResponse,
    );
    dismissExternalCoreLanguagePrompt(normalizedProfile);
    return { ok: true };
  } catch (error) {
    if (httpStatusOf(error) === 409) {
      dismissExternalCoreLanguagePrompt(normalizedProfile);
      return {
        ok: false,
        error: "该外部内核的配置为只读，无法从桌面端修改语言。",
      };
    }
    if (isRouteUnsupportedError(error)) {
      dismissExternalCoreLanguagePrompt(normalizedProfile);
      return {
        ok: false,
        error: "当前连接的外部内核版本暂不支持通过桌面端修改语言。",
      };
    }
    return {
      ok: false,
      error: formatOperationError(error, "切换外部内核语言"),
    };
  }
}

export function clearManagedLanguageReconcileCache(): void {
  reconciledManagedKeys.clear();
  inFlightManaged.clear();
}

export function __resetCoreLanguageReconcileForTests(): void {
  reconciledManagedKeys.clear();
  inFlightManaged.clear();
}
