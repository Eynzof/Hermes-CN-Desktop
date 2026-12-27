// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import {
  __resetWorkbenchSessionOrderForTests,
  applyGroupSessionOrder,
  hasCustomGroupOrder,
  pruneWorkbenchSessionOrderMap,
  readWorkbenchSessionOrderMap,
  reorderGroupSessionIds,
  resetGroupSessionOrder,
  saveGroupSessionOrder,
} from "./workbench-session-order";

afterEach(() => {
  __resetWorkbenchSessionOrderForTests();
});

describe("workbench-session-order", () => {
  it("persists per-group custom order and inserts new sessions at the top", () => {
    let map = readWorkbenchSessionOrderMap();
    expect(map).toEqual({});

    map = saveGroupSessionOrder(map, "recent", ["s3", "s1", "s2"]);
    expect(readWorkbenchSessionOrderMap()).toEqual({ recent: ["s3", "s1", "s2"] });

    // New session s4 arrives -> automatically placed at the top, followed by saved order
    const sessions = [{ id: "s4" }, { id: "s1" }, { id: "s2" }, { id: "s3" }];
    expect(applyGroupSessionOrder(sessions, map.recent).map((s) => s.id)).toEqual([
      "s4",
      "s3",
      "s1",
      "s2",
    ]);
  });

  it("reorders visible IDs cleanly and ignores no-op moves", () => {
    expect(reorderGroupSessionIds(["a", "b", "c"], "c", "a")).toEqual(["c", "a", "b"]);
    expect(reorderGroupSessionIds(["a", "b", "c"], "a", "a")).toBeNull();
    expect(reorderGroupSessionIds(["a", "b", "c"], "missing", "a")).toBeNull();
  });

  it("prunes deleted session IDs and supports resetting a group back to time order", () => {
    let map = saveGroupSessionOrder({}, "recent", ["s2", "s1", "s-deleted"]);
    map = saveGroupSessionOrder(map, "pinned", ["p2", "p1"]);

    const pruned = pruneWorkbenchSessionOrderMap(map, new Set(["s1", "s2", "p1", "p2"]));
    expect(pruned.recent).toEqual(["s2", "s1"]);
    expect(readWorkbenchSessionOrderMap().recent).toEqual(["s2", "s1"]);

    expect(hasCustomGroupOrder(pruned, "recent", [{ id: "s1" }, { id: "s2" }])).toBe(true);

    const reset = resetGroupSessionOrder(pruned, "recent");
    expect(reset.recent).toBeUndefined();
    expect(reset.pinned).toEqual(["p2", "p1"]);
    expect(hasCustomGroupOrder(reset, "recent", [{ id: "s1" }, { id: "s2" }])).toBe(false);
    expect(readWorkbenchSessionOrderMap()).toEqual({ pinned: ["p2", "p1"] });
  });
});
