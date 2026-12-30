// @vitest-environment jsdom
import fs from "node:fs";
import path from "node:path";
import { forwardRef, useEffect, useImperativeHandle } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createStore, Provider as JotaiProvider } from "jotai";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __resetUiStoreForTests, readUiValue } from "@/lib/ui-store";
import { GlobalNavigationShortcuts } from "@/components/app-shell/global-nav-shortcuts";
import type { TerminalSessionInfo } from "@/lib/terminal-bridge";
import {
  TERMINAL_FORCE_DARK_STORAGE_KEY,
  consoleRouteActiveAtom,
  pendingTerminalLaunchAtom,
  terminalDockModeAtom,
  terminalForceDarkInLightAtom,
  terminalTabsAtom,
} from "@/stores/terminal";
import type { EmbeddedTerminalHandle, EmbeddedTerminalProps } from "./embedded-terminal";
import GlobalTerminalPane from "./global-terminal-pane";

const closeSpy = vi.fn();
const listSpy = vi.fn<() => Promise<TerminalSessionInfo[]>>(async () => []);
let startSeq = 1;
let lastOnToggleDock: (() => void) | undefined;

vi.mock("@/hooks/use-profiles", () => ({
  useActiveProfileName: () => "default",
}));

vi.mock("@/lib/terminal-bridge", () => ({
  terminalBridge: {
    isSupported: () => true,
    list: () => listSpy(),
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
    function MockEmbeddedTerminal(
      { onSession, onStatusChange, existingTerminalId, onToggleDock },
      ref,
    ) {
      lastOnToggleDock = onToggleDock;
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

function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="loc">{loc.pathname}</div>;
}

beforeEach(() => {
  __resetUiStoreForTests();
  closeSpy.mockClear();
  listSpy.mockReset();
  listSpy.mockResolvedValue([]);
  startSeq = 1;
  lastOnToggleDock = undefined;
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

    act(() => {
      fireEvent.keyDown(window, { key: "`", code: "Backquote", ctrlKey: true });
    });
    expect(dock.getAttribute("data-mode")).toBe("drawer");

    await waitFor(() => {
      expect(store.get(terminalTabsAtom)).toHaveLength(1);
    });
    const firstTabId = store.get(terminalTabsAtom)[0]!.id;

    fireEvent.click(screen.getByTestId("terminal-maximize-btn"));
    expect(dock.getAttribute("data-mode")).toBe("maximized");
    fireEvent.click(screen.getByTestId("terminal-maximize-btn"));
    expect(dock.getAttribute("data-mode")).toBe("drawer");

    fireEvent.click(screen.getByTestId("terminal-more-menu-btn"));
    fireEvent.click(screen.getByTestId("terminal-force-dark-toggle"));
    expect(store.get(terminalForceDarkInLightAtom)).toBe(true);
    expect(readUiValue(TERMINAL_FORCE_DARK_STORAGE_KEY, false)).toBe(true);

    act(() => {
      fireEvent.keyDown(window, { key: "`", code: "Backquote", ctrlKey: true });
    });
    expect(dock.getAttribute("data-mode")).toBe("closed");
    expect(closeSpy).not.toHaveBeenCalled();
    expect(store.get(terminalTabsAtom)).toHaveLength(1);

    act(() => {
      fireEvent.keyDown(window, { key: "`", code: "Backquote", ctrlKey: true });
    });
    fireEvent.click(screen.getByTestId("terminal-new-tab-btn"));
    expect(store.get(terminalTabsAtom)).toHaveLength(2);

    fireEvent.click(screen.getByTestId(`terminal-tab-close-${firstTabId}`));
    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(store.get(terminalTabsAtom)).toHaveLength(1);
  });

  it("P1-2: spawns a fresh shell tab when reopened after closing the last tab and never resurrects exited sessions", async () => {
    const store = createStore();
    store.set(terminalDockModeAtom, "drawer");

    render(
      <JotaiProvider store={store}>
        <MemoryRouter initialEntries={["/common"]}>
          <GlobalNavigationShortcuts />
          <GlobalTerminalPane />
        </MemoryRouter>
      </JotaiProvider>,
    );

    await waitFor(() => {
      expect(store.get(terminalTabsAtom)).toHaveLength(1);
    });
    const firstTab = store.get(terminalTabsAtom)[0]!;
    expect(listSpy).toHaveBeenCalledTimes(1);

    // Close the ONLY tab -> dock closes, list() is NOT re-invoked to resurrect exited sessions.
    listSpy.mockResolvedValue([
      {
        terminalId: "term-exited-ghost",
        profile: "default",
        cwd: "/tmp",
        shell: "/bin/zsh",
        pid: 999,
        alive: false,
        exitCode: 0,
        createdAtMs: 1,
        lastSeq: 1,
      },
    ]);
    fireEvent.click(screen.getByTestId(`terminal-tab-close-${firstTab.id}`));
    expect(store.get(terminalDockModeAtom)).toBe("closed");
    expect(store.get(terminalTabsAtom)).toHaveLength(0);

    // Reopen drawer via Ctrl+` -> MUST automatically spawn a fresh shell tab (never stay blank or resurrect ghost).
    act(() => {
      fireEvent.keyDown(window, { key: "`", code: "Backquote", ctrlKey: true });
    });
    expect(store.get(terminalDockModeAtom)).toBe("drawer");

    await waitFor(() => {
      expect(store.get(terminalTabsAtom)).toHaveLength(1);
    });
    expect(store.get(terminalTabsAtom)[0]!.id).not.toBe(firstTab.id);
    expect(store.get(terminalTabsAtom)[0]!.terminalId).not.toBe("term-exited-ghost");
    expect(listSpy).toHaveBeenCalledTimes(1);
  });

  it("P1-2: slow list() resolution never overwrites a concurrent pendingLaunch tab", async () => {
    let resolveList!: (sessions: TerminalSessionInfo[]) => void;
    listSpy.mockImplementation(
      () =>
        new Promise<TerminalSessionInfo[]>((resolve) => {
          resolveList = resolve;
        }),
    );

    const store = createStore();
    store.set(terminalDockModeAtom, "drawer");

    render(
      <JotaiProvider store={store}>
        <MemoryRouter initialEntries={["/console?run=gateway-setup"]}>
          <GlobalTerminalPane />
        </MemoryRouter>
      </JotaiProvider>,
    );

    act(() => {
      store.set(pendingTerminalLaunchAtom, { purpose: "gatewaySetup", nonce: 1 });
    });
    await waitFor(() => {
      expect(store.get(terminalTabsAtom)).toHaveLength(1);
    });
    expect(store.get(terminalTabsAtom)[0]!.purpose).toBe("gatewaySetup");

    await act(async () => {
      resolveList([
        {
          terminalId: "term-old-1",
          profile: "default",
          cwd: "/tmp",
          shell: "/bin/zsh",
          pid: 100,
          alive: true,
          exitCode: null,
          createdAtMs: 1,
          lastSeq: 1,
        },
      ]);
      await Promise.resolve();
    });

    // Must preserve the pendingLaunch tab instead of overwriting with stale list() result.
    expect(store.get(terminalTabsAtom)).toHaveLength(1);
    expect(store.get(terminalTabsAtom)[0]!.purpose).toBe("gatewaySetup");
  });

  it("P1-4: Ctrl+` inside focused terminal on /console exits /console without polluting terminalDockModeAtom", async () => {
    const store = createStore();
    store.set(consoleRouteActiveAtom, true);
    store.set(terminalDockModeAtom, "closed");

    render(
      <JotaiProvider store={store}>
        <MemoryRouter initialEntries={["/common", "/console"]} initialIndex={1}>
          <LocationProbe />
          <GlobalTerminalPane />
          <Routes>
            <Route path="*" element={null} />
          </Routes>
        </MemoryRouter>
      </JotaiProvider>,
    );

    await waitFor(() => {
      expect(store.get(terminalTabsAtom)).toHaveLength(1);
    });
    expect(screen.getByTestId("loc").textContent).toBe("/console");
    expect(lastOnToggleDock).toBeTypeOf("function");

    act(() => {
      lastOnToggleDock?.();
    });

    expect(screen.getByTestId("loc").textContent).toBe("/common");
    expect(store.get(terminalDockModeAtom)).toBe("closed");
  });

  it("P2-3: tab rename input ignores Enter/Escape while IME composition is active", async () => {
    const store = createStore();
    store.set(terminalDockModeAtom, "drawer");

    render(
      <JotaiProvider store={store}>
        <MemoryRouter initialEntries={["/common"]}>
          <GlobalTerminalPane />
        </MemoryRouter>
      </JotaiProvider>,
    );

    await waitFor(() => {
      expect(store.get(terminalTabsAtom)).toHaveLength(1);
    });

    const tabId = store.get(terminalTabsAtom)[0]!.id;
    const tabBtn = screen.getByTestId(`terminal-tab-${tabId}`).querySelector("button")!;
    fireEvent.doubleClick(tabBtn);

    const renameInput = screen.getByLabelText("重命名终端标签") as HTMLInputElement;
    fireEvent.change(renameInput, { target: { value: "zhongwen" } });

    const imeEnter = new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true });
    act(() => {
      renameInput.dispatchEvent(imeEnter);
    });
    // Still renaming — IME Enter must NOT prematurely commit!
    expect(screen.getByLabelText("重命名终端标签")).toBeTruthy();

    fireEvent.keyDown(renameInput, { key: "Enter" });
    expect(screen.queryByLabelText("重命名终端标签")).toBeNull();
    expect(store.get(terminalTabsAtom)[0]!.customTitle).toBe("zhongwen");
  });

  it("P2-1: blocks Ctrl+` when a fullscreen artifact overlay or native open <dialog> is active", () => {
    const store = createStore();
    store.set(terminalDockModeAtom, "closed");

    render(
      <JotaiProvider store={store}>
        <MemoryRouter initialEntries={["/common"]}>
          <GlobalNavigationShortcuts />
        </MemoryRouter>
      </JotaiProvider>,
    );

    const slides = document.createElement("div");
    slides.setAttribute("data-testid", "artifact-slides-renderer");
    slides.setAttribute("data-fullscreen", "true");
    document.body.appendChild(slides);
    try {
      act(() => {
        fireEvent.keyDown(window, { key: "`", code: "Backquote", ctrlKey: true });
      });
      expect(store.get(terminalDockModeAtom)).toBe("closed");
    } finally {
      slides.remove();
    }

    const nativeDialog = document.createElement("dialog");
    nativeDialog.setAttribute("open", "");
    document.body.appendChild(nativeDialog);
    try {
      act(() => {
        fireEvent.keyDown(window, { key: "`", code: "Backquote", ctrlKey: true });
      });
      expect(store.get(terminalDockModeAtom)).toBe("closed");
    } finally {
      nativeDialog.remove();
    }

    // Once overlays close, Ctrl+` toggles normally.
    act(() => {
      fireEvent.keyDown(window, { key: "`", code: "Backquote", ctrlKey: true });
    });
    expect(store.get(terminalDockModeAtom)).toBe("drawer");
  });

  it("H281b: keeps terminal tab font-weight invariant on active toggle to prevent horizontal jitter", () => {
    const css = fs.readFileSync(
      path.resolve(process.cwd(), "src/components/console/global-terminal-dock.module.css"),
      "utf8",
    );
    const activeMatch = css.match(/\.tab\[data-active="true"\]\s*\{([^}]*)\}/);
    expect(activeMatch).not.toBeNull();
    expect(activeMatch![1]).not.toMatch(/font-weight\s*:/);
    expect(css).toMatch(/\.tab\s*\{[^}]*font-weight:\s*500;/s);
  });
});
