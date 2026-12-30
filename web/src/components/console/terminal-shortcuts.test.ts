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
    onToggleDock: vi.fn(),
    onCloseActiveTab: vi.fn(),
    ...overrides,
  };
  return callbacks;
}

describe("terminal-shortcuts arbitration (H277b)", () => {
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

  it("Ctrl+` toggles dock even while terminal is focused on all platforms", () => {
    for (const hostOS of ["macos", "windows", "linux"] as const) {
      const callbacks = createCallbacks({ hostOS });
      const handler = createTerminalKeyEventHandler(callbacks);
      const evt = makeKeyEvent({ key: "`", code: "Backquote", ctrlKey: true });
      expect(handler(evt)).toBe(false);
      expect(evt.defaultPrevented).toBe(true);
      expect(callbacks.onToggleDock).toHaveBeenCalledTimes(1);
    }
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

    const ime229 = makeKeyEvent({ key: "k", metaKey: true, keyCode: 229 });
    expect(handler(ime229)).toBe(true);
    expect(callbacks.onClear).not.toHaveBeenCalled();
  });
});
