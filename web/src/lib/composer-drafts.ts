import {
  readUiValue,
  removeUiValue,
  removeUiValueDebounced,
  writeUiValueDebounced,
} from "@/lib/ui-store";

const STORAGE_KEY_PREFIX = "hermes-cn-ui.composerDraft";
const MANAGED_STABLE_SCOPE = "local-managed";
const LEGACY_MANAGED_BASE_URLS = ["http://127.0.0.1:9120", "http://localhost:9120"] as const;

export type ComposerDraftTarget =
  | { kind: "new"; profile?: string | null }
  | { kind: "session"; sessionId?: string | null; profile?: string | null }
  | { kind: "group"; roomId?: string | null };

function cleanPart(value: string | null | undefined, fallback: string): string {
  const text = (value ?? "").trim();
  return encodeURIComponent(text || fallback);
}

function runtimeScopeParts(): string[] {
  const runtime = typeof window !== "undefined" ? window.__HERMES_RUNTIME__ : undefined;
  const mode = runtime?.connectionMode ?? "managed";
  if (mode === "managed") {
    return [cleanPart(mode, "managed"), MANAGED_STABLE_SCOPE];
  }
  const baseUrl = runtime?.dashboardApiBaseUrl ?? runtime?.apiBaseUrl ?? "relative";
  return [cleanPart(mode, "managed"), cleanPart(baseUrl, "relative")];
}

function buildStorageKey(
  mode: string,
  baseUrlPart: string,
  target: ComposerDraftTarget | null | undefined,
): string | null {
  if (!target) return null;
  if (target.kind === "group") {
    const roomId = (target.roomId ?? "").trim();
    return roomId
      ? [STORAGE_KEY_PREFIX, mode, baseUrlPart, "group", encodeURIComponent(roomId)].join(":")
      : null;
  }
  const profile = cleanPart(target.profile, "default");
  if (target.kind === "new") {
    return [STORAGE_KEY_PREFIX, mode, baseUrlPart, profile, "new"].join(":");
  }

  const sessionId = (target.sessionId ?? "").trim();
  if (!sessionId) return null;
  return [
    STORAGE_KEY_PREFIX,
    mode,
    baseUrlPart,
    profile,
    "session",
    encodeURIComponent(sessionId),
  ].join(":");
}

function legacyManagedDraftKeys(target: ComposerDraftTarget | null | undefined): string[] {
  const runtime = typeof window !== "undefined" ? window.__HERMES_RUNTIME__ : undefined;
  const mode = runtime?.connectionMode ?? "managed";
  if (mode !== "managed" || !target) return [];

  const candidates = new Set<string>(LEGACY_MANAGED_BASE_URLS);
  if (runtime?.dashboardApiBaseUrl?.trim()) {
    candidates.add(runtime.dashboardApiBaseUrl.trim());
  }
  if (runtime?.apiBaseUrl?.trim()) {
    candidates.add(runtime.apiBaseUrl.trim());
  }

  const encodedMode = cleanPart(mode, "managed");
  const keys: string[] = [];
  for (const baseUrl of candidates) {
    const key = buildStorageKey(encodedMode, cleanPart(baseUrl, "relative"), target);
    if (key) keys.push(key);
  }
  return keys;
}

export function composerDraftStorageKey(target: ComposerDraftTarget | null | undefined): string | null {
  const [mode, baseUrl] = runtimeScopeParts();
  return buildStorageKey(mode, baseUrl, target);
}

export function readComposerDraftByKey(key: string | null | undefined): string {
  if (!key) return "";
  const value = readUiValue<unknown>(key, "");
  return typeof value === "string" ? value : "";
}

const DRAFT_PERSIST_DEBOUNCE_MS = 250;

export function writeComposerDraftByKey(key: string | null | undefined, text: string): void {
  if (!key) return;
  if (!text.trim()) {
    removeUiValueDebounced(key, DRAFT_PERSIST_DEBOUNCE_MS);
    return;
  }
  writeUiValueDebounced(key, text, DRAFT_PERSIST_DEBOUNCE_MS);
}

export function forgetComposerDraftByKey(key: string | null | undefined): void {
  if (!key) return;
  removeUiValue(key);
}

export function readComposerDraft(target: ComposerDraftTarget | null | undefined): string {
  const primary = readComposerDraftByKey(composerDraftStorageKey(target));
  if (primary) return primary;
  for (const legacyKey of legacyManagedDraftKeys(target)) {
    const legacy = readComposerDraftByKey(legacyKey);
    if (legacy) return legacy;
  }
  return "";
}

export function writeComposerDraft(target: ComposerDraftTarget | null | undefined, text: string): void {
  const primaryKey = composerDraftStorageKey(target);
  writeComposerDraftByKey(primaryKey, text);
  if (!text.trim()) {
    for (const legacyKey of legacyManagedDraftKeys(target)) {
      removeUiValueDebounced(legacyKey, DRAFT_PERSIST_DEBOUNCE_MS);
    }
  }
}

export function forgetComposerDraft(target: ComposerDraftTarget | null | undefined): void {
  forgetComposerDraftByKey(composerDraftStorageKey(target));
  for (const legacyKey of legacyManagedDraftKeys(target)) {
    forgetComposerDraftByKey(legacyKey);
  }
}
