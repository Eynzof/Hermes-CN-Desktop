// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import { createStore, Provider } from "jotai";
import { createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { invalidateAttachedSessions } from "@/lib/session-map";
import {
  buildForkLocalParams,
  humanizeForkLocalError,
  isForkLocalUnsupportedError,
} from "./session-fork-local";
import { useForkLocalSession } from "@/hooks/use-fork-local-session";
import type { GatewayRequestFn } from "@/stores/gateway-active-sessions";

describe("session.fork_local helper & hook (H200 Batch 4)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    invalidateAttachedSessions();
  });

  it("buildForkLocalParams omits null/empty profile keys and validates request_id length", () => {
    const base = buildForkLocalParams({ sessionId: "im-1", requestId: "req-1" });
    expect(base).toEqual({ session_id: "im-1", request_id: "req-1" });
    expect("profile" in base).toBe(false);

    const withNull = buildForkLocalParams({
      sessionId: "im-1",
      requestId: "req-2",
      profile: null,
    });
    expect(withNull).toEqual({ session_id: "im-1", request_id: "req-2" });
    expect("profile" in withNull).toBe(false);

    const withProfile = buildForkLocalParams({
      sessionId: "im-1",
      requestId: "req-3",
      profile: "research",
    });
    expect(withProfile).toEqual({
      session_id: "im-1",
      request_id: "req-3",
      profile: "research",
    });

    expect(() => buildForkLocalParams({ sessionId: "im-1", requestId: "" })).toThrow();
    expect(() =>
      buildForkLocalParams({ sessionId: "im-1", requestId: "a".repeat(241) }),
    ).toThrow();
  });

  it("detects cn.16 -32601 unsupported errors and humanizes structured Core refusals", () => {
    expect(isForkLocalUnsupportedError(Object.assign(new Error("unknown method"), { code: -32601 }))).toBe(true);
    expect(isForkLocalUnsupportedError(Object.assign(new Error("permission_denied"), { code: 4001 }))).toBe(false);
    expect(
      humanizeForkLocalError(
        Object.assign(new Error("unknown_execution"), {
          code: 4001,
          data: { reason: "unknown_execution" },
        }),
      ),
    ).toContain("无法确认");
    expect(
      humanizeForkLocalError(
        Object.assign(new Error("admission_conflict"), {
          code: 4001,
          data: { reason: "admission_conflict" },
        }),
      ),
    ).toContain("冲突");
  });

  it("prevents duplicate concurrent clicks, reuses request_id on transient retry, guards connection fence, and handles cn.16 -32601", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const store = createStore();
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(
        QueryClientProvider,
        { client: qc },
        createElement(Provider, { store }, children),
      );

    let resolveFirst!: (value: unknown) => void;
    const firstDeferred = new Promise((res) => {
      resolveFirst = res;
    });
    const requestFn = vi.fn().mockReturnValueOnce(firstDeferred);
    const onOpenedChild = vi.fn();

    const { result } = renderHook(
      () =>
        useForkLocalSession({
          sessionId: "im-1",
          ownerProfile: "research",
          requestFn,
          onOpenedChild,
        }),
      { wrapper },
    );

    // Concurrent clicks must only fire ONE RPC!
    let p1!: Promise<unknown>;
    let p2!: Promise<unknown>;
    act(() => {
      p1 = result.current.fork();
      p2 = result.current.fork();
    });
    expect(requestFn).toHaveBeenCalledTimes(1);
    expect(result.current.forking).toBe(true);

    resolveFirst({
      session_id: "child-1",
      parent_session_id: "im-1",
      source: "gui",
      profile: "research",
      session_surface_mode: "local",
      copied_messages: 3,
    });
    await act(async () => {
      await Promise.all([p1, p2]);
    });
    expect(result.current.forking).toBe(false);
    expect(onOpenedChild).toHaveBeenCalledWith(
      expect.objectContaining({
        session_id: "child-1",
        parent_session_id: "im-1",
        profile: "research",
      }),
    );

    // Transient failure reuses the same request_id on retry!
    const retryCalls: Array<Record<string, unknown>> = [];
    const retryReq = vi.fn(async (_method: string, params: Record<string, unknown> = {}) => {
      retryCalls.push(params);
      if (retryCalls.length === 1) throw new Error("network timeout");
      return {
        session_id: "child-2",
        parent_session_id: "im-1",
        source: "gui",
        profile: "research",
        session_surface_mode: "local",
        copied_messages: 0,
      };
    }) as unknown as GatewayRequestFn;
    const { result: retryHook } = renderHook(
      () =>
        useForkLocalSession({
          sessionId: "im-1",
          ownerProfile: "research",
          requestFn: retryReq,
          onOpenedChild,
        }),
      { wrapper },
    );

    await act(async () => {
      await retryHook.current.fork();
    });
    expect(retryHook.current.error).toBeTruthy();
    await act(async () => {
      await retryHook.current.fork();
    });
    expect(retryCalls).toHaveLength(2);
    expect(retryCalls[0]!.request_id).toBe(retryCalls[1]!.request_id);

    // Connection fence invalidation mid-flight suppresses navigation to stale child!
    let resolveFenced!: (value: unknown) => void;
    const fencedReq = vi.fn(
      () =>
        new Promise((res) => {
          resolveFenced = res;
        }),
    ) as unknown as GatewayRequestFn;
    const fencedOpen = vi.fn();
    const { result: fencedHook } = renderHook(
      () =>
        useForkLocalSession({
          sessionId: "im-1",
          ownerProfile: "research",
          requestFn: fencedReq,
          onOpenedChild: fencedOpen,
        }),
      { wrapper },
    );
    let fencedPromise!: Promise<unknown>;
    act(() => {
      fencedPromise = fencedHook.current.fork();
    });
    invalidateAttachedSessions();
    resolveFenced({
      session_id: "child-stale",
      parent_session_id: "im-1",
      source: "gui",
      profile: "research",
      session_surface_mode: "local",
      copied_messages: 1,
    });
    await act(async () => {
      await fencedPromise;
    });
    expect(fencedOpen).not.toHaveBeenCalled();

    // Old Core cn.16 -32601 marks unsupported=true cleanly
    const legacyReq = vi.fn(async () => {
      throw Object.assign(new Error("unknown method session.fork_local"), { code: -32601 });
    }) as unknown as GatewayRequestFn;
    const { result: legacyHook } = renderHook(
      () =>
        useForkLocalSession({
          sessionId: "im-1",
          ownerProfile: "default",
          requestFn: legacyReq,
          onOpenedChild,
        }),
      { wrapper },
    );
    await act(async () => {
      await legacyHook.current.fork();
    });
    expect(legacyHook.current.unsupported).toBe(true);
  });
});
