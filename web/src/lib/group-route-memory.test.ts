import { beforeEach, describe, expect, it } from "vitest";
import type { GroupRoom } from "@hermes/protocol";
import {
  extractGroupRouteRoomId,
  forgetRememberedGroupRooms,
  getRememberedGroupRoomId,
  groupRailDestination,
  isGroupRoutePath,
  nextActiveGroupDestination,
  rememberGroupPath,
  resetAllGroupNavMemoryForTests,
} from "./group-route-memory";

function makeRoom(roomId: string, updatedAt: number, disbandedAt?: number | null): GroupRoom {
  return {
    room_id: roomId,
    name: roomId,
    members: [],
    revision: 1,
    created_at: updatedAt - 10,
    updated_at: updatedAt,
    disbanded_at: disbandedAt ?? null,
  };
}

describe("group-route-memory", () => {
  beforeEach(() => {
    resetAllGroupNavMemoryForTests();
  });

  it("extracts room id from /groups/:roomId and distinguishes /groups launcher", () => {
    expect(extractGroupRouteRoomId("/groups")).toBeNull();
    expect(extractGroupRouteRoomId("/groups/room-1")).toBe("room-1");
    expect(extractGroupRouteRoomId("/groups/room%20space?tab=files")).toBe("room space");
    expect(isGroupRoutePath("/groups")).toBe(true);
    expect(isGroupRoutePath("/groups/room-1")).toBe(true);
    expect(isGroupRoutePath("/tasks/s1")).toBe(false);
  });

  it("remembers the last visited room and restores it on rail click", () => {
    const rooms = [makeRoom("r1", 100), makeRoom("r2", 200)];
    rememberGroupPath("default", "/groups/r1");
    expect(getRememberedGroupRoomId("default")).toBe("r1");
    expect(groupRailDestination("default", "/tasks/s1", rooms)).toBe("/groups/r1");
    // Already on a group route -> stay put
    expect(groupRailDestination("default", "/groups", rooms)).toBe("/groups");
  });

  it("falls back to most recently active room when no memory or remembered room is disbanded/archived", () => {
    const rooms = [makeRoom("r-old", 100), makeRoom("r-hot", 300), makeRoom("r-gone", 500, 501)];
    expect(groupRailDestination("default", "/", rooms)).toBe("/groups/r-hot");

    rememberGroupPath("default", "/groups/r-gone");
    expect(groupRailDestination("default", "/", rooms)).toBe("/groups/r-hot");

    // Archived remembered room is skipped
    rememberGroupPath("default", "/groups/r-hot");
    expect(groupRailDestination("default", "/", rooms, new Set(["r-hot"]))).toBe("/groups/r-old");
  });

  it("lands on /groups launcher when 0 active rooms remain", () => {
    expect(groupRailDestination("default", "/", [])).toBe("/groups");
    expect(groupRailDestination("default", "/", [makeRoom("r1", 100)], new Set(["r1"]))).toBe("/groups");
  });

  it("computes nextActiveGroupDestination and clears forgotten rooms", () => {
    const rooms = [makeRoom("r1", 100), makeRoom("r2", 300), makeRoom("r3", 200)];
    expect(nextActiveGroupDestination("r2", rooms)).toBe("/groups/r3");
    expect(nextActiveGroupDestination("r2", rooms, new Set(["r3"]))).toBe("/groups/r1");
    expect(nextActiveGroupDestination("r1", [makeRoom("r1", 100)])).toBe("/groups");

    rememberGroupPath("default", "/groups/r2");
    forgetRememberedGroupRooms(["r2"]);
    expect(getRememberedGroupRoomId("default")).toBeUndefined();
  });
});
