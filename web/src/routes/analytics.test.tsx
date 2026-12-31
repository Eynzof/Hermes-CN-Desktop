// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { AnalyticsResponse } from "@hermes/protocol";
import { EXPECTED_BACKEND_VERSION, versionLabel } from "@/lib/build-info";

interface MockQueryState {
  data: AnalyticsResponse | undefined;
  isLoading: boolean;
  isFetching: boolean;
  isError: boolean;
  error: unknown;
  dataUpdatedAt: number;
  refetch: ReturnType<typeof vi.fn>;
}

let analyticsQuery: MockQueryState;
let analyticsCalls: Array<[number | undefined, string | null | undefined]> = [];
let activeProfileName = "default";
let mockProfiles: Array<{ name: string }> = [];
let statusData: { version?: string } | undefined;
let runtimeInfoData: { current?: { runtimeVersion?: string; kernelVersion?: string } } | undefined;
let managedMode = true;

vi.mock("@/hooks/use-analytics", () => ({
  useAnalytics: (days?: number, profile?: string | null) => {
    analyticsCalls.push([days, profile]);
    return analyticsQuery;
  },
}));

vi.mock("@/hooks/use-profiles", () => ({
  useActiveProfileName: () => activeProfileName,
  useProfiles: () => ({ data: mockProfiles }),
}));

vi.mock("@/hooks/use-status", () => ({
  useStatus: () => ({ data: statusData }),
}));

vi.mock("@/hooks/use-runtime-update", () => ({
  useRuntimeInfo: () => ({ data: runtimeInfoData }),
}));

vi.mock("@/lib/runtime", () => ({
  runtime: {
    isManaged: () => managedMode,
    platform: "tauri",
  },
}));

vi.mock("@/lib/ui-store", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/ui-store")>();
  return {
    ...actual,
    getUiTurnStatsWindow: vi.fn(async () => []),
  };
});

vi.mock("@/lib/version-check", () => ({
  getVersionCheckState: () => ({ kind: "ok", backendVersion: statusData?.version ?? EXPECTED_BACKEND_VERSION }),
}));

import { AnalyticsRoute } from "./analytics";

function renderAnalytics() {
  return render(
    <MemoryRouter initialEntries={["/analytics"]}>
      <Routes>
        <Route path="/analytics" element={<AnalyticsRoute />} />
        <Route path="/kernel" element={<div data-testid="kernel-page">内核管理页</div>} />
        <Route path="/tasks/:taskId" element={<div data-testid="task-detail">对话详情页</div>} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  managedMode = true;
  analyticsCalls = [];
  activeProfileName = "default";
  mockProfiles = [];
  statusData = { version: EXPECTED_BACKEND_VERSION };
  runtimeInfoData = { current: { runtimeVersion: `${EXPECTED_BACKEND_VERSION}-cn.13`, kernelVersion: EXPECTED_BACKEND_VERSION } };
  analyticsQuery = {
    data: undefined,
    isLoading: false,
    isFetching: false,
    isError: false,
    error: null,
    dataUpdatedAt: 1,
    refetch: vi.fn(),
  };
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("AnalyticsRoute", () => {
  it("renders full analytics panels including top sessions and navigates on row click", () => {
    analyticsQuery.data = AnalyticsResponse.parse({
      daily: [
        {
          day: "2026-12-24",
          input_tokens: 1200,
          output_tokens: 800,
          cache_read_tokens: 300,
          cache_write_tokens: 150,
          reasoning_tokens: 50,
          sessions: 2,
          api_calls: 6,
        },
      ],
      by_model: [
        {
          model: "deepseek-v4-flash",
          provider: "deepseek",
          input_tokens: 1200,
          output_tokens: 800,
          cache_read_tokens: 300,
          cache_write_tokens: 150,
          reasoning_tokens: 50,
          sessions: 2,
          api_calls: 6,
        },
      ],
      top_sessions: [
        {
          session_id: "sess-top-1",
          title: "核心契约对齐排查",
          model: "deepseek-v4-flash",
          provider: "deepseek",
          started_at: 1_798_000_000,
          ended_at: 1_798_000_600,
          input_tokens: 1200,
          output_tokens: 800,
          cache_read_tokens: 300,
          cache_write_tokens: 150,
          reasoning_tokens: 50,
          api_calls: 6,
        },
      ],
      totals: {
        total_input: 1200,
        total_output: 800,
        total_tokens: 2000,
        total_cache_read: 300,
        total_cache_write: 150,
        total_reasoning: 50,
        total_sessions: 2,
        total_api_calls: 6,
        avg_tokens_per_session: 1000,
      },
      comparison: {
        previous_totals: {
          total_input: 600,
          total_output: 400,
          total_tokens: 1000,
          total_cache_read: 100,
          total_cache_write: 50,
          total_reasoning: 0,
          total_sessions: 1,
          total_api_calls: 3,
          avg_tokens_per_session: 1000,
        },
      },
      period_days: 30,
      skills: {
        summary: {
          total_skill_loads: 0,
          total_skill_edits: 0,
          total_skill_actions: 0,
          distinct_skills_used: 0,
        },
        top_skills: [],
      },
    });

    renderAnalytics();

    expect(screen.getByText("核心契约对齐排查")).toBeTruthy();
    expect(screen.getAllByText("deepseek-v4-flash").length).toBeGreaterThan(0);
    expect(screen.queryByRole("alert")).toBeNull();

    fireEvent.click(screen.getByText("核心契约对齐排查"));
    expect(screen.getByTestId("task-detail")).toBeTruthy();
  });

  it("renders older 1.0.x kernel payloads without top_sessions using safe fallbacks", () => {
    analyticsQuery.data = AnalyticsResponse.parse({
      daily: [
        {
          day: "2026-12-24",
          input_tokens: 400,
          output_tokens: 100,
          cache_read_tokens: 20,
          reasoning_tokens: 0,
          sessions: 1,
          api_calls: 2,
        },
      ],
      by_model: [
        {
          model: "legacy-model",
          input_tokens: 400,
          output_tokens: 100,
          sessions: 1,
          api_calls: 2,
        },
      ],
      totals: {
        total_input: 400,
        total_output: 100,
        total_cache_read: 20,
        total_reasoning: 0,
        total_sessions: 1,
        total_api_calls: 2,
      },
      comparison: { previous_totals: {} },
      period_days: 30,
    });

    renderAnalytics();

    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("legacy-model")).toBeTruthy();
    expect(screen.getByText("还没有对话记录。")).toBeTruthy();
  });

  it("shows a contract mismatch error card without misreporting outdated kernel on current Core", () => {
    analyticsQuery.isError = true;
    analyticsQuery.error = Object.assign(new Error("Invalid analytics schema"), {
      name: "ZodError",
      issues: [
        { path: ["totals", "total_input"], code: "invalid_type", message: "Expected number, received string" },
      ],
    });

    renderAnalytics();

    const alert = screen.getByRole("alert");
    expect(alert.getAttribute("data-error-kind")).toBe("contract_mismatch");
    expect(screen.getByText("数据分析字段契约不匹配")).toBeTruthy();
    expect(screen.getByText(/并非内核版本过旧/)).toBeTruthy();
    expect(screen.getByText(/totals\.total_input/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "前往内核管理" })).toBeNull();
  });

  it("shows current/required kernel versions and navigates to /kernel when kernel is genuinely outdated", () => {
    statusData = { version: "0.23.6" };
    runtimeInfoData = { current: { runtimeVersion: "0.23.6-cn.8", kernelVersion: "0.23.6" } };
    analyticsQuery.isError = true;
    analyticsQuery.error = new Error('HTTP 404: {"detail":"Not Found"}');

    renderAnalytics();

    const alert = screen.getByRole("alert");
    expect(alert.getAttribute("data-error-kind")).toBe("outdated_kernel");
    expect(screen.getByText("内核版本过旧，无法读取统计数据")).toBeTruthy();
    expect(screen.getByText("v0.23.6-cn.8")).toBeTruthy();
    expect(screen.getByText(versionLabel(EXPECTED_BACKEND_VERSION))).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "前往内核管理" }));
    expect(screen.getByTestId("kernel-page")).toBeTruthy();
  });

  it("uses the remote server version instead of local managed runtime in external mode and retries on click", () => {
    managedMode = false;
    statusData = { version: "0.21.0" };
    runtimeInfoData = { current: { runtimeVersion: "1.0.3-cn.13", kernelVersion: "1.0.3" } };
    analyticsQuery.isError = true;
    analyticsQuery.error = new Error('HTTP 404: {"detail":"Not Found"}');

    renderAnalytics();

    const alert = screen.getByRole("alert");
    expect(alert.getAttribute("data-error-kind")).toBe("outdated_kernel");
    expect(screen.getByText("v0.21.0")).toBeTruthy();
    expect(screen.queryByText("v1.0.3-cn.13")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(analyticsQuery.refetch).toHaveBeenCalledTimes(1);
  });

  it("supports standard PageTabs with ?tab=performance URL sync", () => {
    analyticsQuery.data = AnalyticsResponse.parse({
      daily: [
        {
          day: "2026-12-24",
          input_tokens: 400,
          output_tokens: 100,
          cache_read_tokens: 20,
          reasoning_tokens: 0,
          sessions: 1,
          api_calls: 2,
        },
      ],
      by_model: [
        {
          model: "deepseek-v4-flash",
          input_tokens: 400,
          output_tokens: 100,
          sessions: 1,
          api_calls: 2,
        },
      ],
      totals: {
        total_input: 400,
        total_output: 100,
        total_cache_read: 20,
        total_reasoning: 0,
        total_sessions: 1,
        total_api_calls: 2,
      },
      comparison: { previous_totals: {} },
      period_days: 30,
    });

    render(
      <MemoryRouter initialEntries={["/analytics?tab=performance"]}>
        <Routes>
          <Route path="/analytics" element={<AnalyticsRoute />} />
        </Routes>
      </MemoryRouter>,
    );

    const overviewTab = screen.getByRole("tab", { name: "用量概览" });
    const perfTab = screen.getByRole("tab", { name: "性能指标" });
    expect(perfTab.getAttribute("aria-selected")).toBe("true");
    expect(overviewTab.getAttribute("aria-selected")).toBe("false");
    expect(screen.getByText("缓存命中率")).toBeTruthy();

    fireEvent.click(overviewTab);
    expect(overviewTab.getAttribute("aria-selected")).toBe("true");
    expect(perfTab.getAttribute("aria-selected")).toBe("false");
  });

  it("syncs ?tab=performance bidirectionally between AdvancedSidebar L3 items and AnalyticsRoute PageTabs", async () => {
    const { AdvancedSidebar } = await import("@/components/app-shell/advanced-sidebar");
    analyticsQuery.data = AnalyticsResponse.parse({
      daily: [{ day: "2026-12-24", input_tokens: 400, output_tokens: 100, cache_read_tokens: 20, reasoning_tokens: 0, sessions: 1, api_calls: 2 }],
      by_model: [{ model: "deepseek-v4-flash", input_tokens: 400, output_tokens: 100, sessions: 1, api_calls: 2 }],
      totals: { total_input: 400, total_output: 100, total_cache_read: 20, total_reasoning: 0, total_sessions: 1, total_api_calls: 2 },
      comparison: { previous_totals: {} },
      period_days: 30,
    });

    render(
      <MemoryRouter initialEntries={["/analytics"]}>
        <AdvancedSidebar />
        <Routes>
          <Route path="/analytics" element={<AnalyticsRoute />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(screen.getByRole("link", { name: "用量概览" }).getAttribute("data-active")).toBe("true");
    expect(screen.getByRole("tab", { name: "用量概览" }).getAttribute("aria-selected")).toBe("true");

    fireEvent.click(screen.getByRole("link", { name: "性能指标" }));
    expect(screen.getByRole("link", { name: "性能指标" }).getAttribute("data-active")).toBe("true");
    expect(screen.getByRole("tab", { name: "性能指标" }).getAttribute("aria-selected")).toBe("true");

    fireEvent.click(screen.getByRole("tab", { name: "用量概览" }));
    expect(screen.getByRole("link", { name: "用量概览" }).getAttribute("data-active")).toBe("true");
    expect(screen.getByRole("tab", { name: "用量概览" }).getAttribute("aria-selected")).toBe("true");
  });

  it("H307-2: shows active profile scope and profile switcher in multi-profile mode", () => {
    activeProfileName = "default";
    mockProfiles = [{ name: "default" }, { name: "chief-of-staff" }];
    analyticsQuery.data = AnalyticsResponse.parse({
      daily: [],
      by_model: [],
      totals: {
        total_input: 0,
        total_output: 0,
        total_tokens: 0,
        total_cache_read: 0,
        total_cache_write: 0,
        total_reasoning: 0,
        total_sessions: 0,
        total_api_calls: 0,
      },
      comparison: { previous_totals: {} },
      period_days: 30,
    });

    renderAnalytics();

    expect(screen.getByText(/统计范围：档案「默认档案」/)).toBeTruthy();
    const select = screen.getByLabelText("按档案筛选") as HTMLSelectElement;
    expect(select.value).toBe("default");
    expect(analyticsCalls.at(-1)).toEqual([30, "default"]);

    fireEvent.change(select, { target: { value: "chief-of-staff" } });
    expect(select.value).toBe("chief-of-staff");
    expect(screen.getByText(/统计范围：档案「chief-of-staff」/)).toBeTruthy();
    expect(analyticsCalls.at(-1)).toEqual([30, "chief-of-staff"]);
  });
});
