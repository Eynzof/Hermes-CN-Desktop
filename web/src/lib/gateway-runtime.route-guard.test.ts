// @vitest-environment jsdom
import { QueryClient } from "@tanstack/react-query";
import { createStore } from "jotai";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GatewayEvent } from "@hermes/protocol";
import { SessionBindings } from "@hermes/gateway-client";
import { chatSessionSummaryMapAtom, mergeLiveRuntimeSummaries } from "@/lib/session-activity";
import { invalidateAttachedSessions, rememberSessionMapping } from "@/lib/session-map";
import { parseGatewayFrameParams } from "@/lib/gateway-client-types";
import { __resetGatewayRuntimeForTests, acquireGatewayRuntime } from "@/lib/gateway-runtime";
import { __resetSessionProfilesForTests, rememberSessionProfile } from "@/lib/session-profile";
import { chatRuntimeBySessionAtom, gwSessionIdAtom } from "@/stores/chat";
import { createEmptyChatRuntime } from "@/stores/chat-runtime/types";
import {
  __resetSessionRouteStoreForTests,
  mountedSessionOwnerAtom,
  readRouteMismatch,
  readSessionRouteFromStore,
  registerPendingRouteSubmission,
  routeMismatchByKeyAtom,
} from "@/stores/session-route";
import { activeProfileAtom } from "@/stores/ui";

const mockClient = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("@/lib/gateway-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/gateway-client")>();
  return {
    ...actual,
    getGatewayClient: () => mockClient.current,
  };
});

afterEach(() => {
  __resetGatewayRuntimeForTests();
  invalidateAttachedSessions();
  __resetSessionRouteStoreForTests();
  mockClient.current = null;
  __resetSessionProfilesForTests();
  vi.restoreAllMocks();
});

function setupFakeRuntime(
  store: ReturnType<typeof createStore>,
  options: {
    tracker?: SessionBindings;
    requestImpl?: (method: string, params?: Record<string, unknown>) => Promise<unknown>;
  } = {},
) {
  const tracker = options.tracker ?? new SessionBindings();
  const anyListeners = new Set<(event: GatewayEvent) => void>();
  const stateListeners = new Set<(state: string) => void>();
  // Emit through real parseGatewayFrameParams so tests assert real Core frame shapes (replay_epoch, session_seq, no profile).
  const emitRawFrame = (params: Record<string, unknown>) => {
    const event = parseGatewayFrameParams(params);
    for (const fn of anyListeners) fn(event);
  };
  const emitState = (state: string) => {
    for (const fn of stateListeners) fn(state);
  };
  mockClient.current = {
    state: "open",
    isCanonicalGateway: true,
    supportsRouteGuard: true,
    confirmedWithoutRouteGuard: false,
    describeState: "resolved",
    hasCapability: (c: string) => c === "route-guard-v1",
    resolveEventProfile: (sid: string, epoch?: string, sub?: string) =>
      tracker.resolveProfileForEvent(sid, epoch, sub),
    hasAmbiguousProfile: (sid: string) => tracker.hasAmbiguousProfile(sid),
    isForeignEventForProfile: (sid: string, mounted?: string, epoch?: string, sub?: string) =>
      tracker.isForeignEventForProfile(sid, mounted, epoch, sub),
    connect: vi.fn(async () => {}),
    close: vi.fn(),
    enableAutoReconnect: vi.fn(),
    disableAutoReconnect: vi.fn(),
    request: vi.fn(options.requestImpl ?? (async () => ({}))),
    on: vi.fn(() => () => {}),
    onAny: vi.fn((fn: (event: GatewayEvent) => void) => {
      anyListeners.add(fn);
      return () => anyListeners.delete(fn);
    }),
    onState: vi.fn((fn: (state: string) => void) => {
      stateListeners.add(fn);
      return () => stateListeners.delete(fn);
    }),
  };

  const queryClient = new QueryClient();
  const release = acquireGatewayRuntime(store, queryClient);
  return { emitRawFrame, emitState, release, tracker, queryClient };
}

describe("gateway-runtime real Core frame correlation, replay_epoch routing & session_seq watermark (P1-1, P1-2, P1-3, P1-4, P2-2)", () => {
  it("routes real Core frames (without profile field) via replay_epoch across colliding chief/cfo sessions, correlates claim 4009 by submission_id, and deduplicates duplicate claim frames", () => {
    const store = createStore();
    store.set(activeProfileAtom, "cfo");
    // Colliding session_id="gw-claim" registered under chief first, then cfo (making global registry return cfo!).
    rememberSessionProfile("gw-claim", "chief");
    rememberSessionProfile("gw-claim", "cfo");

    const tracker = new SessionBindings();
    tracker.noteSessionResult("session.resume", "gw-claim", { replay_epoch: "ep-chief", subscription_id: "sub-chief" }, "chief");
    tracker.noteSessionResult("session.resume", "gw-claim", { replay_epoch: "ep-cfo", subscription_id: "sub-cfo" }, "cfo");

    const { emitRawFrame, release } = setupFakeRuntime(store, { tracker });

    const routeA = {
      model: "qwen3:32b",
      provider: "custom:strata",
      source: "session_pick" as const,
      revision: 3,
      token: "rt1:11111111111111111111111111111111",
      pending: null,
      conflict: null,
    };
    const routeB = {
      model: "gpt-5.4",
      provider: "openai",
      source: "profile_default" as const,
      revision: 4,
      token: "rt1:22222222222222222222222222222222",
      pending: null,
      conflict: null,
    };

    store.set(chatRuntimeBySessionAtom, {
      "gw-claim": {
        ...createEmptyChatRuntime(100),
        streamStatus: "streaming",
        messages: [
          { id: "old-u", sessionId: "gw-claim", role: "user", createdAt: 10, status: "complete", parts: [{ type: "text", text: "old" }] },
          { id: "old-a", sessionId: "gw-claim", role: "assistant", createdAt: 11, status: "complete", parts: [{ type: "text", text: "old reply" }] },
          { id: "live-u-1", sessionId: "gw-claim", role: "user", createdAt: 100, status: "complete", parts: [{ type: "text", text: "chief claim draft" }] },
          { id: "live-a-1", sessionId: "gw-claim", role: "assistant", createdAt: 100, status: "streaming", parts: [] },
        ],
      },
    });

    registerPendingRouteSubmission({
      profile: "chief",
      sessionIds: ["gw-claim"],
      submissionId: "sub-claim-1",
      expectedModel: routeA.model,
      expectedProvider: routeA.provider,
      expectedToken: routeA.token,
      draft: { text: "chief claim draft", attachments: [] },
      actionKind: "send",
      userMessageId: "live-u-1",
      assistantMessageId: "live-a-1",
      createdAt: 100,
    });

    // Real Core session.info frame: NO `profile` field, carries `replay_epoch: "ep-chief"` & `session_seq: 10`.
    emitRawFrame({
      type: "session.info",
      session_id: "gw-claim",
      replay_epoch: "ep-chief",
      session_seq: 10,
      payload: { route: routeB },
    });
    // Attributed strictly to chief (NOT cfo even though activeProfile & global registry are cfo!).
    expect(readSessionRouteFromStore(store, "chief", ["gw-claim"])?.route).toEqual(routeB);
    expect(readSessionRouteFromStore(store, "cfo", ["gw-claim"])).toBeNull();

    // Real Core turn.failed frame: NO `profile` field, carries `replay_epoch: "ep-chief"` & `submission_id`.
    emitRawFrame({
      type: "turn.failed",
      session_id: "gw-claim",
      replay_epoch: "ep-chief",
      session_seq: 11,
      payload: {
        code: 4009,
        reason: "route_mismatch",
        submission_id: "sub-claim-1",
        expected_route: routeA.token,
        route: routeB,
      },
    });

    const mismatch = readRouteMismatch(store.get(routeMismatchByKeyAtom), "chief", ["gw-claim"]);
    expect(mismatch).toMatchObject({
      profile: "chief",
      expectedModel: "qwen3:32b",
      expectedProvider: "custom:strata",
      expectedToken: routeA.token,
      actualRoute: routeB,
      draft: { text: "chief claim draft", attachments: [] },
      submissionId: "sub-claim-1",
      unmatchedClaim: false,
    });
    expect(readRouteMismatch(store.get(routeMismatchByKeyAtom), "cfo", ["gw-claim"])).toBeNull();
    expect(store.get(chatRuntimeBySessionAtom)["gw-claim"]?.messages.map((m) => m.id)).toEqual(["old-u", "old-a"]);

    // Duplicate claim-stage turn.failed for the same submission_id MUST be ignored (NOT degrade to unmatchedClaim: true!).
    emitRawFrame({
      type: "turn.failed",
      session_id: "gw-claim",
      replay_epoch: "ep-chief",
      session_seq: 12,
      payload: {
        code: 4009,
        reason: "route_mismatch",
        submission_id: "sub-claim-1",
        expected_route: routeA.token,
        route: routeB,
      },
    });
    expect(readRouteMismatch(store.get(routeMismatchByKeyAtom), "chief", ["gw-claim"])?.unmatchedClaim).toBe(false);
    expect(readRouteMismatch(store.get(routeMismatchByKeyAtom), "chief", ["gw-claim"])?.draft).toEqual({
      text: "chief claim draft",
      attachments: [],
    });

    // Unmatched submission_id marks unmatchedClaim=true and does NOT hijack another profile's pending record.
    registerPendingRouteSubmission({
      profile: "cfo",
      sessionIds: ["gw-claim"],
      submissionId: "sub-cfo-only",
      expectedModel: "cfo-model",
      expectedToken: routeA.token,
      draft: { text: "secret cfo draft", attachments: [] },
      actionKind: "send",
      createdAt: 200,
    });
    emitRawFrame({
      type: "turn.failed",
      session_id: "gw-claim",
      replay_epoch: "ep-chief",
      session_seq: 13,
      payload: {
        code: 4009,
        reason: "route_mismatch",
        submission_id: "sub-unknown-999",
        route: routeB,
      },
    });
    const unmatched = readRouteMismatch(store.get(routeMismatchByKeyAtom), "chief", ["gw-claim"]);
    expect(unmatched?.unmatchedClaim).toBe(true);
    expect(unmatched?.draft).toBeUndefined();
    release();
  });

  it("P1-4 & P2-2: reconnect session_seq watermark drops buffered/late seq 5 catch-up session.info so it never overwrites seq 6 snapshot", async () => {
    const store = createStore();
    store.set(activeProfileAtom, "chief");
    rememberSessionProfile("gw-reconn", "chief");
    store.set(gwSessionIdAtom, "gw-reconn");
    store.set(chatRuntimeBySessionAtom, {
      "gw-reconn": {
        ...createEmptyChatRuntime(100),
        lastEventSeq: 3,
      },
    });

    const tracker = new SessionBindings();
    tracker.noteSessionResult("session.resume", "gw-reconn", { replay_epoch: "ep-1" }, "chief");

    const olderRoute = {
      model: "older-model-a",
      provider: "openai",
      source: "session_pick" as const,
      revision: 5,
      token: "rt1:11111111111111111111111111111111",
      pending: null,
      conflict: null,
    };
    const fresherSnapshotRoute = {
      model: "fresher-model-b",
      provider: "anthropic",
      source: "session_pick" as const,
      revision: 5,
      token: "rt1:22222222222222222222222222222222",
      pending: null,
      conflict: null,
    };

    let releaseResume!: () => void;
    const resumeGate = new Promise<void>((resolve) => { releaseResume = resolve; });

    const { emitRawFrame, emitState, release } = setupFakeRuntime(store, {
      tracker,
      requestImpl: async (method) => {
        if (method === "session.resume") {
          await resumeGate;
          return {
            session_id: "gw-reconn",
            resumed: "gw-reconn",
            replay_epoch: "ep-1",
            last_sequence: 6,
            info: { route: fresherSnapshotRoute },
            replay: {
              session_id: "gw-reconn",
              last_sequence: 6,
              events: [
                {
                  type: "session.info",
                  session_id: "gw-reconn",
                  replay_epoch: "ep-1",
                  session_seq: 4,
                  payload: { route: olderRoute },
                },
              ],
            },
          };
        }
        return {};
      },
    });

    // Reconnect starts session.resume (holding live events while resume is in flight).
    emitState("reconnecting");
    emitState("open");
    await new Promise((r) => setTimeout(r, 10));

    // Core pushes a buffered catch-up session.info at session_seq: 5 (<= snapshot last_sequence: 6) while resume is in flight!
    emitRawFrame({
      type: "session.info",
      session_id: "gw-reconn",
      replay_epoch: "ep-1",
      session_seq: 5,
      payload: { route: olderRoute },
    });

    releaseResume();
    await new Promise((r) => setTimeout(r, 25));

    // Snapshot routeB (at last_sequence=6) MUST survive both seq=4 replay and buffered seq=5 catch-up!
    expect(readSessionRouteFromStore(store, "chief", ["gw-reconn"])?.route).toEqual(
      fresherSnapshotRoute,
    );

    // Even a late out-of-band session.info at session_seq: 5 MUST be discarded by the resume watermark!
    emitRawFrame({
      type: "session.info",
      session_id: "gw-reconn",
      replay_epoch: "ep-1",
      session_seq: 5,
      payload: { route: olderRoute },
    });
    expect(readSessionRouteFromStore(store, "chief", ["gw-reconn"])?.route).toEqual(
      fresherSnapshotRoute,
    );

    // A genuine newer event at session_seq: 7 (> 6) IS accepted.
    const newerRoute = { ...olderRoute, model: "newest-model-c", revision: 6, token: "rt1:33333333333333333333333333333333" };
    emitRawFrame({
      type: "session.info",
      session_id: "gw-reconn",
      replay_epoch: "ep-1",
      session_seq: 7,
      payload: { route: newerRoute },
    });
    expect(readSessionRouteFromStore(store, "chief", ["gw-reconn"])?.route).toEqual(newerRoute);
    release();
  });

  it("P0-A & P1-3: blocks foreign profile stream frames from bleeding into mounted chief chat-runtime, preserves unsettled seq 6 claim 4009 across reconnect watermark, and never lets duplicate old claim overwrite newer same-revision route C", async () => {
    const store = createStore();
    store.set(activeProfileAtom, "chief");
    rememberSessionProfile("gw-shared", "chief");
    rememberSessionProfile("gw-shared", "cfo");
    store.set(gwSessionIdAtom, "gw-shared");
    // Detail stays on chief even though a background open registered cfo most recently.
    store.set(mountedSessionOwnerAtom, { profile: "chief", sessionIds: ["gw-shared"] });
    store.set(chatRuntimeBySessionAtom, {
      "gw-shared": {
        ...createEmptyChatRuntime(100),
        lastEventSeq: 4,
      },
    });

    const tracker = new SessionBindings();
    tracker.noteSessionResult("session.resume", "gw-shared", { replay_epoch: "ep-chief", subscription_id: "sub-chief" }, "chief");
    tracker.noteSessionResult("session.resume", "gw-shared", { replay_epoch: "ep-cfo", subscription_id: "sub-cfo" }, "cfo");

    const routeA = {
      model: "model-a",
      provider: "openai",
      source: "session_pick" as const,
      revision: 5,
      token: "rt1:11111111111111111111111111111111",
      pending: null,
      conflict: null,
    };
    const routeC = {
      model: "model-c",
      provider: "anthropic",
      source: "session_pick" as const,
      revision: 5,
      token: "rt1:33333333333333333333333333333333",
      pending: null,
      conflict: null,
    };

    registerPendingRouteSubmission({
      profile: "chief",
      sessionIds: ["gw-shared"],
      submissionId: "sub-reconn-claim",
      expectedModel: "model-expected",
      expectedToken: "rt1:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      draft: { text: "important reconnect draft", attachments: [] },
      actionKind: "send",
      createdAt: 100,
    });

    let releaseResume!: () => void;
    const resumeGate = new Promise<void>((resolve) => { releaseResume = resolve; });

    const { emitRawFrame, emitState, release } = setupFakeRuntime(store, {
      tracker,
      requestImpl: async (method) => {
        if (method === "session.resume") {
          await resumeGate;
          return {
            session_id: "gw-shared",
            resumed: "gw-shared",
            replay_epoch: "ep-chief",
            last_sequence: 6,
            info: { route: routeA },
            replay: { session_id: "gw-shared", last_sequence: 6, events: [] },
          };
        }
        return {};
      },
    });

    // 1. P0-A: Foreign cfo stream frames on same session_id MUST NOT enter mounted chief chatRuntimeBySessionAtom!
    emitRawFrame({
      type: "message.start",
      session_id: "gw-shared",
      replay_epoch: "ep-cfo",
      turn_id: "turn-cfo-leak",
      payload: { turn_id: "turn-cfo-leak" },
    });
    emitRawFrame({
      type: "message.delta",
      session_id: "gw-shared",
      replay_epoch: "ep-cfo",
      turn_id: "turn-cfo-leak",
      payload: { text: "CFO SECRET REPLY" },
    });
    expect(store.get(chatRuntimeBySessionAtom)["gw-shared"]?.messages).toHaveLength(0);

    // 2. P1-3a: Reconnect starts; buffered seq 6 claim failure + foreign cfo frame arrive while resume(last_sequence: 6) is in flight!
    emitState("reconnecting");
    emitState("open");
    await new Promise((r) => setTimeout(r, 10));

    // Foreign cfo message during hold MUST also be dropped from heldEvents.
    emitRawFrame({
      type: "message.delta",
      session_id: "gw-shared",
      replay_epoch: "ep-cfo",
      session_seq: 9,
      payload: { text: "CFO HELD LEAK" },
    });
    // Chief's unsettled seq 6 claim failure (4009) MUST NOT be dropped by last_sequence=6 watermark!
    emitRawFrame({
      type: "turn.failed",
      session_id: "gw-shared",
      replay_epoch: "ep-chief",
      session_seq: 6,
      payload: {
        code: 4009,
        reason: "route_mismatch",
        submission_id: "sub-reconn-claim",
        route: routeA,
      },
    });

    releaseResume();
    await new Promise((r) => setTimeout(r, 25));

    // Foreign CFO text never bled into chief's messages.
    expect(store.get(chatRuntimeBySessionAtom)["gw-shared"]?.messages).toHaveLength(0);
    // Unsettled seq 6 claim failure survived reconnect watermark with draft intact!
    expect(readRouteMismatch(store.get(routeMismatchByKeyAtom), "chief", ["gw-shared"])).toMatchObject({
      draft: { text: "important reconnect draft", attachments: [] },
      unmatchedClaim: false,
    });

    // 3. P1-3b: Route advances to C at same revision 5; duplicate replay of old claim carrying route A MUST NOT overwrite route C!
    emitRawFrame({
      type: "session.info",
      session_id: "gw-shared",
      replay_epoch: "ep-chief",
      session_seq: 7,
      payload: { route: routeC },
    });
    expect(readSessionRouteFromStore(store, "chief", ["gw-shared"])?.route).toEqual(routeC);

    emitRawFrame({
      type: "turn.failed",
      session_id: "gw-shared",
      replay_epoch: "ep-chief",
      session_seq: 8,
      payload: {
        code: 4009,
        reason: "route_mismatch",
        submission_id: "sub-reconn-claim",
        route: routeA,
      },
    });
    expect(readSessionRouteFromStore(store, "chief", ["gw-shared"])?.route).toEqual(routeC);
    release();
  });

  it.each([false, true])("delivers only the mounted chief stream while default is active (shared=%s)", (shared) => {
    const store = createStore();
    const sid = "bot-" + shared;
    store.set(activeProfileAtom, "default");
    store.set(gwSessionIdAtom, sid);
    rememberSessionProfile(sid, "chief");
    const { emitRawFrame, release, tracker } = setupFakeRuntime(store);
    const bind = (name: string) => tracker.noteSessionResult("session.resume", sid, {
      replay_epoch: "ep-" + name, subscription_id: "sub-" + name,
    }, name);
    bind("chief");
    if (shared) {
      bind("default");
      rememberSessionProfile(sid, "default");
      store.set(mountedSessionOwnerAtom, { profile: "chief", sessionIds: [sid] });
    }
    const frame = (owner: string, type: string, seq: number, payload: Record<string, unknown>) =>
      emitRawFrame({ type, session_id: sid, turn_id: "same", replay_epoch: "ep-" + owner, session_seq: seq, payload });
    frame("cfo", "session.info", 50, { route: {
      model: "private", provider: "openai", source: "profile_default", revision: 9,
      token: "rt1:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    } });
    expect(readSessionRouteFromStore(store, "chief", [sid])).toBeNull();
    frame("chief", "message.start", 1, {});
    frame("default", "message.delta", 2, { text: "foreign" });
    frame("chief", "message.delta", 3, { text: "own" });
    frame("default", "message.complete", 4, { text: "foreign", status: "complete" });
    frame("chief", "message.complete", 4, { status: "complete" });
    const current = store.get(chatRuntimeBySessionAtom)[sid];
    expect(current?.messages).toHaveLength(1);
    expect(current?.messages[0]).toMatchObject({ parts: [{ type: "text", text: "own" }], status: "complete" });
    expect(current?.streamStatus).toBe("complete");
    expect(current?.lastEventSeq).toBe(4);
    release();
  });

  it("preserves unseen delta 5 and recovers claim 6 without replacing resume route 7", async () => {
    const store = createStore();
    const sid = "resume-omit";
    rememberSessionProfile(sid, "chief");
    store.set(activeProfileAtom, "default");
    store.set(gwSessionIdAtom, sid);
    store.set(chatRuntimeBySessionAtom, { [sid]: { ...createEmptyChatRuntime(), lastEventSeq: 3 } });
    const route = (model: string) => ({
      model, provider: "openai", source: "session_pick", revision: 3,
      token: "rt1:" + model.repeat(32), pending: null, conflict: null,
    });
    const frame = (seq: number, type: string, payload: Record<string, unknown>) => ({
      session_id: sid, session_seq: seq, replay_epoch: "ep", turn_id: "turn", type, payload,
    });
    registerPendingRouteSubmission({
      profile: "chief", sessionIds: [sid], submissionId: "failed", actionKind: "send",
      createdAt: 1, draft: { text: "preserve", attachments: [] },
    });
    let finish!: () => void;
    const gate = new Promise<void>((resolve) => { finish = resolve; });
    const { tracker, emitState, emitRawFrame, release } = setupFakeRuntime(store, {
      requestImpl: async () => {
        await gate;
        return {
          session_id: sid, resumed: sid, last_sequence: 7, replay_epoch: "ep",
          info: { route: route("c") },
          replay: { session_id: sid, last_sequence: 7, events: [frame(4, "message.start", {})] },
        };
      },
    });
    tracker.noteSessionResult("session.resume", sid, { replay_epoch: "ep" }, "chief");
    emitState("open");
    emitRawFrame(frame(5, "message.delta", { text: "only in live buffer" }));
    emitRawFrame(frame(6, "turn.failed", {
      code: 4009, reason: "route_mismatch", submission_id: "failed", route: route("b"),
    }));
    finish();
    await vi.waitFor(() => expect(readRouteMismatch(store.get(routeMismatchByKeyAtom), "chief", [sid]))
      .toMatchObject({ draft: { text: "preserve" }, unmatchedClaim: false }));
    expect(readSessionRouteFromStore(store, "chief", [sid])?.route).toEqual(route("c"));
    expect(store.get(chatRuntimeBySessionAtom)[sid]?.route).toEqual(route("c"));
    expect(store.get(chatRuntimeBySessionAtom)[sid]?.messages.flatMap((m) => m.parts))
      .toContainEqual({ type: "text", text: "only in live buffer" });
    release();
  });
});

it("applies session.title to the verified stored id and profile only, ignoring stale or foreign frames", () => {
  const store = createStore();
  const { emitRawFrame, tracker, queryClient, release } = setupFakeRuntime(store);
  const binding = { replay_epoch: "a", subscription_id: "a1" };
  tracker.noteSessionResult("session.resume", "live", binding, "work");
  tracker.noteSessionResult("session.resume", "live", { replay_epoch: "b", subscription_id: "b1" }, "other");
  rememberSessionMapping("live", "stored", "work", binding);
  store.set(chatRuntimeBySessionAtom, { live: { ...createEmptyChatRuntime(), streamStatus: "streaming" } });
  store.set(mountedSessionOwnerAtom, { profile: "work", sessionIds: ["live", "stored"] });
  for (const profile of ["work", "other"]) {
    queryClient.setQueryData(["sessions", profile, 20, 0, "active"], {
      sessions: [{ id: "stored", profile, title: "old" }, { id: "another", title: "keep" }],
    });
    queryClient.setQueryData(["session", profile, "stored"], { id: "stored", title: "old" });
  }
  const emit = (title: string, seq: number, session_id = "stored", replay_epoch = "a") =>
    emitRawFrame({ type: "session.title", session_id: "live", replay_epoch, session_seq: seq,
      payload: { session_id, title } });
  emit("instant", 10);
  expect(mergeLiveRuntimeSummaries([], store.get(chatSessionSummaryMapAtom))).toMatchObject([
    { id: "stored", profile: "work", title: "instant" },
  ]);
  emit("自动标题", 11);
  emit("stale", 9);
  emit("wrong id", 12, "another");
  emit("wrong profile", 13, "stored", "b");
  emit("   ", 14);
  const original = window.__HERMES_RUNTIME__;
  try {
    window.__HERMES_RUNTIME__ = { platform: "web", connectionMode: "remote", apiBaseUrl: "https://other.example" };
    emit("wrong backend", 15);
    expect(mergeLiveRuntimeSummaries([], store.get(chatSessionSummaryMapAtom))).toEqual([]);
  } finally {
    window.__HERMES_RUNTIME__ = original;
  }
  expect(store.get(chatRuntimeBySessionAtom).live).toMatchObject({ ownerProfile: "work", sessionTitle: { id: "stored", title: "自动标题" } });
  for (const profile of ["work", "other"]) {
    const title = profile === "work" ? "自动标题" : "old";
    expect(queryClient.getQueryData(["session", profile, "stored"])).toMatchObject({ title });
    expect(queryClient.getQueryData(["sessions", profile, 20, 0, "active"])).toMatchObject({
      sessions: [{ title }, { title: "keep" }],
    });
  }
  release();
});
