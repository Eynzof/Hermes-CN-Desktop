// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { acceptSoftwareUpdateState, INITIAL_UPDATE_STATE } from "@/lib/software-update";
import {
  ADVANCED_ITEMS,
  ADVANCED_SECTIONS,
  AdvancedSidebar,
} from "./advanced-sidebar";

const statusMock = vi.hoisted(() => ({
  data: { version: "1.0.7", gateway_state: "running" } as { version?: string; gateway_state?: string } | undefined,
  isError: false,
}));

vi.mock("@/hooks/use-status", () => ({
  useStatus: () => ({
    data: statusMock.data,
    isError: statusMock.isError,
  }),
}));

beforeEach(() => {
  statusMock.data = { version: "1.0.7", gateway_state: "running" };
  statusMock.isError = false;
  acceptSoftwareUpdateState(INITIAL_UPDATE_STATE);
});

afterEach(() => {
  cleanup();
  acceptSoftwareUpdateState(INITIAL_UPDATE_STATE);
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

describe("AdvancedSidebar 14 -> 5 reorganization", () => {
  it("renders exactly 2 sections and 5 items with no duplicate 配置 and no bare English Debug", () => {
    expect(ADVANCED_SECTIONS.map((sec) => sec.label)).toEqual(["设置", "观测与维护"]);
    expect(ADVANCED_ITEMS.map((item) => [item.label, item.path])).toEqual([
      ["偏好设置", "/common"],
      ["引擎与连接", "/connection"],
      ["数据分析", "/analytics"],
      ["诊断与日志", "/health"],
      ["更新与关于", "/updates"],
    ]);

    renderSidebar("/common");
    const labels = screen.getAllByRole("button").map((btn) => btn.textContent?.trim());
    expect(labels).toEqual(["偏好设置", "引擎与连接", "数据分析", "诊断与日志", "更新与关于"]);
    expect(labels).not.toContain("配置");
    expect(labels).not.toContain("Debug");
  });

  it.each<[string, string]>([
    ["/common", "偏好设置"],
    ["/theme", "偏好设置"],
    ["/notifications", "偏好设置"],
    ["/security", "偏好设置"],
    ["/connection", "引擎与连接"],
    ["/background", "引擎与连接"],
    ["/kernel", "引擎与连接"],
    ["/config", "引擎与连接"],
    ["/env-vars", "引擎与连接"],
    ["/analytics", "数据分析"],
    ["/health", "诊断与日志"],
    ["/env", "诊断与日志"],
    ["/logs", "诊断与日志"],
    ["/debug", "诊断与日志"],
    ["/console", "诊断与日志"],
    ["/updates", "更新与关于"],
    ["/about", "更新与关于"],
  ])("highlights parent hub item for child route %s -> %s", (route, expectedLabel) => {
    renderSidebar(route);
    const activeBtn = screen.getByRole("button", { name: expectedLabel });
    expect(activeBtn.getAttribute("data-active")).toBe("true");
    const otherActive = screen
      .getAllByRole("button")
      .filter((btn) => btn !== activeBtn && btn.getAttribute("data-active") === "true");
    expect(otherActive).toHaveLength(0);
  });

  it("shows trailing diagnostics dot on error and version pill when an update is available", () => {
    statusMock.isError = true;
    acceptSoftwareUpdateState({
      ...INITIAL_UPDATE_STATE,
      phase: "available",
      targets: [
        {
          kind: "app",
          currentVersion: "1.0.7",
          version: "1.0.8",
          notes: "新版本",
          publishedAt: null,
          size: 1024,
        },
      ],
    });

    renderSidebar("/common", true);
    expect(screen.getByTestId("sidebar-diagnostics-status-dot").getAttribute("data-tone")).toBe("error");
    expect(screen.getByTestId("sidebar-update-badge").textContent).toBe("v1.0.8");
  });
});
