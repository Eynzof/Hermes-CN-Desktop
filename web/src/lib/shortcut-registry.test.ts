// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import {
  getRegisteredShortcutIds,
  getRegisteredShortcuts,
  getShortcutHint,
  getShortcutRegistryVersion,
  registerEscapeHandler,
  registerGlobalShortcut,
  subscribeShortcutRegistry,
} from "./shortcut-registry";

describe("shortcut-registry metadata extensions (1.14)", () => {
  it("stores label/group/keys metadata, resolves platform hints, and notifies subscribers", () => {
    const onChange = vi.fn();
    const unsubSub = subscribeShortcutRegistry(onChange);
    const v0 = getShortcutRegistryVersion();

    const unsub1 = registerGlobalShortcut({
      id: "panel.sidebar-toggle",
      label: "折叠 / 展开侧边栏",
      group: "panels",
      keys: { mac: "⌘\\", other: "Ctrl+\\" },
      priority: 70,
      handler: () => false,
    });
    const unsub2 = registerGlobalShortcut({
      id: "command-palette.toggle",
      priority: 100,
      handler: () => false,
    });
    const unsub3 = registerGlobalShortcut({
      id: "legacy.unlabeled",
      handler: () => false,
    });

    try {
      expect(getShortcutRegistryVersion()).toBeGreaterThan(v0);
      expect(onChange).toHaveBeenCalledTimes(3);
      expect(getRegisteredShortcutIds()).toEqual([
        "command-palette.toggle",
        "panel.sidebar-toggle",
        "legacy.unlabeled",
      ]);

      const shortcuts = getRegisteredShortcuts();
      expect(shortcuts.find((s) => s.id === "panel.sidebar-toggle")).toMatchObject({
        label: "折叠 / 展开侧边栏",
        group: "panels",
        keys: { mac: "⌘\\", other: "Ctrl+\\" },
      });
      // Legacy built-in ID gets enriched automatically even without inline metadata
      expect(shortcuts.find((s) => s.id === "command-palette.toggle")).toMatchObject({
        label: "打开命令面板与快速搜索",
        group: "navigation",
        keys: { mac: "⌘K", other: "Ctrl+K" },
      });
      expect(shortcuts.find((s) => s.id === "legacy.unlabeled")?.keys).toBeUndefined();

      expect(getShortcutHint("panel.sidebar-toggle", { isMac: true })).toBe("⌘\\");
      expect(getShortcutHint("panel.sidebar-toggle", { isMac: false })).toBe("Ctrl+\\");
      expect(getShortcutHint("command-palette.toggle", { isMac: true })).toBe("⌘K");
      expect(getShortcutHint("legacy.unlabeled", { isMac: true })).toBeNull();
      expect(getShortcutHint("missing.id", { isMac: true })).toBeNull();
    } finally {
      unsub1();
      unsub2();
      unsub3();
      unsubSub();
    }

    expect(getRegisteredShortcuts()).toEqual([]);
  });

  it("P0-2 & P2-2: ignores already-defaultPrevented events and lists registered shortcuts in registration order", () => {
    const handler = vi.fn();
    const unsubBack = registerGlobalShortcut({
      id: "nav.history-back",
      label: "返回上一页",
      group: "navigation",
      keys: { mac: "⌘[", other: "Alt+←" },
      priority: 60,
      handler,
    });
    const unsubForward = registerGlobalShortcut({
      id: "nav.history-forward",
      label: "前进到下一页",
      group: "navigation",
      keys: { mac: "⌘]", other: "Alt+→" },
      priority: 60,
      handler,
    });

    try {
      // Registration order preserved (Back before Forward) despite equal-priority LIFO dispatch
      expect(getRegisteredShortcuts().map((s) => s.id)).toEqual([
        "nav.history-back",
        "nav.history-forward",
      ]);

      // Already-prevented event (e.g. consumed by Radix menu or search input) must not fire registry handlers
      const prevented = new KeyboardEvent("keydown", { key: "Escape", cancelable: true });
      prevented.preventDefault();
      window.dispatchEvent(prevented);
      expect(handler).not.toHaveBeenCalled();
    } finally {
      unsubBack();
      unsubForward();
    }
  });

  it("layers registerEscapeHandler by priority, skips IME composition, and halts lower priorities when consumed", () => {
    const order: string[] = [];
    const low = vi.fn(() => {
      order.push("low");
      return true;
    });
    const high = vi.fn((event: KeyboardEvent) => {
      order.push("high");
      event.preventDefault();
      return true;
    });

    const unsubLow = registerEscapeHandler({ id: "test.esc-low", priority: -100, allowInEditable: true, handler: low });
    const unsubHigh = registerEscapeHandler({ id: "test.esc-high", priority: 10, allowInEditable: true, handler: high });

    try {
      // IME composing Escape must be ignored completely
      const imeEvent = new KeyboardEvent("keydown", { key: "Escape", cancelable: true, keyCode: 229 });
      window.dispatchEvent(imeEvent);
      expect(high).not.toHaveBeenCalled();
      expect(low).not.toHaveBeenCalled();

      // Higher priority consumes Escape -> lower priority does NOT run
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
      expect(order).toEqual(["high"]);
      expect(low).not.toHaveBeenCalled();

      // After higher priority unregisters, lowest priority fallback fires
      unsubHigh();
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
      expect(order).toEqual(["high", "low"]);
    } finally {
      unsubHigh();
      unsubLow();
    }
  });
});
