// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  __resetRailNavOrderForTests,
  readPinnedRailShortcuts,
} from "@/lib/rail-nav-order";
import { acceptSoftwareUpdateState, INITIAL_UPDATE_STATE } from "@/lib/software-update";
import {
  ADVANCED_ITEMS,
  ADVANCED_SECTIONS,
  AdvancedSidebar,
} from "./advanced-sidebar";

const statusMock = vi.hoisted(() => ({
  data: { version: "1.0.9", gateway_state: "running" } as { version?: string; gateway_state?: string } | undefined,
  isError: false,
}));

vi.mock("@/hooks/use-status", () => ({
  useStatus: () => ({
    data: statusMock.data,
    isError: statusMock.isError,
  }),
}));

beforeEach(() => {
  statusMock.data = { version: "1.0.9", gateway_state: "running" };
  statusMock.isError = false;
  acceptSoftwareUpdateState(INITIAL_UPDATE_STATE);
  __resetRailNavOrderForTests();
});

afterEach(() => {
  cleanup();
  acceptSoftwareUpdateState(INITIAL_UPDATE_STATE);
  __resetRailNavOrderForTests();
});

function renderSidebar(initialPath: string, withQueryClient = false) {
  const tree = (
    <MemoryRouter initialEntries={[initialPath]}>
      <AdvancedSidebar />
    </MemoryRouter>
  );
  if (!withQueryClient) return render(tree);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{tree}</QueryClientProvider>);
}

describe("AdvancedSidebar H241 flattened 4-group 17-item IA", () => {
  it("renders all 4 groups and 17 flattened items directly visible with no hidden Level-3 hubs", () => {
    expect(ADVANCED_SECTIONS.map((sec) => sec.label)).toEqual([
      "偏好设置",
      "引擎与连接",
      "观测与诊断",
      "更新与关于",
    ]);
    expect(ADVANCED_ITEMS).toHaveLength(17);

    const { container } = renderSidebar("/common");
    const labels = Array.from(container.querySelectorAll("[data-sidebar-nav-item]")).map((el) =>
      el.textContent?.trim(),
    );
    expect(labels).toEqual([
      "常规",
      "外观",
      "通知",
      "安全与隐私",
      "连接与访问",
      "后台服务",
      "内核管理",
      "高级参数",
      "密钥与环境变量",
      "数据分析",
      "健康检查",
      "本机环境",
      "运行日志",
      "调试与排障",
      "命令行",
      "软件更新",
      "关于",
    ]);
  });

  it.each<[string, string]>([
    ["/common", "常规"],
    ["/theme", "外观"],
    ["/notifications", "通知"],
    ["/security", "安全与隐私"],
    ["/connection", "连接与访问"],
    ["/webapp-access", "连接与访问"],
    ["/external-access", "连接与访问"],
    ["/background", "后台服务"],
    ["/kernel", "内核管理"],
    ["/config", "高级参数"],
    ["/env-vars", "密钥与环境变量"],
    ["/analytics", "数据分析"],
    ["/health", "健康检查"],
    ["/env", "本机环境"],
    ["/logs", "运行日志"],
    ["/debug", "调试与排障"],
    ["/console", "命令行"],
    ["/updates", "软件更新"],
    ["/about", "关于"],
  ])("highlights the exact flattened sidebar item for route %s -> %s", (route, expectedLabel) => {
    const { container } = renderSidebar(route);
    const activeBtn = screen.getByRole("button", { name: expectedLabel });
    expect(activeBtn.getAttribute("data-active")).toBe("true");
    const otherActive = Array.from(
      container.querySelectorAll('[data-sidebar-nav-item][data-active="true"]'),
    ).filter((btn) => btn !== activeBtn);
    expect(otherActive).toHaveLength(0);
  });

  it("shows diagnostics dot on 健康检查 on error and version pill on 软件更新", () => {
    statusMock.isError = true;
    acceptSoftwareUpdateState({
      ...INITIAL_UPDATE_STATE,
      phase: "available",
      targets: [
        {
          kind: "app",
          currentVersion: "1.0.8",
          version: "1.0.9",
          notes: "新版本",
          publishedAt: null,
          size: 1024,
        },
      ],
    });

    renderSidebar("/common", true);
    expect(screen.getByTestId("sidebar-diagnostics-status-dot").getAttribute("data-tone")).toBe("error");
    expect(screen.getByTestId("sidebar-update-badge").textContent).toBe("v1.0.9");
  });

  it("allows pinning and unpinning any advanced item to Level-1 rail via pin button or context menu", () => {
    renderSidebar("/logs");
    const pinLogsBtn = screen.getByTestId("sidebar-pin-logs");
    expect(readPinnedRailShortcuts()).not.toContain("logs");

    fireEvent.click(pinLogsBtn);
    expect(readPinnedRailShortcuts()).toContain("logs");
    expect(pinLogsBtn.getAttribute("data-pinned")).toBe("true");

    fireEvent.contextMenu(screen.getByRole("button", { name: "运行日志" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "从左侧主栏取消固定" }));
    expect(readPinnedRailShortcuts()).not.toContain("logs");
  });

  it("auto-expands 连接与访问 subtree (连接目标/远程网页访问 only; 手机访问 moved to 配置) with independent icons and Monoid Collapsible", () => {
    const { container } = renderSidebar("/webapp-access");
    const subtree = screen.getByTestId("sidebar-subtree-connection");
    expect(subtree).toBeTruthy();

    const expected: Array<[string, string]> = [
      ["连接目标", "im-connect"],
      ["远程网页访问", "im-network"],
      ["外部工具接入", "nav-external"],
    ];
    expect(subtree.querySelectorAll("a")).toHaveLength(3);
    for (const [label, iconId] of expected) {
      const link = screen.getByRole("link", { name: label });
      expect(link.querySelector(`svg[data-hermes-icon="${iconId}"]`)).not.toBeNull();
    }
    expect(screen.queryByRole("link", { name: "手机访问" })).toBeNull();
    expect(screen.getByRole("button", { name: "连接与访问" }).getAttribute("title")).toBe(
      "内核连接目标与远程网页访问",
    );
    expect(screen.getByRole("link", { name: "远程网页访问" }).getAttribute("data-active")).toBe("true");
    expect(screen.getByRole("link", { name: "连接目标" }).getAttribute("data-active")).toBeNull();

    // Uses Monoid Collapsible (fold mode) and lockstep CollapsibleChevron
    const collapsible = subtree.closest<HTMLElement>('[data-collapsible="true"]');
    expect(collapsible?.getAttribute("data-mode")).toBe("fold");
    const expandBtn = screen.getByTestId("sidebar-expand-connection");
    expect(expandBtn.getAttribute("aria-expanded")).toBe("true");
    expect(expandBtn.querySelector('[data-collapsible-chevron="true"][data-lockstep="true"]')).not.toBeNull();

    fireEvent.click(expandBtn);
    expect(expandBtn.getAttribute("aria-expanded")).toBe("false");
    expect(container.querySelector('[data-testid="sidebar-subtree-connection"]')).toBeNull();

    // Visiting /mobile-access does not match 连接与访问 in AdvancedSidebar
    cleanup();
    const mobileView = renderSidebar("/mobile-access");
    expect(
      mobileView.container.querySelectorAll('[data-sidebar-nav-item][data-active="true"]'),
    ).toHaveLength(0);
    expect(screen.queryByTestId("sidebar-subtree-connection")).toBeNull();
  });

  it("auto-expands 数据分析 subtree (用量概览/性能指标) with ?tab=performance highlight and independent icons", () => {
    renderSidebar("/analytics?tab=performance");
    const subtree = screen.getByTestId("sidebar-subtree-analytics");
    expect(subtree).toBeTruthy();

    const overviewLink = screen.getByRole("link", { name: "用量概览" });
    const perfLink = screen.getByRole("link", { name: "性能指标" });
    expect(overviewLink.querySelector('svg[data-hermes-icon="sys-analytics"]')).not.toBeNull();
    expect(perfLink.querySelector('svg[data-hermes-icon="sys-gauge"]')).not.toBeNull();
    expect(perfLink.getAttribute("data-active")).toBe("true");
    expect(overviewLink.getAttribute("data-active")).toBeNull();

    cleanup();
    renderSidebar("/analytics");
    expect(screen.getByRole("link", { name: "用量概览" }).getAttribute("data-active")).toBe("true");
    expect(screen.getByRole("link", { name: "性能指标" }).getAttribute("data-active")).toBeNull();
  });
});
