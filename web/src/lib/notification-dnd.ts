// Monoid 1.13 notification controls: temporary DND timer and screen-share
// privacy redaction.
//
// Persisted in `localStorage` AND synced to `ui_store` SQLite (`hermes.notify-dnd-until`,
// `hermes.notify-privacy`, and `hermes.notification-controls.v1`) so both foreground
// pipelines (`notifications.ts`, `use-cron-results.ts`, `kanban/completion-notify.ts`)
// and Rust tray background notification relays (`src/commands/notify.rs`) obey DND
// and privacy redaction consistently while respecting Demo Mode sandboxing.

import { useEffect, useState, useSyncExternalStore } from "react";
import { getDemoModeSnapshot } from "@/demo/flag";
import * as uiStore from "./ui-store";

function safeIsUiStoreReady(): boolean {
  try {
    return typeof uiStore.isUiStoreReady === "function" && uiStore.isUiStoreReady();
  } catch {
    return false;
  }
}

function safeUiStoreGeneration(): number {
  try {
    return typeof uiStore.uiStoreGeneration === "function" ? uiStore.uiStoreGeneration() : -1;
  } catch {
    return -1;
  }
}

function safePeekUiValue(key: string): unknown {
  try {
    return typeof uiStore.peekUiValue === "function" ? uiStore.peekUiValue(key) : undefined;
  } catch {
    return undefined;
  }
}

function safeWriteUiValue(key: string, value: unknown): boolean {
  try {
    return typeof uiStore.writeUiValue === "function" ? uiStore.writeUiValue(key, value) : false;
  } catch {
    return false;
  }
}

function safeSubscribeUiStore(listener: () => void): () => void {
  try {
    return typeof uiStore.subscribeUiStore === "function"
      ? uiStore.subscribeUiStore(listener)
      : () => undefined;
  } catch {
    return () => undefined;
  }
}

export const NOTIFICATION_CONTROLS_STORAGE_KEY = "hermes.notification-controls.v1";
export const NOTIFY_DND_UNTIL_UI_KEY = "hermes.notify-dnd-until";
export const NOTIFY_PRIVACY_UI_KEY = "hermes.notify-privacy";

export type NotificationDndPreset = "30m" | "1h" | "until-tomorrow";

export type NotificationCopyKind =
  | "approval"
  | "clarify"
  | "secret"
  | "memory"
  | "group"
  | "remote_waiting"
  | "complete"
  | "cron"
  | "error"
  | "announcement"
  | "urgent"
  | "info";

export interface NotificationControlsState {
  /** Epoch ms until temporary DND expires, or null when inactive. */
  dndUntil: number | null;
  /** Preset label selected by the user (for concise status display). */
  dndPreset: NotificationDndPreset | null;
  /** Screen-share / presentation privacy mode hiding titles & previews. */
  privacyMode: boolean;
}

export interface RedactedNotificationCopy {
  title: string;
  body: string;
  redacted: boolean;
}

export const DND_PRESET_OPTIONS: ReadonlyArray<{
  value: NotificationDndPreset;
  label: string;
}> = [
  { value: "30m", label: "30 分钟" },
  { value: "1h", label: "1 小时" },
  { value: "until-tomorrow", label: "直到明天 9:00" },
];

const DEFAULT_CONTROLS: NotificationControlsState = {
  dndUntil: null,
  dndPreset: null,
  privacyMode: false,
};

const ACTION_REDACT_KINDS: ReadonlySet<NotificationCopyKind> = new Set([
  "approval",
  "clarify",
  "secret",
  "memory",
  "group",
  "remote_waiting",
  "urgent",
]);

const listeners = new Set<() => void>();
let cachedSnapshot: NotificationControlsState | null = null;
let storageListenerBound = false;
let uiStoreListenerBound = false;
let lastSyncedUiGen = -1;
let syncingUiStore = false;

function normalizePreset(raw: unknown): NotificationDndPreset | null {
  if (raw === "30m" || raw === "1h" || raw === "until-tomorrow") return raw;
  return null;
}

function parseDndUntilValue(raw: unknown): number | null {
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) return raw;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const parsed = Number(trimmed);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return null;
}

function parsePrivacyValue(raw: unknown): boolean | null {
  if (typeof raw === "boolean") return raw;
  if (raw === null) return false;
  if (typeof raw === "number") return raw !== 0;
  if (typeof raw === "string") {
    const lower = raw.trim().toLowerCase();
    if (lower === "true" || lower === "1" || lower === "yes" || lower === "on") return true;
    if (lower === "false" || lower === "0" || lower === "no" || lower === "off" || lower === "") {
      return false;
    }
  }
  return null;
}

function controlsEqual(a: NotificationControlsState | null, b: NotificationControlsState | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.dndUntil === b.dndUntil &&
    a.dndPreset === b.dndPreset &&
    a.privacyMode === b.privacyMode
  );
}

function normalizeState(raw: unknown, now = Date.now()): NotificationControlsState {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ...DEFAULT_CONTROLS };
  }
  const obj = raw as Record<string, unknown>;
  const rawUntil = parseDndUntilValue(obj.dndUntil);
  const activeUntil = rawUntil !== null && rawUntil > now ? rawUntil : null;
  return {
    dndUntil: activeUntil,
    dndPreset: activeUntil !== null ? normalizePreset(obj.dndPreset) : null,
    privacyMode: parsePrivacyValue(obj.privacyMode) === true,
  };
}

function safeStorage(): Storage | undefined {
  try {
    return typeof globalThis !== "undefined" ? globalThis.localStorage : undefined;
  } catch {
    return undefined;
  }
}

function isDemoExitInProgress(): boolean {
  const demo = getDemoModeSnapshot();
  return Boolean(demo.exiting) || demo.exitingTargetPath !== null;
}

function readNotificationControlsFromUiStore(now: number): NotificationControlsState | null {
  const dedicatedUntil = safePeekUiValue(NOTIFY_DND_UNTIL_UI_KEY);
  const dedicatedPrivacy = safePeekUiValue(NOTIFY_PRIVACY_UI_KEY);
  const combinedRaw = safePeekUiValue(NOTIFICATION_CONTROLS_STORAGE_KEY);
  if (
    dedicatedUntil === undefined &&
    dedicatedPrivacy === undefined &&
    combinedRaw === undefined
  ) {
    return null;
  }

  let combinedObj: Record<string, unknown> | null = null;
  if (combinedRaw && typeof combinedRaw === "object" && !Array.isArray(combinedRaw)) {
    combinedObj = combinedRaw as Record<string, unknown>;
  } else if (typeof combinedRaw === "string") {
    try {
      const parsed = JSON.parse(combinedRaw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        combinedObj = parsed as Record<string, unknown>;
      }
    } catch {
      combinedObj = null;
    }
  }

  const rawUntil =
    dedicatedUntil !== undefined
      ? parseDndUntilValue(dedicatedUntil)
      : parseDndUntilValue(combinedObj?.dndUntil);
  const activeUntil = rawUntil !== null && rawUntil > now ? rawUntil : null;
  const dedicatedPrivacyBool =
    dedicatedPrivacy !== undefined ? parsePrivacyValue(dedicatedPrivacy) : null;
  const privacyMode =
    dedicatedPrivacyBool !== null
      ? dedicatedPrivacyBool
      : parsePrivacyValue(combinedObj?.privacyMode) === true;
  return {
    dndUntil: activeUntil,
    dndPreset: activeUntil !== null ? normalizePreset(combinedObj?.dndPreset) : null,
    privacyMode,
  };
}

function syncNotificationControlsToUiStore(state: NotificationControlsState): void {
  if (syncingUiStore || !safeIsUiStoreReady() || isDemoExitInProgress()) return;
  const dndValue = state.dndUntil ?? 0;
  const privacyValue = state.privacyMode;
  const existingDnd = safePeekUiValue(NOTIFY_DND_UNTIL_UI_KEY);
  const existingPrivacy = safePeekUiValue(NOTIFY_PRIVACY_UI_KEY);
  const existingCombined = safePeekUiValue(NOTIFICATION_CONTROLS_STORAGE_KEY);
  const combinedMatches =
    Boolean(existingCombined) &&
    typeof existingCombined === "object" &&
    !Array.isArray(existingCombined) &&
    (existingCombined as Record<string, unknown>).dndUntil === state.dndUntil &&
    (existingCombined as Record<string, unknown>).dndPreset === state.dndPreset &&
    (existingCombined as Record<string, unknown>).privacyMode === state.privacyMode;

  if (existingDnd === dndValue && existingPrivacy === privacyValue && combinedMatches) {
    return;
  }

  syncingUiStore = true;
  try {
    if (existingDnd !== dndValue) {
      safeWriteUiValue(NOTIFY_DND_UNTIL_UI_KEY, dndValue);
    }
    if (existingPrivacy !== privacyValue) {
      safeWriteUiValue(NOTIFY_PRIVACY_UI_KEY, privacyValue);
    }
    if (!combinedMatches) {
      safeWriteUiValue(NOTIFICATION_CONTROLS_STORAGE_KEY, state);
    }
  } finally {
    syncingUiStore = false;
  }
}

function notifyListeners(): void {
  for (const listener of [...listeners]) {
    try {
      listener();
    } catch {
      // Never let a failing UI listener break state propagation.
    }
  }
}

function syncWithUiStoreIfNeeded(
  now = Date.now(),
  storage: Pick<Storage, "getItem" | "setItem"> | undefined = safeStorage(),
): void {
  if (syncingUiStore || !safeIsUiStoreReady()) return;
  const gen = safeUiStoreGeneration();
  if (gen < 0 || gen === lastSyncedUiGen) return;
  lastSyncedUiGen = gen;

  if (isDemoExitInProgress()) {
    cachedSnapshot = null;
    return;
  }

  const prev = cachedSnapshot;
  let localState: NotificationControlsState | null = null;
  if (storage) {
    try {
      const raw = storage.getItem(NOTIFICATION_CONTROLS_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          localState = normalizeState(parsed, now);
        }
      }
    } catch {
      localState = null;
    }
  }

  if (localState) {
    cachedSnapshot = localState;
    syncNotificationControlsToUiStore(localState);
    if (!controlsEqual(prev, localState)) {
      notifyListeners();
    }
    return;
  }

  const uiState = readNotificationControlsFromUiStore(now);
  if (uiState) {
    cachedSnapshot = uiState;
    try {
      storage?.setItem(NOTIFICATION_CONTROLS_STORAGE_KEY, JSON.stringify(uiState));
    } catch {
      // Ignore restricted storage environments.
    }
    syncNotificationControlsToUiStore(uiState);
    if (!controlsEqual(prev, uiState)) {
      notifyListeners();
    }
  }
}

function bindUiStoreSync(): void {
  if (uiStoreListenerBound) return;
  uiStoreListenerBound = true;
  safeSubscribeUiStore(() => {
    syncWithUiStoreIfNeeded();
  });
}

function bindStorageSync(): void {
  bindUiStoreSync();
  if (storageListenerBound || typeof window === "undefined") return;
  storageListenerBound = true;
  window.addEventListener("storage", (event) => {
    if (event.key !== NOTIFICATION_CONTROLS_STORAGE_KEY) return;
    cachedSnapshot = null;
    const next = readNotificationControls();
    syncNotificationControlsToUiStore(next);
    notifyListeners();
  });
}

/**
 * Compute epoch ms when a temporary DND preset expires.
 * `"until-tomorrow"` always targets tomorrow 09:00:00 local time.
 */
export function computeDndExpiry(preset: NotificationDndPreset, now = Date.now()): number {
  if (preset === "30m") return now + 30 * 60_000;
  if (preset === "1h") return now + 60 * 60_000;
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  tomorrow.setHours(9, 0, 0, 0);
  return tomorrow.getTime();
}

export function readNotificationControls(
  now = Date.now(),
  storage?: Pick<Storage, "getItem">,
): NotificationControlsState {
  const usingDefaultStorage = storage === undefined;
  const effectiveStorage = usingDefaultStorage ? safeStorage() : storage;
  if (usingDefaultStorage) {
    bindUiStoreSync();
    syncWithUiStoreIfNeeded(now);
  }
  if (!effectiveStorage) {
    if (usingDefaultStorage && safeIsUiStoreReady()) {
      const uiState = readNotificationControlsFromUiStore(now);
      if (uiState) return uiState;
    }
    return cachedSnapshot ? normalizeState(cachedSnapshot, now) : { ...DEFAULT_CONTROLS };
  }
  try {
    const raw = effectiveStorage.getItem(NOTIFICATION_CONTROLS_STORAGE_KEY);
    if (!raw) {
      if (usingDefaultStorage && safeIsUiStoreReady()) {
        const uiState = readNotificationControlsFromUiStore(now);
        if (uiState) return uiState;
      }
      return cachedSnapshot ? normalizeState(cachedSnapshot, now) : { ...DEFAULT_CONTROLS };
    }
    return normalizeState(JSON.parse(raw), now);
  } catch {
    return { ...DEFAULT_CONTROLS };
  }
}

export function writeNotificationControls(
  next: NotificationControlsState,
  storage?: Pick<Storage, "setItem">,
  now = Date.now(),
): NotificationControlsState {
  const usingDefaultStorage = storage === undefined;
  const effectiveStorage = usingDefaultStorage ? safeStorage() : storage;
  const normalized = normalizeState(next, now);
  cachedSnapshot = normalized;
  try {
    effectiveStorage?.setItem(NOTIFICATION_CONTROLS_STORAGE_KEY, JSON.stringify(normalized));
  } catch {
    // Ignore quota/sandbox failures; in-memory snapshot still stays consistent.
  }
  if (usingDefaultStorage) {
    bindUiStoreSync();
    syncNotificationControlsToUiStore(normalized);
  }
  notifyListeners();
  return normalized;
}

function currentSnapshot(): NotificationControlsState {
  bindUiStoreSync();
  syncWithUiStoreIfNeeded();
  if (!cachedSnapshot) {
    cachedSnapshot = readNotificationControls();
  }
  return cachedSnapshot;
}

export function subscribeNotificationControls(listener: () => void): () => void {
  bindStorageSync();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function setNotificationDndPreset(
  preset: NotificationDndPreset,
  now = Date.now(),
): NotificationControlsState {
  const current = readNotificationControls(now);
  const dndUntil = computeDndExpiry(preset, now);
  return writeNotificationControls(
    {
      ...current,
      dndUntil,
      dndPreset: preset,
    },
    undefined,
    now,
  );
}

export function clearNotificationDnd(now = Date.now()): NotificationControlsState {
  const current = readNotificationControls(now);
  return writeNotificationControls(
    {
      ...current,
      dndUntil: null,
      dndPreset: null,
    },
    undefined,
    now,
  );
}

export function setNotificationPrivacyMode(
  enabled: boolean,
  now = Date.now(),
): NotificationControlsState {
  const current = readNotificationControls(now);
  return writeNotificationControls(
    {
      ...current,
      privacyMode: enabled === true,
    },
    undefined,
    now,
  );
}

/** True when temporary DND is currently active at `now`. */
export function isNotificationDndActive(now = Date.now()): boolean {
  const state = readNotificationControls(now);
  return state.dndUntil !== null && state.dndUntil > now;
}

/** Remaining DND duration in milliseconds (0 when inactive or expired). */
export function getNotificationDndRemainingMs(now = Date.now()): number {
  const state = readNotificationControls(now);
  if (state.dndUntil === null) return 0;
  return Math.max(0, state.dndUntil - now);
}

/** Human-readable Chinese countdown copy for DND badges in drawer & settings. */
export function formatDndRemaining(
  remainingMs: number,
  dndUntil?: number | null,
  now = Date.now(),
): string {
  if (remainingMs <= 0) return "";
  const totalMinutes = Math.max(1, Math.ceil(remainingMs / 60_000));
  if (totalMinutes < 60) {
    return `免打扰中 · 剩余 ${totalMinutes} 分钟`;
  }
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours >= 6 && dndUntil) {
    const target = new Date(dndUntil);
    const ref = new Date(now);
    const isSameDay =
      target.getFullYear() === ref.getFullYear() &&
      target.getMonth() === ref.getMonth() &&
      target.getDate() === ref.getDate();
    const hh = String(target.getHours()).padStart(2, "0");
    const mm = String(target.getMinutes()).padStart(2, "0");
    return `免打扰中 · 至${isSameDay ? "今天" : "明天"} ${hh}:${mm}`;
  }
  return minutes > 0
    ? `免打扰中 · 剩余 ${hours} 小时 ${minutes} 分钟`
    : `免打扰中 · 剩余 ${hours} 小时`;
}

/** True when screen-share / presentation privacy redaction mode is enabled. */
export function isNotificationPrivacyMode(): boolean {
  return readNotificationControls().privacyMode;
}

/**
 * Redacts notification title and body when screen-share privacy mode is active
 * so neither OS notifications, banners, nor the drawer leak conversation details.
 */
export function redactNotificationCopy(
  input: { kind: NotificationCopyKind; title: string; body: string },
  privacyMode: boolean = isNotificationPrivacyMode(),
): RedactedNotificationCopy {
  if (!privacyMode) {
    return { title: input.title, body: input.body, redacted: false };
  }
  if (ACTION_REDACT_KINDS.has(input.kind)) {
    return {
      title: "有待处理操作",
      body: "已开启投屏脱敏，点击查看具体内容",
      redacted: true,
    };
  }
  if (input.kind === "error") {
    return {
      title: "收到一条状态提醒",
      body: "已开启投屏脱敏，点击查看详情",
      redacted: true,
    };
  }
  return {
    title: "收到一条新消息",
    body: "已开启投屏脱敏，内容已隐藏",
    redacted: true,
  };
}

/** Reactive hook with automatic 15s countdown tick while DND is active. */
export function useNotificationControls() {
  const state = useSyncExternalStore(
    subscribeNotificationControls,
    currentSnapshot,
    () => DEFAULT_CONTROLS,
  );
  const [now, setNow] = useState(() => Date.now());

  const activeUntil = state.dndUntil !== null && state.dndUntil > now ? state.dndUntil : null;

  useEffect(() => {
    if (state.dndUntil === null) return;
    const currentNow = Date.now();
    setNow(currentNow);
    if (state.dndUntil <= currentNow) {
      clearNotificationDnd(currentNow);
      return;
    }
    const timer = window.setInterval(() => {
      const tick = Date.now();
      setNow(tick);
      if (state.dndUntil !== null && state.dndUntil <= tick) {
        clearNotificationDnd(tick);
      }
    }, 15_000);
    return () => window.clearInterval(timer);
  }, [state.dndUntil]);

  const dndRemainingMs = activeUntil !== null ? Math.max(0, activeUntil - now) : 0;
  const dndActive = dndRemainingMs > 0;

  return {
    ...state,
    dndUntil: activeUntil,
    dndActive,
    dndRemainingMs,
    dndCountdownLabel: dndActive ? formatDndRemaining(dndRemainingMs, activeUntil, now) : "",
    setDndPreset: (preset: NotificationDndPreset) => {
      const nextNow = Date.now();
      setNow(nextNow);
      return setNotificationDndPreset(preset, nextNow);
    },
    clearDnd: () => {
      const nextNow = Date.now();
      setNow(nextNow);
      return clearNotificationDnd(nextNow);
    },
    setPrivacyMode: setNotificationPrivacyMode,
  };
}

/** Flush cached snapshot (used when entering/exiting Demo Mode or resetting in tests). */
export function resetNotificationControlsCache(): void {
  cachedSnapshot = null;
  lastSyncedUiGen = -1;
}

export function __resetNotificationControlsForTests(): void {
  resetNotificationControlsCache();
}

bindUiStoreSync();
if (safeIsUiStoreReady()) {
  syncWithUiStoreIfNeeded();
}
