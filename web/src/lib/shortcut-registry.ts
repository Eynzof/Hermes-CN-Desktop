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
 */

export interface GlobalShortcutRegistration {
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

interface InternalEntry extends Required<Pick<GlobalShortcutRegistration, "id" | "priority" | "capture" | "allowInEditable" | "allowDuringIme">> {
  order: number;
  handler: (event: KeyboardEvent) => boolean | void;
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

/** True when `target` is inside a text input, editor, or terminal surface. */
export function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || typeof HTMLElement === "undefined") return false;
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  return Boolean(target.closest('[contenteditable="true"], .cm-content, .xterm-helper-textarea'));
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
let nextOrder = 1;
let captureAttached = false;
let bubbleAttached = false;

function sortEntries(list: InternalEntry[]): void {
  // Higher priority first; equal priority runs LIFO (most recently mounted modal/view wins).
  list.sort((a, b) => (b.priority - a.priority) || (b.order - a.order));
}

function dispatchPhase(list: InternalEntry[], event: KeyboardEvent): void {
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

/** Register a global keyboard shortcut and return its cleanup unsubscribe function. */
export function registerGlobalShortcut(reg: GlobalShortcutRegistration): () => void {
  const entry: InternalEntry = {
    id: reg.id,
    priority: reg.priority ?? 0,
    capture: reg.capture ?? false,
    allowInEditable: reg.allowInEditable ?? true,
    allowDuringIme: reg.allowDuringIme ?? false,
    order: nextOrder++,
    handler: reg.handler,
  };
  const list = entry.capture ? captureEntries : bubbleEntries;
  list.push(entry);
  sortEntries(list);
  syncListeners();

  let active = true;
  return () => {
    if (!active) return;
    active = false;
    const idx = list.indexOf(entry);
    if (idx >= 0) list.splice(idx, 1);
    syncListeners();
  };
}

/** Test-only helper to inspect currently registered shortcut IDs. */
export function getRegisteredShortcutIds(): string[] {
  return [...captureEntries, ...bubbleEntries].map((entry) => entry.id);
}
