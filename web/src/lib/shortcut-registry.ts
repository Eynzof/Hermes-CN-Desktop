/**
 * Unified, IME-safe global keyboard shortcut registry.
 *
 * Centralizes `window` keydown listeners with:
 * - Strict CJK / IME composition safety (`isComposing`, `keyCode === 229`, `key === "Process"`)
 * - Editable-surface detection (`input`, `textarea`, `select`, `contentEditable`,
 *   CodeMirror `.cm-content`, xterm `.xterm-helper-textarea`)
 * - Deterministic priority ordering (higher priority runs first; once a handler
 *   consumes an event by returning `true` or calling `event.preventDefault()`,
 *   lower-priority handlers in the same phase do not collide with it).
 * - Optional declarative metadata (`label`, `group`, `keys: { mac, other }`) so
 *   tooltips (`getShortcutHint`) and the `⌘/` cheatsheet (`getRegisteredShortcuts`)
 *   stay single-source and automatically in sync.
 */

export type ShortcutGroup = "navigation" | "chat" | "panels";

export interface ShortcutKeyCombo {
  /** Keycap label shown on macOS (e.g. "⌘\\", "⌥↑", "⌘["). */
  mac: string;
  /** Keycap label shown on Windows / Linux (e.g. "Ctrl+\\", "Alt+↑", "Alt+←"). */
  other: string;
}

export interface ShortcutMetadata {
  /** Human-readable label displayed in the shortcut cheatsheet. */
  label?: string;
  /** Logical section in the shortcut cheatsheet. */
  group?: ShortcutGroup;
  /** Platform-specific keycap labels. */
  keys?: ShortcutKeyCombo;
  /** Optional supplementary description. */
  description?: string;
}

export interface GlobalShortcutRegistration extends ShortcutMetadata {
  /** Diagnostic identifier (e.g. "command-palette.toggle"). */
  id: string;
  /** Higher priority runs earlier within the same phase (default 0). */
  priority?: number;
  /** Listen during capture phase (default false = bubble phase). */
  capture?: boolean;
  /** Allow firing while focus is inside an editable element (default true for modifier chords, set false for bare keys). */
  allowInEditable?: boolean;
  /** Allow firing during IME composition (default false; almost never true). */
  allowDuringIme?: boolean;
  /** Return `true` if the shortcut handled the event (stops lower-priority handlers). */
  handler: (event: KeyboardEvent) => boolean | void;
}

export interface RegisteredShortcutMeta extends ShortcutMetadata {
  id: string;
  priority: number;
  capture: boolean;
}

export interface EscapeHandlerRegistration {
  /** Diagnostic identifier (e.g. "composer.classic-esc-stop"). */
  id: string;
  /** Higher priority runs earlier; use negative values (e.g. -100) for lowest-priority fallbacks. */
  priority?: number;
  /** Allow firing while focus is inside an editable element (default false). */
  allowInEditable?: boolean;
  /** Return `true` if Escape was handled (stops lower-priority Escape handlers). */
  handler: (event: KeyboardEvent) => boolean | void;
}

interface InternalEntry
  extends Required<
    Pick<
      GlobalShortcutRegistration,
      "id" | "priority" | "capture" | "allowInEditable" | "allowDuringIme"
    >
  > {
  order: number;
  label?: string;
  group?: ShortcutGroup;
  keys?: ShortcutKeyCombo;
  description?: string;
  handler: (event: KeyboardEvent) => boolean | void;
}

/**
 * Fallback metadata for pre-existing registrations that only pass `{ id, handler }`.
 * Explicit metadata passed to `registerGlobalShortcut` always takes precedence.
 */
const BUILTIN_SHORTCUT_METADATA: Readonly<Record<string, ShortcutMetadata>> = {
  "command-palette.toggle": {
    label: "打开命令面板与快速搜索",
    group: "navigation",
    keys: { mac: "⌘K", other: "Ctrl+K" },
  },
  "detail.preview-and-find": {
    label: "对话内查找 / 切换右侧预览分栏",
    group: "chat",
    keys: { mac: "⌘F / ⌘B", other: "Ctrl+F / Ctrl+B" },
  },
  "app.interface-scale": {
    label: "界面缩放（放大 / 缩小 / 复位）",
    group: "panels",
    keys: { mac: "⌘+ / ⌘- / ⌘0", other: "Ctrl++ / Ctrl+- / Ctrl+0" },
  },
};

function detectMacPlatform(): boolean {
  if (typeof navigator === "undefined") return false;
  const probe = `${navigator.platform || ""} ${navigator.userAgent || ""}`.toLowerCase();
  return probe.includes("mac");
}

/** True when a keyboard event belongs to an active IME composition (Pinyin/Kana/Hangul). */
export function isImeComposingEvent(event: KeyboardEvent): boolean {
  return (
    event.isComposing === true ||
    event.key === "Process" ||
    // Legacy WebKit/Chromium keyCode 229 signals IME processing before/after keydown.
    event.keyCode === 229
  );
}

/** True when `target` is inside an embedded terminal surface. */
export function isTerminalTarget(target: EventTarget | null): boolean {
  if (!target || typeof HTMLElement === "undefined") return false;
  if (!(target instanceof HTMLElement)) return false;
  return Boolean(
    target.closest('.xterm, .xterm-helper-textarea, [data-terminal-surface="true"]'),
  );
}

/** True when `target` is inside a text input, editor, or terminal surface. */
export function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || typeof HTMLElement === "undefined") return false;
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  return Boolean(
    target.closest('[contenteditable="true"], .cm-content, .xterm-helper-textarea'),
  );
}

const BLOCKING_OVERLAY_SELECTOR = [
  '[role="dialog"]',
  '[role="alertdialog"]',
  '[role="menu"]',
  '[aria-modal="true"]',
  "dialog[open]",
  "[data-radix-popper-content-wrapper]",
  '[data-testid="artifact-slides-renderer"][data-fullscreen="true"]',
].join(", ");

/** True when a modal dialog, alert dialog, popover, or fullscreen overlay should claim Escape first. */
export function hasBlockingOverlay(): boolean {
  if (typeof document === "undefined") return false;
  return Boolean(document.querySelector(BLOCKING_OVERLAY_SELECTOR));
}

const captureEntries: InternalEntry[] = [];
const bubbleEntries: InternalEntry[] = [];
const registryListeners = new Set<() => void>();
let nextOrder = 1;
let captureAttached = false;
let bubbleAttached = false;
let registryVersion = 0;

function notifyRegistryChange(): void {
  registryVersion += 1;
  for (const listener of registryListeners) {
    listener();
  }
}

function sortEntries(list: InternalEntry[]): void {
  // Higher priority first; equal priority runs LIFO (most recently mounted modal/view wins).
  list.sort((a, b) => (b.priority - a.priority) || (b.order - a.order));
}

function dispatchPhase(list: InternalEntry[], event: KeyboardEvent): void {
  if (event.defaultPrevented) return;
  const composing = isImeComposingEvent(event);
  let editable: boolean | undefined;

  for (const entry of [...list]) {
    if (composing && !entry.allowDuringIme) continue;
    if (!entry.allowInEditable) {
      if (editable === undefined) editable = isEditableTarget(event.target);
      if (editable) continue;
    }
    const handled = entry.handler(event);
    if (handled === true || event.defaultPrevented) {
      return;
    }
  }
}

function onCaptureKeyDown(event: KeyboardEvent): void {
  dispatchPhase(captureEntries, event);
}

function onBubbleKeyDown(event: KeyboardEvent): void {
  dispatchPhase(bubbleEntries, event);
}

function syncListeners(): void {
  if (typeof window === "undefined") return;
  if (captureEntries.length > 0 && !captureAttached) {
    window.addEventListener("keydown", onCaptureKeyDown, true);
    captureAttached = true;
  } else if (captureEntries.length === 0 && captureAttached) {
    window.removeEventListener("keydown", onCaptureKeyDown, true);
    captureAttached = false;
  }

  if (bubbleEntries.length > 0 && !bubbleAttached) {
    window.addEventListener("keydown", onBubbleKeyDown, false);
    bubbleAttached = true;
  } else if (bubbleEntries.length === 0 && bubbleAttached) {
    window.removeEventListener("keydown", onBubbleKeyDown, false);
    bubbleAttached = false;
  }
}

function resolveEntryMeta(entry: InternalEntry): RegisteredShortcutMeta {
  const fallback = BUILTIN_SHORTCUT_METADATA[entry.id];
  const label = entry.label ?? fallback?.label;
  const group = entry.group ?? fallback?.group;
  const keys = entry.keys ?? fallback?.keys;
  const description = entry.description ?? fallback?.description;
  return {
    id: entry.id,
    priority: entry.priority,
    capture: entry.capture,
    ...(label !== undefined ? { label } : {}),
    ...(group !== undefined ? { group } : {}),
    ...(keys !== undefined ? { keys } : {}),
    ...(description !== undefined ? { description } : {}),
  };
}

/** Register a global keyboard shortcut and return its cleanup unsubscribe function. */
export function registerGlobalShortcut(reg: GlobalShortcutRegistration): () => void {
  const entry: InternalEntry = {
    id: reg.id,
    priority: reg.priority ?? 0,
    capture: reg.capture ?? false,
    allowInEditable: reg.allowInEditable ?? true,
    allowDuringIme: reg.allowDuringIme ?? false,
    label: reg.label,
    group: reg.group,
    keys: reg.keys,
    description: reg.description,
    order: nextOrder++,
    handler: reg.handler,
  };
  const list = entry.capture ? captureEntries : bubbleEntries;
  list.push(entry);
  sortEntries(list);
  syncListeners();
  notifyRegistryChange();

  let active = true;
  return () => {
    if (!active) return;
    active = false;
    const idx = list.indexOf(entry);
    if (idx >= 0) list.splice(idx, 1);
    syncListeners();
    notifyRegistryChange();
  };
}

/**
 * Register a layered bare-Escape handler on the unified IME-safe shortcut registry.
 * Higher `priority` runs first; once a handler returns `true` or calls `preventDefault()`,
 * lower-priority Escape handlers (such as `priority: -100` classic Esc-to-stop) do not fire.
 */
export function registerEscapeHandler(reg: EscapeHandlerRegistration): () => void {
  return registerGlobalShortcut({
    id: reg.id,
    priority: reg.priority ?? 0,
    capture: false,
    allowInEditable: reg.allowInEditable ?? false,
    allowDuringIme: false,
    handler: (event) => {
      if (
        event.defaultPrevented ||
        event.key !== "Escape" ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        event.shiftKey
      ) {
        return false;
      }
      return reg.handler(event);
    },
  });
}

/** Subscribe to shortcut registration / unregistration changes (for live cheatsheet updates). */
export function subscribeShortcutRegistry(listener: () => void): () => void {
  registryListeners.add(listener);
  return () => {
    registryListeners.delete(listener);
  };
}

/** Monotonic version counter incremented on each register/unregister (for `useSyncExternalStore`). */
export function getShortcutRegistryVersion(): number {
  return registryVersion;
}

/** Test-only helper to inspect currently registered shortcut IDs. */
export function getRegisteredShortcutIds(): string[] {
  return [...captureEntries, ...bubbleEntries].map((entry) => entry.id);
}

/**
 * Return metadata for all currently registered shortcuts (deduplicated by `id`)
 * in ascending registration order (`a.order - b.order`) so paired shortcuts like
 * Back/Forward or Prev/Next stay in intuitive reading order.
 */
export function getRegisteredShortcuts(): RegisteredShortcutMeta[] {
  const sorted = [...captureEntries, ...bubbleEntries].sort((a, b) => a.order - b.order);
  const seen = new Set<string>();
  const out: RegisteredShortcutMeta[] = [];
  for (const entry of sorted) {
    if (seen.has(entry.id)) continue;
    seen.add(entry.id);
    out.push(resolveEntryMeta(entry));
  }
  return out;
}

/**
 * Resolve the platform-correct display keycap hint (e.g. `"⌘\\"` on macOS, `"Ctrl+\\"` elsewhere)
 * for a registered shortcut `id`, or `null` if not currently registered or missing key metadata.
 */
export function getShortcutHint(
  id: string,
  options?: { isMac?: boolean },
): string | null {
  const all = [...captureEntries, ...bubbleEntries];
  const entry = all.find((item) => item.id === id);
  if (!entry) return null;
  const meta = resolveEntryMeta(entry);
  if (!meta.keys) return null;
  const isMac = options?.isMac ?? detectMacPlatform();
  return isMac ? meta.keys.mac : meta.keys.other;
}
