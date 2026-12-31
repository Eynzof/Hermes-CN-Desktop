// @vitest-environment jsdom
import { createStore } from "jotai";
import { themeAtom } from "@hermes/shared-ui";
import { registerInterfaceScaleShortcut } from "@/lib/interface-scale";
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

  it.each(["windows", "linux"] as const)("preserves shell Ctrl+W and consumes only Ctrl+Shift+W on %s", (hostOS) => {
    const callbacks = createCallbacks({ hostOS, getTabCount: () => 2 });
    const handler = createTerminalKeyEventHandler(callbacks);
    expect(handler(makeKeyEvent({ key: "w", ctrlKey: true }))).toBe(true);
    const close = makeKeyEvent({ key: "W", ctrlKey: true, shiftKey: true });
    expect(handler(close)).toBe(false);
    expect(close.defaultPrevented).toBe(true);
    expect(callbacks.onCloseActiveTab).toHaveBeenCalledTimes(1);
  });

  it.each(["macos", "windows", "linux"] as const)("keeps the last shell and routes clipboard and palette keys on %s", (hostOS) => {
    const mac = hostOS === "macos";
    const mod = mac ? { metaKey: true } : { ctrlKey: true };
    const callbacks = createCallbacks({ hostOS, getTabCount: () => 1, hasSelection: () => true });
    const handler = createTerminalKeyEventHandler(callbacks);
    const close = makeKeyEvent({ ...mod, key: "W", shiftKey: true });
    expect(handler(close)).toBe(false);
    expect(close.defaultPrevented).toBe(true);
    expect(callbacks.onCloseActiveTab).not.toHaveBeenCalled();
    const palette = makeKeyEvent({ ...mod, key: "P", shiftKey: true });
    expect(handler(palette)).toBe(false);
    expect(palette.defaultPrevented).toBe(false);
    expect(handler(makeKeyEvent({ ...mod, key: "c", shiftKey: !mac }))).toBe(false);
    expect(callbacks.onCopySelection).toHaveBeenCalledOnce();
    expect(handler(makeKeyEvent({ ...mod, key: "v", shiftKey: !mac }))).toBe(false);
    expect(callbacks.onPaste).toHaveBeenCalledOnce();
    expect(handler(makeKeyEvent({ ...mod, key: "a" }))).toBe(!mac);
    expect(callbacks.onSelectAll).toHaveBeenCalledTimes(mac ? 1 : 0);
    expect(handler(makeKeyEvent({ ...mod, key: "Unidentified", code: "NumpadAdd" }))).toBe(false);
    expect(callbacks.onZoom).toHaveBeenCalledWith("in");
  });

  it("handles ⌘F/Ctrl+F search, Ctrl+W shell passthrough, macOS ⌘⇧W multi-tab close, and IME bypass", () => {
    const callbacks = createCallbacks({ hostOS: "macos", getTabCount: () => 2 });
    const handler = createTerminalKeyEventHandler(callbacks);

    const cmdF = makeKeyEvent({ key: "f", metaKey: true });
    expect(handler(cmdF)).toBe(false);
    expect(callbacks.onOpenSearch).toHaveBeenCalledTimes(1);

    const ctrlW = makeKeyEvent({ key: "w", ctrlKey: true });
    expect(handler(ctrlW)).toBe(true);
    expect(callbacks.onCloseActiveTab).not.toHaveBeenCalled();

    expect(handler(makeKeyEvent({ key: "w", metaKey: true }))).toBe(true);
    const cmdW = makeKeyEvent({ key: "w", metaKey: true, shiftKey: true });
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

it.each(["windows", "macos"] as const)("delivers desktop zoom to xterm before app scaling on %s", (hostOS) => {
  const mac = hostOS === "macos";
  const mod = mac ? { metaKey: true } : { ctrlKey: true };
  const platform = vi.spyOn(navigator, "platform", "get").mockReturnValue(mac ? "MacIntel" : "Win32");
  vi.stubGlobal("__HERMES_RUNTIME__", { platform: "tauri" });
  const input = document.createElement("textarea");
  input.className = "xterm-helper-textarea";
  document.body.append(input);
  const store = createStore();
  const original = store.get(themeAtom);
  store.set(themeAtom, { ...original, scale: "md" });
  const unbind = registerInterfaceScaleShortcut(store);
  const callbacks = createCallbacks({ hostOS });
  input.addEventListener("keydown", createTerminalKeyEventHandler(callbacks));
  try {
    for (const key of ["+", "-", "0"]) {
      const event = makeKeyEvent({ ...mod, key, shiftKey: key === "+" });
      expect(input.dispatchEvent(event)).toBe(false);
      expect(store.get(themeAtom).scale).toBe("md");
    }
    expect(vi.mocked(callbacks.onZoom!).mock.calls).toEqual([["in"], ["out"], ["reset"]]);
    expect(window.dispatchEvent(makeKeyEvent({ key: "=", ...mod }))).toBe(false);
    expect(store.get(themeAtom).scale).toBe("lg");
  } finally {
    input.remove();
    unbind();
    platform.mockRestore();
    vi.unstubAllGlobals();
  }
});
