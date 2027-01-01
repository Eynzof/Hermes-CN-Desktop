// @vitest-environment jsdom
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createStore, Provider as JotaiProvider } from "jotai";
import { MemoryRouter, useNavigate } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __resetUiStoreForTests, readUiValue } from "@/lib/ui-store";
import {
  MOBILE_VIEWPORT_BREAKPOINT_PX,
  MOBILE_VIEWPORT_MEDIA_QUERY,
  SIDEBAR_COLLAPSED_UI_KEY,
  isMobileViewportAtom,
  mobileDrawerOpenAtom,
  readIsMobileViewport,
  sidebarCollapsedAtom,
  toggleSidebarCollapsedAtom,
} from "@/stores/sidebar-collapse";
import { AppShell } from "./app-shell";
import { ShellFloatingToolbar } from "./shell-floating-toolbar";
import { ShellToolbarSlotProvider } from "./shell-toolbar-slot-context";
import { SidebarToggle } from "./sidebar-toggle";

vi.mock("@/hooks/use-profiles", () => ({
  useActiveProfileName: () => "default",
}));

vi.mock("@/components/session-actions/archive-undo-toast", () => ({
  ArchiveUndoToast: () => null,
}));

vi.mock("@/components/notifications/notification-inbox-host", () => ({
  NotificationInboxHost: () => null,
}));

vi.mock("./connection-target-notice", () => ({
  ConnectionTargetNotice: () => null,
}));

vi.mock("./workbench-extension-slots", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./workbench-extension-slots")>();
  return {
    ...actual,
    WorkbenchBannerSlots: () => null,
  };
});

vi.mock("./use-active-top-tab", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./use-active-top-tab")>();
  return {
    ...actual,
    useRememberTopTabPath: () => {},
  };
});

vi.mock("@hermes/shared-ui", async () => {
  const actual = await vi.importActual<typeof import("@hermes/shared-ui")>("@hermes/shared-ui");
  return {
    ...actual,
    useTheme: () => ({
      config: { theme: "light-modern" },
      update: vi.fn(),
    }),
  };
});

vi.mock("@/components/command-palette", () => ({
  useCommandPalette: () => ({ openCommandPalette: vi.fn() }),
}));

vi.mock("@/components/sidebar/profile-selector", () => ({
  ProfileSelector: () => <button type="button" data-testid="mock-profile-selector">默认档案</button>,
}));

vi.mock("./help-menu", () => ({
  HelpMenu: ({ triggerClassName }: { triggerClassName?: string }) => (
    <button type="button" className={triggerClassName} data-testid="topbar-help-trigger" aria-label="帮助与新手指南">
      ?
    </button>
  ),
}));

vi.mock("./app-sidebar", () => ({
  AppSidebar: () => {
    const navigate = useNavigate();
    return (
      <div data-testid="mock-app-sidebar">
        <SidebarToggle className="drawer-inner-toggle" />
        <button type="button" data-testid="mock-nav-session" onClick={() => navigate("/tasks/session-2")}>
          切换到会话 2
        </button>
        <button type="button" data-testid="mock-nav-search-param" onClick={() => navigate("/tasks/session-2?profile=work")}>
          切换到工作档案会话
        </button>
      </div>
    );
  },
}));

interface MockViewportController {
  setWidth: (width: number) => void;
  restore: () => void;
}

function installViewportMock(initialWidth: number): MockViewportController {
  let width = initialWidth;
  const originalMatchMedia = window.matchMedia;
  const listeners = new Map<string, Set<(event: MediaQueryListEvent) => void>>();

  const evaluate = (query: string): boolean => {
    const trimmed = query.trim();
    const negated = /^not\s+all\s+and\s+/i.test(trimmed);
    const body = negated ? trimmed.replace(/^not\s+all\s+and\s+/i, "") : trimmed;
    let matched = false;
    const maxMatch = body.match(/max-width\s*:\s*(\d+(?:\.\d+)?)px/i);
    if (maxMatch) {
      matched = width <= Number(maxMatch[1]);
    } else {
      const minMatch = body.match(/min-width\s*:\s*(\d+(?:\.\d+)?)px/i);
      if (minMatch) matched = width >= Number(minMatch[1]);
    }
    return negated ? !matched : matched;
  };

  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: width,
  });

  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: vi.fn((query: string) => {
      let queryListeners = listeners.get(query);
      if (!queryListeners) {
        queryListeners = new Set();
        listeners.set(query, queryListeners);
      }
      const mql = {
        media: query,
        get matches() {
          return evaluate(query);
        },
        onchange: null,
        addEventListener: (_type: string, cb: (event: MediaQueryListEvent) => void) => {
          queryListeners!.add(cb);
        },
        removeEventListener: (_type: string, cb: (event: MediaQueryListEvent) => void) => {
          queryListeners!.delete(cb);
        },
        addListener: (cb: (event: MediaQueryListEvent) => void) => {
          queryListeners!.add(cb);
        },
        removeListener: (cb: (event: MediaQueryListEvent) => void) => {
          queryListeners!.delete(cb);
        },
        dispatchEvent: () => true,
      };
      return mql as unknown as MediaQueryList;
    }),
  });

  return {
    setWidth: (nextWidth: number) => {
      width = nextWidth;
      Object.defineProperty(window, "innerWidth", {
        configurable: true,
        writable: true,
        value: width,
      });
      for (const [query, cbs] of listeners.entries()) {
        const event = { media: query, matches: evaluate(query) } as MediaQueryListEvent;
        for (const cb of cbs) cb(event);
      }
    },
    restore: () => {
      Object.defineProperty(window, "matchMedia", {
        configurable: true,
        writable: true,
        value: originalMatchMedia,
      });
    },
  };
}

let viewport: MockViewportController | null = null;

beforeEach(() => {
  __resetUiStoreForTests();
  window.localStorage.clear();
});

afterEach(() => {
  viewport?.restore();
  viewport = null;
  cleanup();
  __resetUiStoreForTests();
  window.localStorage.clear();
});

describe("AppShell mobile web drawer adaptation (H326)", () => {
  it("collapses dual-rail sidebar by default on 393px viewport without mutating persisted desktop sidebarCollapsedAtom", () => {
    viewport = installViewportMock(393);
    const store = createStore();

    render(
      <JotaiProvider store={store}>
        <MemoryRouter initialEntries={["/tasks/session-1"]}>
          <AppShell>
            <div data-testid="main-content">对话正文</div>
          </AppShell>
        </MemoryRouter>
      </JotaiProvider>,
    );

    const shell = screen.getByTestId("app-shell");
    const sidebarSlot = document.getElementById("app-sidebar")!;

    expect(MOBILE_VIEWPORT_BREAKPOINT_PX).toBe(768);
    expect(store.get(isMobileViewportAtom)).toBe(true);
    expect(store.get(mobileDrawerOpenAtom)).toBe(false);
    // Desktop persisted state must remain completely untouched
    expect(store.get(sidebarCollapsedAtom)).toBe(false);
    expect(readUiValue<unknown>(SIDEBAR_COLLAPSED_UI_KEY, null)).toBeNull();

    expect(shell.getAttribute("data-mobile-viewport")).toBe("true");
    expect(shell.getAttribute("data-sidebar-visible")).toBe("false");
    expect(shell.getAttribute("data-sidebar-collapsed")).toBe("true");
    expect(sidebarSlot.getAttribute("data-collapsed")).toBe("true");
    expect(sidebarSlot.getAttribute("data-peeking")).toBeNull();
    expect(sidebarSlot.getAttribute("aria-hidden")).toBe("true");
    expect(sidebarSlot.hasAttribute("inert")).toBe(true);

    // No desktop hover edge-peek zone or drag resize handle on touch viewport
    expect(screen.queryByTestId("sidebar-edge-peek-zone")).toBeNull();
    expect(screen.queryByTestId("sidebar-resize-handle")).toBeNull();
    expect(screen.queryByTestId("mobile-drawer-backdrop")).toBeNull();

    // Top-left drawer trigger exists and opens drawer; desktop expand wrap stays unmounted on mobile
    expect(screen.getByTestId("mobile-drawer-trigger-wrap")).toBeTruthy();
    expect(screen.queryByTestId("desktop-sidebar-expand-wrap")).toBeNull();
  });

  it("opens drawer overlay with backdrop on trigger click and auto-closes via backdrop, Escape, inner toggle, and route changes", () => {
    viewport = installViewportMock(393);
    const store = createStore();

    render(
      <JotaiProvider store={store}>
        <MemoryRouter initialEntries={["/tasks/session-1"]}>
          <AppShell>
            <div data-testid="main-content">对话正文</div>
          </AppShell>
        </MemoryRouter>
      </JotaiProvider>,
    );

    const shell = screen.getByTestId("app-shell");
    const sidebarSlot = document.getElementById("app-sidebar")!;
    const triggerWrap = screen.getByTestId("mobile-drawer-trigger-wrap");
    const triggerBtn = triggerWrap.querySelector("button")!;

    // 1. Open drawer via top-left button
    fireEvent.click(triggerBtn);
    expect(store.get(mobileDrawerOpenAtom)).toBe(true);
    expect(store.get(sidebarCollapsedAtom)).toBe(false);
    expect(shell.getAttribute("data-mobile-drawer-open")).toBe("true");
    expect(sidebarSlot.getAttribute("data-peeking")).toBe("true");
    expect(sidebarSlot.getAttribute("aria-hidden")).toBeNull();
    expect(sidebarSlot.hasAttribute("inert")).toBe(false);
    expect(screen.getByTestId("mobile-drawer-backdrop")).toBeTruthy();

    // 2. Clicking backdrop closes drawer
    fireEvent.click(screen.getByTestId("mobile-drawer-backdrop"));
    expect(store.get(mobileDrawerOpenAtom)).toBe(false);
    expect(screen.queryByTestId("mobile-drawer-backdrop")).toBeNull();
    expect(sidebarSlot.getAttribute("data-peeking")).toBeNull();
    expect(sidebarSlot.getAttribute("aria-hidden")).toBe("true");

    // 3. Pressing Escape closes drawer
    fireEvent.click(triggerBtn);
    expect(store.get(mobileDrawerOpenAtom)).toBe(true);
    act(() => {
      fireEvent.keyDown(window, { key: "Escape" });
    });
    expect(store.get(mobileDrawerOpenAtom)).toBe(false);
    expect(screen.queryByTestId("mobile-drawer-backdrop")).toBeNull();

    // 4. Selecting a session (pathname change) auto-closes drawer
    fireEvent.click(triggerBtn);
    expect(store.get(mobileDrawerOpenAtom)).toBe(true);
    fireEvent.click(screen.getByTestId("mock-nav-session"));
    expect(store.get(mobileDrawerOpenAtom)).toBe(false);

    // 5. Changing query search (?profile=...) auto-closes drawer
    fireEvent.click(triggerBtn);
    expect(store.get(mobileDrawerOpenAtom)).toBe(true);
    fireEvent.click(screen.getByTestId("mock-nav-search-param"));
    expect(store.get(mobileDrawerOpenAtom)).toBe(false);

    // 6. Clicking inner SidebarToggle closes drawer without writing desktop collapsed state
    fireEvent.click(triggerBtn);
    expect(store.get(mobileDrawerOpenAtom)).toBe(true);
    const innerToggle = sidebarSlot.querySelector("button.drawer-inner-toggle")!;
    fireEvent.click(innerToggle);
    expect(store.get(mobileDrawerOpenAtom)).toBe(false);
    expect(store.get(sidebarCollapsedAtom)).toBe(false);
    expect(readUiValue<unknown>(SIDEBAR_COLLAPSED_UI_KEY, null)).toBeNull();
  });

  it("preserves desktop expanded dual-rail behavior at 1440px and resets mobile drawer state when resizing back to desktop", () => {
    viewport = installViewportMock(1440);
    const store = createStore();

    render(
      <JotaiProvider store={store}>
        <MemoryRouter initialEntries={["/tasks/session-1"]}>
          <AppShell>
            <div data-testid="main-content">对话正文</div>
          </AppShell>
        </MemoryRouter>
      </JotaiProvider>,
    );

    const shell = screen.getByTestId("app-shell");
    expect(store.get(isMobileViewportAtom)).toBe(false);
    expect(shell.getAttribute("data-mobile-viewport")).toBeNull();
    expect(shell.getAttribute("data-sidebar-visible")).toBe("true");
    expect(shell.getAttribute("data-sidebar-collapsed")).toBeNull();
    expect(screen.getByTestId("sidebar-resize-handle")).toBeTruthy();
    expect(screen.queryByTestId("mobile-drawer-trigger-wrap")).toBeNull();
    expect(screen.queryByTestId("mobile-drawer-backdrop")).toBeNull();

    // Shrink to 393px -> enters mobile mode and opens drawer
    act(() => {
      viewport!.setWidth(393);
    });
    expect(store.get(isMobileViewportAtom)).toBe(true);
    expect(shell.getAttribute("data-sidebar-visible")).toBe("false");
    fireEvent.click(screen.getByTestId("mobile-drawer-trigger-wrap").querySelector("button")!);
    expect(store.get(mobileDrawerOpenAtom)).toBe(true);

    // Expand back to 768px desktop threshold -> exits mobile mode, clears drawer state, restores desktop expanded sidebar
    act(() => {
      viewport!.setWidth(768);
    });
    expect(store.get(isMobileViewportAtom)).toBe(false);
    expect(store.get(mobileDrawerOpenAtom)).toBe(false);
    expect(shell.getAttribute("data-mobile-viewport")).toBeNull();
    expect(shell.getAttribute("data-sidebar-visible")).toBe("true");
    expect(store.get(sidebarCollapsedAtom)).toBe(false);

    // H341: collapsed desktop renders expand button on the left wrap, never inside top-right floating toolbar
    act(() => {
      store.set(sidebarCollapsedAtom, true);
    });
    expect(shell.getAttribute("data-sidebar-visible")).toBe("false");
    expect(screen.getByTestId("shell-floating-toolbar").querySelector('[aria-controls="app-sidebar"]')).toBeNull();
    const desktopExpandBtn = screen
      .getByTestId("desktop-sidebar-expand-wrap")
      .querySelector('[aria-label="展开侧边栏"]') as HTMLButtonElement;
    expect(desktopExpandBtn).toBeTruthy();
    fireEvent.click(desktopExpandBtn);
    expect(store.get(sidebarCollapsedAtom)).toBe(false);
    expect(screen.queryByTestId("desktop-sidebar-expand-wrap")).toBeNull();
  });

  it("streamlines ShellFloatingToolbar on 393px mobile while retaining notifications, profile, and theme controls", () => {
    viewport = installViewportMock(393);
    const store = createStore();
    store.set(sidebarCollapsedAtom, true);

    render(
      <JotaiProvider store={store}>
        <MemoryRouter>
          <ShellToolbarSlotProvider>
            <ShellFloatingToolbar />
          </ShellToolbarSlotProvider>
        </MemoryRouter>
      </JotaiProvider>,
    );

    const toolbar = screen.getByTestId("shell-floating-toolbar");
    // No duplicate sidebar toggle on top-right when top-left mobile trigger is active
    expect(toolbar.querySelector('[aria-controls="app-sidebar"]')).toBeNull();
    // Secondary desktop-first triggers hidden on narrow mobile top bar
    expect(screen.queryByTestId("topbar-help-trigger")).toBeNull();
    expect(screen.queryByTestId("floating-command-palette-trigger")).toBeNull();
    // Core controls preserved
    expect(screen.getByTestId("floating-notifications-trigger")).toBeTruthy();
    expect(screen.getByTestId("mock-profile-selector")).toBeTruthy();
    expect(screen.getByTestId("floating-theme-toggle")).toBeTruthy();
  });

  it("ships mobile CSS rules for 100dvh, safe-area-inset-bottom, drawer overlay width, and hiding preview rail under 768px", () => {
    const webDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
    const appShellCss = fs.readFileSync(
      path.resolve(webDir, "src/components/app-shell/app-shell.module.css"),
      "utf8",
    );
    const toolbarCss = fs.readFileSync(
      path.resolve(webDir, "src/components/app-shell/shell-floating-toolbar.module.css"),
      "utf8",
    );
    const detailCss = fs.readFileSync(
      path.resolve(webDir, "src/routes/detail.module.css"),
      "utf8",
    );
    const previewRailCss = fs.readFileSync(
      path.resolve(webDir, "src/components/chat/preview-rail/preview-rail.module.css"),
      "utf8",
    );
    const composerCss = fs.readFileSync(
      path.resolve(webDir, "src/components/chat/goose-composer.module.css"),
      "utf8",
    );

    expect(appShellCss).toContain("height: 100dvh;");
    expect(appShellCss).toContain("min(88vw, 340px)");
    expect(appShellCss).toContain(".mobileDrawerBackdrop");
    expect(appShellCss).toContain(".topBannerStack:empty + .mainRoutePane [data-window-drag]");
    expect(appShellCss).toContain('group-frosted-header');
    expect(appShellCss).toContain('critical-announcement-banner');
    expect(appShellCss).not.toContain(".topBannerStack:not(:empty) + .mainRoutePane [data-window-drag]");
    expect(toolbarCss).toContain("topbar-preview-rail-btn");
    expect(toolbarCss).toContain("group-collab-toggle");
    const groupRoomCss = fs.readFileSync(
      path.resolve(webDir, "src/routes/group-room.module.css"),
      "utf8",
    );
    expect(groupRoomCss).toMatch(/\.headerActions:empty\s*\{\s*display:\s*none;/);
    expect(groupRoomCss).toContain("@media not all and (min-width: 768px)");
    expect(detailCss).toContain("preview-rail-shell");
    expect(detailCss).toContain("safe-area-inset-bottom");
    expect(previewRailCss).toContain("min-width: 768px");
    expect(composerCss).toContain("safe-area-inset-bottom");

    // P1-2: narrow 36px icon-only sendButton must live in @container (max-width: 520px)
    // placed AFTER @media (max-width: 720px), not forced across 545-767px landscape viewports.
    const media720Idx = composerCss.indexOf("@media (max-width: 720px)");
    const container520Idx = composerCss.lastIndexOf("@container hermes-composer (max-width: 520px)");
    const media768Idx = composerCss.indexOf("@media not all and (min-width: 768px)");
    expect(media720Idx).toBeGreaterThan(-1);
    expect(container520Idx).toBeGreaterThan(media720Idx);
    expect(media768Idx).toBeGreaterThan(-1);
    const media768Block = composerCss.slice(media768Idx);
    expect(media768Block).not.toMatch(/\.sendButton\s*\{/);
  });

  it("P1-1: aligns JS media query with CSS (< 768px) across subpixel 767.5px / 768px boundaries and degrades safely when matchMedia is absent or stubbed", () => {
    expect(MOBILE_VIEWPORT_MEDIA_QUERY).toBe("not all and (min-width: 768px)");

    // 1. Subpixel 767.5px matches mobile; 768px switches cleanly to desktop
    viewport = installViewportMock(767.5);
    expect(readIsMobileViewport()).toBe(true);
    const store = createStore();
    render(
      <JotaiProvider store={store}>
        <MemoryRouter initialEntries={["/tasks/session-1"]}>
          <AppShell>
            <div>正文</div>
          </AppShell>
        </MemoryRouter>
      </JotaiProvider>,
    );
    expect(store.get(isMobileViewportAtom)).toBe(true);
    expect(screen.getByTestId("app-shell").getAttribute("data-mobile-viewport")).toBe("true");

    act(() => {
      viewport!.setWidth(768);
    });
    expect(store.get(isMobileViewportAtom)).toBe(false);
    expect(screen.getByTestId("app-shell").getAttribute("data-mobile-viewport")).toBeNull();
    cleanup();
    viewport.restore();
    viewport = null;

    // 2. Missing window.matchMedia degrades safely to desktop
    const originalMatchMedia = window.matchMedia;
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: undefined,
    });
    try {
      expect(readIsMobileViewport()).toBe(false);
      const fallbackStore = createStore();
      render(
        <JotaiProvider store={fallbackStore}>
          <MemoryRouter initialEntries={["/"]}>
            <AppShell>
              <div>正文</div>
            </AppShell>
          </MemoryRouter>
        </JotaiProvider>,
      );
      expect(fallbackStore.get(isMobileViewportAtom)).toBe(false);
      expect(screen.getByTestId("app-shell").getAttribute("data-sidebar-visible")).toBe("true");
    } finally {
      cleanup();
      Object.defineProperty(window, "matchMedia", {
        configurable: true,
        writable: true,
        value: originalMatchMedia,
      });
    }

    // 3. Minimal jsdom stub returning { matches: false } stays desktop
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: vi.fn(() => ({ matches: false }) as unknown as MediaQueryList),
    });
    try {
      expect(readIsMobileViewport()).toBe(false);
      const stubStore = createStore();
      render(
        <JotaiProvider store={stubStore}>
          <MemoryRouter initialEntries={["/"]}>
            <AppShell>
              <div>正文</div>
            </AppShell>
          </MemoryRouter>
        </JotaiProvider>,
      );
      expect(stubStore.get(isMobileViewportAtom)).toBe(false);
      expect(screen.getByTestId("app-shell").getAttribute("data-sidebar-visible")).toBe("true");
    } finally {
      cleanup();
      Object.defineProperty(window, "matchMedia", {
        configurable: true,
        writable: true,
        value: originalMatchMedia,
      });
    }
  });

  it("P2-1: toggles mobile drawer on narrow viewport via toggleSidebarCollapsedAtom / shortcut without mutating localStorage", () => {
    viewport = installViewportMock(393);
    const store = createStore();

    render(
      <JotaiProvider store={store}>
        <MemoryRouter initialEntries={["/tasks/session-1"]}>
          <AppShell>
            <div>正文</div>
          </AppShell>
        </MemoryRouter>
      </JotaiProvider>,
    );

    expect(store.get(mobileDrawerOpenAtom)).toBe(false);
    expect(store.get(sidebarCollapsedAtom)).toBe(false);

    // Direct atom toggle on mobile flips mobileDrawerOpenAtom without writing desktop key
    act(() => {
      store.set(toggleSidebarCollapsedAtom);
    });
    expect(store.get(mobileDrawerOpenAtom)).toBe(true);
    expect(store.get(sidebarCollapsedAtom)).toBe(false);
    expect(readUiValue<unknown>(SIDEBAR_COLLAPSED_UI_KEY, null)).toBeNull();

    // Pressing Ctrl+\ / ⌘\ closes mobile drawer without mutating desktop persistence
    act(() => {
      fireEvent.keyDown(window, { key: "\\", code: "Backslash", ctrlKey: true });
    });
    expect(store.get(mobileDrawerOpenAtom)).toBe(false);
    expect(store.get(sidebarCollapsedAtom)).toBe(false);
    expect(readUiValue<unknown>(SIDEBAR_COLLAPSED_UI_KEY, null)).toBeNull();
  });

  it("P2-2: supports legacy Safari addListener/removeListener cleanup, preserves drawer during portal menu/dialog interactions, and blurs focus inside drawer on close", () => {
    // 1. Legacy Safari MediaQueryList (addListener / removeListener only)
    const originalMatchMedia = window.matchMedia;
    let legacyMatches = true;
    const legacyListeners = new Set<() => void>();
    const addListener = vi.fn((cb: () => void) => {
      legacyListeners.add(cb);
    });
    const removeListener = vi.fn((cb: () => void) => {
      legacyListeners.delete(cb);
    });

    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: vi.fn(() => ({
        media: MOBILE_VIEWPORT_MEDIA_QUERY,
        get matches() {
          return legacyMatches;
        },
        addListener,
        removeListener,
      })) as unknown as typeof window.matchMedia,
    });

    try {
      const store = createStore();
      const { unmount } = render(
        <JotaiProvider store={store}>
          <MemoryRouter initialEntries={["/tasks/session-1"]}>
            <AppShell>
              <div>正文</div>
            </AppShell>
          </MemoryRouter>
        </JotaiProvider>,
      );

      expect(addListener).toHaveBeenCalledTimes(1);
      expect(store.get(isMobileViewportAtom)).toBe(true);

      // Open drawer and focus a button inside #app-sidebar
      const triggerBtn = screen.getByTestId("mobile-drawer-trigger-wrap").querySelector("button")!;
      fireEvent.click(triggerBtn);
      expect(store.get(mobileDrawerOpenAtom)).toBe(true);

      const sidebarSlot = document.getElementById("app-sidebar")!;
      const sidebarBtn = screen.getByTestId("mock-nav-session");
      sidebarBtn.focus();
      expect(document.activeElement).toBe(sidebarBtn);

      // 2. While a modal dialog is open, Escape must NOT dismiss the mobile drawer underneath
      const dialog = document.createElement("div");
      dialog.setAttribute("role", "dialog");
      document.body.appendChild(dialog);
      try {
        act(() => {
          fireEvent.keyDown(window, { key: "Escape" });
        });
        expect(store.get(mobileDrawerOpenAtom)).toBe(true);
      } finally {
        dialog.remove();
      }

      // 3. While a floating portal menu is open, clicking the portal item or tapping backdrop
      // (pointerDown while menu open -> Radix dismisses menu -> click) must NOT close the drawer
      const menu = document.createElement("div");
      menu.setAttribute("role", "menu");
      const menuItem = document.createElement("button");
      menu.appendChild(menuItem);
      document.body.appendChild(menu);
      try {
        fireEvent.click(menuItem);
        expect(store.get(mobileDrawerOpenAtom)).toBe(true);

        const backdrop = screen.getByTestId("mobile-drawer-backdrop");
        fireEvent.pointerDown(backdrop);
        // Simulate Radix closing the floating menu between pointerdown and click
        menu.remove();
        fireEvent.click(backdrop);
        expect(store.get(mobileDrawerOpenAtom)).toBe(true);
      } finally {
        menu.remove();
      }

      // 4. Subsequent backdrop tap with no floating menu closes drawer and blurs residual sidebar focus
      const backdrop = screen.getByTestId("mobile-drawer-backdrop");
      fireEvent.pointerDown(backdrop);
      fireEvent.click(backdrop);
      expect(store.get(mobileDrawerOpenAtom)).toBe(false);
      expect(sidebarSlot.contains(document.activeElement)).toBe(false);

      // 5. Legacy listener responds to viewport change and cleans up on unmount
      act(() => {
        legacyMatches = false;
        for (const cb of legacyListeners) cb();
      });
      expect(store.get(isMobileViewportAtom)).toBe(false);

      unmount();
      expect(removeListener).toHaveBeenCalledTimes(1);
    } finally {
      cleanup();
      Object.defineProperty(window, "matchMedia", {
        configurable: true,
        writable: true,
        value: originalMatchMedia,
      });
    }
  });
});
