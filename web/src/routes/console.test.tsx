// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cleanup, render, screen } from "@testing-library/react";
import { createStore, Provider as JotaiProvider } from "jotai";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  activeTerminalTabIdAtom,
  consoleRouteActiveAtom,
  createTabFromPurpose,
  pendingTerminalLaunchAtom,
  terminalTabsAtom,
} from "@/stores/terminal";
import { ConsoleRoute } from "./console";

vi.mock("@/hooks/use-profiles", () => ({
  useActiveProfileName: () => "default",
}));

vi.mock("@/components/console/global-terminal-dock", () => ({
  GlobalTerminalDock: ({ variant }: { variant?: string }) => (
    <div data-testid="mock-console-workspace" data-variant={variant} />
  ),
}));

afterEach(() => {
  cleanup();
});

describe("ConsoleRoute (V2.1)", () => {
  it("contains zero window.location.reload(), removes DiagnosticsTabs and legacy summaryCard", () => {
    const source = readFileSync(resolve(__dirname, "./console.tsx"), "utf8");
    expect(source).not.toContain("window.location.reload");
    expect(source).not.toContain("summaryCard");
    expect(source).not.toContain("DiagnosticsTabs");
  });

  it("renders compact header + unified workspace on /console and forwards ?run=gateway-setup without closing PTY on unmount", () => {
    const store = createStore();

    const { unmount } = render(
      <JotaiProvider store={store}>
        <MemoryRouter initialEntries={["/console?run=gateway-setup"]}>
          <ConsoleRoute />
        </MemoryRouter>
      </JotaiProvider>,
    );

    expect(screen.getByTestId("console-route-host")).toBeTruthy();
    const pill = screen.getByTestId("console-status-pill");
    expect(pill.textContent).toContain("终端准备中");
    expect(pill.getAttribute("data-tone")).toBe("neutral");
    expect(screen.getByTestId("mock-console-workspace").getAttribute("data-variant")).toBe("console");
    expect(store.get(consoleRouteActiveAtom)).toBe(true);
    expect(store.get(pendingTerminalLaunchAtom)).toMatchObject({ purpose: "gatewaySetup" });

    unmount();
    expect(store.get(consoleRouteActiveAtom)).toBe(false);
  });

  it("reports honest status labels for ready, hermesReady=false, unsupported, closed, and error states", () => {
    const cases = [
      { status: "starting" as const, hermesReady: null, label: "终端准备中", tone: "neutral" },
      { status: "ready" as const, hermesReady: true, label: "Hermes 已就绪", tone: "ok" },
      { status: "ready" as const, hermesReady: false, label: "未检测到内置 Hermes", tone: "warn" },
      { status: "unsupported" as const, hermesReady: null, label: "仅桌面端可用", tone: "warn" },
      { status: "closed" as const, hermesReady: true, label: "会话已结束", tone: "warn" },
      { status: "error" as const, hermesReady: null, label: "终端连接异常", tone: "error" },
    ];

    for (const item of cases) {
      const store = createStore();
      const tab = {
        ...createTabFromPurpose("shell", "default"),
        status: item.status,
        hermesReady: item.hermesReady,
      };
      store.set(terminalTabsAtom, [tab]);
      store.set(activeTerminalTabIdAtom, tab.id);

      const { unmount } = render(
        <JotaiProvider store={store}>
          <MemoryRouter initialEntries={["/console"]}>
            <ConsoleRoute />
          </MemoryRouter>
        </JotaiProvider>,
      );

      const pill = screen.getByTestId("console-status-pill");
      expect(pill.textContent).toContain(item.label);
      expect(pill.getAttribute("data-tone")).toBe(item.tone);
      unmount();
    }
  });
});
