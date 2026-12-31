import { ConfigResponse, type AuxiliaryModelTaskRow } from "@hermes/protocol";
import {
  configuredProviderBaseUrl,
  desktopRuntimeProvider,
  detectCustomApiModeFromUrl,
  getProviderEntry,
  type ProviderPreset,
} from "@/lib/provider-catalog";
import { withProfileQuery } from "@/lib/session-profile";
import { fetchJSON } from "@/lib/transport";
import {
  AUXILIARY_TASKS,
  type AuxiliaryTaskDefinition,
  type AuxiliaryTaskForm,
  type AuxiliaryTaskId,
} from "@/routes/settings-models-constants";

export const AUXILIARY_MIGRATED_TASK_LINKS = [
  {
    id: "vision" as const,
    name: "视觉分析",
    configKeys: "auxiliary.vision + agent.image_input_mode",
    to: "/vision",
    destination: "图像与语音 · 图片理解",
  },
  {
    id: "web_extract" as const,
    name: "网页正文摘要",
    configKeys: "auxiliary.web_extract",
    to: "/web",
    destination: "联网与浏览器 · 联网检索",
  },
  {
    id: "compression" as const,
    name: "上下文压缩",
    configKeys: "auxiliary.compression + context.engine",
    to: "/models/context",
    destination: "模型 · 上下文",
  },
] as const;

const MIGRATED_SET = new Set<AuxiliaryTaskId>(
  AUXILIARY_MIGRATED_TASK_LINKS.map((item) => item.id),
);

export const AUXILIARY_OWNED_TASKS: readonly AuxiliaryTaskDefinition[] = AUXILIARY_TASKS.filter(
  (task) => !MIGRATED_SET.has(task.id),
);

export const AUXILIARY_TASK_BY_ID: Record<string, AuxiliaryTaskDefinition> =
  Object.fromEntries(AUXILIARY_TASKS.map((t) => [t.id, t]));

const BUILTIN_AUX_IDS = new Set<string>(AUXILIARY_TASKS.map((t) => t.id));

/**
 * Convert plugin-registered auxiliary rows from `GET /api/model/auxiliary`
 * into dynamic task definitions (preserving server-supplied `label`, `hint`,
 * `plugin`, `inherit_from`, and `effective` metadata).
 */
export function mergePluginAuxiliaryTasks(
  rows: readonly AuxiliaryModelTaskRow[] | undefined,
): readonly AuxiliaryTaskDefinition[] {
  if (!rows || rows.length === 0) return [];
  const seen = new Set<string>();
  const out: AuxiliaryTaskDefinition[] = [];
  for (const row of rows) {
    const key = row.task?.trim();
    if (!key || BUILTIN_AUX_IDS.has(key) || MIGRATED_SET.has(key) || seen.has(key)) continue;
    // Treat rows carrying `plugin` (or any unknown key returned by server) as plugin tasks.
    seen.add(key);
    out.push({
      id: key,
      name: row.label?.trim() || key,
      shortName: row.label?.trim() || key,
      description: row.hint?.trim() || "由已启用插件注册的后台辅助模型槽位。",
      defaultTimeout: 60,
      group: "advanced",
      category: "plugin",
      supportsTimeout: true,
      supportsExtraBody: true,
      supportsAllowMainFallback: true,
      defaultAllowMainFallback:
        typeof row.allow_main_fallback === "boolean" ? row.allow_main_fallback : undefined,
      plugin: row.plugin?.trim() || undefined,
      inheritFrom: row.inherit_from ?? null,
      effective: row.effective
        ? {
            provider: row.effective.provider ?? "",
            model: row.effective.model ?? "",
            base_url: row.effective.base_url ?? "",
          }
        : undefined,
    });
  }
  return out;
}

export function resolveAuxiliaryTaskDefinition(
  taskId: AuxiliaryTaskId,
  pluginTasks: readonly AuxiliaryTaskDefinition[] = [],
): AuxiliaryTaskDefinition | undefined {
  return AUXILIARY_TASK_BY_ID[taskId] ?? pluginTasks.find((task) => task.id === taskId);
}

function asRecord(value: unknown): Record<string, any> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, any>)
    : {};
}

export function getAuxiliarySlot(
  config: Record<string, any> | undefined,
  task: AuxiliaryTaskId,
): Record<string, any> {
  return asRecord(asRecord(config?.auxiliary)[task]);
}

export function hasNonEmptyExtraBody(value: unknown): boolean {
  return Boolean(
    value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value as Record<string, unknown>).length > 0,
  );
}

function normalizeAuxRouteProvider(value: unknown): string {
  const provider = typeof value === "string" ? value.trim().toLowerCase() : "";
  return provider === "auto" ? "" : provider;
}

/**
 * Exact mirror of Core `hermes_cli/route_identity.py::normalize_route_base_url`
 * using raw `urlsplit`-equivalent parsing (NO browser `new URL()` IDNA/punycode
 * or shorthand IPv4 rewriting, R4 P2-2): lowercases ONLY scheme and raw host
 * address (preserving Unicode host labels, IPv6 brackets/zone, userinfo, query,
 * and case-sensitive path), strips default ports (http:80 / https:443), and
 * strips one trailing `/` from path only when there is no `?` query delimiter.
 */
export function normalizeRouteBaseUrl(value: unknown): string {
  const raw = typeof value === "string" ? value : "";
  if (!raw) return "";
  for (let i = 0; i < raw.length; i += 1) {
    if (raw.charCodeAt(i) <= 0x20) return raw;
  }
  const hashIndex = raw.indexOf("#");
  const beforeFragment = hashIndex >= 0 ? raw.slice(0, hashIndex) : raw;
  const qIndex = beforeFragment.indexOf("?");
  const hadQueryDelimiter = qIndex >= 0;
  const withoutQuery = hadQueryDelimiter ? beforeFragment.slice(0, qIndex) : beforeFragment;
  const rawQuery = hadQueryDelimiter ? beforeFragment.slice(qIndex + 1) : "";

  const schemeMatch = /^([A-Za-z][A-Za-z0-9+.-]*):\/\//.exec(withoutQuery);
  if (!schemeMatch) return raw;
  const scheme = schemeMatch[1].toLowerCase();
  const rest = withoutQuery.slice(schemeMatch[0].length);
  const slashIndex = rest.indexOf("/");
  const netloc = slashIndex >= 0 ? rest.slice(0, slashIndex) : rest;
  let path = slashIndex >= 0 ? rest.slice(slashIndex) : "";
  if (!netloc) return raw;

  const atIndex = netloc.lastIndexOf("@");
  const userinfo = atIndex >= 0 ? netloc.slice(0, atIndex) : null;
  const routeHost = atIndex >= 0 ? netloc.slice(atIndex + 1) : netloc;
  if (!routeHost) return raw;

  let rawHostname: string;
  let portStr = "";
  if (routeHost.startsWith("[")) {
    const closeBracket = routeHost.indexOf("]");
    if (closeBracket < 0) return raw;
    rawHostname = routeHost.slice(1, closeBracket);
    const afterBracket = routeHost.slice(closeBracket + 1);
    if (afterBracket) {
      if (!afterBracket.startsWith(":")) return raw;
      portStr = afterBracket.slice(1);
    }
  } else {
    const colonIndex = routeHost.lastIndexOf(":");
    if (colonIndex >= 0) {
      if (routeHost.indexOf(":") !== colonIndex) return raw;
      rawHostname = routeHost.slice(0, colonIndex);
      portStr = routeHost.slice(colonIndex + 1);
    } else {
      rawHostname = routeHost;
    }
  }
  if (!rawHostname) return raw;

  let port: number | null = null;
  if (portStr !== "") {
    if (!/^\d+$/.test(portStr)) return raw;
    const parsedPort = Number(portStr);
    if (!Number.isInteger(parsedPort) || parsedPort < 0 || parsedPort > 65535) return raw;
    port = parsedPort;
  }

  let host: string;
  const pctIndex = rawHostname.indexOf("%");
  if (pctIndex >= 0) {
    host = `${rawHostname.slice(0, pctIndex).toLowerCase()}%${rawHostname.slice(pctIndex + 1)}`;
  } else {
    host = rawHostname.toLowerCase();
  }
  if (routeHost.startsWith("[") || host.includes(":")) {
    host = `[${host}]`;
  }
  if (port !== null && !((scheme === "http" && port === 80) || (scheme === "https" && port === 443))) {
    host = `${host}:${port}`;
  }
  if (userinfo !== null) {
    host = `${userinfo}@${host}`;
  }
  if (path.endsWith("/") && !hadQueryDelimiter) {
    path = path.slice(0, -1);
  }
  const querySuffix = rawQuery ? `?${rawQuery}` : hadQueryDelimiter ? "?" : "";
  return `${scheme}://${host}${path}${querySuffix}`;
}

/**
 * Mirrors Core `config_route_guard.py::_route_of` so callers know when a provider/base_url
 * change will trigger `drop_carried_route_state` (which strips `api_mode` alongside stale keys).
 */
export function hasAuxiliaryRouteChanged(
  existingSlot: Record<string, unknown>,
  nextProvider: string,
  nextBaseUrl: string,
): boolean {
  const oldUrl = normalizeRouteBaseUrl(
    typeof existingSlot.base_url === "string" ? existingSlot.base_url.trim() : "",
  );
  const newUrl = normalizeRouteBaseUrl(nextBaseUrl.trim());
  return (
    normalizeAuxRouteProvider(existingSlot.provider) !== normalizeAuxRouteProvider(nextProvider) ||
    oldUrl !== newUrl
  );
}

/**
 * Check whether the post-PUT1 slot persisted by Core is still on our intended route
 * (allowing for Core `drop_carried_route_state` stripping an unowned carried `base_url`
 * to `""` when provider changed — R4 P1-2).
 */
export function isEffectiveAuxiliaryRouteSettled(
  liveSlot: Record<string, unknown>,
  expectedProvider: string,
  submittedBaseUrl: string,
  providerChanged: boolean,
): boolean {
  const liveProvider = normalizeAuxRouteProvider(liveSlot.provider);
  const targetProvider = normalizeAuxRouteProvider(expectedProvider);
  if (liveProvider !== targetProvider) return false;
  const liveUrl = normalizeRouteBaseUrl(
    typeof liveSlot.base_url === "string" ? liveSlot.base_url.trim() : "",
  );
  const targetUrl = normalizeRouteBaseUrl(submittedBaseUrl.trim());
  if (liveUrl === targetUrl) return true;
  // Core drops a carried base_url the new provider does not own (`config_route_guard.py:65-69`).
  return providerChanged && liveUrl === "";
}

function isAbortLikeError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const name = "name" in error ? String((error as { name?: unknown }).name) : "";
  const msg = "message" in error ? String((error as { message?: unknown }).message) : "";
  return name === "AbortError" || /abort|cancel/i.test(msg);
}

/**
 * Independent, profile-bound `GET /api/config?profile=<boundProfile>` that is NOT attached
 * to TanStack Query's cancelable query signal — switching profiles mid-mutation can never
 * abort Step 2 route verification or readback (R4 P1-1). Retries once on transient abort
 * and never falls back to stale cache data.
 */
export async function fetchProfileConfigDirect(profile: string): Promise<Record<string, any>> {
  const url = withProfileQuery("/api/config", profile);
  let lastError: unknown;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      return await fetchJSON(url, {}, ConfigResponse);
    } catch (error) {
      lastError = error;
      if (!isAbortLikeError(error) || attempt === 1) {
        throw error;
      }
    }
  }
  throw lastError;
}

const slotLocks = new Map<string, Promise<void>>();
const slotRevisions = new Map<string, number>();
const profileBusyCounts = new Map<string, number>();
const busyListeners = new Map<string, Set<() => void>>();

function notifyAuxiliaryProfileBusy(profile: string): void {
  busyListeners.get(profile)?.forEach((listener) => listener());
}

export function isAuxiliaryProfileBusy(profile: string): boolean {
  return (profileBusyCounts.get(profile) ?? 0) > 0;
}

export function subscribeAuxiliaryProfileBusy(profile: string, listener: () => void): () => void {
  let set = busyListeners.get(profile);
  if (!set) {
    set = new Set();
    busyListeners.set(profile, set);
  }
  set.add(listener);
  return () => {
    const current = busyListeners.get(profile);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) busyListeners.delete(profile);
  };
}

export interface AuxiliaryMutationContext {
  isLatest(taskId: AuxiliaryTaskId): boolean;
}

/**
 * Serialize batch resets and single-slot edits per `(profile, slot)` in canonical
 * lock order so overlapping multi-step PUTs (route change + `api_mode` / `extra_body`
 * follow-up) never interleave or overwrite a newer save (R3 P1-2).
 */
export async function runSerializedAuxiliaryMutation<T>(
  profile: string,
  taskIds: readonly AuxiliaryTaskId[],
  fn: (ctx: AuxiliaryMutationContext) => Promise<T>,
): Promise<T> {
  const uniqueSorted = Array.from(new Set(taskIds)).sort();
  const keys = uniqueSorted.map((id) => `${profile}:${id}`);
  profileBusyCounts.set(profile, (profileBusyCounts.get(profile) ?? 0) + 1);
  notifyAuxiliaryProfileBusy(profile);

  const releases: Array<() => void> = [];
  const waitList: Promise<void>[] = [];
  try {
    // Phase 1 (synchronous, zero awaits): reserve every lock in canonical order atomically
    // so a single-slot edit started in the same tick cannot jump ahead of a multi-slot batch reset.
    for (const key of keys) {
      const prev = slotLocks.get(key) ?? Promise.resolve();
      let release!: () => void;
      const next = new Promise<void>((resolve) => { release = resolve; });
      const chained = prev.then(() => next);
      slotLocks.set(key, chained);
      releases.push(() => {
        release();
        if (slotLocks.get(key) === chained) {
          slotLocks.delete(key);
        }
      });
      waitList.push(prev);
    }
    // Phase 2: await all predecessor promises before executing the serialized body.
    for (const prev of waitList) {
      await prev;
    }

    const myRevisions = new Map<AuxiliaryTaskId, number>();
    for (const id of uniqueSorted) {
      const key = `${profile}:${id}`;
      const nextRev = (slotRevisions.get(key) ?? 0) + 1;
      slotRevisions.set(key, nextRev);
      myRevisions.set(id, nextRev);
    }

    return await fn({
      isLatest: (id) => slotRevisions.get(`${profile}:${id}`) === myRevisions.get(id),
    });
  } finally {
    for (let i = releases.length - 1; i >= 0; i -= 1) {
      releases[i]?.();
    }
    const remaining = Math.max(0, (profileBusyCounts.get(profile) ?? 1) - 1);
    if (remaining === 0) {
      profileBusyCounts.delete(profile);
    } else {
      profileBusyCounts.set(profile, remaining);
    }
    notifyAuxiliaryProfileBusy(profile);
  }
}

/**
 * Core's `PUT /api/config` recursively `_deep_merge`s dicts and rejects `unset` outside
 * `personalities` / `agent.personalities`. Detect when any previously persisted nested key in
 * `extra_body` is being cleared or dropped so callers can replace the dict before writing the
 * clean replacement value.
 */
export function hasRemovedExtraBodyKeys(existing: unknown, next: unknown): boolean {
  if (!existing || typeof existing !== "object" || Array.isArray(existing)) return false;
  const nextObj = next && typeof next === "object" && !Array.isArray(next)
    ? (next as Record<string, unknown>)
    : {};
  for (const [key, value] of Object.entries(existing as Record<string, unknown>)) {
    if (!(key in nextObj)) return true;
    if (value && typeof value === "object" && !Array.isArray(value)) {
      if (hasRemovedExtraBodyKeys(value, nextObj[key])) return true;
    }
  }
  return false;
}

export function auxiliaryFormFromConfig(
  config: Record<string, any> | undefined,
  task: AuxiliaryTaskId,
  taskDef?: AuxiliaryTaskDefinition,
): AuxiliaryTaskForm {
  const def = taskDef ?? AUXILIARY_TASK_BY_ID[task];
  const slot = getAuxiliarySlot(config, task);
  const rawExtraBody = slot.extra_body;
  const extraBody =
    rawExtraBody && typeof rawExtraBody === "object" && Object.keys(rawExtraBody).length > 0
      ? JSON.stringify(rawExtraBody, null, 2)
      : "";
  const allowMainFallback =
    typeof slot.allow_main_fallback === "boolean"
      ? slot.allow_main_fallback
      : (def?.defaultAllowMainFallback ?? true);
  return {
    provider: typeof slot.provider === "string" && slot.provider.trim() ? slot.provider.trim() : "auto",
    model: typeof slot.model === "string" ? slot.model : "",
    timeout: slot.timeout != null ? String(slot.timeout) : "",
    baseUrl: typeof slot.base_url === "string" ? slot.base_url : "",
    apiKey: "",
    downloadTimeout: slot.download_timeout != null ? String(slot.download_timeout) : "",
    extraBody,
    apiMode: typeof slot.api_mode === "string" ? slot.api_mode.trim() : "",
    enabled: slot.enabled !== false,
    allowMainFallback,
  };
}

/**
 * 仅提交 `auxiliary.<task>` 的稀疏补丁，避免整包 PUT 覆盖其它页面刚写入的 toolset 选型。
 */
export function buildAuxiliarySlotPatch(
  config: Record<string, any> | undefined,
  task: AuxiliaryTaskId,
  form: AuxiliaryTaskForm,
  taskDef?: AuxiliaryTaskDefinition,
): { patch?: Record<string, any>; error?: string } {
  const def = taskDef ?? AUXILIARY_TASK_BY_ID[task];
  const supportsTimeout = def?.supportsTimeout !== false;
  const supportsExtraBody = def?.supportsExtraBody !== false;
  const existing = getAuxiliarySlot(config, task);
  // Never echo cached credential fields back from GET — Core `_deep_merge` preserves
  // them on same-route updates and `drop_carried_route_state` clears them on route
  // changes; echoing them lets a stale form resurrect cleared keys (R3 P1-2).
  const { api_key: _ak, api: _api, key_env: _ke, api_key_env: _ake, ...nonSecretExisting } = existing;
  const nextSlot: Record<string, any> = {
    ...nonSecretExisting,
    provider: form.provider.trim() || "auto",
    model: form.provider === "auto" ? "" : form.model.trim(),
    base_url: form.baseUrl.trim(),
  };

  if (supportsTimeout) {
    const timeoutRaw = form.timeout.trim();
    if (timeoutRaw) {
      const parsed = Number(timeoutRaw);
      if (!Number.isFinite(parsed) || parsed <= 0) {
        return { error: "超时时间必须是大于 0 的数字（秒）。" };
      }
      nextSlot.timeout = parsed;
    } else {
      nextSlot.timeout = null;
    }
  }

  if (task === "vision") {
    const dlRaw = form.downloadTimeout.trim();
    if (dlRaw) {
      const parsed = Number(dlRaw);
      if (!Number.isFinite(parsed) || parsed <= 0) {
        return { error: "图片下载超时必须是大于 0 的数字（秒）。" };
      }
      nextSlot.download_timeout = parsed;
    } else {
      nextSlot.download_timeout = null;
    }
  }

  if (def?.supportsApiMode && form.apiMode !== undefined) {
    nextSlot.api_mode = form.apiMode.trim();
  }

  if (def?.supportsEnabledToggle && typeof form.enabled === "boolean") {
    nextSlot.enabled = form.enabled;
  }

  if (
    typeof form.allowMainFallback === "boolean" &&
    (def?.supportsAllowMainFallback ||
      "allow_main_fallback" in existing ||
      form.allowMainFallback === false)
  ) {
    nextSlot.allow_main_fallback = form.allowMainFallback;
  }

  if (form.apiKey.trim()) {
    nextSlot.api_key = form.apiKey.trim();
  }

  if (supportsExtraBody) {
    const extraRaw = form.extraBody.trim();
    if (extraRaw) {
      try {
        const parsed = JSON.parse(extraRaw);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          return { error: "额外请求参数必须是 JSON 对象。" };
        }
        nextSlot.extra_body = parsed;
      } catch {
        return { error: "额外请求参数不是合法的 JSON。" };
      }
    } else if ("extra_body" in existing) {
      nextSlot.extra_body = {};
    }
  }

  return {
    patch: {
      auxiliary: {
        [task]: nextSlot,
      },
    },
  };
}

/**
 * 重置辅助模型页自有的后台任务为自动，严禁覆盖已迁出的 vision / web_extract / compression，
 * 且保留 review.api_mode、background_review.enabled 等槽位专属字段。
 */
export function buildOwnedAuxiliaryResetPatch(): Record<string, any> {
  const auxiliary: Record<string, any> = {};
  for (const task of AUXILIARY_OWNED_TASKS) {
    auxiliary[task.id] = {
      provider: "auto",
      model: "",
      base_url: "",
      ...(task.supportsTimeout !== false ? { timeout: null } : {}),
    };
  }
  return { auxiliary };
}

export function isLikelyVisionCapable(
  providerId: string,
  model: string,
  providers: readonly ProviderPreset[],
): boolean {
  if (!model.trim()) return true;
  const provider = providers.find((item) => item.id === providerId);
  const entry = provider?.models.find((item) => item.id === model);
  if (entry?.supportsVision) return true;
  return /\b(vl|vision|gemini|claude|gpt-4o|gpt-5|gpt-6|pixtral|llava|qwen.*vl)\b/i.test(
    `${providerId} ${model}`,
  );
}

export function getAuxiliaryModelOptions(
  providerId: string,
  providers: readonly ProviderPreset[],
  currentModel: string,
): string[] {
  const preset = providers.find((item) => item.id === providerId);
  const ids = preset ? preset.models.map((m) => m.id) : [];
  return Array.from(new Set([currentModel, ...ids].filter(Boolean)));
}

export function describeAuxiliarySlot(
  config: Record<string, any> | undefined,
  task: AuxiliaryTaskId,
): string {
  const slot = getAuxiliarySlot(config, task);
  if (AUXILIARY_TASK_BY_ID[task]?.supportsEnabledToggle && slot.enabled === false) {
    return "已关闭";
  }
  const provider = typeof slot.provider === "string" && slot.provider.trim() ? slot.provider.trim() : "auto";
  if (provider === "auto") return "自动";
  const model = typeof slot.model === "string" && slot.model.trim() ? slot.model.trim() : "";
  return model ? `${provider} · ${model}` : provider;
}

export function countCustomizedOwnedAuxiliary(config: Record<string, any> | undefined): number {
  return AUXILIARY_OWNED_TASKS.filter((task) => {
    const slot = getAuxiliarySlot(config, task.id);
    const provider = typeof slot.provider === "string" ? slot.provider.trim() : "";
    return Boolean(provider && provider !== "auto");
  }).length;
}

export interface AuxiliaryMainModelFallback {
  provider?: string | null;
  model?: string | null;
  baseUrl?: string | null;
}

export interface AuxiliaryProbeRequestParams {
  provider: string;
  api_key?: string;
  base_url?: string;
  api_mode?: string;
  profile?: string;
  timeout_ms?: number;
}

export type AuxiliaryProbeTarget =
  | {
      kind: "ready";
      isAutoFallback: boolean;
      providerId: string;
      providerLabel: string;
      targetModel: string;
      targetBaseUrl: string;
      params: AuxiliaryProbeRequestParams;
    }
  | { kind: "invalid"; message: string }
  | { kind: "auto_unavailable"; message: string };

export interface AuxiliaryProbeFeedback {
  tone: "ok" | "warn" | "err";
  title: string;
  metrics?: string;
  detail: string;
  targetUrl?: string;
  extraHint?: string;
}

const AUTO_UNAVAILABLE_MESSAGE = "当前自动跟随主模型，切到指定服务商后可单独测连通。";
const LOCAL_DOMAIN_SUFFIXES = [".localhost", ".local", ".docker.internal", ".containers.internal", ".lima.internal"];

export function validateAuxiliaryBaseUrl(
  raw: string,
): { ok: true; url: string } | { ok: false; message: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, url: "" };
  if (/[\s\u0000-\u001f]/.test(trimmed)) return { ok: false, message: "自定义接口地址不能包含空格或控制字符。" };
  if (!/^https?:\/\//i.test(trimmed)) {
    return { ok: false, message: "自定义接口地址必须以 http:// 或 https:// 开头，例如 http://127.0.0.1:11434/v1。" };
  }
  try {
    const parsed = new URL(trimmed);
    if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || !parsed.hostname) {
      return { ok: false, message: "自定义接口地址格式无效，请检查协议、主机名与端口。" };
    }
    return { ok: true, url: trimmed };
  } catch {
    return { ok: false, message: "自定义接口地址格式无效，请检查协议、主机名与端口。" };
  }
}

function isLocalIpv4Octets(a: number, b: number, c: number, d: number): boolean {
  return (
    a === 127 || (a === 0 && b === 0 && c === 0 && d === 0) || a === 10 ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
    (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127)
  );
}

function parseMappedIpv4(bare: string): [number, number, number, number] | null {
  const dotted = /^::ffff:(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(bare);
  if (dotted) {
    const nums = dotted.slice(1).map(Number);
    return nums.every((n) => n <= 255) ? (nums as [number, number, number, number]) : null;
  }
  const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(bare);
  if (!hex) return null;
  const hi = Number.parseInt(hex[1]!, 16);
  const lo = Number.parseInt(hex[2]!, 16);
  return [(hi >> 8) & 0xff, hi & 0xff, (lo >> 8) & 0xff, lo & 0xff];
}

/** Match Desktop Rust `local_host` & Core `is_local_model_host` (RFC 1918, loopback, Tailscale CGNAT, mDNS, container hosts). */
export function isPrivateOrLocalBaseUrl(baseUrl: string | undefined | null): boolean {
  const trimmed = (baseUrl ?? "").trim();
  if (!trimmed) return false;
  let bare: string;
  try {
    bare = new URL(trimmed).hostname.toLowerCase().replace(/\.$/, "").replace(/^\[|\]$/g, "");
  } catch {
    return false;
  }
  if (!bare) return false;
  if (bare === "localhost" || LOCAL_DOMAIN_SUFFIXES.some((s) => bare.endsWith(s)) || (!bare.includes(".") && !bare.includes(":"))) {
    return true;
  }
  if (bare.includes(":")) {
    if (bare === "::1" || bare === "::" || /^f[cd][0-9a-f]{0,2}:/.test(bare) || /^fe[89ab][0-9a-f]?:/.test(bare)) return true;
    const mapped = parseMappedIpv4(bare);
    return mapped ? isLocalIpv4Octets(...mapped) : false;
  }
  const parts = bare.split(".");
  if (parts.length !== 4 || parts.some((p) => !/^\d{1,3}$/.test(p))) return false;
  const [a, b, c, d] = parts.map(Number);
  return a <= 255 && b <= 255 && c <= 255 && d <= 255 && isLocalIpv4Octets(a, b, c, d);
}

export function sanitizeDisplayBaseUrl(baseUrl: string): string {
  try {
    const parsed = new URL(baseUrl);
    parsed.username = "";
    parsed.password = "";
    return parsed.toString().replace(/\/$/, "");
  } catch {
    return baseUrl;
  }
}

function resolveMainModelRoute(
  config: Record<string, any> | undefined,
  def: AuxiliaryTaskDefinition,
  fallback?: AuxiliaryMainModelFallback,
) {
  const modelObj = asRecord(config?.model);
  const candidates = [
    { provider: def.effective?.provider, model: def.effective?.model, baseUrl: def.effective?.base_url, apiMode: "" },
    { provider: modelObj.provider, model: modelObj.default ?? modelObj.model, baseUrl: modelObj.base_url, apiMode: modelObj.api_mode },
    { provider: config?.provider, model: typeof config?.model === "string" ? config.model : "", baseUrl: config?.base_url, apiMode: "" },
    { provider: fallback?.provider, model: fallback?.model, baseUrl: fallback?.baseUrl, apiMode: "" },
  ];
  for (const item of candidates) {
    const provider = typeof item.provider === "string" ? item.provider.trim() : "";
    if (provider && provider !== "auto") {
      return {
        provider,
        model: typeof item.model === "string" ? item.model.trim() : "",
        baseUrl: typeof item.baseUrl === "string" ? item.baseUrl.trim() : "",
        apiMode: typeof item.apiMode === "string" ? item.apiMode.trim() : "",
      };
    }
  }
  return { provider: "", model: "", baseUrl: "", apiMode: "" };
}

export function resolveAuxiliaryProbeTarget(input: {
  config: Record<string, any> | undefined;
  form: AuxiliaryTaskForm;
  def: AuxiliaryTaskDefinition;
  allProviders: readonly ProviderPreset[];
  profile: string;
  mainModelFallback?: AuxiliaryMainModelFallback;
}): AuxiliaryProbeTarget {
  const { config, form, def, allProviders, profile, mainModelFallback } = input;
  const trimmedProfile = profile.trim();
  const isAuto = !form.provider.trim() || form.provider.trim() === "auto";
  const main = isAuto ? resolveMainModelRoute(config, def, mainModelFallback) : null;
  if (isAuto && !main?.provider) return { kind: "auto_unavailable", message: AUTO_UNAVAILABLE_MESSAGE };

  const rawProvider = isAuto ? main!.provider : form.provider.trim();
  const preset = allProviders.find((p) => p.id === rawProvider) ?? (isAuto ? allProviders.find((p) => p.id === `custom:${rawProvider}`) : undefined);
  const providerId = preset?.id ?? rawProvider;
  const entry = getProviderEntry(config, providerId);

  const draftCheck = isAuto ? { ok: true as const, url: main!.baseUrl } : validateAuxiliaryBaseUrl(form.baseUrl);
  if (!draftCheck.ok) return { kind: "invalid", message: draftCheck.message };

  const baseUrl = draftCheck.url || configuredProviderBaseUrl(entry) || preset?.baseUrl?.trim() || "";
  const urlCheck = validateAuxiliaryBaseUrl(baseUrl);
  if (!urlCheck.ok) return isAuto ? { kind: "auto_unavailable", message: AUTO_UNAVAILABLE_MESSAGE } : { kind: "invalid", message: urlCheck.message };
  if (providerId.startsWith("custom:") && !urlCheck.url) {
    return isAuto
      ? { kind: "auto_unavailable", message: AUTO_UNAVAILABLE_MESSAGE }
      : { kind: "invalid", message: "未找到该服务商的接口地址，请在高级设置中填写以 http:// 或 https:// 开头的地址。" };
  }

  const explicitMode = isAuto ? main!.apiMode : def.supportsApiMode ? (form.apiMode ?? "").trim() : "";
  const detectedMode = draftCheck.url && detectCustomApiModeFromUrl(draftCheck.url) === "anthropic_messages" ? "anthropic_messages" : "";
  const apiMode = explicitMode || detectedMode || preset?.apiMode || (typeof entry.api_mode === "string" ? entry.api_mode.trim() : "");
  const inlineKey = isAuto ? "" : form.apiKey.trim();

  return {
    kind: "ready",
    isAutoFallback: isAuto,
    providerId,
    providerLabel: preset?.name || providerId,
    targetModel: isAuto ? main!.model : form.model.trim(),
    targetBaseUrl: urlCheck.url,
    params: {
      provider: desktopRuntimeProvider(providerId),
      ...(urlCheck.url ? { base_url: urlCheck.url } : {}),
      ...(inlineKey ? { api_key: inlineKey } : {}),
      ...(apiMode ? { api_mode: apiMode } : {}),
      ...(trimmedProfile ? { profile: trimmedProfile } : {}),
      timeout_ms: 8000,
    },
  };
}

export const AUXILIARY_LAN_UNREACHABLE_MESSAGE =
  "无法连上局域网/本机服务，请确认目标设备已开机、监听地址与端口正确（已自动绕过代理直连）。";
export const AUXILIARY_LAN_ERROR_PATTERN =
  /timeout|timed out|refused|econnrefused|unreachable|no route|connect(?:ion)?\s*(?:refused|reset|failed|error)|failed to fetch|ehostunreach|enetunreach/i;
