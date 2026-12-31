import { getKeyAction, matchesAction, shortcutLabel, type KeyActionId, type ShortcutGroup } from "./keymap";
import { detectHostOS, isImeComposingKeyboardEvent } from "./shortcut-keys";
import { runtime } from "./runtime";

export type { ShortcutGroup };
export { isImeComposingKeyboardEvent as isImeComposingEvent, isImeComposingKeyboardEvent };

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

export type GlobalShortcutRegistration = ShortcutMetadata & (
  | { actionId: KeyActionId; id?: string; allowInOverlay?: boolean }
  | { id: string; actionId?: never; allowInOverlay?: never }
) & {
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
  /** Capture for popup menus / fullscreen layers that must run before the focused control. */
  capture?: boolean;
  /** Selector for the overlay that this handler dismisses. */
  overlay?: string;
  /** Diagnostic identifier (e.g. "composer.classic-esc-stop"). */
  id: string;
  /** Higher priority runs earlier; use negative values (e.g. -100) for lowest-priority fallbacks. */
  priority?: number;
  /** Allow firing while focus is inside an editable element (default false). */
  allowInEditable?: boolean;
  /** Return `true` if Escape was handled (stops lower-priority Escape handlers). */
  handler: (event: KeyboardEvent) => boolean | void;
}

interface InternalEntry extends RegisteredShortcutMeta {
  order: number;
  allowInEditable: boolean;
  allowDuringIme: boolean;
  handler: GlobalShortcutRegistration["handler"];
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
    target.closest('[contenteditable="true"], [contenteditable=""], [contenteditable="plaintext-only"], [role="textbox"], .cm-content, .xterm-helper-textarea'),
  );
}

function emptyEditable(target: EventTarget | null): boolean {
  if (!isEditableTarget(target)) return true;
  if (!(target instanceof HTMLElement) || target.closest(".cm-content, .xterm")) return false;
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement) return !target.value;
  const editor = target.closest('[contenteditable="true"], [contenteditable=""], [contenteditable="plaintext-only"], [role="textbox"]');
  return !!editor && !editor.textContent && !editor.querySelector("img, [contenteditable=false]");
}

const BLOCKING_OVERLAY_SELECTOR = [
  '[role="dialog"]',
  '[role="alertdialog"]',
  '[role="menu"]',
  '[aria-modal="true"]',
  "dialog[open]",
  "[data-radix-popper-content-wrapper]",
  '[data-testid="artifact-slides-renderer"][data-fullscreen="true"]',
  '[data-testid="mermaid-preview-canvas"][data-fullscreen="true"]',
  '[data-testid="page-renderer-root"][data-fullscreen="true"]',
].join(", ");

export function isShortcutSurfaceVisible(element: Element): boolean {
  return !element.closest('[hidden], [aria-hidden="true"], [inert]');
}

function parseExplicitZIndex(element: Element): number | null {
  if (typeof window === "undefined" || typeof window.getComputedStyle !== "function") return null;
  let cur: Element | null = element;
  while (cur && cur !== document.documentElement) {
    const z = Number.parseInt(window.getComputedStyle(cur).zIndex, 10);
    if (Number.isFinite(z)) return z;
    cur = cur.parentElement;
  }
  return null;
}

function isTopLevelPortalElement(element: Element): boolean {
  if (typeof document === "undefined") return false;
  const parent = element.parentElement;
  if (!parent) return false;
  if (parent === document.body) return true;
  return (
    parent.parentElement === document.body &&
    (parent.hasAttribute("data-radix-portal") ||
      parent.hasAttribute("data-radix-popper-content-wrapper"))
  );
}

function isOverlayAboveOwner(element: Element, owner: Element): boolean {
  if (element === owner || element.contains(owner)) return false;
  if (owner.contains(element)) return true;
  const elemZ = parseExplicitZIndex(element);
  const ownerZ = parseExplicitZIndex(owner);
  if (elemZ !== null && ownerZ !== null && elemZ !== ownerZ) {
    return elemZ > ownerZ;
  }
  // Only apply DOM document-order stacking when `owner` is a top-level portal
  // directly mounted under `document.body` (e.g. UnifiedPreviewModal or Radix Portal).
  // Non-portal inline drawers inside the app container still yield to sibling dialogs.
  if (isTopLevelPortalElement(owner)) {
    const pos = owner.compareDocumentPosition(element);
    if (pos & Node.DOCUMENT_POSITION_FOLLOWING) return true;
    if (pos & Node.DOCUMENT_POSITION_PRECEDING) return false;
  }
  return true;
}

export function hasBlockingOverlay(except?: string, includeSearch = false): boolean {
  if (typeof document === "undefined") return false;
  const selector = includeSearch
    ? BLOCKING_OVERLAY_SELECTOR + ', [role="search"], [role="listbox"], [data-testid="chat-find-bar"], [data-testid="preview-rail-find-tab"]'
    : BLOCKING_OVERLAY_SELECTOR;
  // Nested popups can dismiss themselves inside a dialog. A child or higher-stacked
  // sibling portal dialog still blocks Escape from reaching an underlying overlay,
  // while an earlier/lower-stacked sibling dialog does not block a foreground modal.
  const owner = except ? Array.from(document.querySelectorAll(except)).find(isShortcutSurfaceVisible) : undefined;
  for (const element of document.querySelectorAll(selector)) {
    if (!isShortcutSurfaceVisible(element)) continue;
    if (owner && !isOverlayAboveOwner(element, owner)) continue;
    if (element.matches('[role="listbox"]') &&
        element.closest('[data-testid="trace-list-pane"], [data-testid="checkpoint-drawer"]')) continue;
    return true;
  }
  return false;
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
  const composing = isImeComposingKeyboardEvent(event);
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
  const action = getKeyAction(entry.id);
  const fallback = action && {
    label: action.label, group: action.group,
    keys: { mac: shortcutLabel(action, "macos"), other: shortcutLabel(action, "windows") },
  };
  const label = entry.label ?? fallback?.label;
  const group = entry.group ?? fallback?.group;
  const keys = entry.keys ?? fallback?.keys;
  const description = entry.description;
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
  const action = reg.actionId && getKeyAction(reg.actionId);
  const hostOS = action ? detectHostOS() : undefined;
  const entry: InternalEntry = {
    id: reg.id ?? reg.actionId!,
    priority: reg.priority ?? 0,
    capture: reg.capture ?? false,
    allowInEditable: action ? action.typing !== "no" : reg.allowInEditable ?? true,
    allowDuringIme: !action && (reg.allowDuringIme ?? false),
    label: reg.label,
    group: reg.group,
    keys: reg.keys,
    description: reg.description,
    order: nextOrder++,
    handler: action ? (event) => {
      if (!matchesAction(action.id, event, hostOS)) return false;
      if (action.desktopOnly && runtime.platform !== "tauri") return false;
      if (action.scope === "terminal" && !isTerminalTarget(event.target)) return false;
      if (action.scope !== "global" && action.scope !== "terminal" && isTerminalTarget(event.target)) return false;
      if (action.scope === "history" && event.target instanceof Element && event.target.closest("[data-pinned-slug]")) return false;
      if (action.typing === "empty" && !emptyEditable(event.target)) return false;
      if (!reg.allowInOverlay && hasBlockingOverlay()) return false;
      const handled = reg.handler(event);
      if (handled === true) event.preventDefault();
      return handled;
    } : reg.handler,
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
    capture: reg.capture ?? false,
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
      if (hasBlockingOverlay(reg.overlay)) return false;
      const handled = reg.handler(event);
      if (handled === true) {
        event.preventDefault();
        event.stopPropagation();
      }
      return handled;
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

/** Built-in hints never depend on route lifetime. Low-level registrations can still supply custom hints. */
export function getShortcutHint(id: KeyActionId, options?: { isMac?: boolean }): string;
export function getShortcutHint(id: string, options?: { isMac?: boolean }): string | null;
export function getShortcutHint(id: string, options?: { isMac?: boolean }): string | null {
  const os = options?.isMac === undefined ? detectHostOS() : options.isMac ? "macos" : "windows";
  const action = getKeyAction(id);
  if (action) return shortcutLabel(action, os);
  const keys = [...captureEntries, ...bubbleEntries].find((entry) => entry.id === id)?.keys;
  return keys ? os === "macos" ? keys.mac : keys.other : null;
}
