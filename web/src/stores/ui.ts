import { atom } from "jotai";
import { sessionStorageKey } from "@/lib/connection-scope";
import type { ComposerSubmitShortcut } from "@/lib/composer-submit-shortcut";
import * as uiStore from "@/lib/ui-store";
import { readUiValue, removeUiValue, subscribeUiKey, subscribeUiStore, writeUiValue } from "@/lib/ui-store";
import { setTelemetryEnabledPreference } from "@/lib/telemetry";
import { DISCRETE_WHEEL_SMOOTH_KEY } from "@/lib/discrete-wheel-smoother";
import { themeAtom } from "@hermes/shared-ui";
import { blobAvatarImageUrl, blobBackground, blobIdOf } from "@/lib/bots/blob-avatars";
import { normalizeCronSeen, type CronSeenMap } from "@/lib/cron-results";
import { getWebappActiveProfile, isGatewayWebappSurface } from "@/lib/webapp-auth";

function persistedUiBaseAtom<T>(read: () => T, key?: string) {
  const baseAtom = atom<T>(read());
  baseAtom.onMount = (setValue) => {
    const syncFromUiStore = () => setValue(read());
    syncFromUiStore();
    return key ? subscribeUiKey(key, syncFromUiStore) : subscribeUiStore(syncFromUiStore);
  };
  return baseAtom;
}

const ACTIVE_SESSION_ID_KEY = "hermes.active-session-id";

const activeSessionIdBaseAtom = persistedUiBaseAtom<string | null>(
  () => readUiValue<string | null>(sessionStorageKey(ACTIVE_SESSION_ID_KEY), null),
);

/**
 * Tracks the currently-active session ID across the UI (sidebar highlight,
 * detail route target, gateway resume). Persisted to the UI store so it
 * survives page refresh (F5) on non-detail routes (e.g., the Panel page).
 *
 * On detail routes the URL (`/tasks/:taskId`) provides recovery, but the
 * atom is the single source of truth at runtime — sidebar/history/panel
 * clicks update it synchronously before navigating (see issue #53).
 *
 * Setting to `null` short-circuits the persisted key (via removeUiValue)
 * so a stale session ID doesn't linger after the user has explicitly
 * cleared their active context.
 */
export const activeSessionIdAtom = atom(
  (get) => get(activeSessionIdBaseAtom),
  (_get, set, next: string | null) => {
    set(activeSessionIdBaseAtom, next);
    if (next) {
      writeUiValue(sessionStorageKey(ACTIVE_SESSION_ID_KEY), next);
    } else {
      removeUiValue(sessionStorageKey(ACTIVE_SESSION_ID_KEY));
    }
  },
);

// Maps a pre-compression persistent session id to the live continuation "tip"
// that the backend redirected a `session.resume` to. The detail route watches
// this so the URL/active id follows the backend's new tip after compression
// instead of stranding the user on a session whose messages have moved — the
// "conversation vanished + #2/#3 duplicate" symptom (issue #305). Populated by
// resumeSession via recordTipRedirect; consumed by the detail route effect.
export const sessionTipRedirectAtom = atom<Record<string, string>>({});

const SIDEBAR_SEARCH_KEY = "hermes.sidebar-search";

function readSidebarSearch(): string {
  if (typeof sessionStorage === "undefined") return "";
  try {
    return sessionStorage.getItem(SIDEBAR_SEARCH_KEY) ?? "";
  } catch {
    return "";
  }
}

function writeSidebarSearch(value: string): void {
  if (typeof sessionStorage === "undefined") return;
  try {
    if (value) {
      sessionStorage.setItem(SIDEBAR_SEARCH_KEY, value);
    } else {
      sessionStorage.removeItem(SIDEBAR_SEARCH_KEY);
    }
  } catch {}
}

const sidebarSearchBaseAtom = atom<string>(readSidebarSearch());

export const sidebarSearchAtom = atom(
  (get) => get(sidebarSearchBaseAtom),
  (_get, set, next: string) => {
    set(sidebarSearchBaseAtom, next);
    writeSidebarSearch(next);
  },
);
export const commandPaletteOpenAtom = atom(false);

const APP_SIDEBAR_VISIBLE_KEY = "hermes.app-sidebar-visible";
const appSidebarVisibleBaseAtom = persistedUiBaseAtom<boolean>(
  () => readUiValue<unknown>(APP_SIDEBAR_VISIBLE_KEY, true) !== false,
  APP_SIDEBAR_VISIBLE_KEY,
);
export const appSidebarVisibleAtom = atom(
  (get) => get(appSidebarVisibleBaseAtom),
  (_get, set, next: boolean) => {
    const visible = next === true;
    if (writeUiValue(APP_SIDEBAR_VISIBLE_KEY, visible) === false) return;
    set(appSidebarVisibleBaseAtom, visible);
  },
);

export const CONVERSATION_WIDTH_OPTIONS = [
  // 档位整体上调一档（用户反馈原「小/中」过窄）：大 = 960 + 头像列
  // 46px（36px 头像 + 10px gap），正文有效宽度与原「大」一致。
  { value: "small", label: "小", title: "小宽度", maxWidth: "780px" },
  { value: "medium", label: "中", title: "中等宽度", maxWidth: "960px" },
  { value: "large", label: "大", title: "大宽度", maxWidth: "1008px" },
  { value: "full", label: "满", title: "铺满宽度", maxWidth: "100%" },
] as const;

export type ConversationWidthMode = typeof CONVERSATION_WIDTH_OPTIONS[number]["value"];

export const CONVERSATION_FONT_SIZE_OPTIONS = [
  { value: "small", label: "小", title: "小字号", fontSize: "13px", lineHeight: "1.72" },
  { value: "standard", label: "标准", title: "标准字号", fontSize: "14px", lineHeight: "1.78" },
  { value: "large", label: "大", title: "大字号", fontSize: "15.5px", lineHeight: "1.82" },
] as const;

export type ConversationFontSizeMode = typeof CONVERSATION_FONT_SIZE_OPTIONS[number]["value"];

export const BLOB_MOTION_MODE_OPTIONS = [
  { value: "restrained", label: "克制推荐" },
  { value: "lively", label: "活泼" },
  { value: "off", label: "关闭动效" },
] as const;

export type BlobMotionMode = typeof BLOB_MOTION_MODE_OPTIONS[number]["value"];
export const BLOB_MOTION_MODE_KEY = "hermes.blob-motion-mode";
const DEFAULT_BLOB_MOTION_MODE: BlobMotionMode = "restrained";
const BLOB_MOTION_MODE_VALUES = BLOB_MOTION_MODE_OPTIONS.map((option) => option.value);

export function normalizeBlobMotionMode(value: unknown): BlobMotionMode {
  return BLOB_MOTION_MODE_VALUES.includes(value as BlobMotionMode)
    ? (value as BlobMotionMode)
    : DEFAULT_BLOB_MOTION_MODE;
}

export function applyBlobMotionMode(mode: BlobMotionMode): void {
  if (typeof document !== "undefined") {
    document.documentElement.dataset.blobMotion = normalizeBlobMotionMode(mode);
  }
}

export interface ClassicModePrefs {
  /** Esc stops active generation (never when search box is open, text is selected, or IME is composing). */
  escStopsGeneration: boolean;
  /** Always display a dedicated stop button while the agent is running. */
  alwaysShowStopButton: boolean;
  /** Keep multiline composer height when blurred while empty. */
  keepMultilineOnBlur: boolean;
  /** Disable message entrance motion for immediate snappy rendering. */
  disableMessageMotion: boolean;
  /** Clicking a model in the picker applies immediately without extra confirmation steps. */
  instantModelPicker: boolean;
}

export const CLASSIC_MODE_KEY = "hermes.classic-mode";

export const CLASSIC_MODE_KEYS = [
  "escStopsGeneration",
  "alwaysShowStopButton",
  "keepMultilineOnBlur",
  "disableMessageMotion",
  "instantModelPicker",
] as const;

export type ClassicModeFlagKey = (typeof CLASSIC_MODE_KEYS)[number];

export const DEFAULT_CLASSIC_MODE: ClassicModePrefs = {
  escStopsGeneration: false,
  alwaysShowStopButton: false,
  keepMultilineOnBlur: false,
  disableMessageMotion: false,
  instantModelPicker: false,
};

export function normalizeClassicMode(value: unknown): ClassicModePrefs {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { ...DEFAULT_CLASSIC_MODE };
  }
  const raw = value as Record<string, unknown>;
  return {
    escStopsGeneration: raw.escStopsGeneration === true,
    alwaysShowStopButton: raw.alwaysShowStopButton === true,
    keepMultilineOnBlur: raw.keepMultilineOnBlur === true,
    disableMessageMotion: raw.disableMessageMotion === true,
    instantModelPicker: raw.instantModelPicker === true,
  };
}

export function applyClassicModeToDOM(prefs: ClassicModePrefs): void {
  if (typeof document === "undefined") return;
  if (prefs.disableMessageMotion) {
    document.documentElement.setAttribute("data-classic-no-motion", "true");
  } else {
    document.documentElement.removeAttribute("data-classic-no-motion");
  }
}

export function classicModeEnabledCount(prefs: ClassicModePrefs): number {
  let count = 0;
  for (const key of CLASSIC_MODE_KEYS) {
    if (prefs[key]) count += 1;
  }
  return count;
}

export function isClassicModeAllOn(prefs: ClassicModePrefs): boolean {
  return classicModeEnabledCount(prefs) === CLASSIC_MODE_KEYS.length;
}

export const DEFAULT_ASSISTANT_DISPLAY_NAME = "Hermes";
export const ASSISTANT_DISPLAY_NAME_KEY = "hermes.assistant-display-name";
export const ASSISTANT_AVATAR_KEY = "hermes.assistant-avatar-data-url";
const MAX_ASSISTANT_DISPLAY_NAME_LENGTH = 40;

const DEFAULT_CONVERSATION_WIDTH_MODE: ConversationWidthMode = "large";
const CONVERSATION_WIDTH_KEY = "hermes.conversation-width";
const CONVERSATION_WIDTH_VALUES = CONVERSATION_WIDTH_OPTIONS.map((option) => option.value);
const DEFAULT_CONVERSATION_FONT_SIZE_MODE: ConversationFontSizeMode = "standard";
const CONVERSATION_FONT_SIZE_KEY = "hermes.conversation-font-size";
const CONVERSATION_FONT_SIZE_VALUES = CONVERSATION_FONT_SIZE_OPTIONS.map((option) => option.value);

export function normalizeConversationWidthMode(value: unknown): ConversationWidthMode {
  return CONVERSATION_WIDTH_VALUES.includes(value as ConversationWidthMode)
    ? (value as ConversationWidthMode)
    : DEFAULT_CONVERSATION_WIDTH_MODE;
}

export function conversationWidthMaxWidth(mode: ConversationWidthMode): string {
  return CONVERSATION_WIDTH_OPTIONS.find((option) => option.value === mode)?.maxWidth ?? "780px";
}

export function normalizeConversationFontSizeMode(value: unknown): ConversationFontSizeMode {
  return CONVERSATION_FONT_SIZE_VALUES.includes(value as ConversationFontSizeMode)
    ? (value as ConversationFontSizeMode)
    : DEFAULT_CONVERSATION_FONT_SIZE_MODE;
}

export function conversationFontSizeVars(mode: ConversationFontSizeMode): { fontSize: string; lineHeight: string } {
  const option = CONVERSATION_FONT_SIZE_OPTIONS.find((item) => item.value === mode)
    ?? CONVERSATION_FONT_SIZE_OPTIONS[1];
  return { fontSize: option.fontSize, lineHeight: option.lineHeight };
}

export function normalizeAssistantDisplayName(value: unknown): string {
  const trimmed = typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
  if (!trimmed) return DEFAULT_ASSISTANT_DISPLAY_NAME;
  return Array.from(trimmed).slice(0, MAX_ASSISTANT_DISPLAY_NAME_LENGTH).join("");
}

const SAFE_RASTER_IMAGE_DATA_URL_RE =
  /^data:image\/(?:png|jpe?g|gif|webp|avif);base64,[A-Za-z0-9+/=\s]+$/i;
const ASCII_CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/;

/**
 * Validate an inline raster image Data URL (PNG/JPEG/GIF/WebP/AVIF base64 only).
 * Rejects control characters, SVG (`svg+xml`), and arbitrary URL/script schemes.
 */
export function normalizeRasterImageDataUrl(value: unknown): string {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text || ASCII_CONTROL_CHARS_RE.test(text)) return "";
  return SAFE_RASTER_IMAGE_DATA_URL_RE.test(text) ? text : "";
}

export function normalizeAssistantAvatarDataUrl(value: unknown): string {
  return normalizeRasterImageDataUrl(value);
}

const conversationWidthModeBaseAtom = persistedUiBaseAtom<ConversationWidthMode>(
  () => normalizeConversationWidthMode(readUiValue(CONVERSATION_WIDTH_KEY, DEFAULT_CONVERSATION_WIDTH_MODE)),
  CONVERSATION_WIDTH_KEY,
);
export const conversationWidthModeAtom = atom(
  (get) => get(conversationWidthModeBaseAtom),
  (_get, set, next: ConversationWidthMode) => {
    const value = normalizeConversationWidthMode(next);
    if (writeUiValue(CONVERSATION_WIDTH_KEY, value) === false) return;
    set(conversationWidthModeBaseAtom, value);
  },
);

const conversationFontSizeBaseAtom = persistedUiBaseAtom<ConversationFontSizeMode>(
  () => normalizeConversationFontSizeMode(readUiValue(CONVERSATION_FONT_SIZE_KEY, DEFAULT_CONVERSATION_FONT_SIZE_MODE)),
  CONVERSATION_FONT_SIZE_KEY,
);
export const conversationFontSizeAtom = atom(
  (get) => get(conversationFontSizeBaseAtom),
  (_get, set, next: ConversationFontSizeMode) => {
    const value = normalizeConversationFontSizeMode(next);
    if (writeUiValue(CONVERSATION_FONT_SIZE_KEY, value) === false) return;
    set(conversationFontSizeBaseAtom, value);
  },
);

const blobMotionModeBaseAtom = persistedUiBaseAtom<BlobMotionMode>(
  () => normalizeBlobMotionMode(readUiValue(BLOB_MOTION_MODE_KEY, DEFAULT_BLOB_MOTION_MODE)),
  BLOB_MOTION_MODE_KEY,
);
export const blobMotionModeAtom = atom(
  (get) => get(blobMotionModeBaseAtom),
  (_get, set, next: BlobMotionMode) => {
    const value = normalizeBlobMotionMode(next);
    if (writeUiValue(BLOB_MOTION_MODE_KEY, value) === false) return;
    set(blobMotionModeBaseAtom, value);
    applyBlobMotionMode(value);
  },
);

const classicModeBaseAtom = atom<ClassicModePrefs>(
  normalizeClassicMode(readUiValue(CLASSIC_MODE_KEY, DEFAULT_CLASSIC_MODE)),
);
classicModeBaseAtom.onMount = (setValue) => {
  const syncFromUiStore = () => {
    const next = normalizeClassicMode(readUiValue(CLASSIC_MODE_KEY, DEFAULT_CLASSIC_MODE));
    setValue(next);
    applyClassicModeToDOM(next);
  };
  syncFromUiStore();
  return subscribeUiKey(CLASSIC_MODE_KEY, syncFromUiStore);
};

export const classicModeAtom = atom(
  (get) => get(classicModeBaseAtom),
  (get, set, next: Partial<ClassicModePrefs> | ((prev: ClassicModePrefs) => ClassicModePrefs)) => {
    const prev = get(classicModeBaseAtom);
    const merged = typeof next === "function" ? next(prev) : { ...prev, ...next };
    const value = normalizeClassicMode(merged);
    if (writeUiValue(CLASSIC_MODE_KEY, value) === false) return;
    set(classicModeBaseAtom, value);
    applyClassicModeToDOM(value);
  },
);

function syncClassicModeDomFromUiStore(): void {
  applyClassicModeToDOM(normalizeClassicMode(readUiValue(CLASSIC_MODE_KEY, DEFAULT_CLASSIC_MODE)));
}

// Keep root `data-classic-no-motion` synchronized across profile switches and store reloads
// even when the Settings page has never been mounted (P0-3).
subscribeUiKey(CLASSIC_MODE_KEY, syncClassicModeDomFromUiStore);
syncClassicModeDomFromUiStore();

// Active profile name. Persisted in the UI SQLite store so refresh keeps
// the user's choice. "default" is the upstream's reserved name for the root
// HERMES_HOME (~/.hermes), so we use it both as the literal default profile
// label and as the bootstrap value before the backend has been queried.
//
// Web 模式（v2 dev / 公网部署）下 dashboard 仍绑启动时的 HERMES_HOME，切换
// profile 只更新 sticky 默认值——生效需要用户重启 dashboard（direction A）。
// Desktop 模式 (Electron) 下主进程 own dashboard 子进程，切换走 IPC →
// stop + spawn，真正即时生效（direction B）。X-Hermes-Profile header 是给
// 未来 fork 改造支持 per-request 路由用的占位（direction C）。
function readActiveProfileValue(): string {
  if (isGatewayWebappSurface()) {
    const webappProfile = getWebappActiveProfile();
    if (webappProfile) return webappProfile;
  }
  const stored = readUiValue<string | undefined>("hermes.active-profile", undefined);
  if (typeof stored === "string" && stored.trim()) return stored;
  if (typeof window !== "undefined") {
    const runtimeProfile = window.__HERMES_RUNTIME__?.currentProfile?.trim();
    if (runtimeProfile) return runtimeProfile;
  }
  return "default";
}

const activeProfileBaseAtom = persistedUiBaseAtom<string>(
  readActiveProfileValue,
  "hermes.active-profile",
);
export const activeProfileAtom = atom(
  (get) => get(activeProfileBaseAtom),
  (_get, set, next: string) => {
    if (writeUiValue("hermes.active-profile", next) === false) return;
    set(activeProfileBaseAtom, next);
  },
);

// 「管理范围」：UI 当前正在查看/编辑*哪个*档案的 settings（如技能），不切换、不重启
// 运行中的 dashboard——区别于上面会重启 dashboard 的「活跃档案」。会话级、不持久化
// （默认 null = 跟随活跃档案），由 /skills?profile= 深链或档案页「管理技能」动作设置，
// 切换活跃档案时清空。对齐官方 dashboard 的 management-profile scope。
export const managementProfileAtom = atom<string | null>(null);

const assistantDisplayNameBaseAtom = persistedUiBaseAtom<string>(
  () => normalizeAssistantDisplayName(readUiValue(ASSISTANT_DISPLAY_NAME_KEY, DEFAULT_ASSISTANT_DISPLAY_NAME)),
  ASSISTANT_DISPLAY_NAME_KEY,
);
export const assistantDisplayNameAtom = atom(
  (get) => get(assistantDisplayNameBaseAtom),
  (_get, set, next: string) => {
    const value = normalizeAssistantDisplayName(next);
    const persisted = value === DEFAULT_ASSISTANT_DISPLAY_NAME ? "" : value;
    if (writeUiValue(ASSISTANT_DISPLAY_NAME_KEY, persisted) === false) return;
    set(assistantDisplayNameBaseAtom, value);
  },
);

const assistantAvatarDataUrlBaseAtom = persistedUiBaseAtom<string>(
  () => normalizeAssistantAvatarDataUrl(readUiValue(ASSISTANT_AVATAR_KEY, "")),
  ASSISTANT_AVATAR_KEY,
);
export const assistantAvatarDataUrlAtom = atom(
  (get) => get(assistantAvatarDataUrlBaseAtom),
  (_get, set, next: string) => {
    const value = normalizeAssistantAvatarDataUrl(next);
    if (writeUiValue(ASSISTANT_AVATAR_KEY, value) === false) return;
    set(assistantAvatarDataUrlBaseAtom, value);
  },
);

/** 主档案未自定义头像时使用的内置小团子 ID（与智能体/群聊里的 default 档案一致）。 */
export const DEFAULT_ASSISTANT_BLOB_ID = blobIdOf("default");

/** 展示用头像：用户未自定义（存储为空）时回退到与 default 档案一致的内置小团子头像。
 *  订阅 themeAtom 使深浅主题切换时方框底色同步更新。
 *  设置页请继续用 assistantAvatarDataUrlAtom（空=未设置 的原语义）。 */
export const assistantAvatarEffectiveAtom = atom((get) => {
  const custom = get(assistantAvatarDataUrlBaseAtom);
  if (custom) return custom;
  const { theme } = get(themeAtom);
  return blobAvatarImageUrl(DEFAULT_ASSISTANT_BLOB_ID, blobBackground(theme));
});

const showReasoningBaseAtom = persistedUiBaseAtom<boolean>(
  () => readUiValue("hermes.show-reasoning", false),
  "hermes.show-reasoning",
);
export const showReasoningAtom = atom(
  (get) => get(showReasoningBaseAtom),
  (_get, set, next: boolean) => {
    if (writeUiValue("hermes.show-reasoning", next) === false) return;
    set(showReasoningBaseAtom, next);
  },
);

const discreteWheelSmoothBaseAtom = persistedUiBaseAtom<boolean>(
  () => readUiValue<unknown>(DISCRETE_WHEEL_SMOOTH_KEY, true) !== false,
  DISCRETE_WHEEL_SMOOTH_KEY,
);
export const discreteWheelSmoothAtom = atom(
  (get) => get(discreteWheelSmoothBaseAtom),
  (_get, set, next: boolean) => {
    const enabled = next === true;
    if (writeUiValue(DISCRETE_WHEEL_SMOOTH_KEY, enabled) === false) return;
    set(discreteWheelSmoothBaseAtom, enabled);
  },
);

// 使用统计开关（跨档案全局持久化，读盘失败时 fail-closed 为 false）。
// key 与 lib/telemetry.ts 的 TELEMETRY_ENABLED_KEY 一致；模块顶层不直接调用
// lib/telemetry.ts，避免与 transport.ts 形成循环依赖。
const TELEMETRY_ENABLED_UI_KEY = "hermes.telemetry-enabled";

function isUiStoreAvailable(): boolean {
  return Object.prototype.hasOwnProperty.call(uiStore, "isUiStoreReady")
    ? uiStore.isUiStoreReady()
    : true;
}

function readTelemetryEnabledFromStore(): boolean {
  const explicit = readUiValue<unknown>(TELEMETRY_ENABLED_UI_KEY, undefined);
  if (typeof explicit === "boolean") return explicit;
  if (!isUiStoreAvailable()) return false;
  return explicit !== false;
}

const telemetryEnabledBaseAtom = persistedUiBaseAtom<boolean>(
  readTelemetryEnabledFromStore,
  TELEMETRY_ENABLED_UI_KEY,
);
export const telemetryEnabledAtom = atom(
  (get) => get(telemetryEnabledBaseAtom),
  (_get, set, next: boolean) => {
    const enabled = next === true;
    setTelemetryEnabledPreference(enabled);
    set(telemetryEnabledBaseAtom, enabled);
  },
);

const COMPOSER_SUBMIT_SHORTCUT_KEY = "hermes.composer-submit-shortcut";

function normalizeComposerSubmitShortcut(value: unknown): ComposerSubmitShortcut {
  return value === "ctrl-enter" ? "ctrl-enter" : "enter";
}

const composerSubmitShortcutBaseAtom = persistedUiBaseAtom<ComposerSubmitShortcut>(
  () => normalizeComposerSubmitShortcut(readUiValue(COMPOSER_SUBMIT_SHORTCUT_KEY, "enter")),
  COMPOSER_SUBMIT_SHORTCUT_KEY,
);
export const composerSubmitShortcutAtom = atom(
  (get) => get(composerSubmitShortcutBaseAtom),
  (_get, set, next: ComposerSubmitShortcut) => {
    const value = normalizeComposerSubmitShortcut(next);
    if (writeUiValue(COMPOSER_SUBMIT_SHORTCUT_KEY, value) === false) return;
    set(composerSubmitShortcutBaseAtom, value);
  },
);

// 桌面通知设置（issue #194）。触发链路（stores/chat.ts → lib/notifications.ts）
// 不在 React 上下文里，直接通过 readNotificationSettings() 同步读 kv 缓存；
// atoms 写入时 writeUiValue 同步写穿同一缓存，两边天然一致。
const NOTIFY_SYSTEM_KEY = "hermes.notify-system";
const NOTIFY_SOUND_KEY = "hermes.notify-sound";
const NOTIFY_ON_COMPLETE_KEY = "hermes.notify-on-complete";
const NOTIFY_ON_APPROVAL_KEY = "hermes.notify-on-approval";
const NOTIFY_ON_CRON_KEY = "hermes.notify-on-cron";
const NOTIFY_ONLY_BACKGROUND_KEY = "hermes.notify-only-background";

function readNotifyFlag(key: string): boolean {
  return readUiValue<unknown>(key, true) !== false;
}

function makeNotifyFlagAtom(key: string) {
  const baseAtom = persistedUiBaseAtom<boolean>(() => readNotifyFlag(key), key);
  return atom(
    (get) => get(baseAtom),
    (_get, set, next: boolean) => {
      if (writeUiValue(key, next === true) === false) return;
      set(baseAtom, next === true);
    },
  );
}

export const notifySystemAtom = makeNotifyFlagAtom(NOTIFY_SYSTEM_KEY);
export const notifySoundAtom = makeNotifyFlagAtom(NOTIFY_SOUND_KEY);
export const notifyOnCompleteAtom = makeNotifyFlagAtom(NOTIFY_ON_COMPLETE_KEY);
export const notifyOnApprovalAtom = makeNotifyFlagAtom(NOTIFY_ON_APPROVAL_KEY);
export const notifyOnCronAtom = makeNotifyFlagAtom(NOTIFY_ON_CRON_KEY);
export const notifyOnlyBackgroundAtom = makeNotifyFlagAtom(NOTIFY_ONLY_BACKGROUND_KEY);

// 每个定时任务看到哪一次运行了（lib/cron-results.ts）。null = 还没有记录过。
// 任务列表是所有档案的，而 UI 数据库每个档案一份，所以存在 localStorage，切档案也算数。
const CRON_SEEN_KEY = "hermes:cron-results-seen";
function readCronSeen(): CronSeenMap | null {
  try {
    return normalizeCronSeen(JSON.parse(localStorage.getItem(CRON_SEEN_KEY) ?? "null"));
  } catch {
    return null;
  }
}
const cronSeenBaseAtom = atom<CronSeenMap | null>(readCronSeen());
export const cronSeenAtom = atom(
  (get) => get(cronSeenBaseAtom),
  (_get, set, next: CronSeenMap) => {
    set(cronSeenBaseAtom, next);
    try {
      localStorage.setItem(CRON_SEEN_KEY, JSON.stringify(next));
    } catch {
      // 存不下时只在这次运行里有效。
    }
  },
);

export interface NotificationSettings {
  system: boolean;
  sound: boolean;
  onComplete: boolean;
  onApproval: boolean;
  onCron: boolean;
  onlyBackground: boolean;
}

/**
 * Re-read all persisted atoms from the UI store's current kvCache.
 *
 * Call this AFTER `initUiStore()` completes to ensure atoms reflect
 * persisted values even if they were created at module-import time
 * before the UI store was initialized (the F5 refresh race).
 *
 * For writable atoms created via `makeNotifyFlagAtom` (whose private
 * base atoms are not accessible), we call `store.set()` on the exported
 * atom — the write handler is idempotent for values already in kvCache.
 *
 * This function is safe to call multiple times; it only updates atoms
 * whose current value differs from the persisted value.
 */
export function hydratePersistedUiAtoms(store: ReturnType<typeof import("jotai/vanilla")["createStore"]>): void {
  type JotaiStore = typeof store;

  // 1. Conversation width
  const width = readUiValue(CONVERSATION_WIDTH_KEY, undefined);
  if (width !== undefined) {
    const normalized = normalizeConversationWidthMode(width);
    if (store.get(conversationWidthModeBaseAtom) !== normalized) {
      store.set(conversationWidthModeBaseAtom as any, normalized);
    }
  }

  // 2. Conversation font size
  const fontSize = readUiValue(CONVERSATION_FONT_SIZE_KEY, undefined);
  if (fontSize !== undefined) {
    const normalized = normalizeConversationFontSizeMode(fontSize);
    if (store.get(conversationFontSizeBaseAtom) !== normalized) {
      store.set(conversationFontSizeBaseAtom as any, normalized);
    }
  }

  // 2b. Living blob avatar motion mode
  const blobMotion = readUiValue(BLOB_MOTION_MODE_KEY, undefined);
  if (blobMotion !== undefined) {
    const normalized = normalizeBlobMotionMode(blobMotion);
    if (store.get(blobMotionModeBaseAtom) !== normalized) {
      store.set(blobMotionModeBaseAtom as any, normalized);
    }
    applyBlobMotionMode(normalized);
  } else {
    applyBlobMotionMode(store.get(blobMotionModeBaseAtom));
  }

  // 2c. Classic interaction mode flags + root data-classic-no-motion sync
  const classicRaw = readUiValue(CLASSIC_MODE_KEY, undefined);
  const classicNormalized =
    classicRaw !== undefined
      ? normalizeClassicMode(classicRaw)
      : store.get(classicModeBaseAtom);
  store.set(classicModeBaseAtom as any, classicNormalized);
  applyClassicModeToDOM(classicNormalized);

  // 3. Active profile (use readActiveProfileValue so normalized authoritative owner wins, R6 P0-1)
  const profile = readActiveProfileValue();
  if (store.get(activeProfileBaseAtom) !== profile) {
    store.set(activeProfileBaseAtom as any, profile);
  }

  // 4. Assistant display name
  const displayName = readUiValue<string | undefined>(ASSISTANT_DISPLAY_NAME_KEY, undefined);
  if (displayName !== undefined) {
    const normalized = normalizeAssistantDisplayName(displayName);
    if (store.get(assistantDisplayNameBaseAtom) !== normalized) {
      store.set(assistantDisplayNameBaseAtom as any, normalized);
    }
  }

  // 5. Assistant avatar
  const avatar = readUiValue<string | undefined>(ASSISTANT_AVATAR_KEY, undefined);
  if (avatar !== undefined) {
    const normalized = normalizeAssistantAvatarDataUrl(avatar);
    if (store.get(assistantAvatarDataUrlBaseAtom) !== normalized) {
      store.set(assistantAvatarDataUrlBaseAtom as any, normalized);
    }
  }

  // 6. Show reasoning
  const showReasoning = readUiValue<unknown>("hermes.show-reasoning", undefined);
  if (showReasoning !== undefined) {
    const enabled = showReasoning === true;
    if (store.get(showReasoningBaseAtom) !== enabled) {
      store.set(showReasoningBaseAtom as any, enabled);
    }
  }

  // 6b. macOS discrete wheel smooth scrolling
  const discreteWheelSmooth = readUiValue<unknown>(DISCRETE_WHEEL_SMOOTH_KEY, undefined);
  if (discreteWheelSmooth !== undefined) {
    const enabled = discreteWheelSmooth !== false;
    if (store.get(discreteWheelSmoothBaseAtom) !== enabled) {
      store.set(discreteWheelSmoothBaseAtom as any, enabled);
    }
  }

  // 7. Telemetry enabled (always stay aligned with fail-closed ui-store state)
  const telemetryEnabled = readTelemetryEnabledFromStore();
  if (store.get(telemetryEnabledBaseAtom) !== telemetryEnabled) {
    store.set(telemetryEnabledBaseAtom as any, telemetryEnabled);
  }

  // 9. Composer submit shortcut
  const shortcut = readUiValue<unknown>(COMPOSER_SUBMIT_SHORTCUT_KEY, undefined);
  if (shortcut !== undefined) {
    const normalized = normalizeComposerSubmitShortcut(shortcut);
    if (store.get(composerSubmitShortcutBaseAtom) !== normalized) {
      store.set(composerSubmitShortcutBaseAtom as any, normalized);
    }
  }

  // 10. Active session ID — use exported atom (write handler handles set/null)
  const activeSessionId = readUiValue<string | null>(sessionStorageKey(ACTIVE_SESSION_ID_KEY), null);
  // A target with no saved session must clear the previous target's selection.
  if (store.get(activeSessionIdAtom) !== activeSessionId) {
    store.set(activeSessionIdAtom, activeSessionId);
  }

  // 11-15. Notification flags — use exported atoms (write handler is idempotent)
  const notifyKeys: Array<{ atom: any; key: string }> = [
    { atom: notifySystemAtom, key: NOTIFY_SYSTEM_KEY },
    { atom: notifySoundAtom, key: NOTIFY_SOUND_KEY },
    { atom: notifyOnCompleteAtom, key: NOTIFY_ON_COMPLETE_KEY },
    { atom: notifyOnApprovalAtom, key: NOTIFY_ON_APPROVAL_KEY },
    { atom: notifyOnCronAtom, key: NOTIFY_ON_CRON_KEY },
    { atom: notifyOnlyBackgroundAtom, key: NOTIFY_ONLY_BACKGROUND_KEY },
  ];
  for (const { atom: notifAtom, key } of notifyKeys) {
    const stored = readUiValue<unknown>(key, undefined);
    if (stored !== undefined) {
      const enabled = stored !== false;
      if (store.get(notifAtom) !== enabled) {
        store.set(notifAtom, enabled);
      }
    }
  }
}

export function readNotificationSettings(): NotificationSettings {
  return {
    system: readNotifyFlag(NOTIFY_SYSTEM_KEY),
    sound: readNotifyFlag(NOTIFY_SOUND_KEY),
    onComplete: readNotifyFlag(NOTIFY_ON_COMPLETE_KEY),
    onApproval: readNotifyFlag(NOTIFY_ON_APPROVAL_KEY),
    onCron: readNotifyFlag(NOTIFY_ON_CRON_KEY),
    onlyBackground: readNotifyFlag(NOTIFY_ONLY_BACKGROUND_KEY),
  };
}

// Set to true while the desktop main process is restarting the dashboard
// subprocess for a profile switch. The window-level overlay in ProfileSwitcherOverlay
// reads this and blocks UI interaction until the new dashboard is ready.
// Stays false in web mode (sticky-only switch is instant).
// `title`/`body` override the default profile-switch copy so the same overlay
// can mask any dashboard restart (e.g. toggling YOLO mode), since the user-
// facing concern ("don't panic at the transient errors") is identical.
export const profileSwitchingAtom = atom<{
  active: boolean;
  targetName?: string;
  title?: string;
  body?: string;
}>({
  active: false,
});

// Set to true while the desktop main process is installing a runtime update,
// rolling back, hot-updating the dev-source backend, or running the unified
// app update (frontend + backend at one version). Like a profile switch, these
// stop + respawn the dashboard subprocess, during which every REST/WS call
// would otherwise hit a stale session token and surface a 401. The window-level
// RuntimeUpdateOverlay reads this and blocks UI interaction (and the polling
// queries behind it) until the new dashboard is ready and the token has been
// refreshed.
export type RuntimeUpdatingMode = "install" | "rollback" | "hot-update" | "app-update" | "ui-update";

export interface RuntimeUpdatingState {
  active: boolean;
  mode?: RuntimeUpdatingMode;
  /** Progress lines streamed by `app-update-progress` / `hot-update-progress`
   * events. `percent` is present for app-update (0-100), absent for hot-update. */
  progress?: Array<{ phase: string; percent?: number; message: string }>;
}

export const runtimeUpdatingAtom = atom<RuntimeUpdatingState>({
  active: false,
});
