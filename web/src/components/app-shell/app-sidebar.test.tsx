// @vitest-environment jsdom
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SoftwareUpdateState } from "@hermes/protocol";
import { INITIAL_UPDATE_STATE } from "@/lib/software-update";
import {
  __resetWorkbenchExtensionsForTests,
  registerWorkbenchExtension,
} from "@/lib/workbench-extensions";
import { AppSidebar, usesCompactRailBrand } from "./app-sidebar";

const mocks = vi.hoisted(() => ({
  updateSupported: true,
  updateState: null as SoftwareUpdateState | null,
  openExternalUrl: vi.fn(async (_url: string) => undefined),
}));

vi.mock("@/hooks/use-software-update", () => ({
  useSoftwareUpdate: () => ({
    state: mocks.updateState ?? INITIAL_UPDATE_STATE,
    supported: mocks.updateSupported,
  }),
}));

vi.mock("@/lib/external-links", () => ({
  openExternalUrl: (url: string) => mocks.openExternalUrl(url),
}));

vi.mock("@/hooks/use-gateway-restart", () => ({
  useGatewayRestartAction: () => ({
    restart: vi.fn(),
    phase: "idle",
    busy: false,
    locked: false,
    message: null,
  }),
}));

vi.mock("@/hooks/use-status", () => ({
  useStatus: () => ({ data: { version: "1.0.8" }, isError: false }),
}));

vi.mock("@/hooks/use-memory-pending", () => ({
  useMemoryPendingSummary: () => ({ data: { pendingCount: 0 } }),
}));

vi.mock("@/hooks/use-profiles", () => ({
  useActiveProfileName: () => "default",
}));

vi.mock("./workbench-sidebar", () => ({
  WorkbenchSidebar: () => <div data-testid="mock-workbench-sidebar">chats-pane</div>,
}));

vi.mock("./capability-sidebar", () => ({
  CapabilitySidebar: () => <div data-testid="mock-capability-sidebar">capability-pane</div>,
}));

vi.mock("./advanced-sidebar", () => ({
  AdvancedSidebar: () => <div data-testid="mock-advanced-sidebar">advanced-pane</div>,
}));

const APP_SHELL_CSS_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "app-shell.module.css",
);

function LocationEcho() {
  const { pathname } = useLocation();
  return <div data-testid="location">{pathname}</div>;
}

function setPlatformEnv(opts: {
  platform: "tauri" | "electron" | "web";
  navigatorPlatform: string;
  userAgent: string;
}) {
  delete document.documentElement.dataset.hermesWindowType;
  delete document.body.dataset.hermesWindowType;
  if (opts.platform === "web") {
    delete window.__HERMES_RUNTIME__;
  } else {
    window.__HERMES_RUNTIME__ = { platform: opts.platform };
  }
  document.documentElement.dataset.hermesWindowType = opts.platform;
  document.body.dataset.hermesWindowType = opts.platform;
  Object.defineProperty(window.navigator, "platform", {
    configurable: true,
    value: opts.navigatorPlatform,
  });
  Object.defineProperty(window.navigator, "userAgent", {
    configurable: true,
    value: opts.userAgent,
  });
}

function renderSidebar(
  phase: SoftwareUpdateState["phase"] = "idle",
  extra: Partial<SoftwareUpdateState> = {},
  initialPath = "/",
) {
  mocks.updateState = {
    ...INITIAL_UPDATE_STATE,
    currentVersion: "1.0.8",
    phase,
    ...extra,
  };
  return render(
    <MemoryRouter initialEntries={[initialPath]}>
      <AppSidebar />
      <Routes>
        <Route path="*" element={<LocationEcho />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe("AppSidebar platform top-left layout (macOS Overlay vs Windows Proposal B)", () => {
  beforeEach(() => {
    mocks.updateSupported = true;
    mocks.updateState = null;
    mocks.openExternalUrl.mockClear();
    delete window.__HERMES_RUNTIME__;
    delete document.documentElement.dataset.hermesWindowType;
    delete document.body.dataset.hermesWindowType;
  });

  afterEach(() => {
    cleanup();
    __resetWorkbenchExtensionsForTests();
    delete window.__HERMES_RUNTIME__;
    delete document.documentElement.dataset.hermesWindowType;
    delete document.body.dataset.hermesWindowType;
  });

  it("usesCompactRailBrand enables Proposal B only on non-macOS desktop shells", () => {
    expect(usesCompactRailBrand("tauri", "windows")).toBe(true);
    expect(usesCompactRailBrand("tauri", "linux")).toBe(true);
    expect(usesCompactRailBrand("electron", "windows")).toBe(true);
    expect(usesCompactRailBrand("tauri", "macos")).toBe(false);
    expect(usesCompactRailBrand("web", "windows")).toBe(false);
    expect(usesCompactRailBrand("web", "linux")).toBe(false);
    expect(usesCompactRailBrand("web", "macos")).toBe(false);
  });

  it("preserves macOS Overlay top strip with trafficLightZone and ShellBrandHeader unchanged", () => {
    setPlatformEnv({
      platform: "tauri",
      navigatorPlatform: "MacIntel",
      userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
    });

    renderSidebar("idle");

    expect(screen.getByTestId("shell-sidebar-top-strip")).toBeTruthy();
    expect(screen.getByTestId("shell-traffic-light-zone")).toBeTruthy();
    expect(screen.getByTestId("shell-brand-header")).toBeTruthy();
    expect(screen.getByTestId("shell-brand-wordmark").textContent).toBe("Hermes Agent");
    expect(screen.getByTestId("shell-brand-edition").textContent).toBe("中文社区桌面版");
    expect(screen.queryByTestId("rail-brand-header")).toBeNull();
    expect(screen.getByTestId("shell-docked-pane").getAttribute("data-top-aligned")).toBeNull();
    expect(screen.getByTestId("shell-version-pill").textContent).toBe("v1.0.8");
  });

  it("renders Windows Tauri Proposal B: removes sidebarTopStrip, mounts compact logo + version pill at top of rail, and top-aligns dockedPane", () => {
    setPlatformEnv({
      platform: "tauri",
      navigatorPlatform: "Win32",
      userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
    });

    renderSidebar("idle");

    // No top strip, no macOS traffic light zone, no duplicated desktop edition title
    expect(screen.queryByTestId("shell-sidebar-top-strip")).toBeNull();
    expect(screen.queryByTestId("shell-traffic-light-zone")).toBeNull();
    expect(screen.queryByTestId("shell-brand-header")).toBeNull();
    expect(screen.queryByText("中文社区桌面版")).toBeNull();

    // Compact brand block lives inside WorkbenchRailNav before main navigation
    const rail = screen.getByTestId("workbench-rail-nav");
    const railBrand = within(rail).getByTestId("rail-brand-header");
    const nav = within(rail).getByRole("navigation", { name: "主导航" });
    expect(
      Boolean(railBrand.compareDocumentPosition(nav) & Node.DOCUMENT_POSITION_FOLLOWING),
    ).toBe(true);

    // Centered 24px HermesLogoMark linking to hermesagent.org.cn
    const brandLink = within(railBrand).getByRole("link", {
      name: "打开 Hermes Agent 中文社区官网",
    });
    const svg = brandLink.querySelector("svg");
    expect(svg?.getAttribute("width")).toBe("24");
    expect(svg?.getAttribute("height")).toBe("24");
    fireEvent.click(brandLink);
    expect(mocks.openExternalUrl).toHaveBeenCalledWith(
      expect.stringContaining("https://hermesagent.org.cn"),
    );

    // Compact version pill with compatible testid & navigation to /updates
    const pill = within(railBrand).getByTestId("shell-version-pill");
    expect(pill.textContent).toBe("v1.0.8");
    expect(pill.getAttribute("data-compact")).toBe("true");
    expect(pill.getAttribute("data-tone")).toBe("neutral");
    expect(pill.getAttribute("aria-label")).toBe("软件更新：v1.0.8");

    // Divider separates compact brand block from primary rail nav
    expect(within(rail).getByTestId("rail-brand-divider")).toBeTruthy();

    // Right docked pane is top-aligned (+44px vertical space)
    const dockedPane = screen.getByTestId("shell-docked-pane");
    expect(dockedPane.getAttribute("data-top-aligned")).toBe("true");

    fireEvent.click(pill);
    expect(screen.getByTestId("location").textContent).toBe("/updates");
  });

  it("renders concise update states inside 72px rail on Windows while preserving full title and aria-label", () => {
    setPlatformEnv({
      platform: "tauri",
      navigatorPlatform: "Win32",
      userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
    });

    // available
    renderSidebar("available", {
      targets: [
        {
          kind: "app",
          version: "1.0.9",
          currentVersion: "1.0.8",
          notes: null,
          publishedAt: null,
          size: null,
        },
      ],
    });
    const availPill = screen.getByTestId("shell-version-pill");
    expect(availPill.textContent).toBe("1.0.9");
    expect(availPill.getAttribute("data-tone")).toBe("available");
    expect(availPill.getAttribute("title")).toBe("发现新版本 v1.0.9，点击前往更新");
    expect(availPill.getAttribute("aria-label")).toBe("发现新版本 v1.0.9，点击前往更新");
    expect(screen.getByTestId("shell-version-icon").getAttribute("data-hermes-icon")).toBe(
      "ctrl-arrow-up",
    );

    // downloading
    cleanup();
    renderSidebar("downloading", { progress: 64.9 });
    const dlPill = screen.getByTestId("shell-version-pill");
    expect(dlPill.textContent).toBe("64%");
    expect(dlPill.getAttribute("data-tone")).toBe("downloading");
    expect(screen.getByTestId("shell-version-icon").getAttribute("data-hermes-icon")).toBe(
      "ctrl-spinner",
    );

    // ready
    cleanup();
    renderSidebar("ready", {
      targets: [
        {
          kind: "app",
          version: "1.0.9",
          currentVersion: "1.0.8",
          notes: null,
          publishedAt: null,
          size: null,
        },
      ],
    });
    const readyPill = screen.getByTestId("shell-version-pill");
    expect(readyPill.textContent).toBe("待重启");
    expect(readyPill.getAttribute("data-tone")).toBe("ready");
    expect(readyPill.getAttribute("title")).toBe("新版本 v1.0.9 已就绪，点击重启更新");
    expect(screen.getByTestId("shell-version-icon").getAttribute("data-hermes-icon")).toBe(
      "ctrl-arrow-up",
    );

    // error
    cleanup();
    renderSidebar("error", {
      error: { code: "network_timeout", message: "网络超时", detail: "" },
    });
    const errPill = screen.getByTestId("shell-version-pill");
    expect(errPill.getAttribute("data-tone")).toBe("error");
    expect(errPill.getAttribute("title")).toContain("点击前往软件更新");
    expect(screen.getByTestId("shell-version-icon").getAttribute("data-hermes-icon")).toBe(
      "sys-warn",
    );
  });

  it("keeps standard ShellBrandHeader on web platform (Linux CI E2E compatibility)", () => {
    setPlatformEnv({
      platform: "web",
      navigatorPlatform: "Linux x86_64",
      userAgent: "Mozilla/5.0 (X11; Linux x86_64) Chrome/130.0.0.0",
    });

    renderSidebar("idle");

    expect(screen.getByTestId("shell-sidebar-top-strip")).toBeTruthy();
    expect(screen.getByTestId("shell-brand-header")).toBeTruthy();
    expect(screen.queryByTestId("rail-brand-header")).toBeNull();
  });

  it("defines top-aligned dockedPane spacing in app-shell.module.css", () => {
    const css = fs.readFileSync(APP_SHELL_CSS_PATH, "utf8");
    expect(css).toContain('.dockedPane[data-top-aligned="true"]');
  });

  it("mounts CapabilitySidebar and highlights 配置 when visiting /mobile-access (H270c)", () => {
    renderSidebar("idle", {}, "/mobile-access");
    expect(screen.getByTestId("mock-capability-sidebar")).toBeTruthy();
    expect(screen.queryByTestId("mock-advanced-sidebar")).toBeNull();
    expect(screen.queryByTestId("mock-workbench-sidebar")).toBeNull();
    expect(screen.getByRole("button", { name: "配置" }).getAttribute("data-active")).toBe("true");
    expect(screen.getByRole("button", { name: "高级" }).getAttribute("data-active")).toBeNull();
    expect(screen.getByRole("button", { name: "对话" }).getAttribute("data-active")).toBeNull();
  });

  it("mounts CapabilitySidebar and highlights 配置 when visiting /wiki", () => {
    renderSidebar("idle", {}, "/wiki");
    expect(screen.getByTestId("mock-capability-sidebar")).toBeTruthy();
    expect(screen.queryByTestId("mock-advanced-sidebar")).toBeNull();
    expect(screen.queryByTestId("mock-workbench-sidebar")).toBeNull();
    expect(screen.getByRole("button", { name: "配置" }).getAttribute("data-active")).toBe("true");
    expect(screen.getByRole("button", { name: "高级" }).getAttribute("data-active")).toBeNull();
    expect(screen.getByRole("button", { name: "对话" }).getAttribute("data-active")).toBeNull();
  });

  it("hides dockedPane in rail-only mode on /knowledge without enterprise sidebarPanes, and preserves it when an extension registers a pane", () => {
    setPlatformEnv({
      platform: "tauri",
      navigatorPlatform: "MacIntel",
      userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
    });

    renderSidebar("idle", {}, "/knowledge");
    expect(screen.getByTestId("workbench-rail-nav")).toBeTruthy();
    expect(screen.getByTestId("shell-sidebar-body").getAttribute("data-rail-only")).toBe("true");
    expect(screen.getByTestId("shell-sidebar-top-strip").getAttribute("data-rail-only")).toBe("true");
    expect(screen.queryByTestId("shell-brand-header")).toBeNull();
    expect(screen.queryByTestId("shell-docked-pane")).toBeNull();
    expect(screen.queryByTestId("mock-workbench-sidebar")).toBeNull();

    cleanup();
    registerWorkbenchExtension({
      id: "enterprise-kb-pane",
      sidebarPanes: [
        {
          id: "kb-nav",
          matchPath: (p) => p === "/knowledge" || p.startsWith("/knowledge/"),
          render: () => <div data-testid="enterprise-kb-sidebar">KB Sidebar</div>,
        },
      ],
    });
    renderSidebar("idle", {}, "/knowledge");
    expect(screen.getByTestId("shell-sidebar-body").getAttribute("data-rail-only")).toBeNull();
    expect(screen.getByTestId("shell-docked-pane")).toBeTruthy();
    expect(screen.getByTestId("enterprise-kb-sidebar")).toBeTruthy();
    expect(screen.getByTestId("shell-brand-header")).toBeTruthy();

    // Extension overriding /knowledge route WITHOUT sidebarPanes must NOT collapse to rail-only
    cleanup();
    __resetWorkbenchExtensionsForTests();
    registerWorkbenchExtension({
      id: "enterprise-kb-route-only",
      routes: [{ path: "/knowledge", element: <div>enterprise kb route</div> }],
    });
    renderSidebar("idle", {}, "/knowledge");
    expect(screen.getByTestId("shell-sidebar-body").getAttribute("data-rail-only")).toBeNull();
    expect(screen.getByTestId("shell-docked-pane")).toBeTruthy();
    expect(screen.getByTestId("shell-brand-header")).toBeTruthy();
  });

  it("hides dockedPane and brand header in rail-only mode on /kanban and /kanban/*, highlights 看板 exclusively, and restores dual-rail on navigation", () => {
    setPlatformEnv({
      platform: "tauri",
      navigatorPlatform: "MacIntel",
      userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
    });

    for (const route of ["/kanban", "/kanban/board-1"]) {
      cleanup();
      renderSidebar("idle", {}, route);
      expect(screen.getByTestId("workbench-rail-nav")).toBeTruthy();
      expect(screen.getByTestId("shell-sidebar-body").getAttribute("data-rail-only")).toBe("true");
      expect(screen.getByTestId("shell-sidebar-top-strip").getAttribute("data-rail-only")).toBe("true");
      expect(screen.queryByTestId("shell-brand-header")).toBeNull();
      expect(screen.queryByTestId("shell-docked-pane")).toBeNull();
      expect(screen.queryByTestId("mock-workbench-sidebar")).toBeNull();

      const kanbanBtn = screen.getByRole("button", { name: "看板" });
      expect(kanbanBtn.getAttribute("data-active")).toBe("true");
      expect(kanbanBtn.getAttribute("aria-current")).toBe("page");
      expect(screen.getByRole("button", { name: "对话" }).getAttribute("data-active")).toBeNull();
      expect(screen.getByRole("button", { name: "记忆星图" }).getAttribute("data-active")).toBeNull();
    }

    // Navigating / -> /kanban -> / -> /agents -> /kanban keeps highlights and rail-only state clean
    cleanup();
    renderSidebar("idle", {}, "/");
    expect(screen.getByTestId("shell-docked-pane")).toBeTruthy();
    expect(screen.getByTestId("shell-brand-header")).toBeTruthy();
    expect(screen.getByRole("button", { name: "对话" }).getAttribute("data-active")).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "看板" }));
    expect(screen.getByTestId("location").textContent).toBe("/kanban");
    expect(screen.getByTestId("shell-sidebar-body").getAttribute("data-rail-only")).toBe("true");
    expect(screen.queryByTestId("shell-docked-pane")).toBeNull();
    expect(screen.getByRole("button", { name: "看板" }).getAttribute("aria-current")).toBe("page");

    fireEvent.click(screen.getByRole("button", { name: "对话" }));
    expect(screen.getByTestId("location").textContent).toBe("/");
    expect(screen.getByTestId("shell-sidebar-body").getAttribute("data-rail-only")).toBeNull();
    expect(screen.getByTestId("shell-docked-pane")).toBeTruthy();
    expect(screen.getByTestId("shell-brand-header")).toBeTruthy();
    expect(screen.getByRole("button", { name: "对话" }).getAttribute("data-active")).toBe("true");
    expect(screen.getByRole("button", { name: "看板" }).getAttribute("data-active")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "智能体" }));
    expect(screen.getByTestId("location").textContent).toBe("/agents");
    expect(screen.getByTestId("shell-docked-pane")).toBeTruthy();
    expect(screen.getByRole("button", { name: "智能体" }).getAttribute("data-active")).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "看板" }));
    expect(screen.getByTestId("location").textContent).toBe("/kanban");
    expect(screen.getByTestId("shell-sidebar-body").getAttribute("data-rail-only")).toBe("true");
    expect(screen.queryByTestId("shell-docked-pane")).toBeNull();
    expect(screen.getByRole("button", { name: "看板" }).getAttribute("data-active")).toBe("true");
    expect(screen.getByRole("button", { name: "智能体" }).getAttribute("data-active")).toBeNull();

    // Regular dual-rail routes remain unchanged
    for (const route of ["/artifacts", "/capabilities", "/groups"]) {
      cleanup();
      renderSidebar("idle", {}, route);
      expect(screen.getByTestId("shell-sidebar-body").getAttribute("data-rail-only")).toBeNull();
      expect(screen.getByTestId("shell-docked-pane")).toBeTruthy();
      expect(screen.getByTestId("shell-brand-header")).toBeTruthy();
    }

    // Extension sidebarPane attempting to match reserved /kanban cannot override rail-only mode
    cleanup();
    registerWorkbenchExtension({
      id: "kanban-pane-override-attempt",
      sidebarPanes: [
        {
          id: "kb-pane",
          matchPath: (p) => p === "/kanban" || p.startsWith("/kanban/"),
          render: () => <div data-testid="ext-kanban-sidebar">ext</div>,
        },
      ],
    });
    renderSidebar("idle", {}, "/kanban");
    expect(screen.getByTestId("shell-sidebar-body").getAttribute("data-rail-only")).toBe("true");
    expect(screen.queryByTestId("shell-docked-pane")).toBeNull();
    expect(screen.queryByTestId("ext-kanban-sidebar")).toBeNull();
  });

  it("keeps 智能体 active when navigating to /tasks/:id with railView=agents state", () => {
    mocks.updateState = {
      ...INITIAL_UPDATE_STATE,
      currentVersion: "1.0.9",
      phase: "idle",
    };
    render(
      <MemoryRouter
        initialEntries={[
          { pathname: "/tasks/bot-memo-2", search: "?profile=memo", state: { railView: "agents" } },
        ]}
      >
        <AppSidebar />
      </MemoryRouter>,
    );
    expect(screen.getByRole("button", { name: "智能体" }).getAttribute("data-active")).toBe("true");
    expect(screen.getByRole("button", { name: "对话" }).getAttribute("data-active")).toBeNull();
  });
});
