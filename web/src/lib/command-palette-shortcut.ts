import { matchesAction } from "./keymap";
import { detectHostOS, type HostOS } from "./runtime";
import { isTerminalTarget } from "./shortcut-registry";

export interface CommandPaletteShortcutEvent {
  key: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  isComposing?: boolean;
  keyCode?: number;
  target?: EventTarget | null;
}

/**
 * Determine whether a keydown event should toggle the global Command Palette.
 *
 * Arbitration rules (H277b):
 * - Never triggers during IME composition (`isComposing`, `Process`, `keyCode === 229`).
 * - `⌘⇧P` (macOS) / `Ctrl+Shift+P` (Win/Linux) always opens the palette, even when
 *   focus is inside the embedded terminal.
 * - Inside an embedded terminal, neither `⌘K` (macOS clear screen) nor `Ctrl+K`
 *   (Readline kill-line across all platforms) opens the palette.
 * - Outside a terminal, macOS accepts only `⌘K` (never stealing `Ctrl+K`), while
 *   Windows/Linux accepts `Ctrl+K` (never `Meta+K`).
 */
export function isCommandPaletteShortcut(
  event: CommandPaletteShortcutEvent,
  hostOS: HostOS = detectHostOS(),
): boolean {
  return matchesAction("command-palette.alternate", event, hostOS) ||
    (!isTerminalTarget(event.target ?? null) && matchesAction("command-palette.toggle", event, hostOS));
}
