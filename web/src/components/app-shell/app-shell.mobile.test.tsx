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
  SIDEBAR_COLLAPSED_UI_KEY,
  isMobileViewportAtom,
  mobileDrawerOpenAtom,
  sidebarCollapsedAtom,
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
    const maxMatch = query.match(/max-width\s*:\s*(\d+(?:\.\d+)?)px/i);
    if (maxMatch) return width <= Number(maxMatch[1]);
    const minMatch = query.match(/min-width\s*:\s*(\d+(?:\.\d+)?)px/i);
    if (minMatch) return width >= Number(minMatch[1]);
    return false;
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

    // Top-left drawer trigger exists and opens drawer
    expect(screen.getByTestId("mobile-drawer-trigger-wrap")).toBeTruthy();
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
    expect(toolbarCss).toContain('topbar-preview-rail-btn');
    expect(detailCss).toContain('preview-rail-shell');
    expect(detailCss).toContain("safe-area-inset-bottom");
    expect(previewRailCss).toContain("min-width: 768px");
    expect(composerCss).toContain("safe-area-inset-bottom");
  });
});
