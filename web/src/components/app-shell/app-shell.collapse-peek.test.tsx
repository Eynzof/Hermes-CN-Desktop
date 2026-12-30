// @vitest-environment jsdom
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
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

vi.mock("@/components/notifications/notification-inbox-host", () => ({
  NotificationInboxHost: () => null,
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

  it("P0-1 & P2-3: dismisses peek on quick hotzone leave, window blur, document leave, and outside clicks while deferring during open portal menus and keeping inert/aria-hidden on collapsed sidebar", () => {
    vi.useFakeTimers();
    const store = createStore();
    store.set(sidebarCollapsedAtom, true);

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
    const sidebarSlot = document.getElementById("app-sidebar")!;
    const peekZone = screen.getByTestId("sidebar-edge-peek-zone");

    // Collapsed & not peeking -> aria-hidden + inert set on #app-sidebar
    expect(sidebarSlot.getAttribute("aria-hidden")).toBe("true");
    expect(sidebarSlot.hasAttribute("inert")).toBe(true);

    // 1. Quick enter then leave on edgePeekZone without ever entering #app-sidebar -> collapses after 200ms
    fireEvent.pointerEnter(peekZone, { pointerType: "mouse" });
    expect(shell.getAttribute("data-sidebar-peeking")).toBe("true");
    expect(sidebarSlot.getAttribute("aria-hidden")).toBeNull();
    expect(sidebarSlot.hasAttribute("inert")).toBe(false);

    fireEvent.pointerLeave(peekZone, { pointerType: "mouse" });
    act(() => {
      vi.advanceTimersByTime(SIDEBAR_PEEK_LEAVE_DEBOUNCE_MS);
    });
    expect(shell.getAttribute("data-sidebar-peeking")).toBeNull();
    expect(sidebarSlot.getAttribute("aria-hidden")).toBe("true");

    // 2. Window blur immediately dismisses peek
    fireEvent.pointerEnter(peekZone, { pointerType: "mouse" });
    expect(shell.getAttribute("data-sidebar-peeking")).toBe("true");
    act(() => {
      window.dispatchEvent(new Event("blur"));
    });
    expect(shell.getAttribute("data-sidebar-peeking")).toBeNull();

    // 3. Pointer leaving document viewport immediately dismisses peek
    fireEvent.pointerEnter(peekZone, { pointerType: "mouse" });
    expect(shell.getAttribute("data-sidebar-peeking")).toBe("true");
    act(() => {
      document.documentElement.dispatchEvent(new MouseEvent("mouseleave"));
    });
    expect(shell.getAttribute("data-sidebar-peeking")).toBeNull();

    // 4. Clicking main canvas outside #app-sidebar dismisses peek, while clicking inside portal [role="menu"] keeps peek open
    fireEvent.pointerEnter(peekZone, { pointerType: "mouse" });
    const menu = document.createElement("div");
    menu.setAttribute("role", "menu");
    const menuItem = document.createElement("button");
    menu.appendChild(menuItem);
    document.body.appendChild(menu);

    try {
      // Leaving sidebar while portal menu is open defers dismissal
      fireEvent.pointerLeave(sidebarSlot, { pointerType: "mouse" });
      act(() => {
        vi.advanceTimersByTime(SIDEBAR_PEEK_LEAVE_DEBOUNCE_MS + 50);
      });
      expect(shell.getAttribute("data-sidebar-peeking")).toBe("true");

      // Pointerdown inside portal menu does not dismiss peek
      act(() => {
        fireEvent.pointerDown(menuItem);
      });
      expect(shell.getAttribute("data-sidebar-peeking")).toBe("true");
    } finally {
      menu.remove();
    }

    // Once menu closes and user clicks outside in main content, peek closes immediately
    act(() => {
      fireEvent.pointerDown(screen.getByTestId("main-content"));
    });
    expect(shell.getAttribute("data-sidebar-peeking")).toBeNull();
  });

  it("P1-5: reserves macOS Tauri traffic-light clearance for edgePeekZone and collapsed mainSlot drag headers", () => {
    const cssPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "app-shell.module.css");
    const css = fs.readFileSync(cssPath, "utf8");
    expect(css).toContain('body[data-hermes-host-os="macos"][data-hermes-window-type="tauri"]');
    expect(css).toContain("top: var(--h-shell-top-strip-h);");
    expect(css).toContain("--h-window-control-safe-left: 80px;");
    expect(css).toContain("padding-left: var(--h-window-control-safe-left);");
  });

  it("H282b: enforces strict global z-index layering ladder (26 < 27 < 28 < 30 < 40 < 44 < 45 < 50)", () => {
    const webDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
    const zTokens = fs.readFileSync(
      path.resolve(webDir, "../packages/shared-ui/src/tokens/z-index.css"),
      "utf8",
    );
    const readToken = (name: string): number => {
      const m = zTokens.match(new RegExp(`${name}:\\s*(\\d+)`));
      expect(m, `Missing z-index token ${name}`).not.toBeNull();
      return Number(m![1]);
    };

    const zRightOverlay = readToken("--h-z-right-overlay");
    const zDrilldown = readToken("--h-z-subagent-drilldown");
    const zTerminalMax = readToken("--h-z-terminal-max");
    const zToolbar = readToken("--h-z-floating-toolbar");
    const zSidebarPeek = readToken("--h-z-sidebar-peek");
    const zPopover = readToken("--h-z-popover");

    expect(zRightOverlay).toBe(26);
    expect(zDrilldown).toBe(27);
    expect(zTerminalMax).toBe(28);
    expect(zToolbar).toBe(30);
    expect(zSidebarPeek).toBe(45);
    expect(zPopover).toBe(50);
    expect(zRightOverlay).toBeLessThan(zDrilldown);
    expect(zDrilldown).toBeLessThan(zTerminalMax);
    expect(zTerminalMax).toBeLessThan(zToolbar);
    expect(zToolbar).toBeLessThan(40);
    expect(40).toBeLessThan(44);
    expect(44).toBeLessThan(zSidebarPeek);
    expect(zSidebarPeek).toBeLessThan(zPopover);

    const appShellCss = fs.readFileSync(
      path.resolve(webDir, "src/components/app-shell/app-shell.module.css"),
      "utf8",
    );
    expect(appShellCss).toMatch(/\.edgePeekZone\s*\{[^}]*z-index:\s*var\(--h-z-sidebar-peek/s);
    expect(appShellCss).toMatch(
      /\.sidebarSlot\[data-collapsed="true"\]\s*\{[^}]*z-index:\s*var\(--h-z-sidebar-peek/s,
    );
    expect(appShellCss).toMatch(/\.sidebarResizeHandle\s*\{[^}]*z-index:\s*44;/s);

    const toolbarCss = fs.readFileSync(
      path.resolve(webDir, "src/components/app-shell/shell-floating-toolbar.module.css"),
      "utf8",
    );
    expect(toolbarCss).toMatch(/\.toolbarCluster\s*\{[^}]*z-index:\s*var\(--h-z-floating-toolbar/s);

    const railShellCss = fs.readFileSync(
      path.resolve(webDir, "src/components/chat/preview-rail/preview-rail-shell.module.css"),
      "utf8",
    );
    expect(railShellCss).toMatch(
      /\.shell\[data-overlay="true"\]\s*\{[^}]*z-index:\s*var\(--h-z-right-overlay/s,
    );

    const drilldownCss = fs.readFileSync(
      path.resolve(webDir, "src/components/chat/subagent-drilldown.module.css"),
      "utf8",
    );
    expect(drilldownCss).toMatch(/\.overlay\s*\{[^}]*z-index:\s*var\(--h-z-subagent-drilldown/s);

    const terminalCss = fs.readFileSync(
      path.resolve(webDir, "src/components/console/global-terminal-dock.module.css"),
      "utf8",
    );
    expect(terminalCss).toMatch(
      /\.dock\[data-mode="maximized"\]\s*\{[^}]*z-index:\s*var\(--h-z-terminal-max/s,
    );
  });
});
