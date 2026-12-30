// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cleanup, render, screen } from "@testing-library/react";
import { createStore, Provider as JotaiProvider } from "jotai";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it } from "vitest";
import {
  consoleRouteActiveAtom,
  globalTerminalDockMountedAtom,
  pendingTerminalLaunchAtom,
} from "@/stores/terminal";
import { ConsoleRoute } from "./console";

afterEach(() => {
  cleanup();
});

describe("ConsoleRoute (H277b)", () => {
  it("contains zero window.location.reload() calls and removes the legacy summaryCard", () => {
    const source = readFileSync(resolve(__dirname, "./console.tsx"), "utf8");
    expect(source).not.toContain("window.location.reload");
    expect(source).not.toContain("summaryCard");
  });

  it("activates the shared root terminal pool on /console and forwards ?run=gateway-setup without closing PTY on unmount", () => {
    const store = createStore();
    store.set(globalTerminalDockMountedAtom, true);

    const { unmount } = render(
      <JotaiProvider store={store}>
        <MemoryRouter initialEntries={["/console?run=gateway-setup"]}>
          <ConsoleRoute />
        </MemoryRouter>
      </JotaiProvider>,
    );

    expect(screen.getByTestId("console-route-host")).toBeTruthy();
    expect(store.get(consoleRouteActiveAtom)).toBe(true);
    expect(store.get(pendingTerminalLaunchAtom)).toMatchObject({ purpose: "gatewaySetup" });

    unmount();
    expect(store.get(consoleRouteActiveAtom)).toBe(false);
  });
});
