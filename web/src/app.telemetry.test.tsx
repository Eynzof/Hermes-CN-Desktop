// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { MemoryRouter, useNavigate } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setNativeWindowHidden } from "./lib/app-visibility";
import {
  PING_INTERVAL_MS,
  reportPromoClick,
  setTelemetryEnabledPreference,
} from "./lib/telemetry";
import { __resetTelemetryGateForTests } from "./lib/telemetry-gate";
import { __resetStabilityTelemetryForTests } from "./lib/telemetry-stability";
import { acceptSoftwareUpdateState, INITIAL_UPDATE_STATE } from "./lib/software-update";
import { fetchExternalJSON } from "./lib/transport";
import { __resetUiStoreForTests, writeUiValue } from "./lib/ui-store";
import { App } from "./app";

let navigateFromGuide: ((to: string) => void) | null = null;

function GuideStub() {
  const navigate = useNavigate();
  navigateFromGuide = (to: string) => navigate(to, { replace: true });
  return <div data-testid="guide-stub">guide</div>;
}

const telemetryMocks = vi.hoisted(() => ({
  sendTelemetryPingIfDue: vi.fn().mockResolvedValue(true),
  sendPerfTelemetryIfDue: vi.fn().mockResolvedValue(true),
  sendTokenUsageTelemetryIfDue: vi.fn().mockResolvedValue(true),
  sendFeatureUsageTelemetryIfDue: vi.fn().mockResolvedValue(true),
  sendStabilityTelemetryIfDue: vi.fn().mockResolvedValue(true),
  recordFeatureVisit: vi.fn(),
}));

vi.mock("@/lib/transport", () => ({
  fetchExternalJSON: vi.fn().mockResolvedValue({}),
}));

vi.mock("@/lib/telemetry", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/telemetry")>();
  return {
    ...actual,
    sendTelemetryPingIfDue: telemetryMocks.sendTelemetryPingIfDue,
    sendPerfTelemetryIfDue: telemetryMocks.sendPerfTelemetryIfDue,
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

vi.mock("@/lib/route-preload", async (original) => ({
  routeKeyForPath: (await original<typeof import("./lib/route-preload")>()).routeKeyForPath,
  routeLoaders: {
    guide: async () => ({ GuideRoute: GuideStub }),
    panel: async () => ({ PanelRoute: () => <div data-testid="panel-stub">panel</div> }),
    analytics: async () => ({ AnalyticsRoute: () => <div data-testid="analytics-stub">analytics</div> }),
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

const mockedExternalFetch = vi.mocked(fetchExternalJSON);

beforeEach(() => {
  navigateFromGuide = null;
  __resetUiStoreForTests({});
  __resetTelemetryGateForTests();
  __resetStabilityTelemetryForTests();
  setNativeWindowHidden(false);
  mockedExternalFetch.mockClear();
  telemetryMocks.sendTelemetryPingIfDue.mockClear();
  telemetryMocks.sendPerfTelemetryIfDue.mockClear();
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
  __resetTelemetryGateForTests();
  __resetStabilityTelemetryForTests();
  setNativeWindowHidden(false);
  delete window.__HERMES_RUNTIME__;
});

describe("App telemetry first-run gate (P0-1 & P1-2)", () => {
  it("never calls scheduled telemetry, update_outcome, or promo_click while on non-replay /guide even after guideState completes, and resumes after leaving", async () => {
    render(
      <MemoryRouter initialEntries={["/"]}>
        <App />
      </MemoryRouter>,
    );

    // Pending first-run redirects to /guide and must not send telemetry.
    expect(telemetryMocks.sendTelemetryPingIfDue).not.toHaveBeenCalled();
    expect(telemetryMocks.sendPerfTelemetryIfDue).not.toHaveBeenCalled();
    expect(telemetryMocks.sendTokenUsageTelemetryIfDue).not.toHaveBeenCalled();
    expect(telemetryMocks.sendFeatureUsageTelemetryIfDue).not.toHaveBeenCalled();
    expect(telemetryMocks.sendStabilityTelemetryIfDue).not.toHaveBeenCalled();

    // Start an update check while guideState is still pending.
    acceptSoftwareUpdateState({ ...INITIAL_UPDATE_STATE, phase: "checking" });

    // Guide writes completed state before navigating away from /guide (P1-2 gap).
    await act(async () => {
      window.__HERMES_RUNTIME__ = {
        ...window.__HERMES_RUNTIME__,
        guideState: "completed",
      };
      window.dispatchEvent(new Event("hermes-runtime-changed"));
    });

    // Update completion and promo click before leaving /guide must dispatch 0 requests.
    acceptSoftwareUpdateState({ ...INITIAL_UPDATE_STATE, phase: "available", targets: [{ kind: "runtime", version: "1.0.9", mandatory: false }] as never });
    reportPromoClick("deepseek");
    expect(mockedExternalFetch).not.toHaveBeenCalled();
    expect(telemetryMocks.sendTelemetryPingIfDue).not.toHaveBeenCalled();
    expect(telemetryMocks.sendPerfTelemetryIfDue).not.toHaveBeenCalled();
    expect(telemetryMocks.sendFeatureUsageTelemetryIfDue).not.toHaveBeenCalled();

    // Navigating out of /guide to the workbench triggers due telemetry checks and enables callbacks.
    await act(async () => {
      navigateFromGuide?.("/");
    });

    expect(telemetryMocks.sendTelemetryPingIfDue).toHaveBeenCalledTimes(1);
    expect(telemetryMocks.sendTokenUsageTelemetryIfDue).toHaveBeenCalledTimes(1);
    expect(telemetryMocks.sendFeatureUsageTelemetryIfDue).toHaveBeenCalledTimes(1);
    expect(telemetryMocks.sendStabilityTelemetryIfDue).toHaveBeenCalledTimes(1);

    reportPromoClick("deepseek");
    expect(mockedExternalFetch).toHaveBeenCalledTimes(1);
  });

  it("jitters the initial performance check and cancels it on unmount", () => {
    vi.useFakeTimers();
    const random = vi.spyOn(Math, "random").mockReturnValue(0.5);
    try {
      window.__HERMES_RUNTIME__!.guideState = "completed";
      const view = render(<MemoryRouter><App /></MemoryRouter>);
      act(() => vi.advanceTimersByTime(14_999));
      expect(telemetryMocks.sendPerfTelemetryIfDue).not.toHaveBeenCalled();
      act(() => vi.advanceTimersByTime(1));
      expect(telemetryMocks.sendPerfTelemetryIfDue).toHaveBeenCalledTimes(1);
      view.unmount();
      const second = render(<MemoryRouter><App /></MemoryRouter>);
      second.unmount();
      act(() => vi.advanceTimersByTime(30_000));
      expect(telemetryMocks.sendPerfTelemetryIfDue).toHaveBeenCalledTimes(1);
    } finally {
      random.mockRestore();
      vi.useRealTimers();
    }
  });

  it("records a canonical route visit only after >= 3s visible dwell, cancels on hide/opt-out, and requires a fresh 3s dwell after re-enable", () => {
    vi.useFakeTimers();
    try {
      window.__HERMES_RUNTIME__!.guideState = "completed";
      const view = render(
        <MemoryRouter initialEntries={["/analytics"]}>
          <App />
        </MemoryRouter>,
      );

      // Dwell 2.5s then opt out and re-enable — timer must NOT fire 500ms later!
      act(() => vi.advanceTimersByTime(2_500));
      expect(telemetryMocks.recordFeatureVisit).not.toHaveBeenCalled();

      act(() => setTelemetryEnabledPreference(false));
      act(() => vi.advanceTimersByTime(1_000));
      expect(telemetryMocks.recordFeatureVisit).not.toHaveBeenCalled();

      act(() => setTelemetryEnabledPreference(true));
      act(() => vi.advanceTimersByTime(2_900));
      expect(telemetryMocks.recordFeatureVisit).not.toHaveBeenCalled();

      // Hide window right before 3s -> cancels again.
      act(() => setNativeWindowHidden(true));
      act(() => vi.advanceTimersByTime(5_000));
      expect(telemetryMocks.recordFeatureVisit).not.toHaveBeenCalled();

      // Restore visibility -> requires full fresh 3s visible dwell.
      act(() => setNativeWindowHidden(false));
      act(() => vi.advanceTimersByTime(2_999));
      expect(telemetryMocks.recordFeatureVisit).not.toHaveBeenCalled();
      act(() => vi.advanceTimersByTime(1));
      expect(telemetryMocks.recordFeatureVisit).toHaveBeenCalledTimes(1);
      expect(telemetryMocks.recordFeatureVisit).toHaveBeenCalledWith("analytics_local");

      view.unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not count route dwell while OfflineShell is rendered, and keeps dwell intact across unrelated ui-store writes", () => {
    vi.useFakeTimers();
    try {
      window.__HERMES_RUNTIME__ = {
        platform: "tauri",
        backendReady: false,
        guideState: "completed",
      };
      const offlineView = render(
        <MemoryRouter initialEntries={["/analytics"]}>
          <App />
        </MemoryRouter>,
      );
      act(() => vi.advanceTimersByTime(5_000));
      expect(telemetryMocks.recordFeatureVisit).not.toHaveBeenCalled();
      offlineView.unmount();

      window.__HERMES_RUNTIME__ = {
        platform: "tauri",
        backendReady: true,
        guideState: "completed",
      };
      const liveView = render(
        <MemoryRouter initialEntries={["/analytics"]}>
          <App />
        </MemoryRouter>,
      );
      act(() => {
        vi.advanceTimersByTime(1_000);
        writeUiValue("draft.unrelated", "v1");
        vi.advanceTimersByTime(1_000);
        writeUiValue("draft.unrelated", "v2");
        vi.advanceTimersByTime(1_000);
      });
      expect(telemetryMocks.recordFeatureVisit).toHaveBeenCalledTimes(1);
      expect(telemetryMocks.recordFeatureVisit).toHaveBeenCalledWith("analytics_local");
      liveView.unmount();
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
