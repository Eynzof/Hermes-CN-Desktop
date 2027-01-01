// @vitest-environment jsdom
import { lazy } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  __resetWorkbenchExtensionsForTests,
  registerWorkbenchExtension,
} from "@/lib/workbench-extensions";
import { INITIAL_UPDATE_STATE } from "@/lib/software-update";

vi.mock("@/hooks/use-software-update", () => ({
  useSoftwareUpdate: () => ({
    state: INITIAL_UPDATE_STATE,
    supported: true,
  }),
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

import { AppSidebar } from "./app-sidebar";
import {
  WorkbenchAccountSlots,
  WorkbenchBannerSlots,
  WorkbenchKnowledgeRailSlot,
  WorkbenchStartupGates,
  isStandaloneKnowledgeRailOnly,
  isWorkbenchRailOnlyRoute,
  useHasActiveKnowledgeRailSlot,
  useIsWorkbenchExtensionActive,
} from "./workbench-extension-slots";

function LocationEcho() {
  const { pathname } = useLocation();
  const knowledgeActive = useHasActiveKnowledgeRailSlot();
  const extensionActive = useIsWorkbenchExtensionActive();
  return (
    <>
      <div data-testid="location">{pathname}</div>
      <div data-testid="knowledge-active">{String(knowledgeActive)}</div>
      <div data-testid="extension-active">{String(extensionActive)}</div>
    </>
  );
}

describe("workbench-extension-slots", () => {
  afterEach(() => {
    cleanup();
    __resetWorkbenchExtensionsForTests();
    vi.restoreAllMocks();
  });

  it("preserves Community defaults with zero extra nodes when no extensions are registered", () => {
    const railView = render(
      <MemoryRouter initialEntries={["/knowledge"]}>
        <WorkbenchKnowledgeRailSlot
          fallback={<div data-testid="community-fallback">知识库（研发中）</div>}
        />
        <LocationEcho />
      </MemoryRouter>,
    );
    expect(screen.getByTestId("community-fallback").textContent).toBe("知识库（研发中）");
    expect(railView.container.querySelector('[data-rail-extension="knowledge"]')).toBeNull();
    expect(screen.getByTestId("knowledge-active").textContent).toBe("false");
    expect(screen.getByTestId("extension-active").textContent).toBe("false");
    railView.unmount();

    const accountView = render(<WorkbenchAccountSlots />);
    expect(accountView.container.innerHTML).toBe("");
    accountView.unmount();

    const bannerView = render(<WorkbenchBannerSlots />);
    expect(bannerView.container.innerHTML).toBe("");
    bannerView.unmount();

    const gateView = render(
      <WorkbenchStartupGates>
        <div data-testid="direct-child">hello</div>
      </WorkbenchStartupGates>,
    );
    expect(gateView.container.children).toHaveLength(1);
    expect(gateView.container.firstElementChild?.getAttribute("data-testid")).toBe("direct-child");
    gateView.unmount();
  });

  it("activates knowledge rail button, navigates on click, handles active state, badge, disabled, and hidden", () => {
    registerWorkbenchExtension({
      id: "first-override",
      railSlots: {
        knowledge: {
          label: "旧入口",
          path: "/legacy-kb",
        },
      },
    });
    const disposeWinner = registerWorkbenchExtension({
      id: "second-override",
      railSlots: {
        knowledge: {
          path: "/knowledge",
          matchPaths: ["/docs"],
          badgeCount: () => 5,
        },
      },
    });

    render(
      <MemoryRouter initialEntries={["/"]}>
        <WorkbenchKnowledgeRailSlot
          fallback={<div data-testid="community-fallback">fallback</div>}
        />
        <Routes>
          <Route path="*" element={<LocationEcho />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(screen.queryByTestId("community-fallback")).toBeNull();
    const btn = screen.getByRole("button", { name: "知识库" });
    expect(btn.getAttribute("data-rail-extension")).toBe("knowledge");
    expect(btn.getAttribute("data-active")).toBeNull();
    expect(btn.getAttribute("aria-current")).toBeNull();
    expect(screen.getByTestId("rail-knowledge-extension-badge").textContent).toBe("5");
    expect(screen.getByTestId("knowledge-active").textContent).toBe("false");

    fireEvent.click(btn);
    expect(screen.getByTestId("location").textContent).toBe("/knowledge");
    expect(btn.getAttribute("data-active")).toBe("true");
    expect(btn.getAttribute("aria-current")).toBe("page");
    expect(screen.getByTestId("knowledge-active").textContent).toBe("true");

    act(() => {
      disposeWinner();
    });
    expect(screen.getByRole("button", { name: "旧入口" })).toBeTruthy();
  });

  it("supports custom onSelect, badge capping, segment-boundary active state, disabled, and hidden", () => {
    const onSelect = vi.fn((navigate: (path: string) => void) => navigate("/custom-entry"));
    registerWorkbenchExtension({
      id: "custom-knowledge",
      railSlots: {
        knowledge: {
          label: "文档",
          title: "打开文档",
          ariaLabel: "打开文档库",
          path: "/knowledge",
          matchPaths: ["/docs"],
          badgeCount: () => 120,
          onSelect,
        },
      },
    });

    render(
      <MemoryRouter initialEntries={["/knowledge-other"]}>
        <WorkbenchKnowledgeRailSlot fallback={<div data-testid="fallback" />} />
        <Routes>
          <Route path="*" element={<LocationEcho />} />
        </Routes>
      </MemoryRouter>,
    );

    const btn = screen.getByRole("button", { name: "打开文档库" });
    expect(btn.getAttribute("title")).toBe("打开文档");
    expect(btn.getAttribute("data-active")).toBeNull();
    expect(screen.getByTestId("knowledge-active").textContent).toBe("false");
    expect(screen.getByTestId("rail-knowledge-extension-badge").textContent).toBe("99+");

    fireEvent.click(btn);
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("location").textContent).toBe("/custom-entry");

    act(() => {
      registerWorkbenchExtension({
        id: "custom-knowledge",
        railSlots: {
          knowledge: {
            label: "文档",
            path: "/knowledge",
            disabled: () => true,
            onSelect,
            badgeCount: () => 0,
          },
        },
      });
    });

    const disabledBtn = screen.getByRole("button", { name: "文档" });
    expect(disabledBtn.hasAttribute("disabled")).toBe(true);
    expect(screen.queryByTestId("rail-knowledge-extension-badge")).toBeNull();
    fireEvent.click(disabledBtn);
    expect(onSelect).toHaveBeenCalledTimes(1);

    act(() => {
      registerWorkbenchExtension({
        id: "custom-knowledge",
        railSlots: {
          knowledge: {
            label: "文档",
            path: "/knowledge",
            hidden: () => true,
          },
        },
      });
    });

    expect(screen.queryByRole("button", { name: "文档" })).toBeNull();
    expect(screen.queryByTestId("fallback")).toBeNull();
    expect(screen.getByTestId("knowledge-active").textContent).toBe("false");
  });

  it("renders banner slots and account slots in registration order and isolates throwing slots", () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    registerWorkbenchExtension({
      id: "ext-1",
      bannerSlots: [
        { id: "b-bad", render: () => { throw new Error("banner boom"); } },
        { id: "b1", render: () => <div data-testid="banner-1">B1</div> },
      ],
      accountSlots: [
        { id: "a-bad", render: () => { throw new Error("account boom"); } },
        { id: "a1", render: () => <button type="button">A1</button> },
      ],
    });
    registerWorkbenchExtension({
      id: "ext-2",
      bannerSlots: [{ id: "b2", render: () => <div data-testid="banner-2">B2</div> }],
      accountSlots: [{ id: "a2", render: () => <button type="button">A2</button> }],
    });

    const banners = render(<WorkbenchBannerSlots />);
    expect(banners.container.textContent).toBe("B1B2");
    banners.unmount();

    const accounts = render(<WorkbenchAccountSlots />);
    expect(accounts.container.textContent).toBe("A1A2");
    accounts.unmount();
    consoleError.mockRestore();
  });

  it("wraps children with startup gates in registration order, isolates throwing gates, and suspends lazy gates cleanly", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    registerWorkbenchExtension({
      id: "ext-1",
      startupGates: [
        {
          id: "outer",
          render: (children) => <section data-testid="gate-outer">{children}</section>,
        },
      ],
    });
    registerWorkbenchExtension({
      id: "ext-2",
      startupGates: [
        {
          id: "inner",
          render: (children) => <section data-testid="gate-inner">{children}</section>,
        },
      ],
    });

    const orderedView = render(
      <MemoryRouter>
        <WorkbenchStartupGates>
          <div data-testid="app-body">ready</div>
        </WorkbenchStartupGates>
      </MemoryRouter>,
    );
    const outer = screen.getByTestId("gate-outer");
    const inner = screen.getByTestId("gate-inner");
    const body = screen.getByTestId("app-body");
    expect(outer.contains(inner)).toBe(true);
    expect(inner.contains(body)).toBe(true);
    orderedView.unmount();

    // Lazy startup gate shows route-loading fallback without crashing the app.
    __resetWorkbenchExtensionsForTests();
    let resolveGate!: (mod: { default: (props: { children: React.ReactNode }) => React.JSX.Element }) => void;
    const LazyGate = lazy(
      () =>
        new Promise<{ default: (props: { children: React.ReactNode }) => React.JSX.Element }>(
          (resolve) => {
            resolveGate = resolve;
          },
        ),
    );
    registerWorkbenchExtension({
      id: "lazy-gate-ext",
      startupGates: [
        {
          id: "lazy",
          render: (children) => <LazyGate>{children}</LazyGate>,
        },
      ],
    });

    const lazyView = render(
      <MemoryRouter>
        <WorkbenchStartupGates>
          <div data-testid="lazy-body">loaded</div>
        </WorkbenchStartupGates>
      </MemoryRouter>,
    );
    expect(lazyView.container.querySelector('[data-route-loading="true"]')).toBeTruthy();

    await act(async () => {
      resolveGate({
        default: ({ children }) => <div data-testid="lazy-resolved">{children}</div>,
      });
    });
    await waitFor(() => {
      expect(screen.getByTestId("lazy-resolved")).toBeTruthy();
      expect(screen.getByTestId("lazy-body").textContent).toBe("loaded");
    });
    lazyView.unmount();

    // Throwing startup gate is caught by local ErrorBoundary instead of crashing the tree.
    __resetWorkbenchExtensionsForTests();
    registerWorkbenchExtension({
      id: "broken-gate-ext",
      startupGates: [
        {
          id: "boom",
          render: () => {
            throw new Error("gate exploded");
          },
        },
      ],
    });

    const brokenView = render(
      <MemoryRouter>
        <WorkbenchStartupGates>
          <div data-testid="hidden-body">secret</div>
        </WorkbenchStartupGates>
      </MemoryRouter>,
    );
    expect(screen.queryByTestId("hidden-body")).toBeNull();
    expect(screen.getByText("gate exploded")).toBeTruthy();
    brokenView.unmount();
    consoleError.mockRestore();
  });

  it("suppresses chats fallback highlight on non-knowledge extension routes and hidden knowledge routes", () => {
    registerWorkbenchExtension({
      id: "account-and-hidden-kb",
      railSlots: {
        knowledge: {
          label: "知识库",
          path: "/knowledge",
          hidden: () => true,
        },
      },
      routes: [
        { path: "/account", element: <div>account</div> },
        { path: "/knowledge/*", element: <div>kb</div> },
      ],
    });

    const accountView = render(
      <MemoryRouter initialEntries={["/account"]}>
        <AppSidebar />
      </MemoryRouter>,
    );
    expect(screen.getByRole("button", { name: "对话" }).getAttribute("data-active")).toBeNull();
    accountView.unmount();

    const hiddenKbView = render(
      <MemoryRouter initialEntries={["/knowledge/doc-1"]}>
        <AppSidebar />
      </MemoryRouter>,
    );
    expect(screen.getByRole("button", { name: "对话" }).getAttribute("data-active")).toBeNull();
    hiddenKbView.unmount();
  });

  it("never lets extension sidebarPanes hijack built-in workbench routes and isolates pane/rail errors", () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    registerWorkbenchExtension({
      id: "aggressive-pane-ext",
      railSlots: {
        knowledge: {
          path: "/knowledge",
          badgeCount: () => {
            throw new Error("badge boom");
          },
        },
      },
      sidebarPanes: [
        {
          id: "match-all",
          matchPath: () => true,
          render: () => <div data-testid="hijack-pane">hijacked</div>,
        },
      ],
    });

    // On built-in workbench routes ("/" and "/agents"), WorkbenchSidebar must remain intact.
    const rootView = render(
      <MemoryRouter initialEntries={["/"]}>
        <AppSidebar />
      </MemoryRouter>,
    );
    expect(screen.getByTestId("mock-workbench-sidebar")).toBeTruthy();
    expect(screen.queryByTestId("hijack-pane")).toBeNull();
    // Throwing knowledge rail slot degrades cleanly to null instead of crashing rail.
    expect(rootView.container.querySelector('[data-rail-extension="knowledge"]')).toBeNull();
    expect(rootView.container.querySelector('[data-rail-placeholder="knowledge"]')).toBeNull();
    rootView.unmount();

    const agentsView = render(
      <MemoryRouter initialEntries={["/agents"]}>
        <AppSidebar />
      </MemoryRouter>,
    );
    expect(screen.getByTestId("mock-workbench-sidebar")).toBeTruthy();
    expect(screen.queryByTestId("hijack-pane")).toBeNull();
    agentsView.unmount();

    const mobileAccessView = render(
      <MemoryRouter initialEntries={["/mobile-access"]}>
        <AppSidebar />
      </MemoryRouter>,
    );
    expect(screen.getByTestId("mock-capability-sidebar")).toBeTruthy();
    expect(screen.queryByTestId("mock-advanced-sidebar")).toBeNull();
    expect(screen.queryByTestId("hijack-pane")).toBeNull();
    mobileAccessView.unmount();

    // On an extension route, a throwing sidebarPane degrades safely to WorkbenchSidebar.
    __resetWorkbenchExtensionsForTests();
    registerWorkbenchExtension({
      id: "broken-pane-ext",
      sidebarPanes: [
        {
          id: "throwing-matcher",
          matchPath: () => {
            throw new Error("match boom");
          },
          render: () => <div data-testid="never-pane" />,
        },
        {
          id: "throwing-render",
          matchPath: (p) => p.startsWith("/knowledge"),
          render: () => {
            throw new Error("pane render boom");
          },
        },
      ],
    });
    const brokenPaneView = render(
      <MemoryRouter initialEntries={["/knowledge"]}>
        <AppSidebar />
      </MemoryRouter>,
    );
    expect(screen.getByTestId("mock-workbench-sidebar")).toBeTruthy();
    brokenPaneView.unmount();
    consoleError.mockRestore();
  });

  it("mounts sidebarPanes, accountSlots, and rail override inside AppSidebar without keeping chats active", () => {
    registerWorkbenchExtension({
      id: "sample-shell-ext",
      railSlots: {
        knowledge: {
          label: "知识库",
          path: "/knowledge",
        },
      },
      sidebarPanes: [
        {
          id: "knowledge-pane",
          matchPath: (pathname) => pathname === "/knowledge" || pathname.startsWith("/knowledge/"),
          render: () => <div data-testid="ext-knowledge-pane">knowledge-sidebar</div>,
        },
      ],
      accountSlots: [
        {
          id: "account-entry",
          render: () => <button type="button" data-testid="ext-account-btn">账号</button>,
        },
      ],
    });

    render(
      <MemoryRouter initialEntries={["/knowledge/doc-1"]}>
        <AppSidebar />
      </MemoryRouter>,
    );

    expect(screen.getByTestId("ext-knowledge-pane")).toBeTruthy();
    expect(screen.queryByTestId("mock-workbench-sidebar")).toBeNull();
    expect(screen.getByTestId("ext-account-btn")).toBeTruthy();
    const knowledgeBtn = screen.getByRole("button", { name: "知识库" });
    const chatsBtn = screen.getByRole("button", { name: "对话" });
    expect(knowledgeBtn.getAttribute("data-rail-extension")).toBe("knowledge");
    expect(knowledgeBtn.getAttribute("data-active")).toBe("true");
    expect(chatsBtn.getAttribute("data-active")).toBeNull();
  });

  it("evaluates isWorkbenchRailOnlyRoute for /knowledge and /kanban while preserving isStandaloneKnowledgeRailOnly", () => {
    expect(isStandaloneKnowledgeRailOnly("/knowledge", null, [])).toBe(true);
    expect(isStandaloneKnowledgeRailOnly("/knowledge/doc-1", null, [])).toBe(true);
    expect(isStandaloneKnowledgeRailOnly("/knowledge", "workbench", [])).toBe(false);
    expect(isStandaloneKnowledgeRailOnly("/kanban", "workbench", [])).toBe(false);
    expect(isStandaloneKnowledgeRailOnly("/kanban", null, [])).toBe(false);

    expect(isWorkbenchRailOnlyRoute("/knowledge", null, [])).toBe(true);
    expect(isWorkbenchRailOnlyRoute("/knowledge/doc-1", null, [])).toBe(true);
    expect(isWorkbenchRailOnlyRoute("/knowledge", "workbench", [])).toBe(false);
    expect(isWorkbenchRailOnlyRoute("/kanban", "workbench", [])).toBe(true);
    expect(isWorkbenchRailOnlyRoute("/kanban/", "workbench", [])).toBe(true);
    expect(isWorkbenchRailOnlyRoute("/kanban/board-1", "workbench", [])).toBe(true);
    expect(isWorkbenchRailOnlyRoute("/kanban", null, [])).toBe(true);
    expect(isWorkbenchRailOnlyRoute("/kanban", "skills", [])).toBe(false);
    expect(isWorkbenchRailOnlyRoute("/kanban", "advanced", [])).toBe(false);
    expect(isWorkbenchRailOnlyRoute("/kanban-other", "workbench", [])).toBe(false);

    for (const p of ["/", "/artifacts", "/capabilities", "/agents", "/groups"]) {
      expect(isWorkbenchRailOnlyRoute(p, "workbench", [])).toBe(false);
      expect(isWorkbenchRailOnlyRoute(p, null, [])).toBe(false);
    }

    const kbExt = [
      {
        id: "ext-kb",
        sidebarPanes: [
          {
            id: "kb-pane",
            matchPath: (p: string) => p === "/knowledge" || p.startsWith("/knowledge/"),
            render: () => null,
          },
        ],
      },
    ];
    expect(isWorkbenchRailOnlyRoute("/knowledge", null, kbExt)).toBe(false);
  });
});
