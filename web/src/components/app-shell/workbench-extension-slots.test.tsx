// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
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
  useHasActiveKnowledgeRailSlot,
} from "./workbench-extension-slots";

function LocationEcho() {
  const { pathname } = useLocation();
  const knowledgeActive = useHasActiveKnowledgeRailSlot();
  return (
    <>
      <div data-testid="location">{pathname}</div>
      <div data-testid="knowledge-active">{String(knowledgeActive)}</div>
    </>
  );
}

describe("workbench-extension-slots", () => {
  afterEach(() => {
    cleanup();
    __resetWorkbenchExtensionsForTests();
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
    // Falls back to the earlier registered override when the last one is removed.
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

  it("renders banner slots and account slots in registration order", () => {
    registerWorkbenchExtension({
      id: "ext-1",
      bannerSlots: [{ id: "b1", render: () => <div data-testid="banner-1">B1</div> }],
      accountSlots: [{ id: "a1", render: () => <button type="button">A1</button> }],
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
  });

  it("wraps children with startup gates in registration order (first gate outermost)", () => {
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

    render(
      <WorkbenchStartupGates>
        <div data-testid="app-body">ready</div>
      </WorkbenchStartupGates>,
    );

    const outer = screen.getByTestId("gate-outer");
    const inner = screen.getByTestId("gate-inner");
    const body = screen.getByTestId("app-body");

    expect(outer.contains(inner)).toBe(true);
    expect(inner.contains(body)).toBe(true);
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
});
