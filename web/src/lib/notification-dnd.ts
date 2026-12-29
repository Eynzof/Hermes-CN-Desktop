// Monoid 1.13 notification controls: temporary DND timer, screen-share privacy
// redaction, and urgent dual-slot priority routing.
//
// Persisted in `localStorage` so DND and privacy mode stay consistent across
// all profiles in the same desktop window without touching `stores/ui.ts` or
// `lib/notifications.ts`.

import { useEffect, useState, useSyncExternalStore } from "react";

export const NOTIFICATION_CONTROLS_STORAGE_KEY = "hermes.notification-controls.v1";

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

export type NotificationDeliverySlot = "urgent" | "routine";

export interface NotificationControlsState {
  /** Epoch ms until temporary DND expires, or null when inactive. */
  dndUntil: number | null;
  /** Preset label selected by the user (for concise status display). */
  dndPreset: NotificationDndPreset | null;
  /** Screen-share / presentation privacy mode hiding titles & previews. */
  privacyMode: boolean;
  /** Keep urgent blockers in a dedicated slot that routine completions cannot overwrite. */
  urgentDualSlot: boolean;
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
  urgentDualSlot: true,
};

const URGENT_KINDS: ReadonlySet<NotificationCopyKind> = new Set([
  "approval",
  "clarify",
  "secret",
  "memory",
  "group",
  "remote_waiting",
  "error",
  "urgent",
]);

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

function normalizePreset(raw: unknown): NotificationDndPreset | null {
  if (raw === "30m" || raw === "1h" || raw === "until-tomorrow") return raw;
  return null;
}

function normalizeState(raw: unknown, now = Date.now()): NotificationControlsState {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ...DEFAULT_CONTROLS };
  }
  const obj = raw as Record<string, unknown>;
  const rawUntil = typeof obj.dndUntil === "number" && Number.isFinite(obj.dndUntil) ? obj.dndUntil : null;
  const activeUntil = rawUntil !== null && rawUntil > now ? rawUntil : null;
  return {
    dndUntil: activeUntil,
    dndPreset: activeUntil !== null ? normalizePreset(obj.dndPreset) : null,
    privacyMode: obj.privacyMode === true,
    urgentDualSlot: obj.urgentDualSlot !== false,
  };
}

function safeStorage(): Storage | undefined {
  try {
    return typeof globalThis !== "undefined" ? globalThis.localStorage : undefined;
  } catch {
    return undefined;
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

function bindStorageSync(): void {
  if (storageListenerBound || typeof window === "undefined") return;
  storageListenerBound = true;
  window.addEventListener("storage", (event) => {
    if (event.key !== NOTIFICATION_CONTROLS_STORAGE_KEY) return;
    cachedSnapshot = null;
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
  storage: Pick<Storage, "getItem"> | undefined = safeStorage(),
): NotificationControlsState {
  if (!storage) return { ...DEFAULT_CONTROLS };
  try {
    const raw = storage.getItem(NOTIFICATION_CONTROLS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_CONTROLS };
    return normalizeState(JSON.parse(raw), now);
  } catch {
    return { ...DEFAULT_CONTROLS };
  }
}

export function writeNotificationControls(
  next: NotificationControlsState,
  storage: Pick<Storage, "setItem"> | undefined = safeStorage(),
): NotificationControlsState {
  const normalized = normalizeState(next);
  cachedSnapshot = normalized;
  try {
    storage?.setItem(NOTIFICATION_CONTROLS_STORAGE_KEY, JSON.stringify(normalized));
  } catch {
    // Ignore quota/sandbox failures; in-memory snapshot still stays consistent.
  }
  notifyListeners();
  return normalized;
}

function currentSnapshot(): NotificationControlsState {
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
  return writeNotificationControls({
    ...current,
    dndUntil,
    dndPreset: preset,
  });
}

export function clearNotificationDnd(now = Date.now()): NotificationControlsState {
  const current = readNotificationControls(now);
  return writeNotificationControls({
    ...current,
    dndUntil: null,
    dndPreset: null,
  });
}

export function setNotificationPrivacyMode(enabled: boolean): NotificationControlsState {
  const current = readNotificationControls();
  return writeNotificationControls({
    ...current,
    privacyMode: enabled === true,
  });
}

export function setNotificationUrgentDualSlot(enabled: boolean): NotificationControlsState {
  const current = readNotificationControls();
  return writeNotificationControls({
    ...current,
    urgentDualSlot: enabled === true,
  });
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
export function formatDndRemaining(remainingMs: number, dndUntil?: number | null): string {
  if (remainingMs <= 0) return "";
  const totalMinutes = Math.max(1, Math.ceil(remainingMs / 60_000));
  if (totalMinutes < 60) {
    return `免打扰中 · 剩余 ${totalMinutes} 分钟`;
  }
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours >= 6 && dndUntil) {
    const target = new Date(dndUntil);
    const hh = String(target.getHours()).padStart(2, "0");
    const mm = String(target.getMinutes()).padStart(2, "0");
    return `免打扰中 · 至明天 ${hh}:${mm}`;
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
 * so neither toast banners nor the notification drawer leak conversation details.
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

/**
 * Dual-slot priority helper (Monoid 1.13): urgent blockers & failures route to
 * `"urgent"` so routine completion notifications never displace them.
 */
export function resolveNotificationSlot(
  kind: NotificationCopyKind,
  urgentDualSlot: boolean = readNotificationControls().urgentDualSlot,
): NotificationDeliverySlot {
  if (!urgentDualSlot) return "routine";
  return URGENT_KINDS.has(kind) ? "urgent" : "routine";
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
    dndCountdownLabel: dndActive ? formatDndRemaining(dndRemainingMs, activeUntil) : "",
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
    setUrgentDualSlot: setNotificationUrgentDualSlot,
  };
}

export function __resetNotificationControlsForTests(): void {
  cachedSnapshot = null;
}
