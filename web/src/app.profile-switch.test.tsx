// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import type { ReactNode } from "react";
import type { SwitchProfileResult } from "@hermes/protocol";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { App } from "./app";
import { installTauriBridge } from "./lib/tauri-bridge";
import { runtime } from "./lib/runtime";
import {
  __resetRuntimeTransitionForTests,
  beginRuntimeTransition,
  endRuntimeTransition,
} from "./lib/runtime-transition";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@/hooks/use-cron-results", () => ({ CronResultNotifier: () => null }));
vi.mock("@/components/memory/memory-bridge-hint", () => ({ MemoryBridgeSync: () => null }));
vi.mock("@/components/kanban/runtime", () => ({ KanbanRuntime: () => null }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({ setZoom: vi.fn(async () => {}) }),
}));
vi.mock("./lib/version-check", () => ({
  assertCompatible: vi.fn(),
  resetVersionCheck: vi.fn(),
  recordRuntimeKernelVersion: vi.fn(),
  deferBackendVersionCheckForOfflineRuntime: vi.fn(),
  verifyBackendVersion: vi.fn(async () => ({ kind: "ok" })),
}));
vi.mock("./hooks/use-profiles", () => ({ useBootstrapActiveProfile: vi.fn() }));
vi.mock("./lib/ui-store", () => ({
  readUiValue: (_key: string, fallback: unknown) => fallback,
  removeUiValue: vi.fn(),
  subscribeUiKey: () => () => {},
  subscribeUiStore: () => () => {},
}));
vi.mock("./lib/telemetry", () => ({
  PING_INTERVAL_MS: 86_400_000,
  sendTelemetryPingIfDue: vi.fn(),
  sendTokenUsageTelemetryIfDue: vi.fn(),
  sendFeatureUsageTelemetryIfDue: vi.fn(),
  sendStabilityTelemetryIfDue: vi.fn(),
}));
vi.mock("./components/app-shell/app-shell", () => ({ AppShell: ({ children }: { children: ReactNode }) => children }));
vi.mock("./components/runtime-update-overlay", () => ({ RuntimeUpdateOverlay: () => null }));
vi.mock("./components/desktop-update-notifier", () => ({ DesktopUpdateNotifier: () => null }));
vi.mock("./components/connection-auth-banner", () => ({ ConnectionAuthBanner: () => null }));
vi.mock("./components/command-palette", () => ({ CommandPalette: () => null }));
vi.mock("./routes/panel", () => ({ PanelRoute: () => <div>在线工作台</div> }));
vi.mock("./routes/offline-shell", () => ({ OfflineShell: () => <div>PE 模式 · 还没有可用的 Hermes</div> }));

let config: {
  apiBaseUrl: string;
  gatewayUrl: string;
  nativeGateway: boolean;
  currentProfile: string;
  backendReady: boolean;
  backendRestarting: boolean;
  connectionMode: "managed";
  managedRuntimeDesiredState: "running" | "stopped";
};
let finishSwitch: (result: SwitchProfileResult) => void;

beforeEach(async () => {
  __resetRuntimeTransitionForTests();
  config = {
    apiBaseUrl: "http://127.0.0.1:9120",
    gatewayUrl: "ws://127.0.0.1:9120/api/ws",
    nativeGateway: true,
    currentProfile: "default",
    backendReady: true,
    backendRestarting: false,
    connectionMode: "managed",
    managedRuntimeDesiredState: "running",
  };
  invoke.mockReset();
  invoke.mockImplementation(async (command: string) => {
    if (command === "get_runtime_config") return { ...config };
    if (command === "refresh_gateway_url") {
      return { gatewayUrl: config.gatewayUrl };
    }
    if (command === "switch_profile") {
      return new Promise<SwitchProfileResult>((resolve) => {
        finishSwitch = resolve;
      });
    }
    throw new Error(`Unexpected IPC ${command}`);
  });
  await installTauriBridge();
  render(<MemoryRouter initialEntries={["/"]}><App /></MemoryRouter>);
  await screen.findByText("在线工作台");
});

afterEach(() => {
  cleanup();
  __resetRuntimeTransitionForTests();
  vi.useRealTimers();
  delete window.hermesDesktop;
  delete window.__HERMES_RUNTIME__;
});

it.each(["work", "default"])("keeps the workbench online while selecting %s", async (name) => {
  const mounted = screen.getByText("在线工作台");
  const before = invoke.mock.calls.length;
  const url = window.__HERMES_RUNTIME__?.gatewayUrl;
  let switching!: Promise<SwitchProfileResult>;
  await act(async () => {
    switching = window.hermesDesktop!.switchProfile!({ name });
    await Promise.resolve();
  });
  expect(screen.queryByTestId("runtime-transition-overlay")).toBeNull();
  expect(screen.getByText("在线工作台")).toBe(mounted);
  await act(async () => {
    finishSwitch({ ok: true, softSwitched: true, profileName: name });
    runtime.applySwitchProfileResult(await switching);
  });
  expect(screen.getByText("在线工作台")).toBe(mounted);
  expect(window.__HERMES_RUNTIME__?.gatewayUrl).toBe(url);
  expect(window.__HERMES_RUNTIME__).toMatchObject({
    currentProfile: name,
    backendReady: true,
  });
  expect(invoke.mock.calls.slice(before).map(([command]) => command)).toEqual(["switch_profile"]);
});

it("keeps the previous profile and link when a switch is rejected", async () => {
  const mounted = screen.getByText("在线工作台");
  const before = invoke.mock.calls.length;
  await act(async () => {
    const switching = window.hermesDesktop!.switchProfile!({ name: "missing" });
    await Promise.resolve();
    finishSwitch({ ok: false, error: "找不到档案" });
    runtime.applySwitchProfileResult(await switching);
  });
  expect(screen.getByText("在线工作台")).toBe(mounted);
  expect(screen.queryByTestId("runtime-transition-overlay")).toBeNull();
  expect(window.__HERMES_RUNTIME__?.currentProfile).toBe("default");
  expect(invoke.mock.calls.slice(before).map(([command]) => command)).toEqual(["switch_profile"]);
});

it("shows kernel-restart transition overlay without flashing OfflineShell during active restart", async () => {
  let token = 0;
  await act(async () => {
    token = beginRuntimeTransition({ kind: "kernel-restart", overlayMode: "when-offline" });
    config.backendReady = false;
    config.backendRestarting = true;
    await window.hermesDesktop!.refreshGatewayUrl!();
  });

  expect(screen.queryByText(/还没有可用的 Hermes/)).toBeNull();
  expect(screen.getByText("在线工作台")).toBeTruthy();
  expect(screen.getByTestId("runtime-transition-overlay").textContent).toContain("正在重启工作台内核…");

  await act(async () => {
    config.backendReady = true;
    config.backendRestarting = false;
    await window.hermesDesktop!.refreshGatewayUrl!();
    endRuntimeTransition(token);
  });

  expect(screen.queryByTestId("runtime-transition-overlay")).toBeNull();
  expect(screen.getByText("在线工作台")).toBeTruthy();
});

it.each(["running", "stopped"] as const)(
  "shows OfflineShell after the %s kernel goes offline outside profile switching",
  async (desiredState) => {
    await act(async () => {
      config.backendReady = false;
      config.backendRestarting = false;
      config.managedRuntimeDesiredState = desiredState;
      await window.hermesDesktop!.refreshGatewayUrl!();
    });
    expect(screen.queryByText("在线工作台")).toBeNull();
    expect(screen.getByText(/还没有可用的 Hermes/)).toBeTruthy();
    expect(window.__HERMES_RUNTIME__?.backendRecoveryReason).toBe(
      desiredState === "running" ? "managed-backend-unreachable" : "managed-runtime-offline",
    );
  },
);

it("still renders OfflineShell immediately for a real kernel stop outside any switch/restart", async () => {
  await act(async () => {
    runtime.applyRuntimeControlResult({
      ok: true,
      guideState: "completed",
      desiredState: "stopped",
      lifecycleState: "stopped",
      installed: true,
      running: false,
      backendReady: false,
    });
  });

  expect(screen.queryByText("在线工作台")).toBeNull();
  expect(screen.queryByTestId("runtime-transition-overlay")).toBeNull();
  expect(screen.getByText(/还没有可用的 Hermes/)).toBeTruthy();
});
