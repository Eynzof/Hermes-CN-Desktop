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
    ["/mobile-access", "连接与访问"],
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
});
