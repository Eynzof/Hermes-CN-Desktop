// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionSwarmMode } from "@hermes/protocol";
import { GatewayRpcError } from "@/lib/gateway-client";
import {
  isSessionSwarmModeUnsupportedError,
  useSessionSwarmMode,
} from "./use-session-swarm-mode";

afterEach(() => {
  cleanup();
});

describe("useSessionSwarmMode", () => {
  it("defaults to off and updates via ensureGatewaySession + setSessionSwarmMode", async () => {
    const ensureGatewaySession = vi.fn().mockResolvedValue("gw-created");
    const setSessionSwarmMode = vi
      .fn()
      .mockResolvedValue({ key: "swarm_mode", value: "swarm", scope: "session" });

    const { result, rerender } = renderHook(
      ({ mode, sid }: { mode?: SessionSwarmMode; sid?: string }) =>
        useSessionSwarmMode({
          runtimeSessionId: sid,
          runtimeSessionSwarmMode: mode,
          ownerProfile: "work",
          ensureGatewaySession,
          gateway: { setSessionSwarmMode },
        }),
      { initialProps: { mode: undefined as SessionSwarmMode | undefined, sid: undefined as string | undefined } },
    );

    expect(result.current.mode).toBe("off");
    await act(async () => {
      await result.current.setMode("swarm");
    });

    expect(ensureGatewaySession).toHaveBeenCalledTimes(1);
    expect(setSessionSwarmMode).toHaveBeenCalledWith("gw-created", "swarm", {
      scope: "session",
      profile: "work",
    });

    rerender({ mode: "swarm", sid: "gw-created" });
    expect(result.current.mode).toBe("swarm");
    expect(result.current.busy).toBe(false);
    expect(result.current.unsupported).toBe(false);
  });

  it("shows optimistic mode while in flight and reverts cleanly on unsupported Core error", async () => {
    let rejectRpc!: (error: unknown) => void;
    const setSessionSwarmMode = vi.fn(
      () =>
        new Promise<{ key: "swarm_mode"; value: SessionSwarmMode; scope: string }>((_resolve, reject) => {
          rejectRpc = reject;
        }),
    );

    const { result } = renderHook(() =>
      useSessionSwarmMode({
        runtimeSessionId: "gw-old",
        runtimeSessionSwarmMode: "off",
        ensureGatewaySession: async () => "gw-old",
        gateway: { setSessionSwarmMode },
      }),
    );

    let pending!: Promise<void>;
    act(() => {
      pending = result.current.setMode("zerg");
    });
    expect(result.current.busy).toBe(true);
    expect(result.current.mode).toBe("zerg");

    await act(async () => {
      rejectRpc(new GatewayRpcError(4002, "unknown config key: swarm_mode"));
      await pending;
    });

    expect(result.current.busy).toBe(false);
    expect(result.current.mode).toBe("off");
    expect(result.current.unsupported).toBe(true);
    expect(result.current.notice).toBe("当前内核暂不支持蜂群模式，升级内核后可用。");
  });

  it("surfaces transient errors without permanently marking the kernel unsupported and clears on session switch", async () => {
    const setSessionSwarmMode = vi.fn().mockRejectedValue(new Error("network timeout"));
    const { result, rerender } = renderHook(
      ({ sid }: { sid: string }) =>
        useSessionSwarmMode({
          runtimeSessionId: sid,
          runtimeSessionSwarmMode: "off",
          ensureGatewaySession: async () => sid,
          gateway: { setSessionSwarmMode },
        }),
      { initialProps: { sid: "gw-1" } },
    );

    await act(async () => {
      await result.current.setMode("swarm");
    });

    expect(result.current.unsupported).toBe(false);
    expect(result.current.notice).toContain("切换蜂群模式失败");

    rerender({ sid: "gw-2" });
    expect(result.current.notice).toBeNull();
  });

  it("ignores stale responses and errors when runtimeSessionId changes mid-flight", async () => {
    let rejectFirst!: (error: unknown) => void;
    const setSessionSwarmMode = vi.fn(
      () =>
        new Promise<{ key: "swarm_mode"; value: SessionSwarmMode; scope: string }>((_resolve, reject) => {
          rejectFirst = reject;
        }),
    );

    const { result, rerender } = renderHook(
      ({ sid, mode }: { sid: string; mode: SessionSwarmMode }) =>
        useSessionSwarmMode({
          runtimeSessionId: sid,
          runtimeSessionSwarmMode: mode,
          ensureGatewaySession: async () => sid,
          gateway: { setSessionSwarmMode },
        }),
      { initialProps: { sid: "gw-1", mode: "off" as SessionSwarmMode } },
    );

    let pending!: Promise<void>;
    act(() => {
      pending = result.current.setMode("zerg");
    });
    expect(result.current.busy).toBe(true);
    expect(result.current.mode).toBe("zerg");

    // Switch session before the first RPC rejects.
    rerender({ sid: "gw-2", mode: "swarm" });
    expect(result.current.busy).toBe(false);
    expect(result.current.mode).toBe("swarm");
    expect(result.current.notice).toBeNull();

    await act(async () => {
      rejectFirst(new Error("stale failure from gw-1"));
      await pending;
    });

    expect(result.current.busy).toBe(false);
    expect(result.current.mode).toBe("swarm");
    expect(result.current.notice).toBeNull();
    expect(result.current.unsupported).toBe(false);
  });

  it("ignores stale ensureGatewaySession rejection after switching sessions", async () => {
    let rejectEnsure!: (error: unknown) => void;
    const ensureGatewaySession = vi.fn(
      () =>
        new Promise<string>((_resolve, reject) => {
          rejectEnsure = reject;
        }),
    );
    const setSessionSwarmMode = vi.fn();

    const { result, rerender } = renderHook(
      ({ sid }: { sid?: string }) =>
        useSessionSwarmMode({
          runtimeSessionId: sid,
          runtimeSessionSwarmMode: "off",
          ensureGatewaySession,
          gateway: { setSessionSwarmMode },
        }),
      { initialProps: { sid: undefined as string | undefined } },
    );

    let pending!: Promise<void>;
    act(() => {
      pending = result.current.setMode("swarm");
    });
    rerender({ sid: "gw-2" });

    await act(async () => {
      rejectEnsure(new Error("stale ensure failure"));
      await pending;
    });

    expect(setSessionSwarmMode).not.toHaveBeenCalled();
    expect(result.current.busy).toBe(false);
    expect(result.current.notice).toBeNull();
  });

  it("completes setSessionSwarmMode when cold draft binds runtimeSessionId during ensureGatewaySession", async () => {
    let resolveEnsure!: (sid: string) => void;
    let resolveSet!: (res: { key: "swarm_mode"; value: SessionSwarmMode; scope: string }) => void;
    const ensureGatewaySession = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          resolveEnsure = resolve;
        }),
    );
    const setSessionSwarmMode = vi.fn(
      () =>
        new Promise<{ key: "swarm_mode"; value: SessionSwarmMode; scope: string }>((resolve) => {
          resolveSet = resolve;
        }),
    );

    const { result, rerender } = renderHook(
      ({ sid, mode }: { sid?: string; mode: SessionSwarmMode }) =>
        useSessionSwarmMode({
          runtimeSessionId: sid,
          runtimeSessionSwarmMode: mode,
          ownerProfile: "work",
          ensureGatewaySession,
          gateway: { setSessionSwarmMode },
        }),
      { initialProps: { sid: undefined as string | undefined, mode: "off" as SessionSwarmMode } },
    );

    let pending!: Promise<void>;
    act(() => {
      pending = result.current.setMode("swarm");
    });
    expect(result.current.busy).toBe(true);
    expect(result.current.mode).toBe("swarm");

    // DetailRoute updates runtimeSessionId before ensureGatewaySession resolves.
    rerender({ sid: "gw-new", mode: "off" });
    expect(result.current.busy).toBe(true);
    expect(result.current.mode).toBe("swarm");

    await act(async () => {
      resolveEnsure("gw-new");
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(setSessionSwarmMode).toHaveBeenCalledWith("gw-new", "swarm", {
      scope: "session",
      profile: "work",
    });
    expect(result.current.busy).toBe(true);

    await act(async () => {
      resolveSet({ key: "swarm_mode", value: "swarm", scope: "session" });
      await pending;
    });

    expect(result.current.busy).toBe(false);
    expect(result.current.mode).toBe("off");
    rerender({ sid: "gw-new", mode: "swarm" });
    expect(result.current.mode).toBe("swarm");
  });

  it("completes setSessionSwarmMode when cold draft binds runtimeSessionId while setSessionSwarmMode is in flight", async () => {
    let resolveSet!: (res: { key: "swarm_mode"; value: SessionSwarmMode; scope: string }) => void;
    const ensureGatewaySession = vi.fn().mockResolvedValue("gw-new");
    const setSessionSwarmMode = vi.fn(
      () =>
        new Promise<{ key: "swarm_mode"; value: SessionSwarmMode; scope: string }>((resolve) => {
          resolveSet = resolve;
        }),
    );

    const { result, rerender } = renderHook(
      ({ sid, mode }: { sid?: string; mode: SessionSwarmMode }) =>
        useSessionSwarmMode({
          runtimeSessionId: sid,
          runtimeSessionSwarmMode: mode,
          ensureGatewaySession,
          gateway: { setSessionSwarmMode },
        }),
      { initialProps: { sid: undefined as string | undefined, mode: "off" as SessionSwarmMode } },
    );

    let pending!: Promise<void>;
    await act(async () => {
      pending = result.current.setMode("zerg");
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(setSessionSwarmMode).toHaveBeenCalledWith("gw-new", "zerg", {
      scope: "session",
      profile: undefined,
    });

    rerender({ sid: "gw-new", mode: "off" });
    expect(result.current.busy).toBe(true);
    expect(result.current.mode).toBe("zerg");

    await act(async () => {
      resolveSet({ key: "swarm_mode", value: "zerg", scope: "session" });
      await pending;
    });

    expect(result.current.busy).toBe(false);
    expect(result.current.mode).toBe("off");
    rerender({ sid: "gw-new", mode: "zerg" });
    expect(result.current.mode).toBe("zerg");
  });

  it("detects unsupported errors cleanly, including legacy native gateway 4001 invalid_params without misclassifying session errors", async () => {
    expect(isSessionSwarmModeUnsupportedError(new GatewayRpcError(-32601, "Method not found"))).toBe(true);
    expect(isSessionSwarmModeUnsupportedError(new GatewayRpcError(4002, "bad key"))).toBe(true);
    expect(isSessionSwarmModeUnsupportedError(new GatewayRpcError(4001, "invalid_params"))).toBe(true);
    expect(
      isSessionSwarmModeUnsupportedError(
        new GatewayRpcError(4001, "bad request", { reason: "invalid_params" }),
      ),
    ).toBe(true);
    expect(isSessionSwarmModeUnsupportedError(new GatewayRpcError(4001, "session not found"))).toBe(false);
    expect(isSessionSwarmModeUnsupportedError(new Error("unknown config key: swarm_mode"))).toBe(true);
    expect(isSessionSwarmModeUnsupportedError(new Error("network timeout"))).toBe(false);

    // End-to-end hook behavior on old native gateway (runtime-v1.0.3-cn.17).
    const setSessionSwarmMode = vi
      .fn()
      .mockRejectedValue(new GatewayRpcError(4001, "invalid_params"));
    const { result } = renderHook(() =>
      useSessionSwarmMode({
        runtimeSessionId: "gw-legacy-native",
        runtimeSessionSwarmMode: "off",
        ensureGatewaySession: async () => "gw-legacy-native",
        gateway: { setSessionSwarmMode },
      }),
    );

    await act(async () => {
      await result.current.setMode("swarm");
    });

    expect(result.current.unsupported).toBe(true);
    expect(result.current.mode).toBe("off");
    expect(result.current.notice).toBe("当前内核暂不支持蜂群模式，升级内核后可用。");
  });
});
