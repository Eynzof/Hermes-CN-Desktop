// @vitest-environment jsdom
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createStore, Provider as JotaiProvider } from "jotai";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setExperimentalFeatureOverride } from "@/lib/features";
import { registerGlobalShortcut } from "@/lib/shortcut-registry";
import { __resetUiStoreForTests } from "@/lib/ui-store";
import {
  __resetWorkbenchExtensionsForTests,
  registerWorkbenchExtension,
} from "@/lib/workbench-extensions";
import { sidebarCollapsedAtom, sidebarPeekingAtom } from "@/stores/sidebar-collapse";
import { AppShell, SIDEBAR_PEEK_LEAVE_DEBOUNCE_MS } from "./app-shell";
import {
  DEFAULT_WORKBENCH_PANE_WIDTH,
  WORKBENCH_RAIL_WIDTH,
  WORKBENCH_SIDEBAR_PANE_WIDTH_KEY,
} from "./use-sidebar-width";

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

const bannerMock = vi.hoisted(() => ({
  showBanner: false,
}));

vi.mock("./connection-target-notice", () => ({
  ConnectionTargetNotice: () =>
    bannerMock.showBanner ? <div data-testid="mock-top-banner">BANNER</div> : null,
}));

vi.mock("./workbench-extension-slots", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./workbench-extension-slots")>();
  return {
    ...actual,
    WorkbenchBannerSlots: () => null,
  };
});

vi.mock("./shell-floating-toolbar", () => ({
  ShellFloatingToolbar: () => <div data-testid="mock-floating-toolbar" />,
}));

vi.mock("./use-active-top-tab", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./use-active-top-tab")>();
  return {
    ...actual,
    useRememberTopTabPath: () => {},
  };
});

beforeEach(() => {
  bannerMock.showBanner = false;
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
  __resetWorkbenchExtensionsForTests();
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

  it("collapses sidebar to rail-only width on /knowledge without enterprise sidebarPanes and restores full width when an extension registers a pane", () => {
    const store = createStore();
    render(
      <JotaiProvider store={store}>
        <MemoryRouter initialEntries={["/knowledge"]}>
          <AppShell>
            <div data-testid="main-content">KB</div>
          </AppShell>
        </MemoryRouter>
      </JotaiProvider>,
    );

    const shell = screen.getByTestId("app-shell");
    expect(shell.getAttribute("data-sidebar-rail-only")).toBe("true");
    expect(shell.style.getPropertyValue("--h-workbench-sidebar-w")).toBe(
      `${WORKBENCH_RAIL_WIDTH}px`,
    );
    expect(shell.style.getPropertyValue("--h-workbench-pane-w")).toBe("0px");
    expect(document.getElementById("app-sidebar")?.getAttribute("data-sidebar-mode")).toBe(
      "rail-only",
    );
    expect(screen.queryByTestId("sidebar-resize-handle")).toBeNull();

    cleanup();
    registerWorkbenchExtension({
      id: "enterprise-kb-shell",
      sidebarPanes: [
        {
          id: "kb-pane",
          matchPath: (p) => p === "/knowledge" || p.startsWith("/knowledge/"),
          render: () => <div>enterprise pane</div>,
        },
      ],
    });
    render(
      <JotaiProvider store={store}>
        <MemoryRouter initialEntries={["/knowledge"]}>
          <AppShell>
            <div data-testid="main-content">KB</div>
          </AppShell>
        </MemoryRouter>
      </JotaiProvider>,
    );

    const extShell = screen.getByTestId("app-shell");
    expect(extShell.getAttribute("data-sidebar-rail-only")).toBeNull();
    expect(extShell.style.getPropertyValue("--h-workbench-pane-w")).toBe(
      `${DEFAULT_WORKBENCH_PANE_WIDTH}px`,
    );
    expect(extShell.style.getPropertyValue("--h-workbench-sidebar-w")).toBe(
      `${WORKBENCH_RAIL_WIDTH + DEFAULT_WORKBENCH_PANE_WIDTH}px`,
    );
    expect(screen.getByTestId("sidebar-resize-handle")).toBeTruthy();

    // Extension overriding /knowledge route WITHOUT sidebarPanes must also stay full-width
    cleanup();
    __resetWorkbenchExtensionsForTests();
    registerWorkbenchExtension({
      id: "enterprise-kb-route-only",
      routes: [{ path: "/knowledge/*", element: <div>ext route</div> }],
    });
    render(
      <JotaiProvider store={store}>
        <MemoryRouter initialEntries={["/knowledge"]}>
          <AppShell>
            <div data-testid="main-content">KB</div>
          </AppShell>
        </MemoryRouter>
      </JotaiProvider>,
    );
    const routeExtShell = screen.getByTestId("app-shell");
    expect(routeExtShell.getAttribute("data-sidebar-rail-only")).toBeNull();
    expect(routeExtShell.style.getPropertyValue("--h-workbench-pane-w")).toBe(
      `${DEFAULT_WORKBENCH_PANE_WIDTH}px`,
    );
    expect(screen.getByTestId("sidebar-resize-handle")).toBeTruthy();
  });

  it("uses full-width rail-only layout on /kanban and /kanban/* while keeping regular dual-rail routes unchanged", () => {
    const store = createStore();
    for (const route of ["/kanban", "/kanban/board-1"]) {
      cleanup();
      render(
        <JotaiProvider store={store}>
          <MemoryRouter initialEntries={[route]}>
            <AppShell>
              <div data-testid="main-content">KANBAN</div>
            </AppShell>
          </MemoryRouter>
        </JotaiProvider>,
      );

      const shell = screen.getByTestId("app-shell");
      expect(shell.getAttribute("data-sidebar-rail-only")).toBe("true");
      expect(shell.style.getPropertyValue("--h-workbench-sidebar-w")).toBe(
        `${WORKBENCH_RAIL_WIDTH}px`,
      );
      expect(shell.style.getPropertyValue("--h-workbench-pane-w")).toBe("0px");
      expect(document.getElementById("app-sidebar")?.getAttribute("data-sidebar-mode")).toBe(
        "rail-only",
      );
      expect(screen.queryByTestId("sidebar-resize-handle")).toBeNull();
    }

    // Reserved /kanban path cannot be hijacked by extension sidebarPanes, so it stays rail-only
    cleanup();
    registerWorkbenchExtension({
      id: "ext-kanban-pane-attempt",
      sidebarPanes: [
        {
          id: "kanban-pane",
          matchPath: (p) => p === "/kanban" || p.startsWith("/kanban/"),
          render: () => <div>ext kanban pane</div>,
        },
      ],
    });
    render(
      <JotaiProvider store={store}>
        <MemoryRouter initialEntries={["/kanban"]}>
          <AppShell>
            <div data-testid="main-content">KANBAN</div>
          </AppShell>
        </MemoryRouter>
      </JotaiProvider>,
    );
    expect(screen.getByTestId("app-shell").getAttribute("data-sidebar-rail-only")).toBe("true");
    expect(screen.queryByTestId("sidebar-resize-handle")).toBeNull();
    __resetWorkbenchExtensionsForTests();

    // Non-kanban-segment paths and regular dual-rail routes remain dual-rail
    for (const route of ["/", "/artifacts", "/capabilities", "/agents", "/groups", "/kanban-other"]) {
      cleanup();
      render(
        <JotaiProvider store={store}>
          <MemoryRouter initialEntries={[route]}>
            <AppShell>
              <div data-testid="main-content">PAGE</div>
            </AppShell>
          </MemoryRouter>
        </JotaiProvider>,
      );
      const shell = screen.getByTestId("app-shell");
      expect(shell.getAttribute("data-sidebar-rail-only")).toBeNull();
      expect(shell.style.getPropertyValue("--h-workbench-pane-w")).toBe(
        `${DEFAULT_WORKBENCH_PANE_WIDTH}px`,
      );
      expect(shell.style.getPropertyValue("--h-workbench-sidebar-w")).toBe(
        `${WORKBENCH_RAIL_WIDTH + DEFAULT_WORKBENCH_PANE_WIDTH}px`,
      );
      expect(screen.getByTestId("sidebar-resize-handle")).toBeTruthy();
    }
  });

  it("H341: renders floating top-left expand button when collapsed desktop is not peeking, hides it while peeking, and clicking restores sidebar", () => {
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

    // Expanded desktop does not render floating expand wrap
    expect(screen.queryByTestId("desktop-sidebar-expand-wrap")).toBeNull();
    expect(screen.queryByTestId("mobile-drawer-trigger-wrap")).toBeNull();

    // Collapse via ⌘\ -> renders top-left floating expand wrap
    act(() => {
      fireEvent.keyDown(window, { key: "\\", code: "Backslash", metaKey: true });
    });
    const expandWrap = screen.getByTestId("desktop-sidebar-expand-wrap");
    expect(expandWrap.hasAttribute("data-no-drag")).toBe(true);
    const expandBtn = expandWrap.querySelector('[aria-label="展开侧边栏"]') as HTMLButtonElement | null;
    expect(expandBtn).toBeTruthy();
    expect(screen.queryByTestId("mobile-drawer-trigger-wrap")).toBeNull();

    // While peeking, floating expand wrap unmounts to avoid ghosting under the peeking sidebar
    act(() => {
      store.set(sidebarPeekingAtom, true);
    });
    expect(screen.queryByTestId("desktop-sidebar-expand-wrap")).toBeNull();

    // Dismissing peek restores floating expand wrap
    act(() => {
      store.set(sidebarPeekingAtom, false);
    });
    const restoredBtn = screen
      .getByTestId("desktop-sidebar-expand-wrap")
      .querySelector('[aria-label="展开侧边栏"]') as HTMLButtonElement;
    expect(restoredBtn).toBeTruthy();

    // Clicking expands the sidebar and unmounts the floating wrap
    fireEvent.click(restoredBtn);
    expect(store.get(sidebarCollapsedAtom)).toBe(false);
    expect(screen.getByTestId("app-shell").getAttribute("data-sidebar-visible")).toBe("true");
    expect(screen.queryByTestId("desktop-sidebar-expand-wrap")).toBeNull();
  });

  it("P1-5: reserves macOS Tauri (120px) and non-macOS (52px/56px) left clearance for collapsed floating expand button and keeps rail-only /knowledge locked at 72px with no left seam", () => {
    const cssPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "app-shell.module.css");
    const css = fs.readFileSync(cssPath, "utf8");
    expect(css).toContain('body[data-hermes-host-os="macos"][data-hermes-window-type="tauri"]');
    expect(css).toContain("top: var(--h-shell-top-strip-h);");
    expect(css).toContain("--h-window-control-safe-left: 120px;");
    expect(css).toContain("padding-left: var(--h-window-control-safe-left);");
    expect(css).toMatch(
      /\.desktopSidebarExpandTrigger\s*\{[^}]*top:\s*8px;[^}]*left:\s*12px;[^}]*z-index:\s*var\(--h-z-floating-toolbar/s,
    );
    expect(css).toMatch(
      /body\[data-hermes-host-os="macos"\]\[data-hermes-window-type="tauri"\][^}]*\.desktopSidebarExpandTrigger\s*\{\s*left:\s*80px;\s*\}/s,
    );
    expect(css).toMatch(
      /\.shell\[data-sidebar-visible="false"\]:not\(\[data-mobile-viewport="true"\]\)\s+\.topBannerStack:empty\s+\+\s+\.mainRoutePane\s+\[data-window-drag\]\s*\{[^}]*padding-left:\s*52px;/s,
    );
    expect(css).toMatch(
      /\.shell\[data-sidebar-visible="false"\]:not\(\[data-mobile-viewport="true"\]\)\s+\.topBannerStack\s*>\s*\*,[\s\S]*critical-announcement-banner[\s\S]*?\{\s*padding-left:\s*56px;/,
    );
    expect(css).toMatch(
      /body\[data-hermes-host-os="macos"\]\[data-hermes-window-type="tauri"\]\s*\)\s+\.shell\[data-sidebar-visible="false"\]\s+\.topBannerStack:empty\s+\+\s+\.mainRoutePane\s+\[data-window-drag\]\s*\{[^}]*padding-left:\s*var\(--h-window-control-safe-left\);/s,
    );
    expect(css).toMatch(
      /body\[data-hermes-host-os="macos"\]\[data-hermes-window-type="tauri"\]\s*\)\s+\.shell\[data-sidebar-visible="false"\]\s+\.topBannerStack\s*>\s*\*,[\s\S]*critical-announcement-banner[\s\S]*?\{\s*padding-left:\s*var\(--h-window-control-safe-left\);/,
    );
    expect(css).not.toMatch(/\.shell\[data-sidebar-visible="false"\][^\n]*\s+\.mainSlot\s+\[data-window-drag\]/);
    expect(css).toMatch(
      /\.shell\[data-sidebar-rail-only="true"\]\s+\.mainSlot\s*\{\s*border-left:\s*none;\s*\}/s,
    );
    expect(css).not.toContain("grid-template-columns: 80px");
    expect(css).not.toContain(".mainSlot::before");
    expect(css).not.toMatch(/\[data-sidebar-rail-only="true"\][^}]*justify-content:\s*center/s);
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

    const zDrilldown = readToken("--h-z-subagent-drilldown");
    const zTerminalMax = readToken("--h-z-terminal-max");
    const zToolbar = readToken("--h-z-floating-toolbar");
    const zRightOverlay = readToken("--h-z-right-overlay");
    const zSidebarPeek = readToken("--h-z-sidebar-peek");
    const zPopover = readToken("--h-z-popover");

    expect(zDrilldown).toBe(27);
    expect(zTerminalMax).toBe(28);
    expect(zToolbar).toBe(30);
    expect(zRightOverlay).toBe(32);
    expect(zSidebarPeek).toBe(45);
    expect(zPopover).toBe(50);
    expect(zDrilldown).toBeLessThan(zTerminalMax);
    expect(zTerminalMax).toBeLessThan(zToolbar);
    expect(zToolbar).toBeLessThan(zRightOverlay);
    expect(zRightOverlay).toBeLessThan(40);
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
      /\.shell\[data-overlay="true"\]\s*\{[^}]*z-index:\s*var\(--h-z-right-overlay,\s*32\)/s,
    );
    expect(railShellCss).toMatch(
      /\.shell\[data-overlay="true"\]\s*>\s*\.inner\s*\{[^}]*padding-top:\s*0;/s,
    );

    const previewRailCss = fs.readFileSync(
      path.resolve(webDir, "src/components/chat/preview-rail/preview-rail.module.css"),
      "utf8",
    );
    expect(previewRailCss).toMatch(/\.panel\[data-overlay="true"\]\s*\{[^}]*padding-top:\s*0;/s);

    const groupCollabCss = fs.readFileSync(
      path.resolve(webDir, "src/components/group-chat/group-collab-rail/group-collab-rail.module.css"),
      "utf8",
    );
    expect(groupCollabCss).toMatch(/\.panel\[data-overlay="true"\]\s*\{[^}]*padding-top:\s*0;/s);

    const checkpointCss = fs.readFileSync(
      path.resolve(webDir, "src/components/chat/checkpoint-drawer.module.css"),
      "utf8",
    );
    expect(checkpointCss).toMatch(
      /\.drawer\[data-overlay="true"\]\s*\{[^}]*z-index:\s*var\(--h-z-right-overlay,\s*32\)[^}]*padding-top:\s*0;/s,
    );

    const artifactsDrawerCss = fs.readFileSync(
      path.resolve(webDir, "src/components/artifacts/artifacts-drawer-shell.module.css"),
      "utf8",
    );
    expect(artifactsDrawerCss).toMatch(
      /\.shell\[data-overlay="true"\]\s*\{[^}]*z-index:\s*var\(--h-z-right-overlay,\s*32\)/s,
    );

    const drilldownCss = fs.readFileSync(
      path.resolve(webDir, "src/components/chat/subagent-drilldown.module.css"),
      "utf8",
    );
    expect(drilldownCss).toMatch(/\.overlay\s*\{[^}]*z-index:\s*var\(--h-z-subagent-drilldown/s);
  });

  it("H282b: clears 48px right-rail top inset when a top banner pushes mainRoutePane below floating toolbar (keeps 48px without banner)", () => {
    const webDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
    const appShellCss = fs.readFileSync(
      path.resolve(webDir, "src/components/app-shell/app-shell.module.css"),
      "utf8",
    );
    const detailCss = fs.readFileSync(path.resolve(webDir, "src/routes/detail.module.css"), "utf8");
    const groupRoomCss = fs.readFileSync(
      path.resolve(webDir, "src/routes/group-room.module.css"),
      "utf8",
    );

    expect(appShellCss).toMatch(/\.mainRoutePane\s*\{[^}]*--h-shell-route-top-inset:\s*48px;/s);
    expect(appShellCss).toMatch(
      /\.topBannerStack:not\(:empty\)\s*\+\s*\.mainRoutePane\s*\{[^}]*--h-shell-route-top-inset:\s*0px;/s,
    );
    expect(detailCss).toContain("--h-preview-rail-top-inset: var(--h-shell-route-top-inset, 48px);");
    expect(groupRoomCss).toContain("--h-preview-rail-top-inset: var(--h-shell-route-top-inset, 48px);");

    // Normal mode: banner stack renders empty (:empty matches -> keeps 48px inset)
    const store = createStore();
    const { unmount } = render(
      <JotaiProvider store={store}>
        <MemoryRouter initialEntries={["/"]}>
          <AppShell>
            <div>MAIN</div>
          </AppShell>
        </MemoryRouter>
      </JotaiProvider>,
    );
    const emptyStack = screen.getByTestId("shell-top-banner-stack");
    expect(emptyStack.childElementCount).toBe(0);
    unmount();

    // Banner active mode: banner stack is non-empty (:not(:empty) matches -> clears inset to 0px)
    bannerMock.showBanner = true;
    render(
      <JotaiProvider store={store}>
        <MemoryRouter initialEntries={["/"]}>
          <AppShell>
            <div>MAIN</div>
          </AppShell>
        </MemoryRouter>
      </JotaiProvider>,
    );
    const filledStack = screen.getByTestId("shell-top-banner-stack");
    expect(filledStack.childElementCount).toBe(1);
    expect(screen.getByTestId("mock-top-banner")).toBeTruthy();
  });

  it("P2-1: Esc dismisses top-layer sidebar peek (z=45, priority 30) BEFORE right-panel overlay (z=32, priority 28)", () => {
    const store = createStore();
    store.set(sidebarCollapsedAtom, true);
    store.set(sidebarPeekingAtom, true);

    render(
      <JotaiProvider store={store}>
        <MemoryRouter initialEntries={["/"]}>
          <AppShell>
            <div>MAIN</div>
          </AppShell>
        </MemoryRouter>
      </JotaiProvider>,
    );

    const onRightOverlayClose = vi.fn();
    const unregister = registerGlobalShortcut({
      id: "test.right-overlay.escape",
      priority: 28,
      allowInEditable: false,
      handler: (event) => {
        if (event.key !== "Escape" || event.defaultPrevented) return;
        event.preventDefault();
        onRightOverlayClose();
        return true;
      },
    });

    try {
      // First Escape dismisses sidebar peek (z=45) without closing underlying right overlay (z=26)
      act(() => {
        fireEvent.keyDown(window, { key: "Escape" });
      });
      expect(store.get(sidebarPeekingAtom)).toBe(false);
      expect(onRightOverlayClose).not.toHaveBeenCalled();

      // Second Escape closes right overlay
      act(() => {
        fireEvent.keyDown(window, { key: "Escape" });
      });
      expect(onRightOverlayClose).toHaveBeenCalledTimes(1);
    } finally {
      unregister();
    }
  });
});
