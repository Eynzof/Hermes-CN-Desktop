// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { attachTerminalImeGuard, isImeKeyEvent } from "./terminal-ime";
import { mirrorTerminalSelection } from "./terminal-shortcuts";

afterEach(() => {
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("terminal-ime guard (H277b)", () => {
  it("detects IME composition across isComposing, Process key, and legacy keyCode 229", () => {
    expect(isImeKeyEvent({ isComposing: true, key: "a", keyCode: 65 })).toBe(true);
    expect(isImeKeyEvent({ isComposing: false, key: "Process", keyCode: 0 })).toBe(true);
    expect(isImeKeyEvent({ isComposing: false, key: "a", keyCode: 229 })).toBe(true);
    expect(isImeKeyEvent({ isComposing: false, key: "k", keyCode: 75 })).toBe(false);
  });

  it("tracks compositionstart/end state and restores focus only when focus dropped to document.body", () => {
    const rafQueue: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });

    const container = document.createElement("div");
    Object.defineProperty(container, "offsetParent", { configurable: true, value: document.body });
    document.body.appendChild(container);

    const focusTerminal = vi.fn();
    const guard = attachTerminalImeGuard(container, focusTerminal);

    expect(guard.isComposing()).toBe(false);
    container.dispatchEvent(new Event("compositionstart"));
    expect(guard.isComposing()).toBe(true);
    expect(container.dataset.imeComposing).toBe("true");

    document.body.focus();
    container.dispatchEvent(new Event("compositionend"));
    expect(guard.isComposing()).toBe(false);
    expect(container.dataset.imeComposing).toBeUndefined();
    rafQueue.shift()?.(0);
    expect(focusTerminal).toHaveBeenCalledTimes(1);

    const externalInput = document.createElement("input");
    document.body.appendChild(externalInput);
    externalInput.focus();
    container.dispatchEvent(new Event("compositionend"));
    rafQueue.shift()?.(16);
    expect(focusTerminal).toHaveBeenCalledTimes(1);

    guard.dispose();
  });

  it("P1-3: clears mirrored selection from .xterm-helper-textarea before xterm compositionstart/229 so Chinese IME is never swallowed", () => {
    const container = document.createElement("div");
    const helper = document.createElement("textarea");
    helper.className = "xterm-helper-textarea";
    container.appendChild(helper);
    document.body.appendChild(container);

    const onClearSelection = vi.fn();
    const guard = attachTerminalImeGuard(container, vi.fn(), { onClearSelection });

    // 1. User selects text -> mirrored into helper textarea for macOS Edit -> Copy.
    mirrorTerminalSelection(container, "selected terminal output", false);
    expect(helper.value).toBe("selected terminal output");

    // Pressing Meta (for ⌘C) must preserve the mirrored selection.
    const metaDown = new KeyboardEvent("keydown", { key: "Meta", metaKey: true, bubbles: true });
    helper.dispatchEvent(metaDown);
    expect(helper.value).toBe("selected terminal output");

    // 2. User immediately starts Chinese Pinyin IME -> xterm's bubble listener must see empty textarea (start === 0)!
    let observedLengthAtXtermBubble = -1;
    helper.addEventListener("compositionstart", () => {
      observedLengthAtXtermBubble = helper.value.length;
    });
    helper.dispatchEvent(new Event("compositionstart", { bubbles: true }));
    expect(observedLengthAtXtermBubble).toBe(0);
    expect(onClearSelection).toHaveBeenCalledTimes(1);

    // 3. Re-mirror selection and test keyCode === 229 capture clearing before xterm reads textarea.value.
    helper.dispatchEvent(new Event("compositionend", { bubbles: true }));
    mirrorTerminalSelection(container, "another selection", false);
    expect(helper.value).toBe("another selection");

    let observedLengthAtXtermKeydown = -1;
    helper.addEventListener(
      "keydown",
      () => {
        observedLengthAtXtermKeydown = helper.value.length;
      },
      true,
    );
    const ime229 = new KeyboardEvent("keydown", { key: "Process", bubbles: true });
    Object.defineProperty(ime229, "keyCode", { configurable: true, value: 229 });
    helper.dispatchEvent(ime229);
    expect(observedLengthAtXtermKeydown).toBe(0);
    expect(onClearSelection).toHaveBeenCalledTimes(2);

    // 4. Re-mirror selection and test beforeinput clearing in non-composing state.
    mirrorTerminalSelection(container, "third selection", false);
    let observedLengthAtBeforeInput = -1;
    helper.addEventListener("beforeinput", () => {
      observedLengthAtBeforeInput = helper.value.length;
    });
    helper.dispatchEvent(new Event("beforeinput", { bubbles: true }));
    expect(observedLengthAtBeforeInput).toBe(0);
    expect(onClearSelection).toHaveBeenCalledTimes(3);

    guard.dispose();
  });
});
