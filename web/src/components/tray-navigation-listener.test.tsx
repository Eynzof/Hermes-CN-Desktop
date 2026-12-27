// @vitest-environment jsdom
import { describe, expect, it, vi, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { TrayNavigationListener } from "./tray-navigation-listener";
import { QuitConfirmDialog } from "./quit-confirm-dialog";
import type { QuitConfirmPayload, TrayNavigatePayload } from "@/lib/runtime";

function LocationEcho() {
  const location = useLocation();
  return <div data-testid="current-path">{location.pathname}</div>;
}

describe("TrayNavigationListener & QuitConfirmDialog", () => {
  afterEach(() => {
    cleanup();
    delete (window as any).hermesDesktop;
    vi.clearAllMocks();
  });

  it("drains cold-start pending tray route and handles live tray-navigate events", async () => {
    const trayRef: { current: ((payload: TrayNavigatePayload) => void) | null } = { current: null };
    const notifyOnline = vi.fn().mockResolvedValue(true);

    (window as any).hermesDesktop = {
      consumePendingTrayRoute: vi.fn().mockReturnValue(null),
      takePendingTrayRoute: vi.fn().mockResolvedValue("/background"),
      onTrayNavigate: vi.fn((cb: (payload: TrayNavigatePayload) => void) => {
        trayRef.current = cb;
        return () => {
          trayRef.current = null;
        };
      }),
      backgroundNotifyNetworkOnline: notifyOnline,
    };

    render(
      <MemoryRouter initialEntries={["/"]}>
        <TrayNavigationListener />
        <Routes>
          <Route path="*" element={<LocationEcho />} />
        </Routes>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("current-path").textContent).toBe("/background");
    });

    trayRef.current?.({ path: "/updates" });
    await waitFor(() => {
      expect(screen.getByTestId("current-path").textContent).toBe("/updates");
    });

    window.dispatchEvent(new Event("online"));
    await waitFor(() => {
      expect(notifyOnline).toHaveBeenCalledTimes(1);
    });
  });

  it("prompts quit confirmation with dontAskAgain checkbox and explicit stop action", async () => {
    const quitRef: { current: ((payload: QuitConfirmPayload) => void) | null } = { current: null };
    const confirmQuit = vi.fn().mockResolvedValue(undefined);
    const cancelQuit = vi.fn().mockResolvedValue(undefined);

    (window as any).hermesDesktop = {
      onQuitConfirmRequested: vi.fn((cb: (payload: QuitConfirmPayload) => void) => {
        quitRef.current = cb;
        return () => {
          quitRef.current = null;
        };
      }),
      backgroundConfirmQuit: confirmQuit,
      backgroundCancelQuit: cancelQuit,
    };

    render(<QuitConfirmDialog />);

    quitRef.current?.({
      activeTurns: 1,
      activeTasks: 1,
      gatewayRunning: true,
      connectedPlatforms: ["feishu", "weixin"],
      reopenedFromTray: true,
    });

    expect(await screen.findByText("停止后台服务并完全退出？")).toBeTruthy();
    expect(screen.getByText(/飞书 \/ 微信/)).toBeTruthy();

    fireEvent.click(screen.getByLabelText("下次不再提示"));
    fireEvent.click(screen.getByRole("button", { name: "停止后台并完全退出" }));

    await waitFor(() => {
      expect(confirmQuit).toHaveBeenCalledWith({ dontAskAgain: true });
    });
  });
});
