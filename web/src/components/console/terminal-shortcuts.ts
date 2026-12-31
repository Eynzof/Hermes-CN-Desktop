import { matchesAction, zoomKey } from "@/lib/keymap";
import type { HostOS } from "@/lib/runtime";
import { isImeKeyEvent } from "./terminal-ime";

export type TerminalZoomAction = "in" | "out" | "reset";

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
  onCloseActiveTab: () => void;
  onZoom?: (action: TerminalZoomAction) => void;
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
  const { hostOS } = callbacks;

  return (event: KeyboardEvent): boolean => {
    if (event.type !== "keydown" || callbacks.isComposing() || isImeKeyEvent(event)) return true;

    // Prevent xterm from emitting escape bytes, but let the global palette handler run.
    if (matchesAction("command-palette.alternate", event, hostOS)) return false;

    const consume = (run?: () => void) => {
      event.preventDefault();
      event.stopPropagation();
      run?.();
      return false;
    };

    if (callbacks.onZoom && matchesAction("terminal.zoom", event, hostOS)) {
      const key = zoomKey(event);
      return consume(() => callbacks.onZoom?.(key === "-" ? "out" : key === "0" ? "reset" : "in"));
    }
    if (matchesAction("terminal.clear", event, hostOS)) return consume(callbacks.onClear);
    if (matchesAction("terminal.find", event, hostOS)) return consume(callbacks.onOpenSearch);
    if (matchesAction("terminal.close", event, hostOS)) {
      // Do not close the last shell or forward the shifted shortcut to it.
      return consume(callbacks.getTabCount() > 1 ? callbacks.onCloseActiveTab : undefined);
    }
    if (matchesAction("terminal.copy", event, hostOS)) {
      if (callbacks.hasSelection()) return consume(callbacks.onCopySelection);
      if (hostOS === "macos") return false; // Leave native Copy available.
      return event.shiftKey ? consume() : true; // Plain Control+C still sends SIGINT.
    }
    if (matchesAction("terminal.paste", event, hostOS)) return consume(callbacks.onPaste);
    if (matchesAction("terminal.select-all", event, hostOS)) return consume(callbacks.onSelectAll);

    // In particular, Control+K and Control+W remain readline editing commands.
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
