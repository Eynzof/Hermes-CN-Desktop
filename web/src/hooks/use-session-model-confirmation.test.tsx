// @vitest-environment jsdom
import { useCallback, useState } from "react";
import { act, cleanup, renderHook } from "@testing-library/react";
import { createStore, Provider } from "jotai";
import type { PropsWithChildren } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RouteView, SessionDetail, SessionUsageResult } from "@hermes/protocol";
import { RouteUnconfirmedError } from "@/lib/session-route";
import {
  currentRouteObservationSeq,
  recordSessionRouteAtom,
} from "@/stores/session-route";
import { useSessionModelConfirmation } from "./use-session-model-confirmation";

function makeRoute(overrides: Partial<RouteView> = {}): RouteView {
  return {
    model: "claude-sonnet-4-6",
    provider: "anthropic",
    source: "session_pick",
    revision: 1,
    token: "rt1:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    pending: null,
    conflict: null,
    ...overrides,
  };
}

function createWrapper(store = createStore()) {
  const wrapper = ({ children }: PropsWithChildren) => <Provider store={store}>{children}</Provider>;
  return { store, wrapper };
}

function useReading(
  id: string,
  detail: { model: string; provider?: string } | null,
  read: () => Promise<SessionUsageResult>,
  opts?: { supportsRouteGuard?: boolean; switching?: boolean },
) {
  const [usage, setUsage] = useState<{ id: string; value: SessionUsageResult }>();
  const refresh = useCallback(async () => {
    try {
      const value = await read();
      setUsage({ id, value });
    } catch {
      /* unavailable */
    }
  }, [id, read]);
  return useSessionModelConfirmation({
    profile: "profile",
    sessionId: id,
    detail,
    usage: usage?.id === id ? usage.value : null,
    supportsRouteGuard: opts?.supportsRouteGuard,
    switching: opts?.switching,
    refresh,
  });
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("useSessionModelConfirmation (H192 server-authoritative & fail-closed)", () => {
  it("恢复应答缺模型时，用会话读数提前解除等待，切换对话清除原模型", async () => {
    const { wrapper } = createWrapper();
    let resolve!: (usage: SessionUsageResult) => void;
    const usage = vi.fn(() => new Promise<SessionUsageResult>((done) => { resolve = done; }));
    const view = renderHook(({ id }) => useReading(id, null, usage), {
      initialProps: { id: "one" },
      wrapper,
    });
    let send!: Promise<string>;
    await act(async () => { send = view.result.current.confirm(async () => "one"); });
    expect(view.result.current.status).toBe("confirming");
    await act(async () => resolve({ model: "original" }));
    await expect(send).resolves.toBe("one");
    expect(view.result.current.model).toEqual({ model: "original" });
    view.rerender({ id: "two" });
    expect(view.result.current.model).toBeNull();
  });

  it("超时未拿到权威路由时 fail-closed 拒绝发送并置为 unknown，绝不静默放行", async () => {
    const { wrapper } = createWrapper();
    vi.useFakeTimers();
    const usage = vi.fn<() => Promise<SessionUsageResult>>().mockRejectedValue(new Error("offline"));
    const view = renderHook(() => useReading("one", null, usage), { wrapper });

    let caught: unknown;
    let send!: Promise<void>;
    await act(async () => {
      send = view.result.current.confirm(async () => "one").then(
        () => {
          throw new Error("should not resolve without route");
        },
        (err) => {
          caught = err;
        },
      );
    });
    expect(view.result.current.status).toBe("confirming");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1999);
    });
    expect(caught).toBeUndefined();
    expect(view.result.current.status).toBe("confirming");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
      await send;
    });
    expect(caught).toBeInstanceOf(RouteUnconfirmedError);
    expect(view.result.current.status).toBe("unknown");
  });

  it("等待期间详情返回即可继续，原会话的迟到读数不覆盖新会话", async () => {
    const { wrapper } = createWrapper();
    let finishRead!: (usage: SessionUsageResult) => void;
    const read = vi.fn(() => new Promise<SessionUsageResult>((done) => { finishRead = done; }));
    const view = renderHook(
      ({ id, model }: { id: string; model?: string }) => useReading(id, model ? { model } : null, read),
      { initialProps: { id: "old" } as { id: string; model?: string }, wrapper },
    );
    let send!: Promise<string>;
    await act(async () => { send = view.result.current.confirm(async () => "old"); });
    view.rerender({ id: "old", model: "archived" });
    await expect(send).resolves.toBe("old");
    view.rerender({ id: "new" });
    await act(async () => finishRead({ model: "old-route" }));
    expect(view.result.current.model).toBeNull();
  });

  it("移除 rank-3 永久锁死：更高 revision 或更新的 WS RouteView 立即覆盖旧 REST detail", () => {
    const { store, wrapper } = createWrapper();
    const refresh = async () => {};
    const restRouteRev2 = makeRoute({
      model: "old-rest-model",
      provider: "openai",
      revision: 2,
      token: "rt1:11111111111111111111111111111111",
    });
    const wsRouteRev3 = makeRoute({
      model: "qwen3:32b",
      provider: "custom:strata",
      revision: 3,
      token: "rt1:22222222222222222222222222222222",
    });

    const detail: SessionDetail = {
      id: "sess-1",
      model: "old-rest-model",
      provider: "openai",
      title: "Test Session",
      started_at: 1,
      ended_at: null,
      message_count: 2,
      input_tokens: 0,
      output_tokens: 0,
      estimated_cost_usd: null,
      route: restRouteRev2,
    };

    const view = renderHook(
      (props: Parameters<typeof useSessionModelConfirmation>[0]) => useSessionModelConfirmation(props),
      {
        initialProps: {
          profile: "chief",
          sessionId: "sess-1",
          gatewaySessionId: "gw-1",
          sessionDetail: detail,
          supportsRouteGuard: true,
          refresh,
        },
        wrapper,
      },
    );

    expect(view.result.current.model).toEqual({ model: "old-rest-model", provider: "openai" });
    expect(view.result.current.expectedRouteToken).toBe(restRouteRev2.token);

    // WS session.updated pushes rev 3 — MUST immediately supersede REST detail (no rank-3 lock!).
    act(() => {
      store.set(recordSessionRouteAtom, {
        profile: "chief",
        sessionIds: ["gw-1", "sess-1"],
        route: wsRouteRev3,
        fromWireRouteView: true,
        origin: "ws_event",
      });
    });

    expect(view.result.current.model).toEqual({ model: "qwen3:32b", provider: "custom:strata" });
    expect(view.result.current.expectedRouteToken).toBe(wsRouteRev3.token);

    // A stale lower-revision REST detail refetch must NOT regress rev 3 back to rev 2.
    view.rerender({
      profile: "chief",
      sessionId: "sess-1",
      gatewaySessionId: "gw-1",
      sessionDetail: { ...detail, route: restRouteRev2 },
      supportsRouteGuard: true,
      refresh,
    });
    expect(view.result.current.model).toEqual({ model: "qwen3:32b", provider: "custom:strata" });
    expect(view.result.current.expectedRouteToken).toBe(wsRouteRev3.token);
  });

  it("如实透出 switching、pending (deferred) 与 conflict，并在有 pending 时以 pending.token 作为 expectedRouteToken", async () => {
    const { store, wrapper } = createWrapper();
    const refresh = async () => {};
    const routeWithPending = makeRoute({
      model: "active-model",
      provider: "openai",
      revision: 4,
      token: "rt1:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      pending: {
        model: "next-turn-model",
        provider: "custom:strata",
        token: "rt1:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        state: "queued",
      },
      conflict: {
        dropped_model: "legacy-missing",
        dropped_provider: "custom:deleted",
        reason: "provider_not_routable",
      },
    });

    store.set(recordSessionRouteAtom, {
      profile: "default",
      sessionIds: ["sess-2"],
      route: routeWithPending,
      fromWireRouteView: true,
      origin: "ws_event",
    });

    const view = renderHook(
      ({ switching }: { switching: boolean }) =>
        useSessionModelConfirmation({
          profile: "default",
          sessionId: "sess-2",
          switching,
          supportsRouteGuard: true,
          refresh,
        }),
      { initialProps: { switching: false }, wrapper },
    );

    // Active model stays active-model; pending is surfaced separately; expectedRouteToken is pending.token.
    expect(view.result.current.model).toEqual({ model: "active-model", provider: "openai" });
    expect(view.result.current.pendingRoute).toEqual(routeWithPending.pending);
    expect(view.result.current.conflict).toEqual(routeWithPending.conflict);
    expect(view.result.current.expectedRouteToken).toBe("rt1:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb");
    expect(view.result.current.status).toBeUndefined();

    // Switching blocks confirm fail-closed.
    view.rerender({ switching: true });
    expect(view.result.current.status).toBe("switching");
    await expect(view.result.current.confirm(async () => "sess-2")).rejects.toBeInstanceOf(
      RouteUnconfirmedError,
    );
  });

  it("支持 route-guard-v1 时，仅有 history 兜底且无 wire token 时阻止发送，并按档案隔离", async () => {
    const { store, wrapper } = createWrapper();
    vi.useFakeTimers();
    const refresh = vi.fn(async () => {});
    const view = renderHook(
      ({ profile }: { profile: string }) =>
        useSessionModelConfirmation({
          profile,
          sessionId: "shared-id",
          history: "history-only-model",
          supportsRouteGuard: true,
          refresh,
        }),
      { initialProps: { profile: "chief" }, wrapper },
    );

    // History model may render as display fallback, but without wire RouteView.token confirm must wait & fail closed.
    expect(view.result.current.expectedRouteToken).toBeUndefined();
    let caught: unknown;
    let send!: Promise<void>;
    await act(async () => {
      send = view.result.current.confirm(async () => "shared-id").then(
        () => {},
        (err) => { caught = err; },
      );
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
      await send;
    });
    expect(caught).toBeInstanceOf(RouteUnconfirmedError);

    // Recording a wire RouteView under chief must NOT leak into cfo for the same sessionId.
    act(() => {
      store.set(recordSessionRouteAtom, {
        profile: "chief",
        sessionIds: ["shared-id"],
        route: makeRoute({ model: "chief-only-model", token: "rt1:cccccccccccccccccccccccccccccccc" }),
        fromWireRouteView: true,
        origin: "rpc_resume",
      });
    });
    expect(view.result.current.model?.model).toBe("chief-only-model");
    expect(view.result.current.expectedRouteToken).toBe("rt1:cccccccccccccccccccccccccccccccc");

    view.rerender({ profile: "cfo" });
    expect(view.result.current.model?.model).toBe("history-only-model");
    expect(view.result.current.expectedRouteToken).toBeUndefined();
  });

  it("P1-3: 同 revision 下延迟返回的 REST detail 与 session.stats 不覆盖更新的实时 WS 路由", () => {
    const { store, wrapper } = createWrapper();
    const refresh = async () => {};
    const routeA = makeRoute({
      model: "model-a",
      provider: "openai",
      revision: 5,
      token: "rt1:11111111111111111111111111111111",
    });
    const routeB = makeRoute({
      model: "model-b",
      provider: "anthropic",
      revision: 5,
      token: "rt1:22222222222222222222222222222222",
    });

    // Capture requestSeq BEFORE live WS event arrives (simulating in-flight REST/stats reads).
    const detailReqSeq = currentRouteObservationSeq();
    const usageReqSeq = currentRouteObservationSeq();

    // Live WS event arrives with routeB at rev 5.
    store.set(recordSessionRouteAtom, {
      profile: "chief",
      sessionIds: ["gw-fence", "sess-fence"],
      route: routeB,
      fromWireRouteView: true,
      origin: "ws_event",
    });

    const staleDetail: SessionDetail = {
      id: "sess-fence",
      model: "model-a",
      provider: "openai",
      title: "Fence Test",
      started_at: 1,
      ended_at: null,
      message_count: 1,
      input_tokens: 0,
      output_tokens: 0,
      estimated_cost_usd: null,
      route: routeA,
    };
    const staleUsage: SessionUsageResult = {
      model: "model-a",
      provider: "openai",
      route: routeA,
    };

    const view = renderHook(
      (props: Parameters<typeof useSessionModelConfirmation>[0]) => useSessionModelConfirmation(props),
      {
        initialProps: {
          profile: "chief",
          sessionId: "sess-fence",
          gatewaySessionId: "gw-fence",
          sessionDetail: staleDetail,
          detailRequestSeq: detailReqSeq,
          usage: staleUsage,
          usageRequestSeq: usageReqSeq,
          supportsRouteGuard: true,
          refresh,
        },
        wrapper,
      },
    );

    // Delayed same-revision REST & stats responses MUST NOT clobber live WS routeB.
    expect(view.result.current.model).toEqual({ model: "model-b", provider: "anthropic" });
    expect(view.result.current.expectedRouteToken).toBe(routeB.token);
  });

  it("P1-6: pending.state === awaiting_confirm 时暂停发送并清空 expectedRouteToken", async () => {
    const { store, wrapper } = createWrapper();
    const refresh = async () => {};
    const awaitingRoute = makeRoute({
      model: "active-m",
      provider: "openai",
      revision: 6,
      token: "rt1:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      pending: {
        model: "guarded-expensive-m",
        provider: "anthropic",
        token: "rt1:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        state: "awaiting_confirm",
      },
    });
    store.set(recordSessionRouteAtom, {
      profile: "chief",
      sessionIds: ["sess-await"],
      route: awaitingRoute,
      fromWireRouteView: true,
      origin: "ws_event",
    });

    const view = renderHook(
      () =>
        useSessionModelConfirmation({
          profile: "chief",
          sessionId: "sess-await",
          supportsRouteGuard: true,
          refresh,
        }),
      { wrapper },
    );

    expect(view.result.current.expectedRouteToken).toBeUndefined();
    await expect(view.result.current.confirm(async () => "sess-await")).rejects.toBeInstanceOf(
      RouteUnconfirmedError,
    );
  });
});
