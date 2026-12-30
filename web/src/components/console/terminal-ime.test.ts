// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { attachTerminalImeGuard, isImeKeyEvent } from "./terminal-ime";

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

    // Simulate WKWebView dropping focus onto document.body after compositionend
    document.body.focus();
    container.dispatchEvent(new Event("compositionend"));
    expect(guard.isComposing()).toBe(false);
    expect(container.dataset.imeComposing).toBeUndefined();
    rafQueue.shift()?.(0);
    expect(focusTerminal).toHaveBeenCalledTimes(1);

    // If user deliberately focused another input (e.g. search bar), never steal focus
    const externalInput = document.createElement("input");
    document.body.appendChild(externalInput);
    externalInput.focus();
    container.dispatchEvent(new Event("compositionend"));
    rafQueue.shift()?.(16);
    expect(focusTerminal).toHaveBeenCalledTimes(1);

    guard.dispose();
  });
});
