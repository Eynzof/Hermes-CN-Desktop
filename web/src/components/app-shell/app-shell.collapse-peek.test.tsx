// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createStore, Provider as JotaiProvider } from "jotai";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setExperimentalFeatureOverride } from "@/lib/features";
import { __resetUiStoreForTests } from "@/lib/ui-store";
import { sidebarCollapsedAtom } from "@/stores/sidebar-collapse";
import { AppShell, SIDEBAR_PEEK_LEAVE_DEBOUNCE_MS } from "./app-shell";
import { DEFAULT_WORKBENCH_PANE_WIDTH, WORKBENCH_SIDEBAR_PANE_WIDTH_KEY } from "./use-sidebar-width";

vi.mock("@/hooks/use-profiles", () => ({
  useActiveProfileName: () => "default",
}));

vi.mock("@/components/session-actions/archive-undo-toast", () => ({
  ArchiveUndoToast: () => null,
}));

vi.mock("./app-sidebar", () => ({
  AppSidebar: () => <div data-testid="mock-app-sidebar">SIDEBAR</div>,
}));

vi.mock("./connection-target-notice", () => ({
  ConnectionTargetNotice: () => null,
}));

vi.mock("./workbench-extension-slots", () => ({
  WorkbenchBannerSlots: () => null,
}));

vi.mock("./shell-floating-toolbar", () => ({
  ShellFloatingToolbar: () => <div data-testid="mock-floating-toolbar" />,
}));

vi.mock("./use-active-top-tab", () => ({
  useRememberTopTabPath: () => {},
}));

beforeEach(() => {
  __resetUiStoreForTests();
  window.localStorage.removeItem(WORKBENCH_SIDEBAR_PANE_WIDTH_KEY);
  Object.defineProperty(window.navigator, "platform", {
    configurable: true,
    value: "MacIntel",
  });
  Object.defineProperty(window.navigator, "userAgent", {
    configurable: true,
    value: "Macintosh; Intel Mac OS X",
  });
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  __resetUiStoreForTests();
});

describe("AppShell Arc-style collapse & edge peek (1.14)", () => {
  it("toggles collapse via ⌘\\, floats sidebar on left-edge hover with 200ms leave debounce, and respects sidebarEdgePeek flag", () => {
    vi.useFakeTimers();
    const store = createStore();
    render(
      <JotaiProvider store={store}>
        <MemoryRouter initialEntries={["/"]}>
          <AppShell>
            <div data-testid="main-content">MAIN</div>
          </AppShell>
        </MemoryRouter>
      </JotaiProvider>,
    );

    const shell = screen.getByTestId("app-shell");
    expect(shell.getAttribute("data-sidebar-visible")).toBe("true");
    expect(shell.getAttribute("data-sidebar-collapsed")).toBeNull();
    expect(screen.getByTestId("sidebar-resize-handle")).toBeTruthy();
    expect(screen.queryByTestId("sidebar-edge-peek-zone")).toBeNull();

    // Double-click resize reset stays intact while expanded
    window.localStorage.setItem(WORKBENCH_SIDEBAR_PANE_WIDTH_KEY, "400");
    fireEvent.doubleClick(screen.getByTestId("sidebar-resize-handle"));
    expect(shell.style.getPropertyValue("--h-workbench-pane-w")).toBe(
      `${DEFAULT_WORKBENCH_PANE_WIDTH}px`,
    );

    // ⌘\ collapses sidebar & shows left-edge peek hotzone
    act(() => {
      fireEvent.keyDown(window, { key: "\\", code: "Backslash", metaKey: true });
    });
    expect(store.get(sidebarCollapsedAtom)).toBe(true);
    expect(shell.getAttribute("data-sidebar-visible")).toBe("false");
    expect(shell.getAttribute("data-sidebar-collapsed")).toBe("true");
    expect(screen.queryByTestId("sidebar-resize-handle")).toBeNull();
    const peekZone = screen.getByTestId("sidebar-edge-peek-zone");

    // Hovering left edge floats sidebar out as peeking overlay
    fireEvent.pointerEnter(peekZone, { pointerType: "mouse" });
    expect(shell.getAttribute("data-sidebar-peeking")).toBe("true");

    // Leaving sidebar waits 200ms debounce; re-entering before 200ms prevents flicker
    const sidebarSlot = document.getElementById("app-sidebar")!;
    fireEvent.pointerLeave(sidebarSlot, { pointerType: "mouse" });
    act(() => {
      vi.advanceTimersByTime(SIDEBAR_PEEK_LEAVE_DEBOUNCE_MS - 40);
    });
    expect(shell.getAttribute("data-sidebar-peeking")).toBe("true");

    fireEvent.pointerEnter(sidebarSlot, { pointerType: "mouse" });
    act(() => {
      vi.advanceTimersByTime(SIDEBAR_PEEK_LEAVE_DEBOUNCE_MS);
    });
    expect(shell.getAttribute("data-sidebar-peeking")).toBe("true");

    // Leaving and waiting full 200ms closes peek
    fireEvent.pointerLeave(sidebarSlot, { pointerType: "mouse" });
    act(() => {
      vi.advanceTimersByTime(SIDEBAR_PEEK_LEAVE_DEBOUNCE_MS);
    });
    expect(shell.getAttribute("data-sidebar-peeking")).toBeNull();

    // Re-open peek, then disable sidebarEdgePeek flag -> hotzone & peek vanish immediately
    fireEvent.pointerEnter(peekZone, { pointerType: "mouse" });
    expect(shell.getAttribute("data-sidebar-peeking")).toBe("true");
    act(() => {
      setExperimentalFeatureOverride("sidebarEdgePeek", false);
    });
    expect(screen.queryByTestId("sidebar-edge-peek-zone")).toBeNull();
    expect(shell.getAttribute("data-sidebar-peeking")).toBeNull();
  });
});
