// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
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
  failRuntimeTransition,
} from "./lib/runtime-transition";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@/hooks/use-cron-results", () => ({ CronResultNotifier: () => null }));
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
  sendTelemetryPingIfDue: vi.fn(), sendTokenUsageTelemetryIfDue: vi.fn(),
}));
vi.mock("./components/app-shell/app-shell", () => ({ AppShell: ({ children }: { children: ReactNode }) => children }));
vi.mock("./components/runtime-update-overlay", () => ({ RuntimeUpdateOverlay: () => null }));
vi.mock("./components/desktop-update-notifier", () => ({ DesktopUpdateNotifier: () => null }));
vi.mock("./components/connection-auth-banner", () => ({ ConnectionAuthBanner: () => null }));
vi.mock("./components/command-palette", () => ({ CommandPalette: () => null }));
vi.mock("./routes/panel", () => ({ PanelRoute: () => <div>在线工作台</div> }));
vi.mock("./routes/offline-shell", () => ({ OfflineShell: () => <div>离线控制台 · 还没有可用的 Hermes</div> }));

let config: {
  apiBaseUrl: string;
  gatewayUrl: string;
  sessionToken: string;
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
    sessionToken: "old-token",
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
      return { gatewayUrl: config.gatewayUrl, sessionToken: config.sessionToken };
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

async function beginInterruptedSwitch(targetName = "legacy-profile") {
  let switching!: Promise<SwitchProfileResult>;
  await act(async () => {
    switching = window.hermesDesktop!.switchProfile!({ name: targetName });
    config.backendReady = false;
    config.backendRestarting = true;
    // The old socket reconnects while Rust has temporarily dropped its handle.
    await window.hermesDesktop!.refreshGatewayUrl!();
  });
  return { switching };
}

it("keeps workbench mounted with transition overlay instead of flashing OfflineShell during profile switch", async () => {
  const { switching } = await beginInterruptedSwitch("legacy-profile");

  // Must NEVER flash OfflineShell while switching; workbench stays underneath + overlay on top.
  expect(screen.queryByText(/还没有可用的 Hermes/)).toBeNull();
  expect(screen.getByText("在线工作台")).toBeTruthy();
  const overlay = screen.getByTestId("runtime-transition-overlay");
  expect(overlay.getAttribute("data-state")).toBe("loading");
  expect(overlay.textContent).toContain("正在切换到档案「legacy-profile」…");
  expect(overlay.textContent).toContain("正在重启工作台内核并加载该档案配置");

  await act(async () => {
    config = {
      ...config,
      backendReady: true,
      backendRestarting: false,
      currentProfile: "legacy-profile",
      sessionToken: "new-token",
    };
    finishSwitch({
      ok: true,
      profileName: "legacy-profile",
      apiBaseUrl: config.apiBaseUrl,
      sessionToken: config.sessionToken,
    });
    await switching;
  });

  expect(screen.getByText("在线工作台")).toBeTruthy();
  expect(screen.queryByText(/还没有可用的 Hermes/)).toBeNull();
  expect(screen.queryByTestId("runtime-transition-overlay")).toBeNull();
  expect(window.__HERMES_RUNTIME__).toMatchObject({
    currentProfile: "legacy-profile",
    sessionToken: "new-token",
    backendReady: true,
  });
});

it("displays localized label when switching back to the default profile", async () => {
  const { switching } = await beginInterruptedSwitch("default");
  expect(screen.getByTestId("runtime-transition-overlay").textContent).toContain(
    "正在切换到档案「默认档案」…",
  );
  await act(async () => {
    config = { ...config, backendReady: true, backendRestarting: false, currentProfile: "default" };
    finishSwitch({ ok: true, profileName: "default", apiBaseUrl: config.apiBaseUrl, sessionToken: "tok-2" });
    await switching;
  });
  expect(screen.queryByTestId("runtime-transition-overlay")).toBeNull();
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
  "exits transition and enters OfflineShell when a failed switch leaves %s runtime down",
  async (desiredState) => {
    const { switching } = await beginInterruptedSwitch();
    expect(screen.queryByText(/还没有可用的 Hermes/)).toBeNull();

    await act(async () => {
      config.backendReady = false;
      config.backendRestarting = false;
      config.managedRuntimeDesiredState = desiredState;
      finishSwitch({
        ok: false,
        error: "Target and recovery did not start",
        recoveredPreviousProfile: false,
      });
      await switching;
    });

    expect(screen.queryByText("在线工作台")).toBeNull();
    expect(screen.queryByTestId("runtime-transition-overlay")).toBeNull();
    expect(screen.getByText(/还没有可用的 Hermes/)).toBeTruthy();
    expect(window.__HERMES_RUNTIME__?.backendReady).toBe(false);
    expect(window.__HERMES_RUNTIME__?.backendRecoveryReason).toBe(
      desiredState === "running" ? "managed-backend-unreachable" : "managed-runtime-offline",
    );
  },
);

it("exits loading to a retryable error state when switch fails and recovers previous profile", async () => {
  const retrySpy = vi.fn();
  let token = 0;
  const { switching } = await beginInterruptedSwitch("broken-profile");
  await act(async () => {
    token = beginRuntimeTransition({
      kind: "profile-switch",
      targetName: "broken-profile",
      onRetry: retrySpy,
    });
  });

  let result: SwitchProfileResult | undefined;
  await act(async () => {
    config = {
      ...config,
      backendReady: true,
      backendRestarting: false,
      sessionToken: "recovered-token",
    };
    finishSwitch({
      ok: false,
      error: "切换到 broken-profile 失败：配置损坏",
      recoveredPreviousProfile: true,
    });
    result = await switching;
    failRuntimeTransition(token, {
      kind: "profile-switch",
      targetName: "broken-profile",
      title: "切换档案失败",
      error: result.error!,
      recoveredPreviousProfile: true,
      onRetry: retrySpy,
    });
  });

  expect(result).toMatchObject({ ok: false, recoveredPreviousProfile: true });
  expect(screen.queryByText(/还没有可用的 Hermes/)).toBeNull();
  expect(screen.getByText("在线工作台")).toBeTruthy();

  const overlay = screen.getByTestId("runtime-transition-overlay");
  expect(overlay.getAttribute("data-state")).toBe("error");
  expect(overlay.textContent).toContain("切换档案失败");
  expect(overlay.textContent).toContain("配置损坏");
  expect(overlay.textContent).toContain("已自动恢复到原档案");

  fireEvent.click(screen.getByRole("button", { name: "重试" }));
  expect(retrySpy).toHaveBeenCalledTimes(1);
  expect(screen.queryByTestId("runtime-transition-overlay")).toBeNull();
  expect(window.__HERMES_RUNTIME__).toMatchObject({
    currentProfile: "default",
    sessionToken: "recovered-token",
  });
});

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
