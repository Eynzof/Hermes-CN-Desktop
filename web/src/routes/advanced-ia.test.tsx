// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Provider as JotaiProvider } from "jotai";
import { MemoryRouter, Navigate, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { routeKeyForPath } from "@/lib/route-preload";
import { acceptSoftwareUpdateState, INITIAL_UPDATE_STATE } from "@/lib/software-update";
import { ConfirmProvider } from "@/lib/use-confirm";
import { AdvancedRoute, ThemeRoute } from "./advanced";
import { LogsRoute } from "./logs";
import { OfflineShell } from "./offline-shell";
import { UpdatesRoute } from "./updates";

vi.mock("@/hooks/use-status", () => ({
  useStatus: () => ({
    data: {
      version: "1.0.7",
      release_date: "2026-12-27",
      gateway_running: true,
      gateway_state: "running",
      active_sessions: 0,
    },
    isError: false,
    isFetching: false,
    refetch: vi.fn().mockResolvedValue(undefined),
  }),
}));

vi.mock("@/hooks/use-config", () => ({
  useConfig: () => ({ data: { approvals: { mode: "smart" } } }),
  useConfigDefaults: () => ({ data: { approvals: { mode: "smart" } } }),
  useConfigSchema: () => ({
    data: {
      category_order: ["general"],
      fields: {
        "approvals.mode": {
          category: "general",
          type: "string",
          description: "Approval mode",
          options: ["default", "smart", "yolo"],
        },
      },
    },
  }),
  useSaveConfig: () => ({ isPending: false, mutate: vi.fn(), mutateAsync: vi.fn() }),
}));

vi.mock("@/hooks/use-yolo-mode", () => ({
  isYoloModeSupported: () => true,
  useYoloMode: () => ({ data: { enabled: false, effective: false } }),
  useSetYoloMode: () => ({ isPending: false, mutateAsync: vi.fn() }),
}));

vi.mock("@/hooks/use-autostart", () => ({
  useAutostart: () => ({
    supported: true,
    enabled: true,
    note: "",
    setEnabled: vi.fn(),
  }),
}));

vi.mock("@/hooks/use-profiles", () => ({
  useActiveProfileName: () => "default",
}));

vi.mock("@/hooks/use-runtime-update", () => ({
  useRuntimeInfo: () => ({
    data: {
      mode: "managed",
      platform: "darwin",
      arch: "arm64",
      current: {
        runtimeVersion: "1.0.7-cn.15",
        kernelVersion: "1.0.7",
        runtimeFlavor: "cn",
        runtimeRevision: 15,
      },
      process: {
        pid: 48219,
        ownsProcess: true,
      },
    },
    isFetching: false,
    refetch: vi.fn().mockResolvedValue(undefined),
  }),
}));

vi.mock("@/hooks/use-environment-check", () => ({
  useEnvironmentCheck: () => ({
    data: { generatedAt: Date.now(), items: [] },
    isLoading: false,
    isFetching: false,
    refetch: vi.fn(),
  }),
}));

vi.mock("@/hooks/use-logs", () => ({
  useLogs: () => ({
    data: { lines: ["2026-12-28 ERROR sample failure"] },
    isLoading: false,
    isFetching: false,
    isError: false,
    dataUpdatedAt: Date.now(),
    refetch: vi.fn(),
  }),
}));

vi.mock("@/hooks/use-artifacts", () => ({
  hasArtifactSandboxBridge: () => true,
  useArtifactSandboxInfo: () => ({
    data: { pureOffline: false },
    isLoading: false,
  }),
  useSetArtifactSandboxOffline: () => ({ isPending: false, mutateAsync: vi.fn() }),
}));

vi.mock("@/lib/transport", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/transport")>();
  return {
    ...actual,
    fetchExternalJSON: vi.fn().mockRejectedValue(new Error("offline")),
    downloadExternalImageFile: vi.fn().mockRejectedValue(new Error("offline")),
  };
});

vi.mock("./managed-runtime-panel", () => ({
  ManagedRuntimePanel: () => <div data-testid="managed-runtime-panel">MANAGED_RUNTIME_PANEL</div>,
}));

function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="loc">{`${loc.pathname}${loc.search}${loc.hash}`}</div>;
}

function renderWithRoutes(initialEntry: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <JotaiProvider>
      <QueryClientProvider client={qc}>
        <ConfirmProvider>
          <MemoryRouter initialEntries={[initialEntry]}>
            <LocationProbe />
            <Routes>
              <Route path="/theme" element={<ThemeRoute />} />
              <Route path="/common" element={<AdvancedRoute />} />
              <Route path="/notifications" element={<AdvancedRoute />} />
              <Route path="/security" element={<AdvancedRoute />} />
              <Route path="/config" element={<AdvancedRoute />} />
              <Route path="/connection" element={<AdvancedRoute />} />
              <Route path="/webapp-access" element={<AdvancedRoute />} />
              <Route path="/external-access" element={<AdvancedRoute />} />
              <Route path="/kernel" element={<AdvancedRoute />} />
              <Route path="/env" element={<AdvancedRoute />} />
              <Route path="/about" element={<AdvancedRoute />} />
              <Route path="/advanced/*" element={<AdvancedRoute />} />
              <Route path="/settings" element={<Navigate to="/common" replace />} />
              <Route path="/updates" element={<UpdatesRoute />} />
              <Route path="/logs" element={<LogsRoute />} />
              <Route path="/background" element={<div data-testid="background-route">BACKGROUND</div>} />
            </Routes>
          </MemoryRouter>
        </ConfirmProvider>
      </QueryClientProvider>
    </JotaiProvider>,
  );
}

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  acceptSoftwareUpdateState(INITIAL_UPDATE_STATE);
  (window as any).__HERMES_RUNTIME__ = {
    platform: "tauri",
    connectionMode: "managed",
    backendReady: true,
    currentProfile: "default",
  };
  (window as any).hermesDesktop = {
    windowType: "tauri",
    getConnectionConfig: vi.fn().mockResolvedValue({
      mode: "managed",
      effectiveMode: "managed",
      localUrl: "http://127.0.0.1:9119",
      remoteUrl: "",
      remoteTokenSet: false,
      envOverride: false,
    }),
    openBrowserCompanion: vi.fn().mockResolvedValue(undefined),
    softwareUpdateSnapshot: vi.fn().mockResolvedValue(INITIAL_UPDATE_STATE),
  };
});

afterEach(() => {
  cleanup();
  delete (window as any).hermesDesktop;
  delete (window as any).__HERMES_RUNTIME__;
  vi.clearAllMocks();
});

describe("H177/H180 advanced IA routing, splits, and backward compatibility", () => {
  it("registers /security in route preload alongside all 14 canonical routes", () => {
    expect(routeKeyForPath("/security")).toBe("advanced");
    for (const p of ["/common", "/theme", "/notifications", "/connection", "/webapp-access", "/external-access", "/kernel", "/config", "/env", "/about"]) {
      expect(routeKeyForPath(p)).toBe("advanced");
    }
    expect(routeKeyForPath("/background")).toBe("background");
    expect(routeKeyForPath("/analytics")).toBe("analytics");
    expect(routeKeyForPath("/health")).toBe("health");
    expect(routeKeyForPath("/logs")).toBe("logs");
    expect(routeKeyForPath("/debug")).toBe("debug");
    expect(routeKeyForPath("/updates")).toBe("updates");
  });

  it.each<[string, string]>([
    ["/settings", "/common"],
    ["/advanced", "/common"],
    ["/advanced/notifications", "/notifications"],
    ["/advanced/security", "/security"],
    ["/advanced/config", "/config"],
    ["/advanced/connection", "/connection"],
    ["/advanced/external-access", "/external-access"],
    ["/advanced/kernel", "/kernel"],
    ["/advanced/env", "/env"],
    ["/advanced/about", "/about"],
    ["/common#approval-mode", "/security#approval-mode"],
    ["/common#artifact-sandbox", "/security#artifact-sandbox"],
  ])("preserves backward-compatible redirect %s -> %s", (from, expected) => {
    renderWithRoutes(from);
    expect(screen.getByTestId("loc").textContent).toBe(expected);
  });

  it("moves assistant appearance into /theme alongside H162 blob motion and renders dedicated TopBar titles with PreferencesTabs", () => {
    renderWithRoutes("/common");
    expect(screen.getByRole("heading", { name: "常规" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "常规" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tab", { name: "外观" }).querySelector("svg")).not.toBeNull();
    expect(screen.getByText("后台服务与开机自启")).toBeTruthy();
    expect(screen.queryByText("Hermes 名称")).toBeNull();
    expect(screen.queryByText("危险命令审批模式")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "前往后台服务" }));
    expect(screen.getByTestId("loc").textContent).toBe("/background");

    cleanup();
    renderWithRoutes("/theme");
    expect(screen.getByRole("heading", { name: "外观" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "外观" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByText("界面主题与排版")).toBeTruthy();
    expect(screen.getByText("助手形象与动效")).toBeTruthy();
    expect(screen.getByText("Hermes 名称")).toBeTruthy();
    expect(screen.getByText("Hermes 头像")).toBeTruthy();
    expect(screen.getByText("小团子动效")).toBeTruthy();
  });

  it("renders approval mode, artifact sandbox, and telemetry inside /security page with PreferencesTabs", () => {
    renderWithRoutes("/common#approval-mode");
    expect(screen.getByTestId("loc").textContent).toBe("/security#approval-mode");
    expect(screen.getByRole("heading", { name: "安全与隐私" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "安全与隐私" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByText("危险命令审批模式")).toBeTruthy();
    expect(screen.getByTestId("artifact-sandbox-offline-setting")).toBeTruthy();
    expect(screen.getByText("使用统计")).toBeTruthy();
  });

  it("replaces inline ManagedRuntimePanel in /connection with single-row ManagedKernelStrip, renders ConnectionAccessTabs and EngineTabs, and navigates cleanly to /kernel", async () => {
    await act(async () => {
      renderWithRoutes("/connection");
    });
    expect(screen.getByRole("heading", { name: "连接与访问" })).toBeTruthy();
    expect(screen.getByText("管理内核连接目标与远程网页访问。")).toBeTruthy();
    expect(screen.getByRole("tab", { name: "连接目标" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tab", { name: "远程网页访问" }).querySelector("svg")).not.toBeNull();
    expect(screen.queryByRole("tab", { name: "手机访问" })).toBeNull();
    expect(screen.getByTestId("managed-kernel-summary-strip")).toBeTruthy();
    expect(screen.queryByTestId("managed-runtime-panel")).toBeNull();
    expect(screen.getByRole("heading", { name: "网页访问" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "前往内核管理 →" }));
    expect(screen.getByTestId("loc").textContent).toBe("/kernel");
    expect(screen.getByRole("heading", { name: "内核管理" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "内核管理" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByTestId("managed-runtime-panel")).toBeTruthy();
  });

  it("preserves /updates?advanced=1 expansion and /logs query parameters with horizontal hub tabs", async () => {
    await act(async () => {
      renderWithRoutes("/updates?advanced=1");
    });
    expect(screen.getByTestId("loc").textContent).toBe("/updates?advanced=1");
    expect(screen.getByRole("heading", { name: "软件更新" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "软件更新" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tab", { name: "关于" }).querySelector("svg")).not.toBeNull();
    expect(screen.getByTestId("updates-advanced-toggle").getAttribute("aria-expanded")).toBe("true");

    cleanup();
    renderWithRoutes("/logs?file=errors&level=ERROR&lines=200");
    expect(screen.getByTestId("loc").textContent).toBe("/logs?file=errors&level=ERROR&lines=200");
    expect(screen.getByRole("heading", { name: "运行日志" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "运行日志" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tab", { name: "调试与排障" }).querySelector("svg")).not.toBeNull();
  });

  it("keeps OfflineShell regression-free without leaking online-only hub tabs on /debug and /updates", async () => {
    (window as any).__HERMES_RUNTIME__ = {
      platform: "tauri",
      connectionMode: "managed",
      backendReady: false,
      backendRecoveryReason: "managed-runtime-offline",
    };

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await act(async () => {
      render(
        <JotaiProvider>
          <QueryClientProvider client={qc}>
            <MemoryRouter initialEntries={["/debug"]}>
              <OfflineShell />
            </MemoryRouter>
          </QueryClientProvider>
        </JotaiProvider>,
      );
    });

    expect(screen.getByTestId("debug-route")).toBeTruthy();
    expect(screen.queryByRole("tab", { name: "健康检查" })).toBeNull();
  });
});
