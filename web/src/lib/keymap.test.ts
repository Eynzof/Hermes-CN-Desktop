// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { actionChords, ariaShortcut, KEY_ACTIONS, matchesAction, type KeyAction } from "./keymap";
import { getShortcutHint, hasBlockingOverlay, registerEscapeHandler, registerGlobalShortcut } from "./shortcut-registry";
import { isImeComposingKeyboardEvent } from "./shortcut-keys";
import { translateConfigField } from "./config-translations";
import { isDevtoolsShortcut } from "./tauri-bridge";

type Scope = KeyAction["scope"];

// Each context includes all active scopes. A pinned board consumes Alt+Arrow before history,
// and chat.turns is suspended while find.next owns Mod+G.
const contexts: Scope[][] = [
  ["global", "terminal"],
  ["global", "app", "history", "chat", "composer"],
  ["global", "app", "history", "find", "composer"],
  ["global", "app", "history", "chat", "editor"],
  ["global", "app", "history", "find", "editor"],
  ["global", "app", "pinned-board"],
];

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

describe("static keymap", () => {
  it.each(["macos", "windows", "linux"] as const)("has no overlapping assignments on %s", (os) => {
    expect(new Set(KEY_ACTIONS.map(({ id }) => id)).size).toBe(KEY_ACTIONS.length);
    for (const item of KEY_ACTIONS) expect(contexts.flat()).toContain(item.scope);
    for (const scopes of contexts) {
      const assigned = new Map<string, string>();
      for (const action of KEY_ACTIONS.filter((item) => scopes.includes(item.scope))) {
        for (const chord of actionChords(action, os)) {
          const key = chord.split("+").sort().join("+").toLowerCase();
          expect(assigned.get(key), [os, chord, assigned.get(key), action.id].join(" ")).toBeUndefined();
          assigned.set(key, action.id);
        }
      }
    }
  });

  it("provides hints even when routes have never been mounted", () => {
    expect(getShortcutHint("chat.find", { isMac: true })).toBe("⌘F");
    expect(getShortcutHint("chat.toggle-preview", { isMac: false })).toBe("Ctrl+B");
    expect(ariaShortcut("notifications-inbox.toggle", "windows")).toBe("Control+Shift+A");
    expect(ariaShortcut("panel.sidebar-toggle", "macos")).toBe("Meta+\\");
    expect(translateConfigField("voice.record_key", "")).toBe("录音快捷键（仅命令行终端模式生效）");
  });

  it.each(["Win32", "MacIntel", "Linux"])("matches the DevTools listener exactly on %s", (platform) => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue(platform);
    const mac = platform === "MacIntel";
    const windows = { key: "I", ctrlKey: true, shiftKey: true };
    const apple = { key: "i", metaKey: true, altKey: true };
    const valid = mac ? apple : windows;
    const devtools = (init: KeyboardEventInit) => isDevtoolsShortcut(new KeyboardEvent("keydown", init));
    expect(devtools(windows)).toBe(!mac);
    expect(devtools(apple)).toBe(mac);
    expect(devtools({ key: "F12" })).toBe(true);
    expect(devtools({ key: "F12", shiftKey: true })).toBe(false);
    expect(devtools({ key: "F12", isComposing: true })).toBe(false);
    expect(devtools({ ...valid, isComposing: true })).toBe(false);
    expect(devtools({ ...valid, keyCode: 229 })).toBe(false);
    expect(devtools({ ...valid, ctrlKey: true, metaKey: true })).toBe(false);
    expect(devtools({ ...valid, shiftKey: true, altKey: true })).toBe(false);
    expect(devtools({ ...valid, key: "A", altKey: false, shiftKey: true })).toBe(false);
    expect(matchesAction("notifications-inbox.toggle", valid)).toBe(false);
  });

  it("cancels every handled Windows chord, and excludes Tauri navigation in a browser", () => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
    const send = (key: string, shiftKey = false, ctrlKey = true) => {
      const event = new KeyboardEvent("keydown", { key, shiftKey, ctrlKey, cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    const unbind = KEY_ACTIONS.filter(({ scope }) => scope !== "terminal").map(({ id }) =>
      registerGlobalShortcut({ actionId: id, handler: () => true }),
    );
    try {
      for (const key of ["1", "2", "3", "4", "5"]) expect(send(key)).toBe(false);
      vi.stubGlobal("__HERMES_RUNTIME__", { platform: "tauri" });
      for (const key of ["1", "2", "3", "4", "5", ".", "l", "j", "ArrowDown", "u", "/", "\\"]) {
        expect(send(key), key).toBe(true);
      }
      for (const key of ["W", "A", "C", "E", "I"]) expect(send(key, true), key).toBe(true);
      expect(send("F12", false, false)).toBe(true);
      expect(send("?", true, false)).toBe(true);
      expect(send("w")).toBe(false);
    } finally {
      unbind.forEach((dispose) => dispose());
    }
  });

  it("recognizes both native and React WebKit composition sentinels", () => {
    for (const event of [{ isComposing: true }, { keyCode: 229 }, { key: "Process" }]) {
      expect(isImeComposingKeyboardEvent(event)).toBe(true);
      expect(isImeComposingKeyboardEvent({ keyCode: 0, nativeEvent: event })).toBe(true);
    }
  });

  it("only allows the empty typing policy on empty drafts and non-editor controls", () => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
    const jump = vi.fn(() => true);
    const unbind = registerGlobalShortcut({ actionId: "chat.latest", handler: jump });
    try {
      const editor = document.createElement("div");
      editor.setAttribute("contenteditable", "true");
      document.body.append(editor);
      const send = () => editor.dispatchEvent(new KeyboardEvent("keydown", {
        key: "ArrowDown", ctrlKey: true, bubbles: true, cancelable: true,
      }));
      editor.innerHTML = "<b>草稿</b>";
      expect(send()).toBe(true);
      editor.innerHTML = "<br>";
      expect(send()).toBe(false);
      editor.className = "cm-content";
      expect(send()).toBe(true);
      expect(jump).toHaveBeenCalledOnce();
    } finally {
      unbind();
    }
  });

  it("closes a nested menu before its dialog without allowing a second layer through", () => {
    document.body.innerHTML = '<div role="dialog" id="outer"><div role="menu" id="inner"></div></div>';
    const closed: string[] = [];
    const unbind = ["outer", "inner"].map((id) => registerEscapeHandler({
      id, overlay: "#" + id, priority: id === "outer" ? 30 : 90,
      handler: () => {
        const node = document.getElementById(id);
        if (!node) return false;
        closed.push(id);
        node.remove();
        return true;
      },
    }));
    try {
      expect(hasBlockingOverlay("#outer")).toBe(true);
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
      expect(closed).toEqual(["inner"]);
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
      expect(closed).toEqual(["inner", "outer"]);
    } finally {
      unbind.forEach((dispose) => dispose());
    }
  });

  it("ignores hidden ancestors and lets just the foreground Escape handler dismiss", () => {
    document.body.innerHTML = '<div hidden><div role="dialog"></div></div>' +
      '<div aria-hidden="true"><div role="menu"></div></div><div inert><dialog open></dialog></div>';
    expect(hasBlockingOverlay()).toBe(false);
    const order: string[] = [];
    const low = registerEscapeHandler({ id: "stop", priority: -100, handler: () => { order.push("stop"); return true; } });
    const top = registerEscapeHandler({
      id: "menu", priority: 90, capture: true, overlay: "#top",
      handler: () => {
        const menu = document.getElementById("top");
        if (!menu) return false;
        order.push("menu");
        menu.remove();
        return true;
      },
    });
    const escape = () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
    try {
      for (const id of ["mermaid-preview-canvas", "page-renderer-root", "artifact-slides-renderer"]) {
        const el = document.createElement("div");
        el.dataset.testid = id;
        el.dataset.fullscreen = "true";
        document.body.append(el);
        expect(hasBlockingOverlay()).toBe(true);
        escape();
        expect(order).toEqual([]);
        el.remove();
      }
      document.body.insertAdjacentHTML("beforeend", '<div role="menu" id="top"></div>');
      expect(escape()).toBe(false);
      expect(order).toEqual(["menu"]);
      expect(escape()).toBe(false);
      expect(order).toEqual(["menu", "stop"]);
    } finally {
      low();
      top();
    }
  });
});
