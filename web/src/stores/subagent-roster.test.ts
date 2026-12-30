import { beforeEach, describe, expect, it, vi } from "vitest";
import { createStore } from "jotai";
import { currentConnectionScope, scopedSessionKey } from "@/lib/session-key";
import type { GatewayRequestFn } from "@/stores/gateway-active-sessions";
import type { SubagentProgress } from "./subagents";
import {
  clearSubagentRoster,
  commitProfileSubagentRoster,
  refreshSubagentRosterForProfiles,
  resolveSessionRosterBadge,
  subagentRosterByKeyAtom,
} from "./subagent-roster";

function subagent(over: Partial<SubagentProgress> = {}): SubagentProgress {
  return {
    id: "sa-1",
    parentId: null,
    goal: "Check",
    status: "running",
    taskCount: 1,
    taskIndex: 0,
    startedAt: 1,
    updatedAt: 2,
    filesRead: [],
    filesWritten: [],
    stream: [],
    ...over,
  };
}

describe("subagent-roster store", () => {
  beforeEach(() => {
    clearSubagentRoster();
  });

  it("refreshes per-profile roster entries and keeps profiles isolated", async () => {
    const store = createStore();
    const requestFn = vi.fn(async (_method: string, params?: Record<string, unknown>) => {
      if (params?.profile === "work") {
        return { sessions: [{ session_id: "s-shared", subagents: 3, background: 0 }] };
      }
      return { sessions: [{ session_id: "s-shared", subagents: 1, background: 0 }] };
    });

    await refreshSubagentRosterForProfiles(store, ["default", "work"], requestFn as unknown as GatewayRequestFn);
    expect(requestFn).toHaveBeenCalledTimes(2);

    const conn = currentConnectionScope();
    const map = store.get(subagentRosterByKeyAtom);
    expect(map[scopedSessionKey({ id: "s-shared", profile: "default", connection: conn })]?.subagents).toBe(1);
    expect(map[scopedSessionKey({ id: "s-shared", profile: "work", connection: conn })]?.subagents).toBe(3);

    // Committing empty list for work clears work without disturbing default.
    commitProfileSubagentRoster(store, conn, "work", []);
    const after = store.get(subagentRosterByKeyAtom);
    expect(after[scopedSessionKey({ id: "s-shared", profile: "default", connection: conn })]?.subagents).toBe(1);
    expect(after[scopedSessionKey({ id: "s-shared", profile: "work", connection: conn })]).toBeUndefined();
  });

  it("resolves amber running pill from roster and prioritizes red error tone from live subagents", () => {
    const conn = currentConnectionScope();
    const rosterByKey = {
      [scopedSessionKey({ id: "sess-run", profile: "default", connection: conn })]: {
        session_id: "sess-run",
        subagents: 2,
        background: 0,
      },
      [scopedSessionKey({ id: "sess-err", profile: "default", connection: conn })]: {
        session_id: "sess-err",
        subagents: 2,
        background: 0,
      },
    };

    expect(
      resolveSessionRosterBadge({
        sessionId: "sess-idle",
        profile: "default",
        connection: conn,
        rosterByKey,
      }),
    ).toBeNull();

    expect(
      resolveSessionRosterBadge({
        sessionId: "sess-run",
        profile: "default",
        connection: conn,
        rosterByKey,
      }),
    ).toMatchObject({
      tone: "run",
      runningCount: 2,
      failedCount: 0,
      label: "2 运行",
    });

    expect(
      resolveSessionRosterBadge({
        sessionId: "sess-err",
        profile: "default",
        connection: conn,
        rosterByKey,
        subagentsBySession: {
          "sess-err": [
            subagent({ id: "f1", status: "failed" }),
            subagent({ id: "r1", status: "running" }),
          ],
        },
      }),
    ).toMatchObject({
      tone: "err",
      failedCount: 1,
      runningCount: 2,
      label: "1 异常 · 2",
    });
  });

  it("clears roster atom and ignores late in-flight responses after disconnect", async () => {
    const store = createStore();
    let resolveRpc!: (value: unknown) => void;
    const requestFn = vi.fn(
      () =>
        new Promise((resolve) => {
          resolveRpc = resolve;
        }),
    );

    const pending = refreshSubagentRosterForProfiles(store, ["default"], requestFn as unknown as GatewayRequestFn);
    clearSubagentRoster(store);
    resolveRpc({ sessions: [{ session_id: "s-stale", subagents: 4, background: 0 }] });
    await pending;

    expect(store.get(subagentRosterByKeyAtom)).toEqual({});
  });

  it("P0: isolates live subagent badges across profiles sharing the same sessionId", () => {
    const conn = currentConnectionScope();
    const sharedLive = {
      "s-shared": [
        subagent({ id: "sa-work-err", profile: "work", status: "failed" }),
        subagent({ id: "sa-work-run", profile: "work", status: "running" }),
      ],
    };

    expect(
      resolveSessionRosterBadge({
        sessionId: "s-shared",
        profile: "default",
        connection: conn,
        subagentsBySession: sharedLive,
      }),
    ).toBeNull();

    expect(
      resolveSessionRosterBadge({
        sessionId: "s-shared",
        profile: "work",
        connection: conn,
        subagentsBySession: sharedLive,
      }),
    ).toMatchObject({
      tone: "err",
      failedCount: 1,
      runningCount: 1,
      label: "1 异常 · 1",
    });
  });
});
