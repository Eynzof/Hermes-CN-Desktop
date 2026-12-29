// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createStore, Provider } from "jotai";
import type { PropsWithChildren } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildComposerContextUsage } from "@/lib/context-usage";
import { normalizeCanonicalResult } from "@hermes/gateway-client";
import { SessionUsageResult } from "@hermes/protocol";
import {
  readSessionRouteFromStore,
  recordSessionRouteAtom,
} from "@/stores/session-route";
import { useSessionUsagePolling, usageNeedsResume } from "./use-session-usage-polling";

type Listener = (event: { type: string; session_id?: string; replay_epoch?: string; payload?: unknown }) => void;
const listeners = vi.hoisted(() => new Map<string, Set<Listener>>());
vi.mock("@/lib/gateway-client", () => ({
  getGatewayClient: () => ({
    isCanonicalGateway: true,
    resolveEventProfile: (_id: string, epoch?: string) => epoch === "ep-cfo" ? "cfo" : undefined,
    on: (type: string, cb: Listener) => {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(cb);
      return () => listeners.get(type)!.delete(cb);
    },
  }),
}));
vi.mock("@/hooks/use-profiles", () => ({ useActiveProfileName: () => "default" }));

function emit(type: string, session_id: string, payload: unknown) {
  for (const cb of listeners.get(type) ?? []) cb({ type, session_id, payload });
}

const wrapper = ({ children }: PropsWithChildren) => (
  <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>
);

function mount(getSessionUsage: (id: string) => Promise<SessionUsageResult>, busy = true) {
  return renderHook(
    ({ gatewaySessionId }) =>
      useSessionUsagePolling({ gatewaySessionId, restSessionId: "rest-1", runtimeIsBusy: busy, getSessionUsage }),
    { wrapper, initialProps: { gatewaySessionId: "gw-1" as string | undefined } },
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  listeners.clear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("useSessionUsagePolling", () => {
  it("reads once, then follows session.usage events instead of polling during a turn", async () => {
    const getSessionUsage = vi.fn(async () => ({ input: 10, context_used: 100 }));
    const { result } = mount(getSessionUsage, true);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(result.current[0]).toMatchObject({ context_used: 100 });

    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(getSessionUsage).toHaveBeenCalledTimes(1);

    act(() => emit("session.usage", "gw-1", { usage: { input: 50, context_used: 900 } }));
    expect(result.current[0]).toMatchObject({ context_used: 900 });
    act(() => emit("session.usage", "other", { usage: { context_used: 1 } }));
    expect(result.current[0]).toMatchObject({ context_used: 900 });

    act(() => emit("message.complete", "gw-1", { usage: { context_used: 1200 } }));
    expect(result.current[0]).toMatchObject({ context_used: 1200 });
    expect(getSessionUsage).toHaveBeenCalledTimes(1);
  });

  it("keeps measured context across a usage event, flat stats refresh, and a cold reply", async () => {
    const route = {
      model: "m", provider: "p", source: "session_pick", revision: 4,
      token: "rt1:33333333333333333333333333333333",
    };
    const stats = { context_tokens: 8000, context_length: 32000, compression_count: 2, route, api_calls: 6 };
    const getSessionUsage = vi.fn(async () => SessionUsageResult.parse(normalizeCanonicalResult("session.usage", stats, {})));
    const { result } = mount(getSessionUsage);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    act(() => emit("session.usage", "gw-1", { usage: { context_used: 6000, context_max: 32000, compressions: 1 } }));
    await act(async () => { await result.current[2]("gw-1"); });
    expect(result.current[0]).toMatchObject({ ...stats, context_used: 8000, context_max: 32000, compressions: 2 });
    const composer = () => buildComposerContextUsage({ live: result.current[0], estimatedUsed: 22 });
    expect(composer()).toMatchObject({ used: 8000, max: 32000, compressions: 2, estimated: false });
    const cold = { context_tokens: 0, context_length: null, compression_count: 2 };
    act(() => result.current[1](SessionUsageResult.parse(normalizeCanonicalResult("session.stats", cold, {})), 5));
    expect(composer()).toMatchObject({ used: 8000, max: 32000, estimated: false });
  });

  it("discards a pre-compression measurement until a new measurement arrives", async () => {
    const { result } = mount(async () => ({ context_used: 8000, context_max: 32000, compressions: 1 }));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    const cold = { context_tokens: 0, context_length: null, compression_count: 2 };
    act(() => result.current[1](SessionUsageResult.parse(normalizeCanonicalResult("session.stats", cold, {})), 1));
    expect(result.current[0]).toMatchObject({ context_used: 0, compressions: 2 });
    act(() => emit("session.usage", "gw-1", { usage: { context_used: 2000, compressions: 2 } }));
    expect(result.current[0]?.context_used).toBe(2000);
  });

  it("stops asking about a runtime Core reports as reaped and keeps the last figure", async () => {
    const getSessionUsage = vi.fn(async () => ({ needs_resume: true, session_id: "gw-1" }) as SessionUsageResult);
    const { result } = mount(getSessionUsage);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(result.current[0]).toBeNull();

    // A completion without a usage payload would normally trigger a read.
    act(() => emit("message.complete", "gw-1", {}));
    await act(async () => { await result.current[2]("gw-1"); });
    expect(getSessionUsage).toHaveBeenCalledTimes(1);

    // Callers that write a reply through setSessionUsage are filtered too.
    act(() => result.current[1]({ context_used: 42 }));
    act(() => result.current[1]({ needs_resume: true, session_id: "gw-1" } as SessionUsageResult));
    expect(result.current[0]).toMatchObject({ context_used: 42 });
  });

  it("reads the new runtime after a resume", async () => {
    const getSessionUsage = vi.fn(async (id: string) =>
      (id === "gw-1" ? { needs_resume: true, session_id: "gw-1" } : { context_used: 7 }) as SessionUsageResult);
    const { result, rerender } = mount(getSessionUsage);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    rerender({ gatewaySessionId: "gw-2" });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(getSessionUsage).toHaveBeenLastCalledWith("gw-2");
    expect(result.current[0]).toMatchObject({ context_used: 7 });
  });

  it("recognises the needs_resume reply", () => {
    expect(usageNeedsResume({ needs_resume: true })).toBe(true);
    expect(usageNeedsResume({ context_used: 1 })).toBe(false);
    expect(usageNeedsResume(null)).toBe(false);
  });

  it("isolates usage and recorded RouteView by ownerProfile and invalidates ['session'] on message.complete (H192)", async () => {
    const store = createStore();
    const queryClient = new QueryClient();
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");
    const cfoRoute = {
      model: "qwen3:32b",
      provider: "custom:strata",
      source: "session_pick" as const,
      revision: 3,
      token: "rt1:33333333333333333333333333333333",
      pending: null,
      conflict: null,
    };
    const getSessionUsage = vi.fn(async (_id: string, owner?: string | null): Promise<SessionUsageResult> => ({
      context_used: owner === "cfo" ? 500 : 10,
      model: owner === "cfo" ? "qwen3:32b" : "default-model",
      route: owner === "cfo" ? cfoRoute : undefined,
    }));

    const scopedWrapper = ({ children }: PropsWithChildren) => (
      <Provider store={store}>
        <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
      </Provider>
    );

    const { result, rerender } = renderHook(
      ({ ownerProfile }: { ownerProfile: string }) =>
        useSessionUsagePolling({
          gatewaySessionId: "gw-shared",
          restSessionId: "rest-shared",
          ownerProfile,
          runtimeIsBusy: false,
          getSessionUsage,
        }),
      { wrapper: scopedWrapper, initialProps: { ownerProfile: "cfo" } },
    );

    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(getSessionUsage).toHaveBeenCalledWith("gw-shared", "cfo");
    expect(result.current[0]).toMatchObject({ context_used: 500 });
    expect(readSessionRouteFromStore(store, "cfo", ["gw-shared", "rest-shared"])?.route).toEqual(cfoRoute);
    expect(readSessionRouteFromStore(store, "default", ["gw-shared", "rest-shared"])).toBeNull();

    // Switching ownerProfile on the same session ID must not show cfo's cached usage.
    rerender({ ownerProfile: "chief" });
    expect(result.current[0]).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(getSessionUsage).toHaveBeenLastCalledWith("gw-shared", "chief");
    expect(result.current[0]).toMatchObject({ context_used: 10 });

    // These direct listeners run before gateway-runtime's onAny reducer.
    for (const type of ["session.usage", "message.complete"]) {
      for (const cb of listeners.get(type) ?? []) {
        act(() => cb({ type, session_id: "gw-shared", replay_epoch: "ep-cfo", payload: {
          usage: { context_used: 777, route: cfoRoute },
        } }));
      }
    }
    expect(result.current[0]).toMatchObject({ context_used: 10 });
    expect(readSessionRouteFromStore(store, "chief", ["gw-shared"])?.route.model).not.toBe(cfoRoute.model);

    // message.complete invalidates ["session"] alongside ["session-messages"] and ["sessions"].
    act(() => emit("message.complete", "gw-shared", { usage: { context_used: 20 } }));
    await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["session"] });
  });

  it("preserves a live ws_event mid-turn model switch when message.complete reports the finished turn's non-wire usage.model (H259)", async () => {
    const store = createStore();
    const queryClient = new QueryClient();
    const getSessionUsage = vi.fn(async (): Promise<SessionUsageResult> => ({
      context_used: 100,
      model: "fake-model",
      provider: "custom",
    }));

    const scopedWrapper = ({ children }: PropsWithChildren) => (
      <Provider store={store}>
        <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
      </Provider>
    );

    const { result } = renderHook(
      () =>
        useSessionUsagePolling({
          gatewaySessionId: "gw-midturn",
          restSessionId: "rest-midturn",
          ownerProfile: "default",
          runtimeIsBusy: true,
          getSessionUsage,
        }),
      { wrapper: scopedWrapper },
    );

    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(readSessionRouteFromStore(store, "default", ["gw-midturn", "rest-midturn"])?.route.model).toBe("fake-model");

    // Mid-turn ws_event announces switch to gpt-6.2-sol.
    act(() => {
      store.set(recordSessionRouteAtom, {
        profile: "default",
        sessionIds: ["gw-midturn", "rest-midturn"],
        route: {
          model: "gpt-6.2-sol",
          provider: "openai",
          source: "session_pick",
          revision: 0,
          token: "",
          pending: null,
          conflict: null,
        },
        fromWireRouteView: false,
        origin: "ws_event",
      });
    });

    // Turn ends: message.complete carries the finished turn's telemetry with historical model="fake-model".
    act(() => emit("message.complete", "gw-midturn", { usage: { context_used: 1200, model: "fake-model", provider: "custom" } }));
    expect(result.current[0]?.context_used).toBe(1200);
    expect(result.current[0]?.model).toBeUndefined();
    expect(readSessionRouteFromStore(store, "default", ["gw-midturn", "rest-midturn"])?.route.model).toBe("gpt-6.2-sol");
  });
});
