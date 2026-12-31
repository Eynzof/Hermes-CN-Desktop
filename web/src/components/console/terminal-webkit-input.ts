import type { IDisposable, Terminal } from "@xterm/xterm";

/**
 * WebKit can commit text without a matching keypress while another key is held.
 * xterm 6 ignores composed insertText between _keyDown and _keyUp. A standalone
 * 229 instead schedules a diff of the mutable textarea, which races the next
 * commit or Enter. Keep the native composition UI and xterm key mappings.
 */
export function attachWebkitTextInput(
  container: HTMLElement,
  term: Terminal,
  isComposing: () => boolean,
  handleShortcut: (event: KeyboardEvent) => boolean,
  onData: (data: string) => void,
): IDisposable {
  const helper = term.textarea!;
  let down: number | undefined;
  let keypress: string | undefined;
  let start = 0;
  let committing: number | undefined;
  let earlyCommit: string | undefined;

  const onCompositionStart = () => {
    // After the IME guard cleared any mirrored selection, just like xterm.
    start = helper.value.length;
  };
  const onCompositionEnd = () => {
    // CompositionHelper reads the final textarea on the next turn. It owns
    // any trailing insertText in the same commit, including punctuation.
    window.clearTimeout(committing);
    committing = window.setTimeout(() => {
      committing = undefined;
    }, 0);
  };

  term.attachCustomKeyEventHandler((event) => {
    if (event.type === "keydown" || event.type === "keyup") {
      // Match xterm's single _keyDownSeen flag, including overlapping keyups.
      down = event.type === "keydown" ? event.keyCode : undefined;
      keypress = undefined;
    }
    if (!handleShortcut(event)) return false;
    if (term.options.screenReaderMode || event.type === "keyup") return true;
    // Skip the speculative 229 timer without cancelling native DOM events.
    if (event.isComposing || event.keyCode === 229) return false;
    // CompositionHelper ignores Shift, Control, Alt and CapsLock.
    if (
      event.type === "keydown" &&
      committing !== undefined &&
      ![16, 17, 18, 20].includes(event.keyCode)
    ) {
      // A non-modifier forces xterm to finish synchronously *before* onKey.
      // The compositionupdate timer may not have set its end offset yet.
      window.clearTimeout(committing);
      committing = undefined;
      earlyCommit = helper.value.slice(start);
    }
    return true;
  });

  const keyListener = term.onKey(({ key, domEvent }) => {
    earlyCommit = undefined;
    if (domEvent.type === "keypress") keypress = key;
  });
  const dataListener = term.onData((data) => {
    const text = earlyCommit ?? data;
    earlyCommit = undefined;
    if (text) onData(text);
  });
  const onInput = (input: Event) => {
    if (!(input instanceof InputEvent) || input.target !== helper || term.options.screenReaderMode) return;
    const alreadySent = keypress;
    keypress = undefined;
    if (isComposing() || input.isComposing || committing !== undefined) {
      // A trailing insertText after keyup would otherwise also go through
      // xterm's emoji fallback. Do not modify the composition's textarea.
      if (input.inputType === "insertText") input.stopPropagation();
      return;
    }
    if (down === undefined || !input.composed) return;
    if (input.inputType === "insertText" && input.data && input.data !== alreadySent) {
      term.input(input.data);
    } else if (down === 229 && input.inputType === "deleteContentBackward") {
      term.input("\x7f");
    }
  };

  helper.addEventListener("compositionstart", onCompositionStart);
  helper.addEventListener("compositionend", onCompositionEnd);
  container.addEventListener("input", onInput, true);
  return {
    dispose() {
      window.clearTimeout(committing);
      keyListener.dispose();
      dataListener.dispose();
      helper.removeEventListener("compositionstart", onCompositionStart);
      helper.removeEventListener("compositionend", onCompositionEnd);
      container.removeEventListener("input", onInput, true);
    },
  };
}
