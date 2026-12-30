// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { createTerminalKeyEventHandler, type TerminalShortcutCallbacks } from "./terminal-shortcuts";

function makeKeyEvent(init: KeyboardEventInit & { keyCode?: number }): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { cancelable: true, bubbles: true, ...init });
  if (typeof init.keyCode === "number") {
    Object.defineProperty(event, "keyCode", { configurable: true, value: init.keyCode });
  }
  return event;
}

function createCallbacks(overrides: Partial<TerminalShortcutCallbacks> = {}) {
  const callbacks: TerminalShortcutCallbacks = {
    hostOS: "macos",
    isComposing: () => false,
    hasSelection: () => false,
    getTabCount: () => 2,
    onClear: vi.fn(),
    onCopySelection: vi.fn(),
    onPaste: vi.fn(),
    onSelectAll: vi.fn(),
    onOpenSearch: vi.fn(),
    onCloseActiveTab: vi.fn(),
    onZoom: vi.fn(),
    ...overrides,
  };
  return callbacks;
}

describe("terminal-shortcuts arbitration (V2.1)", () => {
  it("macOS ⌘K clears terminal without opening command palette, while Ctrl+K passes through to shell", () => {
    const callbacks = createCallbacks({ hostOS: "macos" });
    const handler = createTerminalKeyEventHandler(callbacks);

    const cmdK = makeKeyEvent({ key: "k", metaKey: true });
    expect(handler(cmdK)).toBe(false);
    expect(cmdK.defaultPrevented).toBe(true);
    expect(callbacks.onClear).toHaveBeenCalledTimes(1);

    const ctrlK = makeKeyEvent({ key: "k", ctrlKey: true });
    expect(handler(ctrlK)).toBe(true);
    expect(ctrlK.defaultPrevented).toBe(false);
    expect(callbacks.onClear).toHaveBeenCalledTimes(1);
  });

  it("Windows/Linux Ctrl+C copies when selection exists and sends SIGINT (returns true) when empty", () => {
    let selected = true;
    const callbacks = createCallbacks({
      hostOS: "windows",
      hasSelection: () => selected,
    });
    const handler = createTerminalKeyEventHandler(callbacks);

    const copyEvt = makeKeyEvent({ key: "c", ctrlKey: true });
    expect(handler(copyEvt)).toBe(false);
    expect(copyEvt.defaultPrevented).toBe(true);
    expect(callbacks.onCopySelection).toHaveBeenCalledTimes(1);

    selected = false;
    const sigintEvt = makeKeyEvent({ key: "c", ctrlKey: true });
    expect(handler(sigintEvt)).toBe(true);
    expect(sigintEvt.defaultPrevented).toBe(false);
    expect(callbacks.onCopySelection).toHaveBeenCalledTimes(1);
  });

  it("lets Ctrl+` pass through cleanly to the shell now that bottom dock shortcut is removed", () => {
    for (const hostOS of ["macos", "windows", "linux"] as const) {
      const callbacks = createCallbacks({ hostOS });
      const handler = createTerminalKeyEventHandler(callbacks);
      const evt = makeKeyEvent({ key: "`", code: "Backquote", ctrlKey: true });
      expect(handler(evt)).toBe(true);
      expect(evt.defaultPrevented).toBe(false);
    }
  });

  it("supports ⌘+/⌘-/⌘0 (macOS) and Ctrl+=/Ctrl+-/Ctrl+0 (Win/Linux) font zoom", () => {
    const macCallbacks = createCallbacks({ hostOS: "macos" });
    const macHandler = createTerminalKeyEventHandler(macCallbacks);

    expect(macHandler(makeKeyEvent({ key: "=", code: "Equal", metaKey: true }))).toBe(false);
    expect(macHandler(makeKeyEvent({ key: "-", code: "Minus", metaKey: true }))).toBe(false);
    expect(macHandler(makeKeyEvent({ key: "0", code: "Digit0", metaKey: true }))).toBe(false);
    expect(macCallbacks.onZoom).toHaveBeenNthCalledWith(1, "in");
    expect(macCallbacks.onZoom).toHaveBeenNthCalledWith(2, "out");
    expect(macCallbacks.onZoom).toHaveBeenNthCalledWith(3, "reset");

    const winCallbacks = createCallbacks({ hostOS: "windows" });
    const winHandler = createTerminalKeyEventHandler(winCallbacks);
    expect(winHandler(makeKeyEvent({ key: "+", code: "Equal", ctrlKey: true, shiftKey: true }))).toBe(false);
    expect(winHandler(makeKeyEvent({ key: "-", code: "Minus", ctrlKey: true }))).toBe(false);
    expect(winHandler(makeKeyEvent({ key: "0", code: "Digit0", ctrlKey: true }))).toBe(false);
    expect(winCallbacks.onZoom).toHaveBeenNthCalledWith(1, "in");
    expect(winCallbacks.onZoom).toHaveBeenNthCalledWith(2, "out");
    expect(winCallbacks.onZoom).toHaveBeenNthCalledWith(3, "reset");
  });

  it("handles ⌘F/Ctrl+F search, Ctrl+W shell passthrough, macOS ⌘W multi-tab close, and IME bypass", () => {
    const callbacks = createCallbacks({ hostOS: "macos", getTabCount: () => 2 });
    const handler = createTerminalKeyEventHandler(callbacks);

    const cmdF = makeKeyEvent({ key: "f", metaKey: true });
    expect(handler(cmdF)).toBe(false);
    expect(callbacks.onOpenSearch).toHaveBeenCalledTimes(1);

    const ctrlW = makeKeyEvent({ key: "w", ctrlKey: true });
    expect(handler(ctrlW)).toBe(true);
    expect(callbacks.onCloseActiveTab).not.toHaveBeenCalled();

    const cmdW = makeKeyEvent({ key: "w", metaKey: true });
    expect(handler(cmdW)).toBe(false);
    expect(cmdW.defaultPrevented).toBe(true);
    expect(callbacks.onCloseActiveTab).toHaveBeenCalledTimes(1);

    // IME composing / keyCode 229 must NEVER fire shortcuts
    const imeCmdK = makeKeyEvent({ key: "k", metaKey: true, isComposing: true });
    expect(handler(imeCmdK)).toBe(true);
    expect(callbacks.onClear).not.toHaveBeenCalled();

    const ime229 = makeKeyEvent({ key: "=", code: "Equal", metaKey: true, keyCode: 229 });
    expect(handler(ime229)).toBe(true);
    expect(callbacks.onZoom).not.toHaveBeenCalled();
  });
});
