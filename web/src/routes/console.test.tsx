// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cleanup, render, screen } from "@testing-library/react";
import { createStore, Provider as JotaiProvider } from "jotai";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { consoleRouteActiveAtom, pendingTerminalLaunchAtom } from "@/stores/terminal";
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
    expect(screen.getByTestId("console-status-pill").textContent).toContain("Hermes 已就绪");
    expect(screen.getByTestId("mock-console-workspace").getAttribute("data-variant")).toBe("console");
    expect(store.get(consoleRouteActiveAtom)).toBe(true);
    expect(store.get(pendingTerminalLaunchAtom)).toMatchObject({ purpose: "gatewaySetup" });

    unmount();
    expect(store.get(consoleRouteActiveAtom)).toBe(false);
  });
});
