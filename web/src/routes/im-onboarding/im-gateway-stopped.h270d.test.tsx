// @vitest-environment jsdom
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, renderHook, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MessagingPlatformInfo, StatusResponse } from "@hermes/protocol";
import { fetchJSON } from "@/lib/transport";
import { useMessagingPlatform } from "@/hooks/use-im-onboarding";
import { ImHeroBand } from "./im-hero-band";
import { GatewayKeepaliveCard } from "./gateway-keepalive-card";

vi.mock("@/lib/transport", async (original) => ({
  ...(await original<typeof import("@/lib/transport")>()),
  fetchJSON: vi.fn(),
}));

const mockFetchJSON = vi.mocked(fetchJSON);

function makeStoppedStatus(extra: Partial<StatusResponse> = {}): StatusResponse {
  return StatusResponse.parse({
    version: "1.0.9",
    release_date: "2026-12-30",
    gateway_running: false,
    gateway_pid: null,
    gateway_health_url: null,
    gateway_state: "stopped",
    gateway_exit_reason: null,
    gateway_updated_at: null,
    gateway_platforms: {
      feishu: { state: "connected", error_code: null, error_message: null, updated_at: null },
    },
    active_sessions: 0,
    ...extra,
  });
}

function makePlatform(overrides: Record<string, unknown> = {}): MessagingPlatformInfo {
  return MessagingPlatformInfo.parse({
    id: "feishu",
    name: "Feishu",
    enabled: true,
    configured: true,
    gateway_running: false,
    state: "connected",
    env_vars: [],
    ...overrides,
  });
}

describe("H270d RC3-BLK-02: IM gateway stopped consistency", () => {
  const originalDesktop = window.hermesDesktop;

  beforeEach(() => {
    mockFetchJSON.mockReset();
    delete (window as { hermesDesktop?: unknown }).hermesDesktop;
  });

  afterEach(() => {
    cleanup();
    window.hermesDesktop = originalDesktop;
    vi.clearAllMocks();
  });

  it("ImHeroBand shows yellow 网关未运行 (never green 已连接) when gateway_running is false despite stale connected state", () => {
    render(
      <MemoryRouter>
        <ImHeroBand
          platform="feishu"
          connectedView
          subtitle="已绑定飞书应用"
          platformInfo={makePlatform({ state: "connected", gateway_running: true })}
          statusData={makeStoppedStatus()}
          hasSavedCredentials
          gatewayStart={{ onStart: vi.fn(), busy: false }}
        />
      </MemoryRouter>,
    );

    expect(screen.getByText("网关未运行")).toBeTruthy();
    expect(screen.queryByText("已连接")).toBeNull();
    expect(screen.getByText("消息网关当前未运行")).toBeTruthy();
  });

  it("GatewayKeepaliveCard falls back to 待命 (never green 后台守护中) when platform reports gateway_stopped even with stale status/desktop running", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    // Pre-seed stale 60s /api/status and stale desktop backgroundStatus as running
    qc.setQueryData(["status", "default"], makeStoppedStatus({ gateway_running: true, gateway_state: "running" }));
    qc.setQueryData(["background-service"], {
      settings: {
        closeBehavior: "keep-background",
        preventAppNap: true,
        preventSleepDuringWork: true,
        preventSleepOnAcGateway: false,
        wakeReconnectEnabled: true,
        confirmBeforeQuit: true,
      },
      gateway: { running: true, watchdogPhase: "running" },
      activeTurns: 0,
      activeTurnsUnknown: false,
    });
    qc.setQueryData(["messaging-platforms", "default"], [
      makePlatform({ state: "gateway_stopped", gateway_running: false }),
    ]);

    mockFetchJSON.mockImplementation(async (path: string) => {
      if (path.startsWith("/api/messaging/platforms")) {
        return {
          platforms: [makePlatform({ state: "gateway_stopped", gateway_running: false })],
        } as never;
      }
      if (path === "/api/status") {
        return makeStoppedStatus({ gateway_running: true, gateway_state: "running" }) as never;
      }
      throw new Error(`unexpected ${path}`);
    });

    window.hermesDesktop = {
      backgroundStatus: vi.fn().mockResolvedValue({
        settings: {
          closeBehavior: "keep-background",
          preventAppNap: true,
          preventSleepDuringWork: true,
          preventSleepOnAcGateway: false,
          wakeReconnectEnabled: true,
          confirmBeforeQuit: true,
        },
        gateway: { running: true, watchdogPhase: "running" },
        activeTurns: 0,
        activeTurnsUnknown: false,
      }),
    } as unknown as typeof window.hermesDesktop;

    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <GatewayKeepaliveCard platform="feishu" />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(screen.getByText("待命")).toBeTruthy();
    expect(screen.queryByText("后台守护中")).toBeNull();
  });

  it.each([
    ["stale connected platformInfo", [makePlatform({ state: "connected", gateway_running: true })]],
    ["null platformInfo", []],
  ])("Case 2B: GatewayKeepaliveCard shows 待命 (never 后台守护中) when status.gateway_running === false despite stale desktop backgroundStatus.gateway.running === true (%s)", async (_label, platformRows) => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const bgSnapshot = {
      settings: {
        closeBehavior: "keep-background",
        preventAppNap: true,
        preventSleepDuringWork: true,
        preventSleepOnAcGateway: false,
        wakeReconnectEnabled: true,
        confirmBeforeQuit: true,
      },
      gateway: { running: true, watchdogPhase: "running" },
      activeTurns: 0,
      activeTurnsUnknown: false,
    };
    qc.setQueryData(["status", "default"], makeStoppedStatus({ gateway_running: false, gateway_state: "stopped" }));
    qc.setQueryData(["background-service"], bgSnapshot);
    qc.setQueryData(["messaging-platforms", "default"], platformRows);

    mockFetchJSON.mockImplementation(async (path: string) => {
      if (path.startsWith("/api/messaging/platforms")) return { platforms: platformRows } as never;
      if (path === "/api/status") return makeStoppedStatus({ gateway_running: false, gateway_state: "stopped" }) as never;
      throw new Error(`unexpected ${path}`);
    });
    window.hermesDesktop = {
      backgroundStatus: vi.fn().mockResolvedValue(bgSnapshot),
    } as unknown as typeof window.hermesDesktop;

    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <GatewayKeepaliveCard platform="feishu" />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(screen.getByText("待命")).toBeTruthy();
    expect(screen.queryByText("后台守护中")).toBeNull();
  });

  it("Case 2C: GatewayKeepaliveCard shows 待命 (never 后台守护中) when platformInfo reports { state: startup_failed, gateway_running: false } despite stale desktop backgroundStatus.gateway.running === true", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const bgSnapshot = {
      settings: {
        closeBehavior: "keep-background",
        preventAppNap: true,
        preventSleepDuringWork: true,
        preventSleepOnAcGateway: false,
        wakeReconnectEnabled: true,
        confirmBeforeQuit: true,
      },
      gateway: { running: true, watchdogPhase: "running" },
      activeTurns: 0,
      activeTurnsUnknown: false,
    };
    const startupFailedRow = makePlatform({ state: "startup_failed", gateway_running: false });
    qc.setQueryData(["status", "default"], makeStoppedStatus({ gateway_running: true, gateway_state: "running" }));
    qc.setQueryData(["background-service"], bgSnapshot);
    qc.setQueryData(["messaging-platforms", "default"], [startupFailedRow]);

    mockFetchJSON.mockImplementation(async (path: string) => {
      if (path.startsWith("/api/messaging/platforms")) return { platforms: [startupFailedRow] } as never;
      if (path === "/api/status") return makeStoppedStatus({ gateway_running: true, gateway_state: "running" }) as never;
      throw new Error(`unexpected ${path}`);
    });
    window.hermesDesktop = {
      backgroundStatus: vi.fn().mockResolvedValue(bgSnapshot),
    } as unknown as typeof window.hermesDesktop;

    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <GatewayKeepaliveCard platform="feishu" />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(screen.getByText("待命")).toBeTruthy();
    expect(screen.queryByText("后台守护中")).toBeNull();
  });

  it("useMessagingPlatform invalidates status and background-service once when gateway_running flips false even with stale connected state", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const invalidateSpy = vi.spyOn(qc, "invalidateQueries");

    let currentPlatform = makePlatform({ state: "connected", gateway_running: true });
    mockFetchJSON.mockImplementation(async (path: string) => {
      if (path.startsWith("/api/messaging/platforms")) return { platforms: [currentPlatform] } as never;
      throw new Error(`unexpected ${path}`);
    });

    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    );

    const { result } = renderHook(() => useMessagingPlatform("feishu"), { wrapper });
    await waitFor(() => expect(result.current.data?.gateway_running).toBe(true));
    expect(invalidateSpy).not.toHaveBeenCalled();

    currentPlatform = makePlatform({ state: "connected", gateway_running: false });
    await result.current.refetch();

    await waitFor(() => {
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["status"] });
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["background-service"] });
    });
  });

  it("useMessagingPlatform invalidates status and background-service once when gateway transitions to gateway_stopped", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const invalidateSpy = vi.spyOn(qc, "invalidateQueries");

    let currentPlatform = makePlatform({ state: "connected", gateway_running: true });
    mockFetchJSON.mockImplementation(async (path: string) => {
      if (path.startsWith("/api/messaging/platforms")) {
        return { platforms: [currentPlatform] } as never;
      }
      throw new Error(`unexpected ${path}`);
    });

    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    );

    const { result } = renderHook(() => useMessagingPlatform("feishu"), { wrapper });
    await waitFor(() => expect(result.current.data?.state).toBe("connected"));
    expect(invalidateSpy).not.toHaveBeenCalled();

    // Gateway stops on next poll
    currentPlatform = makePlatform({ state: "gateway_stopped", gateway_running: false });
    await result.current.refetch();

    await waitFor(() => {
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["status"] });
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["background-service"] });
    });

    const callsAfterFlip = invalidateSpy.mock.calls.length;
    // Another poll while still stopped must NOT re-invalidate in a loop
    await result.current.refetch();
    await new Promise((r) => setTimeout(r, 20));
    expect(invalidateSpy.mock.calls.length).toBe(callsAfterFlip);
  });
});
