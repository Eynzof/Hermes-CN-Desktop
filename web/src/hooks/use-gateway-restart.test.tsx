// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, renderHook, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConfirmProvider } from "@/lib/use-confirm";
import { useGatewayRestartAction } from "./use-gateway-restart";

const { postJSONMock, forceReconnectMock } = vi.hoisted(() => ({
  postJSONMock: vi.fn(),
  forceReconnectMock: vi.fn(),
}));

vi.mock("@/lib/transport", () => ({
  fetchJSON: vi.fn(),
  postJSON: postJSONMock,
}));

vi.mock("@/lib/gateway-client", () => ({
  forceExistingGatewayReconnect: forceReconnectMock,
}));

describe("useGatewayRestartAction (unified Managed Gateway M2)", () => {
  const originalRuntime = window.__HERMES_RUNTIME__;
  const originalDesktop = window.hermesDesktop;
  const originalConfirm = window.confirm;

  beforeEach(() => {
    postJSONMock.mockReset();
    forceReconnectMock.mockReset();
    window.__HERMES_RUNTIME__ = {
      platform: "tauri",
      apiBaseUrl: "http://127.0.0.1:49152",
      gatewayUrl: "ws://127.0.0.1:49152/api/ws",
      connectionMode: "managed",
      nativeGateway: true,
    };
  });

  afterEach(() => {
    window.__HERMES_RUNTIME__ = originalRuntime;
    window.hermesDesktop = originalDesktop;
    window.confirm = originalConfirm;
  });

  function renderRestartHook() {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    );
    return renderHook(() => useGatewayRestartAction(), { wrapper });
  }

  it("prompts confirmation when active turns are running and aborts on cancel", async () => {
    const restartManagedRuntime = vi.fn().mockResolvedValue({ ok: true, backendReady: true });
    const backgroundStatus = vi.fn().mockResolvedValue({ activeTurns: 2 });
    const confirmMock = vi.fn().mockReturnValue(false);
    window.confirm = confirmMock;
    window.hermesDesktop = {
      restartManagedRuntime,
      backgroundStatus,
    } as unknown as typeof window.hermesDesktop;

    const { result } = renderRestartHook();
    await act(async () => {
      await result.current.restart();
    });

    expect(confirmMock).toHaveBeenCalledTimes(1);
    expect(confirmMock.mock.calls[0]?.[0]).toContain("2 个活跃对话");
    expect(restartManagedRuntime).not.toHaveBeenCalled();
    expect(postJSONMock).not.toHaveBeenCalled();
    expect(result.current.phase).toBe("idle");
  });

  it("restarts unified Managed Gateway through restartManagedRuntime instead of /api/gateway/restart", async () => {
    const restartManagedRuntime = vi.fn().mockResolvedValue({ ok: true, backendReady: true });
    const backgroundStatus = vi.fn().mockResolvedValue({ activeTurns: 0 });
    const confirmMock = vi.fn();
    window.confirm = confirmMock;
    window.hermesDesktop = {
      restartManagedRuntime,
      backgroundStatus,
    } as unknown as typeof window.hermesDesktop;

    const { result } = renderRestartHook();
    await act(async () => {
      await result.current.restart();
    });

    expect(confirmMock).not.toHaveBeenCalled();
    expect(restartManagedRuntime).toHaveBeenCalledTimes(1);
    expect(postJSONMock).not.toHaveBeenCalled();
    expect(forceReconnectMock).toHaveBeenCalledWith("gateway-restart");
    expect(result.current.phase).toBe("success");
  });

  it("prompts confirmation fail-closed when backgroundStatus probe fails (#11)", async () => {
    const restartManagedRuntime = vi.fn().mockResolvedValue({ ok: true, backendReady: true });
    const backgroundStatus = vi.fn().mockRejectedValue(new Error("ipc timeout"));
    const confirmMock = vi.fn().mockReturnValue(false);
    window.confirm = confirmMock;
    window.hermesDesktop = {
      restartManagedRuntime,
      backgroundStatus,
    } as unknown as typeof window.hermesDesktop;

    const { result } = renderRestartHook();
    await act(async () => {
      await result.current.restart();
    });

    expect(confirmMock).toHaveBeenCalledTimes(1);
    expect(confirmMock.mock.calls[0]?.[0]).toContain("无法确认");
    expect(restartManagedRuntime).not.toHaveBeenCalled();
    expect(result.current.phase).toBe("idle");
  });

  it("prompts confirmation fail-closed when activeTurnsUnknown is true even with activeTurns=0 (#11)", async () => {
    const restartManagedRuntime = vi.fn().mockResolvedValue({ ok: true, backendReady: true });
    const backgroundStatus = vi.fn().mockResolvedValue({ activeTurns: 0, activeTurnsUnknown: true });
    const confirmMock = vi.fn().mockReturnValue(false);
    window.confirm = confirmMock;
    window.hermesDesktop = {
      restartManagedRuntime,
      backgroundStatus,
    } as unknown as typeof window.hermesDesktop;

    const { result } = renderRestartHook();
    await act(async () => {
      await result.current.restart();
    });

    expect(confirmMock).toHaveBeenCalledTimes(1);
    expect(confirmMock.mock.calls[0]?.[0]).toContain("无法确认");
    expect(restartManagedRuntime).not.toHaveBeenCalled();
    expect(result.current.phase).toBe("idle");
  });

  it("H307-1: uses in-app ConfirmDialog inside ConfirmProvider even when window.confirm returns false", async () => {
    const restartManagedRuntime = vi.fn().mockResolvedValue({ ok: true, backendReady: true });
    const backgroundStatus = vi.fn().mockResolvedValue({ activeTurns: 2 });
    const confirmMock = vi.fn().mockReturnValue(false);
    window.confirm = confirmMock;
    window.hermesDesktop = {
      restartManagedRuntime,
      backgroundStatus,
    } as unknown as typeof window.hermesDesktop;

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={qc}>
        <ConfirmProvider>{children}</ConfirmProvider>
      </QueryClientProvider>
    );
    const { result } = renderHook(() => useGatewayRestartAction(), { wrapper });

    let pending!: Promise<void>;
    act(() => {
      pending = result.current.restart();
    });

    expect(await screen.findByRole("heading", { name: "确认重启网关" })).toBeTruthy();
    expect(confirmMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "确认重启" }));
    await act(async () => {
      await pending;
    });

    expect(restartManagedRuntime).toHaveBeenCalledTimes(1);
    expect(result.current.phase).toBe("success");
  });
});
