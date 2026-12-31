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

  it("rejects dragging Zone 0/Zone 2 items and persists Zone 1 shortcut reordering to v2 localStorage", () => {
    // Zone 0 (workbench) and Zone 2 (system) items are locked and cannot be dragged or crossed.
    expect(reorderRailNavIds(RAIL_NAV_DEFAULT_ORDER, "kanban", "agents")).toBeNull();
    expect(reorderRailNavIds(RAIL_NAV_DEFAULT_ORDER, "config", "chats")).toBeNull();
    expect(reorderRailNavIds(RAIL_NAV_DEFAULT_ORDER, "advanced", "config")).toBeNull();
    expect(reorderRailNavIds(RAIL_NAV_DEFAULT_ORDER, "shortcut:profiles", "config")).toBeNull();
    expect(reorderRailNavIds(RAIL_NAV_DEFAULT_ORDER, "shortcut:models", "artifacts")).toBeNull();

    // Zone 1 shortcuts reorder cleanly within the middle zone.
    const reordered = reorderRailNavIds(RAIL_NAV_DEFAULT_ORDER, "shortcut:mcp", "shortcut:models");
    expect(reordered).toEqual([
      "chats",
      "agents",
      "groups",
      "artifacts",
      "kanban",
      "shortcut:mcp",
      "shortcut:models",
      "shortcut:skills",
      "shortcut:im",
      "shortcut:profiles",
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

  it("migrates legacy v1 custom order to strict 3-zone v2 layout with default shortcuts between workbench and system", () => {
    const legacyV1 = ["chats", "groups", "agents", "projects", "kanban", "artifacts", "config", "advanced"];
    window.localStorage.setItem(RAIL_NAV_ORDER_STORAGE_KEY, JSON.stringify(legacyV1));

    const migrated = readRailNavConfig();
    expect(migrated.version).toBe(2);
    expect(migrated.pinned).toEqual(["models", "skills", "im", "profiles", "mcp"]);
    expect(migrated.order).toEqual(RAIL_NAV_DEFAULT_ORDER);
    expect(window.localStorage.getItem(RAIL_NAV_ORDER_STORAGE_KEY)).toBeNull();

    // Pure helper enforces 3-zone partitioning even when config was moved earlier in legacy v1.
    const mixedV1 = migrateV1RailNavOrder(["chats", "config", "agents", "groups", "kanban", "artifacts", "advanced"]);
    expect(mixedV1.order).toEqual(RAIL_NAV_DEFAULT_ORDER);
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

  it("excludes retired shortcut:wiki (promoted to Level-1) and keeps computer-use after browser and mobile-access after im", () => {
    expect((PINNABLE_RAIL_SHORTCUT_IDS as readonly string[]).includes("wiki")).toBe(false);

    // Persisted legacy shortcut:wiki is stripped automatically without affecting other shortcuts.
    window.localStorage.setItem(
      RAIL_NAV_CONFIG_STORAGE_KEY,
      JSON.stringify({
        version: 2,
        order: [
          "chats",
          "agents",
          "groups",
          "artifacts",
          "kanban",
          "shortcut:models",
          "shortcut:wiki",
          "shortcut:mcp",
          "config",
          "advanced",
        ],
        pinned: ["models", "wiki", "mcp"],
      }),
    );
    expect(readPinnedRailShortcuts()).toEqual(["models", "mcp"]);
    expect(readRailNavOrder()).not.toContain("shortcut:wiki");

    __resetRailNavOrderForTests();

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

  it("auto-heals corrupted, duplicate, or cross-zone mixed persisted orders back into 3 locked zones", () => {
    expect(
      normalizeRailNavOrder([
        "config",
        "chats",
        "shortcut:profiles",
        "projects",
        "advanced",
        "shortcut:models",
        "config",
        "unknown",
      ]),
    ).toEqual([
      "chats",
      "agents",
      "groups",
      "artifacts",
      "kanban",
      "shortcut:profiles",
      "shortcut:models",
      "config",
      "advanced",
    ]);

    // Specifically restores both dividers when a shortcut was historically dragged between config and advanced.
    window.localStorage.setItem(
      RAIL_NAV_CONFIG_STORAGE_KEY,
      JSON.stringify({
        version: 2,
        order: [
          "chats",
          "agents",
          "groups",
          "artifacts",
          "kanban",
          "shortcut:models",
          "shortcut:skills",
          "shortcut:im",
          "shortcut:mcp",
          "config",
          "shortcut:profiles",
          "advanced",
        ],
        pinned: ["models", "skills", "im", "mcp", "profiles"],
      }),
    );
    const healed = readRailNavOrder();
    expect(healed).toEqual([
      "chats",
      "agents",
      "groups",
      "artifacts",
      "kanban",
      "shortcut:models",
      "shortcut:skills",
      "shortcut:im",
      "shortcut:mcp",
      "shortcut:profiles",
      "config",
      "advanced",
    ]);
    expect(
      healed.flatMap((_, idx) => (shouldShowRailGroupDividerBefore(healed, idx) ? [idx] : [])),
    ).toEqual([5, 10]);

    expect(normalizeRailNavOrder("not-an-array")).toEqual(RAIL_NAV_DEFAULT_ORDER);
  });

  it("renders group dividers at zone boundaries for 3 zones (or 1 divider when middle shortcut zone is empty)", () => {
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

    // Raw unnormalized mixed array still reports false if passed directly.
    const syntheticMixed = [
      "config",
      "chats",
      "agents",
      "groups",
      "artifacts",
      "kanban",
      "advanced",
    ] as const;
    for (let i = 0; i < syntheticMixed.length; i += 1) {
      expect(shouldShowRailGroupDividerBefore(syntheticMixed, i)).toBe(false);
    }
  });
});
