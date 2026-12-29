// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Provider as JotaiProvider } from "jotai";
import type { BackgroundServiceSnapshot } from "@/lib/runtime";
import { $boardSlug, boardKey, fetchBoards, kanbanRest } from "@/lib/kanban/api";
import { BackgroundRoute } from "./background";

vi.mock("@/hooks/use-status", () => ({
  useStatus: () => ({
    data: {
      version: "1.0.6-cn.1",
      release_date: "2026-12-27",
      gateway_running: true,
      gateway_pid: 9912,
      gateway_state: "running",
      gateway_platforms: {
        feishu: { state: "connected", error_code: null, error_message: null, updated_at: null },
        weixin: { state: "connected", error_code: null, error_message: null, updated_at: null },
      },
      gateway_exit_reason: null,
      gateway_updated_at: null,
      active_sessions: 1,
    },
    isFetching: false,
    refetch: vi.fn().mockResolvedValue(undefined),
  }),
}));

vi.mock("@/hooks/use-cron", () => ({
  useCronJobs: () => ({
    data: [
      {
        id: "cron-morning",
        name: "每日早报汇总",
        schedule: "0 9 * * *",
        schedule_display: "每天 09:00",
        enabled: true,
        last_status: "success",
        next_run_at: "2026-12-28T09:00:00+08:00",
        profile: "default",
      },
    ],
    isFetching: false,
    refetch: vi.fn().mockResolvedValue(undefined),
  }),
}));

vi.mock("@/lib/kanban/api", async () => {
  const actual = await vi.importActual<typeof import("@/lib/kanban/api")>("@/lib/kanban/api");
  return {
    ...actual,
    fetchBoards: vi.fn().mockResolvedValue({ boards: [], current: "" }),
    fetchBoard: vi.fn().mockResolvedValue({ columns: [] }),
    kanbanRest: vi.fn(),
  };
});

function makeSnapshot(): BackgroundServiceSnapshot {
  return {
    settings: {
      closeBehavior: "keep-background",
      preventAppNap: true,
      preventSleepDuringWork: true,
      preventSleepOnAcGateway: false,
      wakeReconnectEnabled: true,
      confirmBeforeQuit: true,
    },
    dashboard: {
      connectionMode: "managed",
      running: true,
      ownsProcess: true,
      apiBaseUrl: "http://127.0.0.1:9120",
      port: 9120,
      pid: 4321,
      kernelVersion: "1.0.6-cn.1",
      autoRestartCount: 1,
      supervisorPaused: false,
      lastError: null,
    },
    gateway: {
      running: true,
      state: "running",
      watchdogPhase: "running",
      pid: 9912,
      restarting: false,
      platforms: [
        { id: "feishu", state: "connected" },
        { id: "weixin", state: "connected" },
      ],
      activeSessions: 1,
      activeAgents: 0,
      lastStatusAtMs: Date.now(),
      lastWakeAtMs: null,
      lastWakeReason: null,
    },
    sleepGuard: {
      appNapGuarded: true,
      idleSleepPrevented: false,
      activeWorkLeases: 0,
      externalActiveTasks: 0,
      acGatewayActive: false,
      onAcPower: true,
      activeReasons: [],
    },
    autostart: { enabled: true },
    activeTurns: 0,
    activities: [],
    trayAvailable: true,
  };
}

describe("BackgroundRoute", () => {
  const saveBackgroundSettings = vi.fn();
  const backgroundWakeReconnect = vi.fn();
  const setAutostart = vi.fn();

  beforeEach(() => {
    const snap = makeSnapshot();
    saveBackgroundSettings.mockResolvedValue({
      ...snap.settings,
      preventSleepOnAcGateway: true,
    });
    backgroundWakeReconnect.mockResolvedValue({
      woken: true,
      coreWakeAcknowledged: true,
      timestampMs: Date.now(),
    });
    setAutostart.mockResolvedValue({ enabled: false });

    (window as any).__HERMES_RUNTIME__ = {
      platform: "tauri",
      connectionMode: "managed",
      backendReady: true,
      currentProfile: "default",
    };
    (window as any).hermesDesktop = {
      backgroundStatus: vi.fn().mockResolvedValue(snap),
      saveBackgroundSettings,
      backgroundWakeReconnect,
      autostartStatus: vi.fn().mockResolvedValue({ enabled: true }),
      setAutostart,
      onAutostartChanged: vi.fn(() => () => {}),
      onBackgroundSettingsChanged: vi.fn(() => () => {}),
      backgroundRequestQuit: vi.fn().mockResolvedValue(undefined),
    };
  });

  afterEach(() => {
    cleanup();
    delete (window as any).hermesDesktop;
    delete (window as any).__HERMES_RUNTIME__;
    $boardSlug.set("");
    vi.clearAllMocks();
  });

  function renderPage(qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
    return render(
      <JotaiProvider>
        <QueryClientProvider client={qc}>
          <MemoryRouter initialEntries={["/background"]}>
            <BackgroundRoute />
          </MemoryRouter>
        </QueryClientProvider>
      </JotaiProvider>,
    );
  }

  it("requests the default board explicitly without changing the current board or its cache", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    $boardSlug.set("team");
    vi.mocked(fetchBoards).mockResolvedValueOnce({ boards: [{ slug: "default", total: 1 }], current: "team" });
    const board = { columns: [{ name: "running", tasks: [{ id: "a", title: "默认板上的任务" }] }] };
    vi.mocked(kanbanRest).mockResolvedValueOnce(board);
    renderPage(qc);
    await waitFor(() => expect(fetchBoards).toHaveBeenCalled());
    await waitFor(() => expect(qc.isFetching()).toBe(0));
    expect(kanbanRest).toHaveBeenCalledWith("/board?board=default");
    expect(qc.getQueryData(boardKey("local", "default", false))).toEqual(board);
    expect(qc.getQueryData(boardKey("local", "", false))).toBeUndefined();
    expect($boardSlug.get()).toBe("team");
    expect(await screen.findByText("默认板上的任务")).toBeTruthy();
  });

  it("renders status overview, enabled cron jobs, IM channels, and keep-alive settings", async () => {
    renderPage();

    expect(await screen.findByText("127.0.0.1:9120")).toBeTruthy();
    expect(screen.getByText("飞书")).toBeTruthy();
    expect(screen.getByText("微信")).toBeTruthy();
    expect(screen.getByText("每日早报汇总")).toBeTruthy();
    expect(screen.getByText("保持后台常驻（推荐）")).toBeTruthy();
    expect(screen.getByText("插电且 IM 网关运行时持续防休眠（7×24 主机模式）")).toBeTruthy();
  });

  it("invokes wake reconnect and persists background setting changes", async () => {
    renderPage();
    await screen.findByText("127.0.0.1:9120");

    fireEvent.click(screen.getByRole("button", { name: /立即唤醒重连/ }));
    await waitFor(() => expect(backgroundWakeReconnect).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole("radio", { name: /仅隐藏界面/ }));
    await waitFor(() =>
      expect(saveBackgroundSettings).toHaveBeenCalledWith({ closeBehavior: "hide-only" }),
    );
  });
});
