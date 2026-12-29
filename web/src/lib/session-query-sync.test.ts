// @vitest-environment jsdom
import { QueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GatewayEvent } from "@hermes/protocol";
import {
  gatewayEventChangesSessionList,
  resetSessionsChangedSyncState,
  syncSessionsChangedEvent,
} from "./session-query-sync";

describe("session query sync", () => {
  afterEach(() => {
    resetSessionsChangedSyncState();
  });

  it.each([
    ["message.complete", true],
    ["error", true],
    ["sessions.changed", true],
    ["message.delta", false],
    ["tool.progress", false],
  ])("classifies %s session-list invalidation", (type, expected) => {
    expect(gatewayEventChangesSessionList({ type } as GatewayEvent)).toBe(expected);
  });

  it("precisely invalidates changed profiles and session details while skipping untouched profiles", () => {
    const qc = new QueryClient();
    const invalidateSpy = vi.spyOn(qc, "invalidateQueries");

    const affected = syncSessionsChangedEvent(qc, {
      type: "sessions.changed",
      payload: {
        profiles: ["work"],
        changes: [
          {
            profile: "work",
            seq: 5,
            session_ids: ["im-1"],
            deleted_ids: ["im-old"],
            full_refresh: false,
          },
        ],
        broadcast_id: "ep1:1",
      },
    } as GatewayEvent);

    expect(affected).toEqual(["work"]);
    const keys = invalidateSpy.mock.calls.map(([arg]) => arg?.queryKey);
    expect(keys).toContainEqual(["sessions", "work"]);
    expect(keys).toContainEqual(["sessions-search", "work"]);
    expect(keys).toContainEqual(["session", "work", "im-1"]);
    expect(keys).toContainEqual(["session", "work", "im-old"]);
    expect(keys).not.toContainEqual(["sessions", "default"]);
    expect(keys).not.toContainEqual(["sessions"]);
  });

  it("deduplicates repeated broadcast_id and stale/out-of-order per-profile seq", () => {
    const qc = new QueryClient();
    const invalidateSpy = vi.spyOn(qc, "invalidateQueries");

    const event1 = {
      type: "sessions.changed",
      payload: {
        changes: [{ profile: "default", seq: 10, session_ids: ["s1"] }],
        broadcast_id: "ep1:10",
      },
    } as GatewayEvent;

    expect(syncSessionsChangedEvent(qc, event1)).toEqual(["default"]);
    invalidateSpy.mockClear();

    // Same broadcast_id ignored
    expect(syncSessionsChangedEvent(qc, event1)).toEqual([]);
    expect(invalidateSpy).not.toHaveBeenCalled();

    // Stale seq <= 10 ignored even with new broadcast_id
    expect(
      syncSessionsChangedEvent(qc, {
        type: "sessions.changed",
        payload: {
          changes: [{ profile: "default", seq: 9, session_ids: ["s1"] }],
          broadcast_id: "ep1:11",
        },
      } as GatewayEvent),
    ).toEqual([]);
    expect(invalidateSpy).not.toHaveBeenCalled();

    // Higher seq accepted
    expect(
      syncSessionsChangedEvent(qc, {
        type: "sessions.changed",
        payload: {
          changes: [{ profile: "default", seq: 11, session_ids: ["s2"] }],
          broadcast_id: "ep1:12",
        },
      } as GatewayEvent),
    ).toEqual(["default"]);
    expect(invalidateSpy).toHaveBeenCalled();
  });

  it("falls back to full sessions invalidation on legacy empty sessions.changed payloads", () => {
    const qc = new QueryClient();
    const invalidateSpy = vi.spyOn(qc, "invalidateQueries");

    const affected = syncSessionsChangedEvent(qc, {
      type: "sessions.changed",
      payload: {},
    } as GatewayEvent);

    expect(affected).toEqual(["*"]);
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["sessions"] });
  });
});
