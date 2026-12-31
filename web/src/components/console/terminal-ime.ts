import { isImeComposingKeyboardEvent } from "@/lib/shortcut-keys";
export interface ImeKeyLike {
  isComposing?: boolean;
  key?: string;
  keyCode?: number;
}

/** True when a keyboard event belongs to an active CJK / IME composition step. */
export function isImeKeyEvent(event: ImeKeyLike): boolean {
  return isImeComposingKeyboardEvent(event);
}

export interface TerminalImeGuard {
  isComposing: () => boolean;
  dispose: () => void;
}

export interface TerminalImeGuardOptions {
  /** Called when mirrored selection is cleared right before IME or text entry begins. */
  onClearSelection?: () => void;
}

const MODIFIER_ONLY_KEYS = new Set([
  "Shift",
  "Meta",
  "Control",
  "Alt",
  "CapsLock",
  "Escape",
  "Tab",
]);

/**
 * Guards WKWebView / WebView2 Chinese IME composition inside an xterm surface:
 * - In capture phase (strictly before xterm's `.xterm-helper-textarea` listeners),
 *   clears any mirrored selection text from `.xterm-helper-textarea` on
 *   `compositionstart`, `keydown` (`keyCode === 229` or non-modifier typing), and
 *   non-composing `beforeinput`, ensuring xterm's `CompositionHelper` records
 *   `_compositionPosition.start === 0` and never swallows Chinese input or emits `\x7f`.
 * - Tracks live `compositionstart` -> `compositionend` state so shortcut handlers
 *   and selection mirrors never interrupt Pinyin candidate input.
 * - Restores focus onto xterm's helper textarea if dismissing a third-party IME
 *   candidate window accidentally drops focus onto `document.body`.
 */
export function attachTerminalImeGuard(
  container: HTMLElement,
  focusTerminal: () => void,
  options: TerminalImeGuardOptions = {},
): TerminalImeGuard {
  let composing = false;
  let restoreFrame: number | null = null;

  const setComposing = (next: boolean) => {
    composing = next;
    if (next) {
      container.dataset.imeComposing = "true";
    } else {
      delete container.dataset.imeComposing;
    }
  };

  const clearMirroredSelectionIfPresent = () => {
    const helper = container.querySelector<HTMLTextAreaElement>(".xterm-helper-textarea");
    if (!helper || helper.dataset.hermesSelectionMirror !== "true") return;
    helper.value = "";
    delete helper.dataset.hermesSelectionMirror;
    options.onClearSelection?.();
  };

  const onCaptureKeyDown = (event: KeyboardEvent) => {
    if (composing) return;
    if (isImeKeyEvent(event)) {
      clearMirroredSelectionIfPresent();
      return;
    }
    // Preserve mirrored selection during ⌘ / Ctrl / Alt chords (e.g. ⌘C / Edit -> Copy),
    // but clear it before plain text entry so helper textarea never carries stale value.
    if (!event.metaKey && !event.ctrlKey && !event.altKey && !MODIFIER_ONLY_KEYS.has(event.key)) {
      clearMirroredSelectionIfPresent();
    }
  };

  const onCaptureBeforeInput = () => {
    if (composing) return;
    clearMirroredSelectionIfPresent();
  };

  const onCompositionStart = () => {
    if (restoreFrame !== null) {
      window.cancelAnimationFrame(restoreFrame);
      restoreFrame = null;
    }
    clearMirroredSelectionIfPresent();
    setComposing(true);
  };

  const onCompositionUpdate = () => {
    setComposing(true);
  };

  const onCompositionEnd = () => {
    setComposing(false);
    if (restoreFrame !== null) {
      window.cancelAnimationFrame(restoreFrame);
    }
    restoreFrame = window.requestAnimationFrame(() => {
      restoreFrame = null;
      if (typeof document === "undefined") return;
      const active = document.activeElement;
      if (!active || active === document.body || active === document.documentElement) {
        if (container.isConnected && container.offsetParent !== null) {
          focusTerminal();
        }
      }
    });
  };

  container.addEventListener("keydown", onCaptureKeyDown, true);
  container.addEventListener("beforeinput", onCaptureBeforeInput, true);
  container.addEventListener("compositionstart", onCompositionStart, true);
  container.addEventListener("compositionupdate", onCompositionUpdate, true);
  container.addEventListener("compositionend", onCompositionEnd, true);

  return {
    isComposing: () => composing,
    dispose: () => {
      if (restoreFrame !== null) {
        window.cancelAnimationFrame(restoreFrame);
        restoreFrame = null;
      }
      delete container.dataset.imeComposing;
      container.removeEventListener("keydown", onCaptureKeyDown, true);
      container.removeEventListener("beforeinput", onCaptureBeforeInput, true);
      container.removeEventListener("compositionstart", onCompositionStart, true);
      container.removeEventListener("compositionupdate", onCompositionUpdate, true);
      container.removeEventListener("compositionend", onCompositionEnd, true);
    },
  };
}
