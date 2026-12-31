// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { App } from "@/app";
import { clearPeColdStartContext, FORCE_PE_SESSION_KEY } from "@/lib/pe-rescue-bridge";
import { installTauriBridge, showBootstrapOverlay } from "@/lib/tauri-bridge";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({ setZoom: vi.fn(async () => {}) }),
}));
vi.mock("@/hooks/use-cron-results", () => ({ CronResultNotifier: () => null }));
vi.mock("@/components/memory/memory-bridge-hint", () => ({ MemoryBridgeSync: () => null }));
vi.mock("@/components/kanban/runtime", () => ({ KanbanRuntime: () => null }));
vi.mock("@/hooks/use-profiles", () => ({ useBootstrapActiveProfile: vi.fn() }));
vi.mock("@/lib/ui-store", () => ({
  readUiValue: (_key: string, fallback: unknown) => fallback,
  removeUiValue: vi.fn(),
  subscribeUiKey: () => () => {},
  subscribeUiStore: () => () => {},
}));
vi.mock("@/lib/telemetry", () => ({
  PING_INTERVAL_MS: 86_400_000,
  sendTelemetryPingIfDue: vi.fn(),
  sendTokenUsageTelemetryIfDue: vi.fn(),
  sendFeatureUsageTelemetryIfDue: vi.fn(),
  sendStabilityTelemetryIfDue: vi.fn(),
}));
vi.mock("@/components/app-shell/app-shell", () => ({
  AppShell: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@/components/runtime-update-overlay", () => ({ RuntimeUpdateOverlay: () => null }));
vi.mock("@/components/desktop-update-notifier", () => ({ DesktopUpdateNotifier: () => null }));
vi.mock("@/components/connection-auth-banner", () => ({ ConnectionAuthBanner: () => null }));
vi.mock("@/components/command-palette", () => ({ CommandPalette: () => null }));
vi.mock("@/routes/guide", () => ({ GuideRoute: () => <div data-testid="guide-route">新手引导</div> }));
vi.mock("@/routes/offline-shell", () => ({
  OfflineShell: () => <div data-testid="pe-offline-shell">PE 修复模式界面</div>,
}));

beforeEach(() => {
  invoke.mockReset();
  clearPeColdStartContext();
  window.sessionStorage.clear();
  window.__TAURI_INTERNALS__ = {};
});

afterEach(() => {
  cleanup();
  clearPeColdStartContext();
  window.sessionStorage.clear();
  delete window.__HERMES_RUNTIME__;
  delete window.hermesDesktop;
  delete window.__TAURI_INTERNALS__;
  document.body.innerHTML = "";
});

it("renders OfflineShell instead of redirecting to /guide when cold-start fails with guideState=pending (P1-3)", async () => {
  const overlay = showBootstrapOverlay();
  invoke.mockResolvedValue({
    apiBaseUrl: "",
    gatewayUrl: "",
    currentProfile: "default",
    connectionMode: "managed",
    backendReady: false,
    guideState: "pending",
    managedRuntimeDesiredState: "running",
    startup: { phase: "error", message: "托管网关启动失败" },
  });

  await installTauriBridge(overlay);
  overlay.dismiss();

  render(
    <MemoryRouter initialEntries={["/"]}>
      <App />
    </MemoryRouter>,
  );

  expect(await screen.findByTestId("pe-offline-shell")).toBeTruthy();
  expect(screen.queryByTestId("guide-route")).toBeNull();
  // Disk guideState was never mutated via set_guide_state IPC.
  expect(invoke).not.toHaveBeenCalledWith("set_guide_state", expect.anything());
});

it("renders OfflineShell instead of /guide when hermes-force-pe is triggered with guideState=pending (P1-3)", async () => {
  window.sessionStorage.setItem(FORCE_PE_SESSION_KEY, "1");
  const overlay = showBootstrapOverlay();
  invoke.mockResolvedValue({
    apiBaseUrl: "",
    gatewayUrl: "",
    currentProfile: "default",
    connectionMode: "managed",
    backendReady: false,
    guideState: "pending",
  });

  await installTauriBridge(overlay);
  overlay.dismiss();

  render(
    <MemoryRouter initialEntries={["/"]}>
      <App />
    </MemoryRouter>,
  );

  expect(await screen.findByTestId("pe-offline-shell")).toBeTruthy();
  expect(screen.queryByTestId("guide-route")).toBeNull();
  expect(invoke).not.toHaveBeenCalledWith("set_guide_state", expect.anything());
});
