import type { HostOS } from "@/lib/runtime";
import { isImeKeyEvent } from "./terminal-ime";

export interface TerminalShortcutCallbacks {
  hostOS: HostOS;
  isComposing: () => boolean;
  hasSelection: () => boolean;
  getTabCount: () => number;
  onClear: () => void;
  onCopySelection: () => void;
  onPaste: () => void;
  onSelectAll: () => void;
  onOpenSearch: () => void;
  onToggleDock: () => void;
  onCloseActiveTab: () => void;
}

/**
 * Custom key event handler for `Terminal.attachCustomKeyEventHandler`.
 *
 * Returning `true` lets xterm process and transmit the key to the PTY.
 * Returning `false` prevents xterm from emitting raw escape bytes.
 */
export function createTerminalKeyEventHandler(
  callbacks: TerminalShortcutCallbacks,
): (event: KeyboardEvent) => boolean {
  const isMac = callbacks.hostOS === "macos";

  return (event: KeyboardEvent): boolean => {
    if (event.type !== "keydown") return true;

    // 1. Strict CJK / IME guard: never hijack active composition or keyCode 229.
    if (callbacks.isComposing() || isImeKeyEvent(event)) {
      return true;
    }

    const key = event.key.toLowerCase();

    // 2. Ctrl+` toggles the global terminal dock even when terminal is focused.
    if (
      event.ctrlKey &&
      !event.metaKey &&
      !event.altKey &&
      !event.shiftKey &&
      (event.key === "`" || event.code === "Backquote")
    ) {
      event.preventDefault();
      event.stopPropagation();
      callbacks.onToggleDock();
      return false;
    }

    // 3. ⌘⇧P (macOS) / Ctrl+Shift+P (Win/Linux): let Command Palette open without sending bytes to PTY.
    const isPaletteAlt = isMac
      ? event.metaKey && !event.ctrlKey && event.shiftKey && !event.altKey && key === "p"
      : event.ctrlKey && !event.metaKey && event.shiftKey && !event.altKey && key === "p";
    if (isPaletteAlt) {
      return false;
    }

    // 4. Ctrl+K on ALL platforms goes straight to Shell (Readline kill-line).
    if (event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && key === "k") {
      return true;
    }

    // 5. macOS ⌘K clears the terminal buffer instead of opening Command Palette.
    if (isMac && event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey && key === "k") {
      event.preventDefault();
      event.stopPropagation();
      callbacks.onClear();
      return false;
    }

    // 6. ⌘F (macOS) / Ctrl+F (Win/Linux): open built-in terminal search bar.
    const isFind = isMac
      ? event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey && key === "f"
      : event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && key === "f";
    if (isFind) {
      event.preventDefault();
      event.stopPropagation();
      callbacks.onOpenSearch();
      return false;
    }

    // 7. Ctrl+W always passes through to Shell (backward-kill-word).
    if (event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && key === "w") {
      return true;
    }

    // 8. macOS ⌘W closes ONLY the active terminal tab when multiple tabs exist.
    if (
      isMac &&
      event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      !event.shiftKey &&
      key === "w" &&
      callbacks.getTabCount() > 1
    ) {
      event.preventDefault();
      event.stopPropagation();
      callbacks.onCloseActiveTab();
      return false;
    }

    // 9. macOS clipboard & selection: ⌘C / ⌘V / ⌘A.
    if (isMac && event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
      if (key === "c") {
        if (callbacks.hasSelection()) {
          event.preventDefault();
          event.stopPropagation();
          callbacks.onCopySelection();
        }
        return false;
      }
      if (key === "v") {
        event.preventDefault();
        event.stopPropagation();
        callbacks.onPaste();
        return false;
      }
      if (key === "a") {
        event.preventDefault();
        event.stopPropagation();
        callbacks.onSelectAll();
        return false;
      }
    }

    // 10. Win/Linux smart Ctrl+C (copy if selection, else SIGINT \x03) + Ctrl+Shift+C / V.
    if (!isMac && event.ctrlKey && !event.metaKey && !event.altKey) {
      if (!event.shiftKey && key === "c") {
        if (callbacks.hasSelection()) {
          event.preventDefault();
          event.stopPropagation();
          callbacks.onCopySelection();
          return false;
        }
        return true;
      }
      if (event.shiftKey && key === "c") {
        event.preventDefault();
        event.stopPropagation();
        if (callbacks.hasSelection()) {
          callbacks.onCopySelection();
        }
        return false;
      }
      if (event.shiftKey && key === "v") {
        event.preventDefault();
        event.stopPropagation();
        callbacks.onPaste();
        return false;
      }
    }

    return true;
  };
}

/**
 * Mirror xterm selection into `.xterm-helper-textarea` (only when not composing)
 * so macOS native Edit -> Copy menu also reads the live terminal selection.
 * Marks `data-hermes-selection-mirror="true"` so `terminal-ime.ts` can clear it
 * strictly before xterm reads `textarea.value.length` on `compositionstart` / `229`.
 */
export function mirrorTerminalSelection(
  container: HTMLElement | null,
  selection: string,
  composing: boolean,
): void {
  if (!container || composing) return;
  const helper = container.querySelector<HTMLTextAreaElement>(".xterm-helper-textarea");
  if (!helper) return;
  if (!selection) {
    if (helper.value) helper.value = "";
    delete helper.dataset.hermesSelectionMirror;
    return;
  }
  helper.value = selection;
  helper.dataset.hermesSelectionMirror = "true";
  try {
    helper.setSelectionRange(0, selection.length);
  } catch {
    // Detached/hidden helper textarea may reject setSelectionRange.
  }
}
