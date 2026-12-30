// @vitest-environment jsdom
import { forwardRef, useEffect, useImperativeHandle } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createStore, Provider as JotaiProvider } from "jotai";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __resetUiStoreForTests, readUiValue } from "@/lib/ui-store";
import { GlobalNavigationShortcuts } from "@/components/app-shell/global-nav-shortcuts";
import {
  TERMINAL_FORCE_DARK_STORAGE_KEY,
  terminalDockModeAtom,
  terminalForceDarkInLightAtom,
  terminalTabsAtom,
} from "@/stores/terminal";
import type { EmbeddedTerminalHandle, EmbeddedTerminalProps } from "./embedded-terminal";
import GlobalTerminalPane from "./global-terminal-pane";

const closeSpy = vi.fn();
let startSeq = 1;

vi.mock("@/hooks/use-profiles", () => ({
  useActiveProfileName: () => "default",
}));

vi.mock("@/lib/terminal-bridge", () => ({
  terminalBridge: {
    isSupported: () => true,
    list: vi.fn(async () => []),
    close: (...args: unknown[]) => {
      closeSpy(...args);
      return Promise.resolve(true);
    },
    openExternal: vi.fn(async () => ({
      ok: true,
      terminal: "Terminal",
      cwd: "/tmp/demo",
      command: "zsh",
    })),
  },
}));

vi.mock("./embedded-terminal", () => ({
  EmbeddedTerminal: forwardRef<EmbeddedTerminalHandle, EmbeddedTerminalProps>(
    function MockEmbeddedTerminal({ onSession, onStatusChange, existingTerminalId }, ref) {
      const assignedId = existingTerminalId ?? `term-mock-${startSeq++}`;
      useEffect(() => {
        onStatusChange?.("ready");
        if (!existingTerminalId) {
          onSession?.({
            terminalId: assignedId,
            cwd: "/Users/test/workspace",
            shell: "/bin/zsh",
            profile: "default",
            hermesHome: "/Users/test/.hermes",
          });
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, []);

      useImperativeHandle(ref, () => ({
        runCommand: vi.fn(),
        insertCommand: vi.fn(),
        clear: vi.fn(),
        focus: vi.fn(),
        fit: vi.fn(),
        openSearch: vi.fn(),
        close: () => closeSpy({ terminalId: assignedId }),
        hasTerminal: () => true,
        serialize: () => "",
      }));

      return <div data-testid={`mock-xterm-${assignedId}`} />;
    },
  ),
}));

beforeEach(() => {
  __resetUiStoreForTests();
  closeSpy.mockClear();
  startSeq = 1;
});

afterEach(() => {
  cleanup();
  __resetUiStoreForTests();
});

describe("GlobalTerminalPane & Ctrl+` persistence (H277b)", () => {
  it("toggles drawer with Ctrl+`, maximizes/restores, persists force-dark switch, and only closes PTY on tab close", async () => {
    const store = createStore();
    store.set(terminalDockModeAtom, "closed");

    render(
      <JotaiProvider store={store}>
        <MemoryRouter initialEntries={["/common"]}>
          <GlobalNavigationShortcuts />
          <GlobalTerminalPane />
        </MemoryRouter>
      </JotaiProvider>,
    );

    const dock = screen.getByTestId("global-terminal-dock");
    expect(dock.getAttribute("data-mode")).toBe("closed");

    // Ctrl+` opens bottom drawer and spawns tab 1
    act(() => {
      fireEvent.keyDown(window, { key: "`", code: "Backquote", ctrlKey: true });
    });
    expect(dock.getAttribute("data-mode")).toBe("drawer");

    await waitFor(() => {
      expect(store.get(terminalTabsAtom)).toHaveLength(1);
    });
    const firstTabId = store.get(terminalTabsAtom)[0]!.id;

    // Maximize and restore
    fireEvent.click(screen.getByTestId("terminal-maximize-btn"));
    expect(dock.getAttribute("data-mode")).toBe("maximized");
    fireEvent.click(screen.getByTestId("terminal-maximize-btn"));
    expect(dock.getAttribute("data-mode")).toBe("drawer");

    // Toggle persisted "浅色模式下终端保持深色" option
    fireEvent.click(screen.getByTestId("terminal-more-menu-btn"));
    fireEvent.click(screen.getByTestId("terminal-force-dark-toggle"));
    expect(store.get(terminalForceDarkInLightAtom)).toBe(true);
    expect(readUiValue(TERMINAL_FORCE_DARK_STORAGE_KEY, false)).toBe(true);

    // Collapsing drawer via Ctrl+` MUST NOT kill the PTY process
    act(() => {
      fireEvent.keyDown(window, { key: "`", code: "Backquote", ctrlKey: true });
    });
    expect(dock.getAttribute("data-mode")).toBe("closed");
    expect(closeSpy).not.toHaveBeenCalled();
    expect(store.get(terminalTabsAtom)).toHaveLength(1);

    // Reopen drawer, add a second tab, and explicitly close tab 1 -> calls terminal_close once
    act(() => {
      fireEvent.keyDown(window, { key: "`", code: "Backquote", ctrlKey: true });
    });
    fireEvent.click(screen.getByTestId("terminal-new-tab-btn"));
    expect(store.get(terminalTabsAtom)).toHaveLength(2);

    fireEvent.click(screen.getByTestId(`terminal-tab-close-${firstTabId}`));
    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(store.get(terminalTabsAtom)).toHaveLength(1);
  });
});
