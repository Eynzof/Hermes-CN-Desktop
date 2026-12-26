// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import { createStore, Provider } from "jotai";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getGatewayClient } from "@/lib/gateway-client";
import { chatRuntimeBySessionAtom } from "@/stores/chat";
import { useGateway } from "./use-gateway";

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

describe("useGateway P0-2 approval.save_rule & per-session YOLO RPCs", () => {
  it("calls approval.save_rule with session_id, request_id, and optional profile", async () => {
    const request = vi
      .spyOn(getGatewayClient(), "request")
      .mockResolvedValueOnce({ status: "saved", pattern_keys: ["rm_recursive"] });
    const { wrapper } = createHarness();
    const { result } = renderHook(() => useGateway(), { wrapper });

    const res = await act(() =>
      result.current.saveExpiredApprovalRule("gw-1", "req-expired-1", { profile: "work" }),
    );
    expect(res).toEqual({ status: "saved", pattern_keys: ["rm_recursive"] });
    expect(request).toHaveBeenCalledWith("approval.save_rule", {
      session_id: "gw-1",
      request_id: "req-expired-1",
      profile: "work",
    });
  });

  it("queries and toggles per-session YOLO via config.get / config.set and syncs chatRuntimeBySessionAtom", async () => {
    const request = vi
      .spyOn(getGatewayClient(), "request")
      .mockResolvedValueOnce({ key: "yolo", value: "0", scope: "session" })
      .mockResolvedValueOnce({ key: "yolo", value: "1", scope: "session" })
      .mockResolvedValueOnce({ key: "yolo", value: "0", scope: "session" });
    const { store, wrapper } = createHarness();
    const { result } = renderHook(() => useGateway(), { wrapper });

    const initial = await act(() => result.current.getSessionYolo("gw-a"));
    expect(initial).toEqual({ key: "yolo", value: "0", scope: "session" });
    expect(store.get(chatRuntimeBySessionAtom)["gw-a"]?.sessionYolo).toBe(false);

    const enabled = await act(() => result.current.setSessionYolo("gw-a", true));
    expect(enabled).toEqual({ key: "yolo", value: "1", scope: "session" });
    expect(store.get(chatRuntimeBySessionAtom)["gw-a"]?.sessionYolo).toBe(true);
    expect(request).toHaveBeenNthCalledWith(2, "config.set", {
      session_id: "gw-a",
      key: "yolo",
      value: "1",
    });

    // Omitting value toggles back OFF cleanly.
    const toggled = await act(() => result.current.setSessionYolo("gw-a"));
    expect(toggled).toEqual({ key: "yolo", value: "0", scope: "session" });
    expect(store.get(chatRuntimeBySessionAtom)["gw-a"]?.sessionYolo).toBe(false);
    expect(request).toHaveBeenNthCalledWith(3, "config.set", {
      session_id: "gw-a",
      key: "yolo",
    });
  });

  it("hydrates info.yolo on session.resume immediately into chatRuntimeBySessionAtom", async () => {
    vi.spyOn(getGatewayClient(), "request").mockResolvedValueOnce({
      session_id: "gw-resumed",
      resumed: "stored-resumed",
      info: { yolo: true },
    });
    const { store, wrapper } = createHarness();
    const { result } = renderHook(() => useGateway(), { wrapper });

    await act(() => result.current.resumeSession("stored-resumed"));
    expect(store.get(chatRuntimeBySessionAtom)["gw-resumed"]?.sessionYolo).toBe(true);
  });
});
