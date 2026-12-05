// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { PropsWithChildren } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionUsageResult } from "@hermes/protocol";
import { useSessionUsagePolling, usageNeedsResume } from "./use-session-usage-polling";

type Listener = (event: { type: string; session_id?: string; payload?: unknown }) => void;
const listeners = vi.hoisted(() => new Map<string, Set<Listener>>());
vi.mock("@/lib/gateway-client", () => ({
  getGatewayClient: () => ({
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
});
