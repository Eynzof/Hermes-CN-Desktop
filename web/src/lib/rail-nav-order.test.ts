// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  PINNABLE_RAIL_SHORTCUT_IDS,
  RAIL_NAV_CONFIG_STORAGE_KEY,
  RAIL_NAV_DEFAULT_ORDER,
  RAIL_NAV_DEFAULT_PINNED_SHORTCUT_IDS,
  RAIL_NAV_ORDER_STORAGE_KEY,
  __resetRailNavOrderForTests,
  isDefaultRailNavOrder,
  migrateV1RailNavOrder,
  normalizeRailNavOrder,
  pinRailShortcut,
  readPinnedRailShortcuts,
  readRailNavConfig,
  readRailNavOrder,
  reorderRailNavIds,
  resetRailNavOrder,
  shouldShowRailGroupDividerBefore,
  subscribeRailNavConfigChanges,
  toggleRailShortcut,
  unpinRailShortcut,
  writeRailNavOrder,
} from "./rail-nav-order";

describe("rail-nav-order (Scheme A + v1->v2 migration + pin/unpin)", () => {
  afterEach(() => {
    __resetRailNavOrderForTests();
  });

  it("returns default 12-item (5 workbench + 5 shortcuts + 2 system) order with 产物库 before 看板", () => {
    expect(readRailNavOrder()).toEqual([
      "chats",
      "agents",
      "groups",
      "artifacts",
      "kanban",
      "shortcut:models",
      "shortcut:skills",
      "shortcut:im",
      "shortcut:profiles",
      "shortcut:mcp",
      "config",
      "advanced",
    ]);
    expect(readPinnedRailShortcuts()).toEqual(["models", "skills", "im", "profiles", "mcp"]);
    expect(readPinnedRailShortcuts()).toEqual([...RAIL_NAV_DEFAULT_PINNED_SHORTCUT_IDS]);
    expect(isDefaultRailNavOrder(readRailNavOrder())).toBe(true);
  });

  it("preserves existing customized v2 localStorage config without injecting new factory defaults", () => {
    const customV2 = {
      version: 2,
      order: [
        "chats",
        "agents",
        "groups",
        "artifacts",
        "kanban",
        "shortcut:models",
        "shortcut:logs",
        "config",
        "advanced",
      ],
      pinned: ["models", "logs"],
    };
    window.localStorage.setItem(RAIL_NAV_CONFIG_STORAGE_KEY, JSON.stringify(customV2));

    const loaded = readRailNavConfig();
    expect(loaded.pinned).toEqual(["models", "logs"]);
    expect(loaded.order).toEqual(customV2.order);
    expect(isDefaultRailNavOrder(loaded.order)).toBe(false);

    // Users who explicitly unpinned every shortcut also stay empty on upgrade.
    const emptyPinnedV2 = {
      version: 2,
      order: ["chats", "agents", "groups", "artifacts", "kanban", "config", "advanced"],
      pinned: [],
    };
    window.localStorage.setItem(RAIL_NAV_CONFIG_STORAGE_KEY, JSON.stringify(emptyPinnedV2));
    expect(readPinnedRailShortcuts()).toEqual([]);
    expect(readRailNavOrder()).toEqual(emptyPinnedV2.order);

    // Explicit reset restores the 5-item v1.1.0 factory default.
    expect(resetRailNavOrder()).toEqual(RAIL_NAV_DEFAULT_ORDER);
    expect(readPinnedRailShortcuts()).toEqual(["models", "skills", "im", "profiles", "mcp"]);
  });

  it("persists reordered items to v2 localStorage and resets cleanly", () => {
    const reordered = reorderRailNavIds(RAIL_NAV_DEFAULT_ORDER, "kanban", "agents");
    expect(reordered).toEqual([
      "chats",
      "kanban",
      "agents",
      "groups",
      "artifacts",
      "shortcut:models",
      "shortcut:skills",
      "shortcut:im",
      "shortcut:profiles",
      "shortcut:mcp",
      "config",
      "advanced",
    ]);

    writeRailNavOrder(reordered!);
    expect(window.localStorage.getItem(RAIL_NAV_CONFIG_STORAGE_KEY)).not.toBeNull();
    expect(window.localStorage.getItem(RAIL_NAV_ORDER_STORAGE_KEY)).toBeNull();
    expect(readRailNavOrder()).toEqual(reordered);
    expect(isDefaultRailNavOrder(readRailNavOrder())).toBe(false);

    const restored = resetRailNavOrder();
    expect(restored).toEqual(RAIL_NAV_DEFAULT_ORDER);
    expect(window.localStorage.getItem(RAIL_NAV_CONFIG_STORAGE_KEY)).toBeNull();
    expect(readRailNavOrder()).toEqual(RAIL_NAV_DEFAULT_ORDER);
  });

  it("migrates legacy v1 custom order to v2 while preserving drag order and inserting default shortcuts before system items", () => {
    const legacyV1 = ["chats", "groups", "agents", "projects", "kanban", "artifacts", "config", "advanced"];
    window.localStorage.setItem(RAIL_NAV_ORDER_STORAGE_KEY, JSON.stringify(legacyV1));

    const migrated = readRailNavConfig();
    expect(migrated.version).toBe(2);
    expect(migrated.pinned).toEqual(["models", "skills", "im", "profiles", "mcp"]);
    expect(migrated.order).toEqual([
      "chats",
      "groups",
      "agents",
      "kanban",
      "artifacts",
      "shortcut:models",
      "shortcut:skills",
      "shortcut:im",
      "shortcut:profiles",
      "shortcut:mcp",
      "config",
      "advanced",
    ]);
    expect(window.localStorage.getItem(RAIL_NAV_CONFIG_STORAGE_KEY)).not.toBeNull();
    expect(window.localStorage.getItem(RAIL_NAV_ORDER_STORAGE_KEY)).toBeNull();

    // Pure helper preserves custom order even when config was moved earlier.
    const mixedV1 = migrateV1RailNavOrder(["chats", "config", "agents", "groups", "kanban", "artifacts", "advanced"]);
    expect(mixedV1.order.indexOf("shortcut:models")).toBe(1);
    expect(mixedV1.order.indexOf("shortcut:skills")).toBe(2);
    expect(mixedV1.order.indexOf("shortcut:im")).toBe(3);
    expect(mixedV1.order.indexOf("shortcut:profiles")).toBe(4);
    expect(mixedV1.order.indexOf("shortcut:mcp")).toBe(5);
    expect(mixedV1.order.indexOf("config")).toBe(6);
  });

  it("supports pinning, unpinning, toggling shortcuts and notifying subscribers", () => {
    const listener = vi.fn();
    const unsub = subscribeRailNavConfigChanges(listener);
    try {
      pinRailShortcut("logs");
      expect(readPinnedRailShortcuts()).toEqual(["models", "skills", "im", "profiles", "mcp", "logs"]);
      expect(readRailNavOrder()).toEqual([
        "chats",
        "agents",
        "groups",
        "artifacts",
        "kanban",
        "shortcut:models",
        "shortcut:skills",
        "shortcut:im",
        "shortcut:profiles",
        "shortcut:mcp",
        "shortcut:logs",
        "config",
        "advanced",
      ]);

      unpinRailShortcut("models");
      expect(readPinnedRailShortcuts()).toEqual(["skills", "im", "profiles", "mcp", "logs"]);
      expect(readRailNavOrder()).not.toContain("shortcut:models");

      toggleRailShortcut("logs");
      expect(readPinnedRailShortcuts()).toEqual(["skills", "im", "profiles", "mcp"]);

      toggleRailShortcut("models");
      expect(readPinnedRailShortcuts()).toEqual(["skills", "im", "profiles", "mcp", "models"]);
      expect(listener).toHaveBeenCalledTimes(4);
    } finally {
      unsub();
    }
  });

  it("places wiki right after memory, computer-use right after browser, and mobile-access right after im in PINNABLE_RAIL_SHORTCUT_IDS", () => {
    const memoryIdx = PINNABLE_RAIL_SHORTCUT_IDS.indexOf("memory");
    expect(memoryIdx).toBeGreaterThanOrEqual(0);
    expect(PINNABLE_RAIL_SHORTCUT_IDS[memoryIdx + 1]).toBe("wiki");

    pinRailShortcut("wiki");
    expect(readPinnedRailShortcuts()).toEqual(["models", "skills", "im", "profiles", "mcp", "wiki"]);
    expect(readRailNavOrder()).toContain("shortcut:wiki");

    unpinRailShortcut("wiki");
    expect(readPinnedRailShortcuts()).toEqual(["models", "skills", "im", "profiles", "mcp"]);

    const browserIdx = PINNABLE_RAIL_SHORTCUT_IDS.indexOf("browser");
    expect(browserIdx).toBeGreaterThanOrEqual(0);
    expect(PINNABLE_RAIL_SHORTCUT_IDS[browserIdx + 1]).toBe("computer-use");

    pinRailShortcut("computer-use");
    expect(readPinnedRailShortcuts()).toEqual(["models", "skills", "im", "profiles", "mcp", "computer-use"]);
    unpinRailShortcut("computer-use");

    const imIdx = PINNABLE_RAIL_SHORTCUT_IDS.indexOf("im");
    expect(imIdx).toBeGreaterThanOrEqual(0);
    expect(PINNABLE_RAIL_SHORTCUT_IDS[imIdx + 1]).toBe("mobile-access");

    pinRailShortcut("mobile-access");
    expect(readPinnedRailShortcuts()).toEqual(["models", "skills", "im", "profiles", "mcp", "mobile-access"]);
    expect(readRailNavOrder()).toContain("shortcut:mobile-access");

    unpinRailShortcut("mobile-access");
    expect(readPinnedRailShortcuts()).toEqual(["models", "skills", "im", "profiles", "mcp"]);
  });

  it("normalizes corrupted, duplicate, or legacy persisted orders by dropping stale projects item", () => {
    expect(normalizeRailNavOrder(["config", "chats", "projects", "config", "unknown"])).toEqual([
      "config",
      "chats",
      "agents",
      "groups",
      "artifacts",
      "kanban",
      "advanced",
    ]);
    expect(normalizeRailNavOrder("not-an-array")).toEqual(RAIL_NAV_DEFAULT_ORDER);
  });

  it("renders group dividers at zone boundaries only when workbench, shortcut, and system zones stay cleanly partitioned", () => {
    // Default 5 workbench + 5 shortcuts + 2 system -> dividers before index 5 and index 10.
    const dividerIndices = RAIL_NAV_DEFAULT_ORDER.flatMap((_, idx) =>
      shouldShowRailGroupDividerBefore(RAIL_NAV_DEFAULT_ORDER, idx) ? [idx] : [],
    );
    expect(dividerIndices).toEqual([5, 10]);

    // Unpinning all shortcuts leaves a single divider between workbench and system.
    for (const id of RAIL_NAV_DEFAULT_PINNED_SHORTCUT_IDS) {
      unpinRailShortcut(id);
    }
    const noShortcutOrder = readRailNavOrder();
    expect(
      noShortcutOrder.flatMap((_, idx) =>
        shouldShowRailGroupDividerBefore(noShortcutOrder, idx) ? [idx] : [],
      ),
    ).toEqual([5]);

    // Mixed cross-zone order hides dividers cleanly.
    const mixed = reorderRailNavIds(RAIL_NAV_DEFAULT_ORDER, "config", "chats")!;
    for (let i = 0; i < mixed.length; i += 1) {
      expect(shouldShowRailGroupDividerBefore(mixed, i)).toBe(false);
    }
  });
});
