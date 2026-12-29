// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import { createStore, Provider } from "jotai";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GatewayRpcError, getGatewayClient } from "@/lib/gateway-client";
import { applyGatewayEventAtom, chatRuntimeBySessionAtom } from "@/stores/chat";
import { useGateway, useSubagentControl } from "./use-gateway";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function createHarness() {
  const store = createStore();
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false, enabled: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <Provider store={store}>
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    </Provider>
  );
  return { store, wrapper };
}

describe("useGateway swarm_mode & subagent.interrupt_all RPCs", () => {
  it("sets per-session swarm_mode via config.set and syncs chatRuntimeBySessionAtom", async () => {
    const request = vi
      .spyOn(getGatewayClient(), "request")
      .mockResolvedValueOnce({ key: "swarm_mode", value: "swarm", scope: "session" })
      .mockResolvedValueOnce({ key: "swarm_mode", value: "zerg", scope: "session" });
    const { store, wrapper } = createHarness();
    const { result } = renderHook(() => useGateway(), { wrapper });

    const res = await act(() =>
      result.current.setSessionSwarmMode("gw-swarm", "swarm", { profile: "work" }),
    );
    expect(res).toEqual({ key: "swarm_mode", value: "swarm", scope: "session" });
    expect(store.get(chatRuntimeBySessionAtom)["gw-swarm"]?.sessionSwarmMode).toBe("swarm");
    expect(request).toHaveBeenNthCalledWith(1, "config.set", {
      session_id: "gw-swarm",
      key: "swarm_mode",
      value: "swarm",
      scope: "session",
      profile: "work",
    });

    const next = await act(() => result.current.setSessionSwarmMode("gw-swarm", "zerg"));
    expect(next.value).toBe("zerg");
    expect(store.get(chatRuntimeBySessionAtom)["gw-swarm"]?.sessionSwarmMode).toBe("zerg");
  });

  it("hydrates swarm_mode from session.resume info and live session.info events", async () => {
    vi.spyOn(getGatewayClient(), "request").mockResolvedValueOnce({
      session_id: "gw-resumed",
      resumed: "stored-resumed",
      info: { swarm_mode: "swarm" },
    });
    const { store, wrapper } = createHarness();
    const { result } = renderHook(() => useGateway(), { wrapper });

    await act(() => result.current.resumeSession("stored-resumed"));
    expect(store.get(chatRuntimeBySessionAtom)["gw-resumed"]?.sessionSwarmMode).toBe("swarm");

    act(() => {
      store.set(applyGatewayEventAtom, {
        type: "session.info",
        session_id: "gw-resumed",
        payload: { swarm_mode: "zerg" },
      });
    });
    expect(store.get(chatRuntimeBySessionAtom)["gw-resumed"]?.sessionSwarmMode).toBe("zerg");

    // Unknown values are ignored instead of overwriting the valid runtime state.
    act(() => {
      store.set(applyGatewayEventAtom, {
        type: "session.info",
        session_id: "gw-resumed",
        payload: { swarm_mode: "invalid-mode" },
      });
    });
    expect(store.get(chatRuntimeBySessionAtom)["gw-resumed"]?.sessionSwarmMode).toBe("zerg");
  });

  it("calls subagent.interrupt_all and falls back to per-subagent interrupt on older Core", async () => {
    const request = vi
      .spyOn(getGatewayClient(), "request")
      .mockResolvedValueOnce({
        interrupted: 2,
        total: 2,
        subagent_ids: ["sub-1", "sub-2"],
      });
    const { wrapper } = createHarness();
    const { result } = renderHook(() => useSubagentControl("gw-1"), { wrapper });

    const direct = await act(() => result.current.stopAll(["sub-1", "sub-2"]));
    expect(direct).toEqual({
      interrupted: 2,
      total: 2,
      subagent_ids: ["sub-1", "sub-2"],
    });
    expect(request).toHaveBeenCalledWith("subagent.interrupt_all", {
      session_id: "gw-1",
    });

    request.mockReset();
    request.mockImplementation(async (method, params) => {
      if (method === "subagent.interrupt_all") {
        throw new GatewayRpcError(-32601, "Method not found: subagent.interrupt_all");
      }
      const id = (params as { subagent_id?: string }).subagent_id;
      return { found: id !== "sub-gone", subagent_id: id ?? "" };
    });

    const fallback = await act(() =>
      result.current.stopAll(["sub-1", "delegate-tool:abc", "sub-gone", "sub-1"]),
    );
    expect(fallback).toEqual({
      interrupted: 1,
      total: 2,
      subagent_ids: ["sub-1"],
    });
    expect(request).toHaveBeenCalledWith("subagent.interrupt", {
      session_id: "gw-1",
      subagent_id: "sub-1",
    });
    expect(request).toHaveBeenCalledWith("subagent.interrupt", {
      session_id: "gw-1",
      subagent_id: "sub-gone",
    });
    expect(request).not.toHaveBeenCalledWith("subagent.interrupt", {
      session_id: "gw-1",
      subagent_id: "delegate-tool:abc",
    });
  });

  it("rethrows non-unsupported errors from subagent.interrupt_all without falling back", async () => {
    const request = vi
      .spyOn(getGatewayClient(), "request")
      .mockRejectedValueOnce(new Error("permission denied"));
    const { wrapper } = createHarness();
    const { result } = renderHook(() => useSubagentControl("gw-1"), { wrapper });

    await expect(
      act(() => result.current.stopAll(["sub-1"])),
    ).rejects.toThrow("permission denied");
    expect(request).toHaveBeenCalledTimes(1);
  });
});
