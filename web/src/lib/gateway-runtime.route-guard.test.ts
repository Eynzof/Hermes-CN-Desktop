// @vitest-environment jsdom
import { QueryClient } from "@tanstack/react-query";
import { createStore } from "jotai";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GatewayEvent } from "@hermes/protocol";
import { __resetGatewayRuntimeForTests, acquireGatewayRuntime } from "@/lib/gateway-runtime";
import { __resetSessionProfilesForTests, rememberSessionProfile } from "@/lib/session-profile";
import { chatRuntimeBySessionAtom, gwSessionIdAtom } from "@/stores/chat";
import { createEmptyChatRuntime } from "@/stores/chat-runtime/types";
import {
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
  mockClient.current = null;
  __resetSessionProfilesForTests();
  vi.restoreAllMocks();
});

function setupFakeRuntime(
  store: ReturnType<typeof createStore>,
  requestImpl?: (method: string, params?: Record<string, unknown>) => Promise<unknown>,
) {
  const anyListeners = new Set<(event: GatewayEvent) => void>();
  const stateListeners = new Set<(state: string) => void>();
  const emitEvent = (event: GatewayEvent) => {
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
    connect: vi.fn(async () => {}),
    close: vi.fn(),
    enableAutoReconnect: vi.fn(),
    disableAutoReconnect: vi.fn(),
    request: vi.fn(requestImpl ?? (async () => ({}))),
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
  return { emitEvent, emitState, release };
}

describe("gateway-runtime claim-stage 4009 correlation & cross-profile safety (H192 P1-1)", () => {
  it("correlates claim-stage turn.failed 4009 strictly by (ownerProfile, sessionId, submission_id) even after session.info refreshes route, removing only the matched optimistic bubble", () => {
    const store = createStore();
    store.set(activeProfileAtom, "chief");
    rememberSessionProfile("gw-claim", "chief");
    const { emitEvent, release } = setupFakeRuntime(store);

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

    // Seed two bubbles: an older committed user/assistant turn + the newly submitted optimistic turn for sub-claim-1.
    store.set(chatRuntimeBySessionAtom, {
      "gw-claim": {
        ...createEmptyChatRuntime(100),
        streamStatus: "streaming",
        messages: [
          { id: "old-u", sessionId: "gw-claim", role: "user", createdAt: 10, status: "complete", parts: [{ type: "text", text: "old" }] },
          { id: "old-a", sessionId: "gw-claim", role: "assistant", createdAt: 11, status: "complete", parts: [{ type: "text", text: "old reply" }] },
          { id: "live-u-1", sessionId: "gw-claim", role: "user", createdAt: 100, status: "complete", parts: [{ type: "text", text: "claim draft" }] },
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
      draft: { text: "claim draft", attachments: [] },
      actionKind: "send",
      userMessageId: "live-u-1",
      assistantMessageId: "live-a-1",
      createdAt: 100,
    });

    // Core pushes fresh session.info (routeB) BEFORE emitting turn.failed (4009).
    emitEvent({
      type: "session.info",
      session_id: "gw-claim",
      payload: { route: routeB },
    } as GatewayEvent);
    expect(readSessionRouteFromStore(store, "chief", ["gw-claim"])?.route).toEqual(routeB);

    // Claim-stage turn.failed arrives with submission_id="sub-claim-1" & profile="chief".
    emitEvent({
      type: "turn.failed",
      session_id: "gw-claim",
      profile: "chief",
      payload: {
        code: 4009,
        reason: "route_mismatch",
        submission_id: "sub-claim-1",
        expected_route: routeA.token,
        route: routeB,
      },
    } as unknown as GatewayEvent);

    // 1. Mismatch keeps ORIGINAL expectedModel/Provider (routeA), NOT the refreshed session.info routeB!
    const mismatch = readRouteMismatch(store.get(routeMismatchByKeyAtom), "chief", ["gw-claim"]);
    expect(mismatch).toMatchObject({
      profile: "chief",
      expectedModel: "qwen3:32b",
      expectedProvider: "custom:strata",
      expectedToken: routeA.token,
      actualRoute: routeB,
      draft: { text: "claim draft", attachments: [] },
      submissionId: "sub-claim-1",
      unmatchedClaim: false,
    });

    // 2. ONLY the matched submission's optimistic bubbles were removed; older turns stay intact.
    const remainingIds = store.get(chatRuntimeBySessionAtom)["gw-claim"]?.messages.map((m) => m.id);
    expect(remainingIds).toEqual(["old-u", "old-a"]);

    // 3. Unmatched submission_id (or wrong profile) marks unmatchedClaim=true and does NOT hijack another profile's pending record.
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
    emitEvent({
      type: "turn.failed",
      session_id: "gw-claim",
      profile: "chief",
      payload: {
        code: 4009,
        reason: "route_mismatch",
        submission_id: "sub-unknown-999",
        route: routeB,
      },
    } as unknown as GatewayEvent);

    const unmatched = readRouteMismatch(store.get(routeMismatchByKeyAtom), "chief", ["gw-claim"]);
    expect(unmatched?.unmatchedClaim).toBe(true);
    expect(unmatched?.draft).toBeUndefined();
    release();
  });

  it("P1-3: reconnect replays older missed session.info BEFORE recording fresher session.resume snapshot at same revision", async () => {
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

    const olderReplayedRoute = {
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

    const { emitState, release } = setupFakeRuntime(store, async (method) => {
      if (method === "session.resume") {
        return {
          session_id: "gw-reconn",
          resumed: "gw-reconn",
          last_sequence: 6,
          info: { route: fresherSnapshotRoute },
          replay: {
            session_id: "gw-reconn",
            last_sequence: 6,
            events: [
              {
                type: "session.info",
                session_id: "gw-reconn",
                seq: 4,
                payload: { route: olderReplayedRoute },
              },
            ],
          },
        };
      }
      return {};
    });

    // Simulate reconnect cycle: disconnected -> open triggers reattachActiveSession().
    emitState("reconnecting");
    emitState("open");
    await new Promise((r) => setTimeout(r, 25));

    // Snapshot routeB (at last_sequence=6) MUST win over older replayed routeA (at seq=4) at same revision!
    expect(readSessionRouteFromStore(store, "chief", ["gw-reconn"])?.route).toEqual(
      fresherSnapshotRoute,
    );
    release();
  });
});
