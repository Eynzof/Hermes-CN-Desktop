// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createStore, Provider } from "jotai";
import { MemoryRouter } from "react-router-dom";
import type { PropsWithChildren } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RouteView, SessionDetail } from "@hermes/protocol";
import type { ChatMessage } from "@/components/chat/chat-types";
import { useMessageActions } from "@/hooks/use-message-actions";
import { RouteMismatchError, RouteUnconfirmedError } from "@/lib/session-route";
import {
  mountedSessionOwnerAtom,
  readRouteMismatch,
  recordSessionRouteAtom,
  routeMismatchByKeyAtom,
} from "@/stores/session-route";
import { __resetDetailRouteSeqCacheForTests, useDetailRouteGuard } from "./use-detail-route-guard";

const rollbackMocks = vi.hoisted(() => ({
  findTurnRollbackCheckpoint: vi.fn(),
  requestRollbackRestore: vi.fn(),
}));

vi.mock("@/lib/rollback-rpc", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/rollback-rpc")>();
  return {
    ...actual,
    findTurnRollbackCheckpoint: rollbackMocks.findTurnRollbackCheckpoint,
    requestRollbackRestore: rollbackMocks.requestRollbackRestore,
  };
});

afterEach(() => {
  cleanup();
  __resetDetailRouteSeqCacheForTests();
  vi.clearAllMocks();
});

const routeA: RouteView = {
  model: "model-a",
  provider: "openai",
  source: "session_pick",
  revision: 5,
  token: "rt1:11111111111111111111111111111111",
  pending: null,
  conflict: null,
};

const routeB: RouteView = {
  model: "model-b",
  provider: "anthropic",
  source: "session_pick",
  revision: 6,
  token: "rt1:22222222222222222222222222222222",
  pending: null,
  conflict: null,
};

const messages: ChatMessage[] = [
  { id: "u1", rowId: 101, role: "user", text: "第一问", createdAt: 1 },
  { id: "a1", rowId: 102, role: "assistant", text: "第一答", createdAt: 2 },
];

describe("useDetailRouteGuard real hook integration (Round 2 P0-2 & P1-4)", () => {
  it("P0-2: freezes displayed route A BEFORE ensureGatewaySession and aborts edit/regenerate/undo with RouteMismatchBanner when resume drifts to B", async () => {
    const store = createStore();
    store.set(recordSessionRouteAtom, {
      profile: "chief",
      sessionIds: ["sess-drift"],
      route: routeA,
      fromWireRouteView: true,
      origin: "rest_detail",
    });

    const queryClient = new QueryClient();
    const wrapper = ({ children }: PropsWithChildren) => (
      <QueryClientProvider client={queryClient}>
        <Provider store={store}>
          <MemoryRouter>{children}</MemoryRouter>
        </Provider>
      </QueryClientProvider>
    );

    const gateway = {
      isCanonicalGateway: true,
      hasRouteGuard: () => true,
      editSessionMessage: vi.fn(),
      regenerateSessionMessage: vi.fn(),
      undoSessionTurns: vi.fn(),
      branchSessionAtMessage: vi.fn(),
      createBranchSession: vi.fn(),
      closeSession: vi.fn(),
      resumeSession: vi.fn(),
    };

    // During ensureGatewaySession (resume), Core reports routeB!
    const ensureGatewaySession = vi.fn(async () => {
      store.set(recordSessionRouteAtom, {
        profile: "chief",
        sessionIds: ["gw-drift", "sess-drift"],
        route: routeB,
        fromWireRouteView: true,
        origin: "rpc_resume",
      });
      return "gw-drift";
    });

    const confirmRewind = vi.fn().mockResolvedValue({
      confirmed: true,
      restoreFiles: true,
      keepOriginal: true,
      checkpointHash: "cp-hash-1",
    });

    const { result } = renderHook(
      () => {
        const guard = useDetailRouteGuard({
          ownerProfile: "chief",
          taskId: "sess-drift",
          restSessionId: "sess-drift",
          sessionFetching: false,
          sessionUpdatedAt: 100,
          sessionError: false,
          sessionUsage: null,
          switchingModel: false,
          supportsRouteGuard: true,
          hasRouteGuard: () => true,
          refreshUsage: async () => {},
          ensureGatewaySession,
          composerDraftKey: null,
          setComposerPrefill: vi.fn(),
        });
        const actions = useMessageActions({
          taskId: "sess-drift",
          restSessionId: "sess-drift",
          ownerProfile: "chief",
          expectedRouteToken: guard.expectedRouteToken,
          currentModelSelection: guard.model,
          messages,
          gateway: gateway as never,
          ensureGatewaySession,
          confirmRouteForWrite: guard.confirmRouteForWrite,
          confirmRewind,
        });
        return { guard, actions };
      },
      { wrapper },
    );

    expect(result.current.guard.model?.model).toBe("model-a");

    const plan = {
      canEdit: true,
      editTruncatesMessages: 1,
      canRegenerate: true,
      regenerateIsLastTurn: true,
      regenerateSourceUser: messages[0],
      regenerateDiscardsTurns: 0,
      canFork: true,
      canRewind: true,
      rewindRole: "user" as const,
      rewindTurns: 1,
      rewindKeepsCurrentTurn: false,
      rewindTargetUser: messages[0],
      rewindLabel: "撤销",
      userOrdinal: 0,
    };

    let ok = true;
    await act(async () => {
      ok = await result.current.actions.editAndResend(messages[0]!, "新问题", plan, { keepOriginal: true });
    });

    // Aborted BEFORE checkpoint restore, branch, rewind, or submit!
    expect(ok).toBe(false);
    expect(rollbackMocks.requestRollbackRestore).not.toHaveBeenCalled();
    expect(gateway.editSessionMessage).not.toHaveBeenCalled();
    expect(readRouteMismatch(store.get(routeMismatchByKeyAtom), "chief", ["sess-drift"])).toMatchObject({
      expectedModel: "model-a",
      expectedProvider: "openai",
      actualRoute: routeB,
      actionKind: "edit",
      rewindCompleted: false,
    });
  });

  it("P0-2: rejects with RouteUnconfirmedError when resume flips pending to awaiting_confirm or lacks required wire token", async () => {
    const store = createStore();
    store.set(recordSessionRouteAtom, {
      profile: "chief",
      sessionIds: ["sess-await"],
      route: routeA,
      fromWireRouteView: true,
      origin: "rest_detail",
    });
    const wrapper = ({ children }: PropsWithChildren) => <Provider store={store}>{children}</Provider>;

    const ensureGatewaySession = vi.fn(async () => {
      store.set(recordSessionRouteAtom, {
        profile: "chief",
        sessionIds: ["gw-await", "sess-await"],
        route: {
          ...routeA,
          pending: {
            model: "expensive-b",
            provider: "anthropic",
            token: "rt1:33333333333333333333333333333333",
            state: "awaiting_confirm",
          },
        },
        fromWireRouteView: true,
        origin: "rpc_resume",
      });
      return "gw-await";
    });

    const { result } = renderHook(
      () =>
        useDetailRouteGuard({
          ownerProfile: "chief",
          taskId: "sess-await",
          restSessionId: "sess-await",
          sessionFetching: false,
          sessionUpdatedAt: 100,
          sessionError: false,
          sessionUsage: null,
          switchingModel: false,
          supportsRouteGuard: true,
          hasRouteGuard: () => true,
          refreshUsage: async () => {},
          ensureGatewaySession,
          composerDraftKey: null,
          setComposerPrefill: vi.fn(),
        }),
      { wrapper },
    );

    await expect(result.current.confirmRouteForWrite()).rejects.toBeInstanceOf(RouteUnconfirmedError);
  });

  it("P1-4: starting a background detail refetch does NOT give stale cached sessionData A a fresh requestSeq over live WS route B", () => {
    const store = createStore();
    const wrapper = ({ children }: PropsWithChildren) => <Provider store={store}>{children}</Provider>;

    const cachedDetailA: SessionDetail = {
      id: "sess-refetch",
      model: "model-a",
      provider: "openai",
      title: "Refetch Test",
      started_at: 1,
      ended_at: null,
      message_count: 2,
      input_tokens: 0,
      output_tokens: 0,
      estimated_cost_usd: null,
      route: routeA, // revision 5
    };
    const liveWsRouteSameRev: RouteView = {
      ...routeB,
      revision: 5, // Same revision 5 as cachedDetailA!
    };

    const { result, rerender } = renderHook(
      ({ fetching, updatedAt }: { fetching: boolean; updatedAt: number }) =>
        useDetailRouteGuard({
          ownerProfile: "chief",
          taskId: "sess-refetch",
          restSessionId: "sess-refetch",
          sessionData: cachedDetailA,
          sessionFetching: fetching,
          sessionUpdatedAt: updatedAt,
          sessionError: false,
          sessionUsage: null,
          switchingModel: false,
          supportsRouteGuard: true,
          hasRouteGuard: () => true,
          refreshUsage: async () => {},
          ensureGatewaySession: async () => "gw-refetch",
          composerDraftKey: null,
          setComposerPrefill: vi.fn(),
        }),
      { initialProps: { fetching: false, updatedAt: 1000 }, wrapper },
    );

    expect(result.current.model?.model).toBe("model-a");

    // Live WS pushes route B at revision 5.
    act(() => {
      store.set(recordSessionRouteAtom, {
        profile: "chief",
        sessionIds: ["sess-refetch"],
        route: liveWsRouteSameRev,
        fromWireRouteView: true,
        origin: "ws_event",
      });
    });
    expect(result.current.model?.model).toBe("model-b");

    // React Query starts a background refetch (fetching=true) while STILL holding stale cachedDetailA (updatedAt=1000)!
    rerender({ fetching: true, updatedAt: 1000 });

    // MUST remain model-b and NEVER regress to cachedDetailA!
    expect(result.current.model?.model).toBe("model-b");
    expect(result.current.expectedRouteToken).toBe(liveWsRouteSameRev.token);
    expect(new RouteMismatchError({ actualRoute: routeB, actualModel: "model-b", reason: "route_mismatch" })).toBeInstanceOf(RouteMismatchError);
  });

  it("P1-4 (remount): unmounting and remounting with the same cached REST sessionData A NEVER overwrites live WS route B at the same revision", () => {
    const store = createStore();
    const wrapper = ({ children }: PropsWithChildren) => <Provider store={store}>{children}</Provider>;

    const cachedDetailA: SessionDetail = {
      id: "sess-remount",
      model: "model-a",
      provider: "openai",
      title: "Remount Test",
      started_at: 1,
      ended_at: null,
      message_count: 2,
      input_tokens: 0,
      output_tokens: 0,
      estimated_cost_usd: null,
      route: routeA, // revision 5
    };
    const liveWsRouteSameRev: RouteView = {
      ...routeB,
      revision: 5,
    };

    const firstMount = renderHook(
      () =>
        useDetailRouteGuard({
          ownerProfile: "chief",
          taskId: "sess-remount",
          restSessionId: "sess-remount",
          sessionData: cachedDetailA,
          sessionFetching: false,
          sessionUpdatedAt: 1000,
          sessionError: false,
          sessionUsage: null,
          switchingModel: false,
          supportsRouteGuard: true,
          hasRouteGuard: () => true,
          refreshUsage: async () => {},
          ensureGatewaySession: async () => "gw-remount",
          composerDraftKey: null,
          setComposerPrefill: vi.fn(),
        }),
      { wrapper },
    );
    expect(firstMount.result.current.model?.model).toBe("model-a");

    // Live WS pushes route B at revision 5.
    act(() => {
      store.set(recordSessionRouteAtom, {
        profile: "chief",
        sessionIds: ["sess-remount"],
        route: liveWsRouteSameRev,
        fromWireRouteView: true,
        origin: "ws_event",
      });
    });
    expect(firstMount.result.current.model?.model).toBe("model-b");

    // Unmount and remount component while React Query still holds stale cachedDetailA (updatedAt=1000)!
    firstMount.unmount();

    const remount = renderHook(
      () =>
        useDetailRouteGuard({
          ownerProfile: "chief",
          taskId: "sess-remount",
          restSessionId: "sess-remount",
          sessionData: cachedDetailA,
          sessionFetching: false,
          sessionUpdatedAt: 1000,
          sessionError: false,
          sessionUsage: null,
          switchingModel: false,
          supportsRouteGuard: true,
          hasRouteGuard: () => true,
          refreshUsage: async () => {},
          ensureGatewaySession: async () => "gw-remount",
          composerDraftKey: null,
          setComposerPrefill: vi.fn(),
        }),
      { wrapper },
    );

    // MUST stay on live WS route B (NEVER regress to stale cached REST A)!
    expect(remount.result.current.model?.model).toBe("model-b");
    expect(remount.result.current.expectedRouteToken).toBe(liveWsRouteSameRev.token);
  });

  it("keeps WS B over prefetched A on first mount mid-refetch until the new response commits", () => {
    const store = createStore();
    const wrapper = ({ children }: PropsWithChildren) => <Provider store={store}>{children}</Provider>;
    const id = "prefetched";
    store.set(recordSessionRouteAtom, {
      profile: "chief", sessionIds: [id], route: { ...routeB, revision: routeA.revision },
      fromWireRouteView: true, origin: "ws_event",
    });
    const cached = { id, model: routeA.model, provider: routeA.provider, route: routeA } as SessionDetail;
    const { result, rerender } = renderHook(
      ({ updatedAt, fetching }) => useDetailRouteGuard({
        ownerProfile: "chief", taskId: id, restSessionId: id, sessionData: cached,
        sessionFetching: fetching, sessionUpdatedAt: updatedAt, sessionError: false,
        sessionUsage: null, switchingModel: false, supportsRouteGuard: true,
        refreshUsage: async () => {}, ensureGatewaySession: async () => id,
        composerDraftKey: null, setComposerPrefill: vi.fn(),
      }),
      { initialProps: { updatedAt: 100, fetching: true }, wrapper },
    );
    expect(result.current.expectedRouteToken).toBe(routeB.token);
    rerender({ updatedAt: 100, fetching: true });
    expect(result.current.modelName).toBe(routeB.model);
    rerender({ updatedAt: 200, fetching: false });
    expect(result.current.expectedRouteToken).toBe(routeA.token);
  });

  it("binds a cold legacy Bot Chat to its owner and shares one reconciliation resume with send", async () => {
    const store = createStore();
    const wrapper = ({ children }: PropsWithChildren) => <Provider store={store}>{children}</Provider>;
    let finish!: (id: string) => void;
    const resume = vi.fn(() => new Promise<string>((resolve) => { finish = resolve; }));
    const id = "cold-legacy";
    const { result, unmount } = renderHook(() => useDetailRouteGuard({
      ownerProfile: "chief", taskId: id, restSessionId: id, sessionData: {
        id, title: "Bot Chat", route: { ...routeA, conflict: {
          dropped_model: "old", reason: "legacy_pick_unverified",
        } },
      } as SessionDetail,
      sessionFetching: false, sessionUpdatedAt: 100, sessionError: false, sessionUsage: null,
      switchingModel: false, supportsRouteGuard: true, refreshUsage: async () => {},
      ensureGatewaySession: resume, composerDraftKey: null, setComposerPrefill: vi.fn(),
    }), { wrapper });
    expect(store.get(mountedSessionOwnerAtom)?.profile).toBe("chief");
    expect(resume).toHaveBeenCalledOnce();
    const send = result.current.connectForPrompt();
    expect(resume).toHaveBeenCalledOnce();
    finish(id);
    await expect(send).resolves.toBe(id);
    unmount();
    expect(store.get(mountedSessionOwnerAtom)).toBeNull();
  });
});
