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

  it("returns default 9-item (5 workbench + 2 shortcuts + 2 system) order with 产物库 before 看板", () => {
    expect(readRailNavOrder()).toEqual([
      "chats",
      "agents",
      "groups",
      "artifacts",
      "kanban",
      "shortcut:models",
      "shortcut:skills",
      "config",
      "advanced",
    ]);
    expect(readPinnedRailShortcuts()).toEqual([...RAIL_NAV_DEFAULT_PINNED_SHORTCUT_IDS]);
    expect(isDefaultRailNavOrder(readRailNavOrder())).toBe(true);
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
    expect(migrated.pinned).toEqual(["models", "skills"]);
    expect(migrated.order).toEqual([
      "chats",
      "groups",
      "agents",
      "kanban",
      "artifacts",
      "shortcut:models",
      "shortcut:skills",
      "config",
      "advanced",
    ]);
    expect(window.localStorage.getItem(RAIL_NAV_CONFIG_STORAGE_KEY)).not.toBeNull();
    expect(window.localStorage.getItem(RAIL_NAV_ORDER_STORAGE_KEY)).toBeNull();

    // Pure helper preserves custom order even when config was moved earlier.
    const mixedV1 = migrateV1RailNavOrder(["chats", "config", "agents", "groups", "kanban", "artifacts", "advanced"]);
    expect(mixedV1.order.indexOf("shortcut:models")).toBe(1);
    expect(mixedV1.order.indexOf("shortcut:skills")).toBe(2);
    expect(mixedV1.order.indexOf("config")).toBe(3);
  });

  it("supports pinning, unpinning, toggling shortcuts and notifying subscribers", () => {
    const listener = vi.fn();
    const unsub = subscribeRailNavConfigChanges(listener);
    try {
      pinRailShortcut("logs");
      expect(readPinnedRailShortcuts()).toEqual(["models", "skills", "logs"]);
      expect(readRailNavOrder()).toEqual([
        "chats",
        "agents",
        "groups",
        "artifacts",
        "kanban",
        "shortcut:models",
        "shortcut:skills",
        "shortcut:logs",
        "config",
        "advanced",
      ]);

      unpinRailShortcut("models");
      expect(readPinnedRailShortcuts()).toEqual(["skills", "logs"]);
      expect(readRailNavOrder()).not.toContain("shortcut:models");

      toggleRailShortcut("logs");
      expect(readPinnedRailShortcuts()).toEqual(["skills"]);

      toggleRailShortcut("models");
      expect(readPinnedRailShortcuts()).toEqual(["skills", "models"]);
      expect(listener).toHaveBeenCalledTimes(4);
    } finally {
      unsub();
    }
  });

  it("places mobile-access right after im in PINNABLE_RAIL_SHORTCUT_IDS under Config and supports pinning it", () => {
    const imIdx = PINNABLE_RAIL_SHORTCUT_IDS.indexOf("im");
    expect(imIdx).toBeGreaterThanOrEqual(0);
    expect(PINNABLE_RAIL_SHORTCUT_IDS[imIdx + 1]).toBe("mobile-access");

    pinRailShortcut("mobile-access");
    expect(readPinnedRailShortcuts()).toEqual(["models", "skills", "mobile-access"]);
    expect(readRailNavOrder()).toContain("shortcut:mobile-access");

    unpinRailShortcut("mobile-access");
    expect(readPinnedRailShortcuts()).toEqual(["models", "skills"]);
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
    // Default 5 workbench + 2 shortcuts + 2 system -> dividers before index 5 and index 7.
    const dividerIndices = RAIL_NAV_DEFAULT_ORDER.flatMap((_, idx) =>
      shouldShowRailGroupDividerBefore(RAIL_NAV_DEFAULT_ORDER, idx) ? [idx] : [],
    );
    expect(dividerIndices).toEqual([5, 7]);

    // Unpinning all shortcuts leaves a single divider between workbench and system.
    unpinRailShortcut("models");
    unpinRailShortcut("skills");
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
