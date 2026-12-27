// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { __resetUiStoreForTests } from "@/lib/ui-store";
import {
  archiveGroupRoomLocal,
  isGroupArchived,
  isGroupMuted,
  isGroupPinned,
  pruneDisbandedGroupUiState,
  readArchivedGroupIds,
  readMutedGroupIds,
  readPinnedGroupIds,
  setGroupMuted,
  subscribeGroupUiStateChanges,
  toggleMutedGroup,
  togglePinnedGroup,
  unarchiveGroupRoomLocal,
} from "./group-ui-state";

describe("group-ui-state", () => {
  beforeEach(() => {
    __resetUiStoreForTests();
  });

  it("persists pinned, muted, and archived room ids and notifies subscribers", () => {
    const listener = vi.fn();
    const unsub = subscribeGroupUiStateChanges(listener);

    togglePinnedGroup("r1");
    expect(isGroupPinned("r1")).toBe(true);
    expect(Array.from(readPinnedGroupIds())).toEqual(["r1"]);

    toggleMutedGroup("r1");
    expect(isGroupMuted("r1")).toBe(true);
    setGroupMuted("r1", false);
    expect(isGroupMuted("r1")).toBe(false);

    // Archiving automatically unpins the room
    archiveGroupRoomLocal("r1");
    expect(isGroupArchived("r1")).toBe(true);
    expect(isGroupPinned("r1")).toBe(false);

    unarchiveGroupRoomLocal("r1");
    expect(isGroupArchived("r1")).toBe(false);
    expect(listener).toHaveBeenCalled();

    unsub();
  });

  it("prunes stale UI flags for disbanded rooms", () => {
    togglePinnedGroup("r1");
    togglePinnedGroup("r2");
    setGroupMuted("r2", true);
    archiveGroupRoomLocal("r3");

    pruneDisbandedGroupUiState(new Set(["r1"]));
    expect(Array.from(readPinnedGroupIds())).toEqual(["r1"]);
    expect(Array.from(readMutedGroupIds())).toEqual([]);
    expect(Array.from(readArchivedGroupIds())).toEqual([]);
  });
});
