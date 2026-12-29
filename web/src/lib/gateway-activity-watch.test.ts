// @vitest-environment jsdom
import { QueryClient } from "@tanstack/react-query";
import { getDefaultStore } from "jotai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GatewayEvent, SessionSummary } from "@hermes/protocol";
import { deriveSessionVisualState } from "@/lib/session-activity";
import { scopedSessionKey } from "@/lib/session-key";
import { installVisibleResync, RESYNC_MIN_HIDDEN_MS } from "@/lib/visible-resync";
import { chatRuntimeBySessionAtom, createEmptyChatRuntime } from "@/stores/chat";
import {
  clearGatewayActiveSessions,
  gatewayActiveSessionsAtom,
  gatewaySessionSurfaceModeAtom,
  type GatewayRequestFn,
} from "@/stores/gateway-active-sessions";
import { activeProfileAtom } from "@/stores/ui";
import {
  buildSessionsWatchParams,
  handleSessionsActivityEvent,
  nextActivitySeq,
  resetActivityWatchStateForTests,
  startActivityWatch,
  stopActivityWatch,
} from "./gateway-activity-watch";

function makeSession(id: string, profile: string): SessionSummary {
  return {
    id,
    profile,
    source: "feishu",
    model: "gemini-4-neon",
    title: "IM 会话",
    started_at: 1700000000,
    ended_at: null,
    message_count: 2,
    input_tokens: 0,
    output_tokens: 0,
    estimated_cost_usd: null,
  };
}

function makeQueryClient(profiles: string[] = ["default", "research"]): QueryClient {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  qc.setQueryData(
    ["profiles"],
    profiles.map((name) => ({ name, is_default: name === "default", active: name === "default" })),
  );
  return qc;
}

describe("gateway-activity-watch (H200 Batch 4 sessions.watch / sessions.activity)", () => {
  beforeEach(() => {
    const store = getDefaultStore();
    resetActivityWatchStateForTests(store);
    clearGatewayActiveSessions(store);
    store.set(activeProfileAtom, "default");
    store.set(chatRuntimeBySessionAtom, {});
  });

  afterEach(() => {
    const store = getDefaultStore();
    resetActivityWatchStateForTests(store);
    clearGatewayActiveSessions(store);
    store.set(chatRuntimeBySessionAtom, {});
  });

  it("buildSessionsWatchParams never serializes null/undefined optional keys", () => {
    expect(buildSessionsWatchParams()).toEqual({});
    expect(buildSessionsWatchParams({})).toEqual({});
    expect(buildSessionsWatchParams({ profile: undefined })).toEqual({});
    expect(buildSessionsWatchParams({ profile: "" })).toEqual({});
    expect(buildSessionsWatchParams({ profile: "research" })).toEqual({ profile: "research" });
    expect(buildSessionsWatchParams({ profiles: "all" })).toEqual({ profiles: "all" });
    const p = buildSessionsWatchParams({ profile: "research" });
    expect(Object.keys(p)).toEqual(["profile"]);
    const all = buildSessionsWatchParams({ profiles: "all" });
    expect(Object.keys(all)).toEqual(["profiles"]);
  });

  it("buffers sessions.activity during active_list baseline hydration, drains in order, and isolates by composite key", async () => {
    const store = getDefaultStore();
    const qc = makeQueryClient(["default", "research"]);

    let resolveResearchActive!: (val: unknown) => void;
    const researchDeferred = new Promise((resolve) => {
      resolveResearchActive = resolve;
    });

    const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
    const requestMock = vi.fn(async (method: string, params: Record<string, unknown> = {}) => {
      calls.push({ method, params });
      if (method === "sessions.watch") return { watching: true, seq: 0 };
      if (method === "session.active_list") {
        if (params.profile === "research") return researchDeferred;
        return {
          sessions: [{ id: "shared-1", status: "starting", session_surface_mode: "live_im" }],
        };
      }
      return {};
    });
    const request = requestMock as unknown as GatewayRequestFn;

    const startPromise = startActivityWatch(store, qc, { requestFn: request });
    await Promise.resolve();
    await Promise.resolve();

    // First call MUST be sessions.watch({ profiles: "all" }) with NO profile key.
    expect(calls[0]).toEqual({ method: "sessions.watch", params: { profiles: "all" } });
    expect("profile" in calls[0]!.params).toBe(false);

    // Emit buffered sessions.activity events BEFORE research active_list finishes.
    handleSessionsActivityEvent(
      {
        type: "sessions.activity",
        payload: {
          profile: "research",
          seq: 1,
          items: [{ target_session_id: "shared-1", state: "needs_human" }],
        },
      } as GatewayEvent,
      store,
      qc,
      { requestFn: request },
    );

    // Mount default/shared-1 runtime so we verify detached transition updates it.
    store.set(chatRuntimeBySessionAtom, {
      "im-detach": {
        ...createEmptyChatRuntime(),
        ownerProfile: "default",
        sessionSurfaceMode: "live_im",
      },
    });
    handleSessionsActivityEvent(
      {
        type: "sessions.activity",
        payload: {
          profile: "default",
          seq: 2,
          items: [{ target_session_id: "im-detach", state: "detached" }],
        },
      } as GatewayEvent,
      store,
      qc,
      { requestFn: request },
    );

    // Resolve baseline with stale "working" on research/shared-1; buffered seq 1 ("needs_human") MUST win after drain.
    resolveResearchActive({
      sessions: [{ id: "shared-1", status: "working", session_surface_mode: "live_im" }],
    });
    await startPromise;

    const activeMap = store.get(gatewayActiveSessionsAtom);
    const surfaceMap = store.get(gatewaySessionSurfaceModeAtom);
    const keyDefault = scopedSessionKey({ id: "shared-1", profile: "default" });
    const keyResearch = scopedSessionKey({ id: "shared-1", profile: "research" });
    const keyDetach = scopedSessionKey({ id: "im-detach", profile: "default" });

    expect(deriveSessionVisualState(makeSession("shared-1", "default"), { remoteActiveByKey: activeMap }).status).toBe("running");
    expect(deriveSessionVisualState(makeSession("shared-1", "research"), { remoteActiveByKey: activeMap }).status).toBe("needs_human");
    expect(activeMap[keyDefault]).toBe("starting");
    expect(activeMap[keyResearch]).toBe("needs_human");
    expect(activeMap[keyDetach]).toBeUndefined();
    expect(surfaceMap[keyDetach]).toBe("detached");
    expect(store.get(chatRuntimeBySessionAtom)["im-detach"]?.sessionSurfaceMode).toBe("detached");

    // Live idle event clears running/needs_human cleanly.
    handleSessionsActivityEvent(
      {
        type: "sessions.activity",
        payload: {
          profile: "research",
          seq: 3,
          items: [{ target_session_id: "shared-1", state: "idle" }],
        },
      } as GatewayEvent,
      store,
      qc,
      { requestFn: request },
    );
    expect(store.get(gatewayActiveSessionsAtom)[keyResearch]).toBeUndefined();
    // default/shared-1 unaffected!
    expect(store.get(gatewayActiveSessionsAtom)[keyDefault]).toBe("starting");
  });

  it("handles seq wraparound from MAX_SAFE_INTEGER to 1 and resyncs baseline on sequence jump", async () => {
    expect(nextActivitySeq(0)).toBe(1);
    expect(nextActivitySeq(41)).toBe(42);
    expect(nextActivitySeq(Number.MAX_SAFE_INTEGER)).toBe(1);

    const store = getDefaultStore();
    const qc = makeQueryClient(["default"]);
    let activeListCalls = 0;
    const request = vi.fn(async (method: string) => {
      if (method === "sessions.watch") return { watching: true, seq: 0 };
      if (method === "session.active_list") {
        activeListCalls += 1;
        return { sessions: [] };
      }
      return {};
    }) as unknown as GatewayRequestFn;

    await startActivityWatch(store, qc, { requestFn: request });
    expect(activeListCalls).toBe(1);

    // Normal seq 1 -> no extra resync.
    handleSessionsActivityEvent(
      {
        type: "sessions.activity",
        payload: { profile: "default", seq: 1, items: [{ target_session_id: "s1", state: "running" }] },
      } as GatewayEvent,
      store,
      qc,
      { requestFn: request },
    );
    expect(activeListCalls).toBe(1);

    // Jump from seq 1 -> seq 5 triggers baseline resync!
    handleSessionsActivityEvent(
      {
        type: "sessions.activity",
        payload: { profile: "default", seq: 5, items: [{ target_session_id: "s2", state: "running" }] },
      } as GatewayEvent,
      store,
      qc,
      { requestFn: request },
    );
    await Promise.resolve();
    await Promise.resolve();
    expect(activeListCalls).toBeGreaterThanOrEqual(2);
  });

  it("falls back to single-profile watch on permission_denied and silently degrades on cn.16 -32601", async () => {
    const store = getDefaultStore();
    const qc = makeQueryClient(["default"]);

    // Case 1: single-profile token rejects { profiles: "all" } with permission_denied -> falls back to {}
    const calls1: Array<{ method: string; params: Record<string, unknown> }> = [];
    const req1 = vi.fn(async (method: string, params: Record<string, unknown> = {}) => {
      calls1.push({ method, params });
      if (method === "sessions.watch" && params.profiles === "all") {
        const err = Object.assign(new Error("permission_denied"), {
          code: 4001,
          data: { reason: "permission_denied" },
        });
        throw err;
      }
      if (method === "sessions.watch") return { watching: true, seq: 0 };
      if (method === "session.active_list") {
        return { sessions: [{ id: "im-1", status: "working" }] };
      }
      return {};
    }) as unknown as GatewayRequestFn;

    await startActivityWatch(store, qc, { requestFn: req1 });
    expect(calls1[0]).toEqual({ method: "sessions.watch", params: { profiles: "all" } });
    expect(calls1[1]).toEqual({ method: "sessions.watch", params: {} });
    expect(store.get(gatewayActiveSessionsAtom)[scopedSessionKey({ id: "im-1", profile: "default" })]).toBe("working");

    // Case 2: old Core cn.16 returns -32601 -> degrades cleanly to session.active_list
    resetActivityWatchStateForTests(store);
    const req2 = vi.fn(async (method: string) => {
      if (method === "sessions.watch") {
        throw Object.assign(new Error("unknown method sessions.watch"), { code: -32601 });
      }
      if (method === "session.active_list") {
        return { sessions: [{ id: "legacy-1", status: "waiting" }] };
      }
      return {};
    }) as unknown as GatewayRequestFn;
    await expect(startActivityWatch(store, qc, { requestFn: req2 })).resolves.toBeUndefined();
    expect(store.get(gatewayActiveSessionsAtom)[scopedSessionKey({ id: "legacy-1", profile: "default" })]).toBe("waiting");
  });

  it("sends empty sessions.unwatch({}) on teardown and triggers watch resync on visible-resync wake", async () => {
    const store = getDefaultStore();
    const qc = makeQueryClient(["default"]);
    const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
    const request = vi.fn(async (method: string, params: Record<string, unknown> = {}) => {
      calls.push({ method, params });
      if (method === "sessions.watch") return { watching: true, seq: 0 };
      if (method === "sessions.unwatch") return { watching: false };
      if (method === "session.active_list") return { sessions: [] };
      return {};
    }) as unknown as GatewayRequestFn;

    await startActivityWatch(store, qc, { requestFn: request });
    await stopActivityWatch(store, { sendUnwatch: true, requestFn: request });
    const unwatchCall = calls.find((c) => c.method === "sessions.unwatch");
    expect(unwatchCall).toEqual({ method: "sessions.unwatch", params: {} });

    // Verify visible-resync onWake fires after hidden >= RESYNC_MIN_HIDDEN_MS even when needsResync() is false
    const visibilityRef: { listener: ((visible: boolean) => void) | null } = { listener: null };
    let nowMs = 1_000;
    const onWake = vi.fn(async () => {
      await startActivityWatch(store, qc, { requestFn: request });
    });
    const dispose = installVisibleResync({
      subscribeVisibility: (fn) => {
        visibilityRef.listener = fn;
        return () => {
          visibilityRef.listener = null;
        };
      },
      now: () => nowMs,
      needsResync: () => false,
      resync: vi.fn(async () => {}),
      onWake,
    });

    visibilityRef.listener?.(false);
    nowMs += RESYNC_MIN_HIDDEN_MS + 500;
    visibilityRef.listener?.(true);
    await Promise.resolve();
    await Promise.resolve();
    expect(onWake).toHaveBeenCalledTimes(1);
    expect(calls.filter((c) => c.method === "sessions.watch").length).toBeGreaterThanOrEqual(2);
    dispose();
  });
});
