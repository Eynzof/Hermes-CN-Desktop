// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { MemoryRouter, useNavigate } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setNativeWindowHidden } from "./lib/app-visibility";
import { PING_INTERVAL_MS } from "./lib/telemetry";
import { App } from "./app";

let navigateFromGuide: ((to: string) => void) | null = null;

function GuideStub() {
  const navigate = useNavigate();
  navigateFromGuide = (to: string) => navigate(to, { replace: true });
  return <div data-testid="guide-stub">guide</div>;
}

const telemetryMocks = vi.hoisted(() => ({
  sendTelemetryPingIfDue: vi.fn().mockResolvedValue(true),
  sendTokenUsageTelemetryIfDue: vi.fn().mockResolvedValue(true),
  sendFeatureUsageTelemetryIfDue: vi.fn().mockResolvedValue(true),
  sendStabilityTelemetryIfDue: vi.fn().mockResolvedValue(true),
  recordFeatureVisit: vi.fn(),
}));

vi.mock("@/lib/telemetry", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/telemetry")>();
  return {
    ...actual,
    sendTelemetryPingIfDue: telemetryMocks.sendTelemetryPingIfDue,
    sendTokenUsageTelemetryIfDue: telemetryMocks.sendTokenUsageTelemetryIfDue,
    sendFeatureUsageTelemetryIfDue: telemetryMocks.sendFeatureUsageTelemetryIfDue,
    sendStabilityTelemetryIfDue: telemetryMocks.sendStabilityTelemetryIfDue,
  };
});

vi.mock("@/lib/telemetry-features", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/telemetry-features")>();
  return {
    ...actual,
    recordFeatureVisit: telemetryMocks.recordFeatureVisit,
  };
});

vi.mock("@/lib/route-preload", () => ({
  routeLoaders: {
    guide: async () => ({ GuideRoute: GuideStub }),
    panel: async () => ({ PanelRoute: () => <div data-testid="panel-stub">panel</div> }),
    offlineShell: async () => ({ OfflineShell: () => <div data-testid="offline-stub">offline</div> }),
  },
}));

vi.mock("@/components/app-shell/app-shell", () => ({
  AppShell: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock("@/components/gateway-runtime", () => ({ GatewayRuntime: () => null }));
vi.mock("@/components/profile-switch-overlay", () => ({ ProfileSwitchOverlay: () => null }));
vi.mock("@/components/runtime-update-overlay", () => ({ RuntimeUpdateOverlay: () => null }));
vi.mock("@/components/desktop-update-notifier", () => ({ DesktopUpdateNotifier: () => null }));
vi.mock("@/components/connection-auth-banner", () => ({ ConnectionAuthBanner: () => null }));
vi.mock("@/components/command-palette", () => ({ CommandPalette: () => null }));
vi.mock("@/hooks/use-cron-results", () => ({ CronResultNotifier: () => null }));
vi.mock("@/components/kanban/runtime", () => ({ KanbanRuntime: () => null }));
vi.mock("@/components/notification-activation-listener", () => ({ NotificationActivationListener: () => null }));
vi.mock("@/components/tray-navigation-listener", () => ({ TrayNavigationListener: () => null }));
vi.mock("@/components/quit-confirm-dialog", () => ({ QuitConfirmDialog: () => null }));
vi.mock("@/components/memory/pending-memory-dialog", () => ({ PendingMemoryDialogHost: () => null }));
vi.mock("@/hooks/use-profiles", () => ({ useBootstrapActiveProfile: () => undefined }));

beforeEach(() => {
  navigateFromGuide = null;
  telemetryMocks.sendTelemetryPingIfDue.mockClear();
  telemetryMocks.sendTokenUsageTelemetryIfDue.mockClear();
  telemetryMocks.sendFeatureUsageTelemetryIfDue.mockClear();
  telemetryMocks.sendStabilityTelemetryIfDue.mockClear();
  telemetryMocks.recordFeatureVisit.mockClear();
  window.__HERMES_RUNTIME__ = {
    platform: "tauri",
    backendReady: true,
    guideState: "pending",
  };
});

afterEach(() => {
  cleanup();
  delete window.__HERMES_RUNTIME__;
});

describe("App telemetry first-run gate (P0-1)", () => {
  it("never calls sendTelemetryPingIfDue or sendTokenUsageTelemetryIfDue while guideState is pending, and runs after leaving guide", async () => {
    render(
      <MemoryRouter initialEntries={["/"]}>
        <App />
      </MemoryRouter>,
    );

    // Pending first-run redirects to /guide and must not send telemetry.
    expect(telemetryMocks.sendTelemetryPingIfDue).not.toHaveBeenCalled();
    expect(telemetryMocks.sendTokenUsageTelemetryIfDue).not.toHaveBeenCalled();
    expect(telemetryMocks.sendFeatureUsageTelemetryIfDue).not.toHaveBeenCalled();
    expect(telemetryMocks.sendStabilityTelemetryIfDue).not.toHaveBeenCalled();

    // Even after guideState flips to completed, telemetry stays quiet until leaving /guide.
    await act(async () => {
      window.__HERMES_RUNTIME__ = {
        ...window.__HERMES_RUNTIME__,
        guideState: "completed",
      };
      window.dispatchEvent(new Event("hermes-runtime-changed"));
    });
    expect(telemetryMocks.sendTelemetryPingIfDue).not.toHaveBeenCalled();
    expect(telemetryMocks.sendFeatureUsageTelemetryIfDue).not.toHaveBeenCalled();

    // Navigating out of /guide to the workbench triggers due telemetry checks.
    await act(async () => {
      navigateFromGuide?.("/");
    });

    expect(telemetryMocks.sendTelemetryPingIfDue).toHaveBeenCalledTimes(1);
    expect(telemetryMocks.sendTokenUsageTelemetryIfDue).toHaveBeenCalledTimes(1);
    expect(telemetryMocks.sendFeatureUsageTelemetryIfDue).toHaveBeenCalledTimes(1);
    expect(telemetryMocks.sendStabilityTelemetryIfDue).toHaveBeenCalledTimes(1);
  });

  it("records a canonical route visit only after >= 3s dwell", () => {
    vi.useFakeTimers();
    try {
      window.__HERMES_RUNTIME__!.guideState = "completed";
      const view = render(
        <MemoryRouter initialEntries={["/"]}>
          <App />
        </MemoryRouter>,
      );
      act(() => vi.advanceTimersByTime(2_999));
      expect(telemetryMocks.recordFeatureVisit).not.toHaveBeenCalled();
      act(() => vi.advanceTimersByTime(1));
      expect(telemetryMocks.recordFeatureVisit).toHaveBeenCalledWith("chat_standard");
      view.unmount();
    } finally {
      vi.useRealTimers();
    }
  });
});

it("rechecks every day while visible and on foreground wake, and cleans up on unmount", async () => {
  vi.useFakeTimers();
  try {
    window.__HERMES_RUNTIME__!.guideState = "completed";
    const view = render(<MemoryRouter><App /></MemoryRouter>);
    expect(telemetryMocks.sendTelemetryPingIfDue).toHaveBeenCalledTimes(1);
    act(() => vi.advanceTimersByTime(PING_INTERVAL_MS));
    expect(telemetryMocks.sendTokenUsageTelemetryIfDue).toHaveBeenCalledTimes(2);
    act(() => setNativeWindowHidden(true));
    act(() => vi.advanceTimersByTime(PING_INTERVAL_MS));
    expect(telemetryMocks.sendTelemetryPingIfDue).toHaveBeenCalledTimes(2);
    act(() => setNativeWindowHidden(false));
    expect(telemetryMocks.sendTelemetryPingIfDue).toHaveBeenCalledTimes(3);
    expect(telemetryMocks.sendTokenUsageTelemetryIfDue).toHaveBeenCalledTimes(3);
    expect(telemetryMocks.sendFeatureUsageTelemetryIfDue).toHaveBeenCalledTimes(3);
    expect(telemetryMocks.sendStabilityTelemetryIfDue).toHaveBeenCalledTimes(3);
    view.unmount();
    setNativeWindowHidden(true);
    setNativeWindowHidden(false);
    vi.advanceTimersByTime(PING_INTERVAL_MS);
    expect(telemetryMocks.sendTelemetryPingIfDue).toHaveBeenCalledTimes(3);
  } finally {
    setNativeWindowHidden(false);
    vi.useRealTimers();
  }
});
