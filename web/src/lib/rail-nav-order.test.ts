// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import {
  RAIL_NAV_DEFAULT_ORDER,
  RAIL_NAV_ORDER_STORAGE_KEY,
  __resetRailNavOrderForTests,
  isDefaultRailNavOrder,
  normalizeRailNavOrder,
  readRailNavOrder,
  reorderRailNavIds,
  resetRailNavOrder,
  shouldShowRailGroupDividerBefore,
  writeRailNavOrder,
} from "./rail-nav-order";

describe("rail-nav-order", () => {
  afterEach(() => {
    __resetRailNavOrderForTests();
  });

  it("returns default 8-item order when storage is empty", () => {
    expect(readRailNavOrder()).toEqual([
      "chats",
      "agents",
      "groups",
      "projects",
      "kanban",
      "artifacts",
      "config",
      "advanced",
    ]);
    expect(isDefaultRailNavOrder(readRailNavOrder())).toBe(true);
  });

  it("persists reordered items to localStorage and resets cleanly", () => {
    const reordered = reorderRailNavIds(RAIL_NAV_DEFAULT_ORDER, "kanban", "agents");
    expect(reordered).toEqual([
      "chats",
      "kanban",
      "agents",
      "groups",
      "projects",
      "artifacts",
      "config",
      "advanced",
    ]);

    writeRailNavOrder(reordered!);
    expect(window.localStorage.getItem(RAIL_NAV_ORDER_STORAGE_KEY)).not.toBeNull();
    expect(readRailNavOrder()).toEqual(reordered);
    expect(isDefaultRailNavOrder(readRailNavOrder())).toBe(false);

    const restored = resetRailNavOrder();
    expect(restored).toEqual(RAIL_NAV_DEFAULT_ORDER);
    expect(window.localStorage.getItem(RAIL_NAV_ORDER_STORAGE_KEY)).toBeNull();
    expect(readRailNavOrder()).toEqual(RAIL_NAV_DEFAULT_ORDER);
  });

  it("normalizes corrupted, duplicate, or partial persisted orders", () => {
    expect(normalizeRailNavOrder(["config", "chats", "config", "unknown"])).toEqual([
      "config",
      "chats",
      "agents",
      "groups",
      "projects",
      "kanban",
      "artifacts",
      "advanced",
    ]);
    expect(normalizeRailNavOrder("not-an-array")).toEqual(RAIL_NAV_DEFAULT_ORDER);
  });

  it("renders group divider before system section only when workbench and system groups remain partitioned", () => {
    expect(shouldShowRailGroupDividerBefore(RAIL_NAV_DEFAULT_ORDER, 6)).toBe(true);
    expect(shouldShowRailGroupDividerBefore(RAIL_NAV_DEFAULT_ORDER, 5)).toBe(false);
    expect(shouldShowRailGroupDividerBefore(RAIL_NAV_DEFAULT_ORDER, 7)).toBe(false);

    // Mixed order disables the fixed section divider.
    const mixed = reorderRailNavIds(RAIL_NAV_DEFAULT_ORDER, "config", "chats")!;
    for (let i = 0; i < mixed.length; i += 1) {
      expect(shouldShowRailGroupDividerBefore(mixed, i)).toBe(false);
    }
  });
});
