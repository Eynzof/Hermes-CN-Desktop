export interface ImeKeyLike {
  isComposing?: boolean;
  key?: string;
  keyCode?: number;
}

/** True when a keyboard event belongs to an active CJK / IME composition step. */
export function isImeKeyEvent(event: ImeKeyLike): boolean {
  return event.isComposing === true || event.key === "Process" || event.keyCode === 229;
}

export interface TerminalImeGuard {
  isComposing: () => boolean;
  dispose: () => void;
}

/**
 * Guards WKWebView / WebView2 Chinese IME composition inside an xterm surface:
 * - Tracks live `compositionstart` -> `compositionend` state so shortcut handlers
 *   and selection mirrors never interrupt Pinyin candidate input.
 * - Restores focus onto xterm's helper textarea if dismissing a third-party IME
 *   candidate window accidentally drops focus onto `document.body`.
 */
export function attachTerminalImeGuard(
  container: HTMLElement,
  focusTerminal: () => void,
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

  const onCompositionStart = () => {
    if (restoreFrame !== null) {
      window.cancelAnimationFrame(restoreFrame);
      restoreFrame = null;
    }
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
      // Only recover focus when IME teardown dropped focus to body/root;
      // never steal focus if the user clicked into the search bar or another input.
      if (!active || active === document.body || active === document.documentElement) {
        if (container.isConnected && container.offsetParent !== null) {
          focusTerminal();
        }
      }
    });
  };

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
      container.removeEventListener("compositionstart", onCompositionStart, true);
      container.removeEventListener("compositionupdate", onCompositionUpdate, true);
      container.removeEventListener("compositionend", onCompositionEnd, true);
    },
  };
}
