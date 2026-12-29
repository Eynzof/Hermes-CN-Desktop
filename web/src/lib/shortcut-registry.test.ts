// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import {
  getRegisteredShortcutIds,
  getRegisteredShortcuts,
  getShortcutHint,
  getShortcutRegistryVersion,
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
});
