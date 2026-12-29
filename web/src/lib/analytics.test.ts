import { describe, expect, it } from "vitest";
import type { AnalyticsResponse } from "@hermes/protocol";
import {
  analyticsContractErrorMessage,
  buildAnalyticsViewModel,
  buildAnalyticsPerformanceViewModel,
  describeAnalyticsError,
} from "./analytics";
import { EXPECTED_BACKEND_VERSION } from "./build-info";

function totals(overrides: Partial<AnalyticsResponse["totals"]> = {}): AnalyticsResponse["totals"] {
  return {
    total_input: 0,
    total_output: 0,
    total_tokens: 0,
    total_cache_read: 0,
    total_cache_write: 0,
    total_reasoning: 0,
    total_sessions: 0,
    total_api_calls: 0,
    avg_tokens_per_session: 0,
    ...overrides,
  };
}

function response(overrides: Partial<AnalyticsResponse> = {}): AnalyticsResponse {
  return {
    daily: [],
    by_model: [],
    top_sessions: [],
    totals: totals(),
    comparison: { previous_totals: totals() },
    period_days: 7,
    skills: {
      summary: {
        total_skill_loads: 0,
        total_skill_edits: 0,
        total_skill_actions: 0,
        distinct_skills_used: 0,
      },
      top_skills: [],
    },
    ...overrides,
  };
}

describe("buildAnalyticsViewModel", () => {
  it("fills daily points and computes KPI deltas", () => {
    const vm = buildAnalyticsViewModel(
      response({
        daily: [
          {
            day: "2026-06-05",
            input_tokens: 10,
            output_tokens: 5,
            cache_read_tokens: 1,
            cache_write_tokens: 0,
            reasoning_tokens: 2,
            sessions: 1,
            api_calls: 3,
          },
        ],
        totals: totals({ total_input: 10, total_output: 5, total_tokens: 15, total_sessions: 1, total_api_calls: 3 }),
        comparison: { previous_totals: totals({ total_tokens: 10, total_sessions: 2, total_api_calls: 1 }) },
      }),
      new Date("2026-06-07T12:00:00Z"),
    );

    expect(vm.daily).toHaveLength(7);
    expect(vm.daily.map((item) => item.day)).toContain("2026-06-05");
    expect(vm.daily.find((item) => item.day === "2026-06-05")?.totalTokens).toBe(15);
    expect(vm.kpis.find((item) => item.key === "tokens")?.changePercent).toBe(50);
    expect(vm.kpis.find((item) => item.key === "apiCalls")?.changePercent).toBe(200);
  });

  it("uses local calendar date keys so UTC+8 00:00-08:00 includes today's localtime SQLite bucket", () => {
    // Simulates 2026-06-08 02:30 Asia/Shanghai (UTC+8) = 2026-06-07T18:30:00Z.
    // Core SQLite `date(..., 'localtime')` emits `2026-06-08`, while UTC date is still `2026-06-07`.
    const utcMoment = new Date("2026-06-07T18:30:00.000Z");
    const localEarlyMorning = Object.assign(new Date(utcMoment.getTime()), {
      getFullYear: () => 2026,
      getMonth: () => 5, // June (0-indexed)
      getDate: () => 8,
    });

    const vm = buildAnalyticsViewModel(
      response({
        period_days: 7,
        daily: [
          {
            day: "2026-06-08",
            input_tokens: 120,
            output_tokens: 80,
            cache_read_tokens: 0,
            cache_write_tokens: 0,
            reasoning_tokens: 0,
            sessions: 2,
            api_calls: 4,
          },
        ],
        totals: totals({ total_input: 120, total_output: 80, total_tokens: 200, total_sessions: 2, total_api_calls: 4 }),
      }),
      localEarlyMorning,
    );

    expect(vm.daily).toHaveLength(7);
    expect(vm.daily[0]?.day).toBe("2026-06-02");
    expect(vm.daily[6]?.day).toBe("2026-06-08");
    expect(vm.daily[6]?.totalTokens).toBe(200);
    expect(vm.daily[6]?.sessions).toBe(2);
    expect(vm.daily[6]?.label).toBe("6/8");
  });

  it("sorts models by token volume and computes token share", () => {
    const vm = buildAnalyticsViewModel(response({
      totals: totals({ total_tokens: 300, total_sessions: 2 }),
      by_model: [
        {
          model: "small",
          provider: "p1",
          input_tokens: 100,
          output_tokens: 0,
          cache_read_tokens: 0,
          cache_write_tokens: 0,
          reasoning_tokens: 0,
          sessions: 1,
          api_calls: 1,
        },
        {
          model: "large",
          provider: "p2",
          input_tokens: 200,
          output_tokens: 0,
          cache_read_tokens: 0,
          cache_write_tokens: 0,
          reasoning_tokens: 0,
          sessions: 1,
          api_calls: 1,
        },
      ],
    }));

    expect(vm.models[0]?.model).toBe("large");
    expect(vm.models[0]?.share).toBeCloseTo(0.666, 2);
  });

  it("keeps model identities distinct when providers share a model name", () => {
    const sharedModel = {
      model: "shared",
      input_tokens: 100,
      output_tokens: 0,
      cache_read_tokens: 0,
      cache_write_tokens: 0,
      reasoning_tokens: 0,
      sessions: 1,
      api_calls: 1,
    };
    const vm = buildAnalyticsViewModel(response({
      totals: totals({ total_tokens: 200, total_sessions: 2 }),
      by_model: [
        { ...sharedModel, provider: "provider-a" },
        { ...sharedModel, provider: "provider-b" },
      ],
    }));

    expect(vm.models.map((model) => model.id)).toEqual([
      "provider-a:shared",
      "provider-b:shared",
    ]);
    expect(new Set(vm.models.map((model) => model.id)).size).toBe(2);
  });

  it("sorts top sessions by tokens then api calls", () => {
    const vm = buildAnalyticsViewModel(response({
      totals: totals({ total_tokens: 500, total_sessions: 2 }),
      top_sessions: [
        {
          session_id: "smaller",
          title: null,
          model: null,
          provider: "p",
          started_at: 1,
          ended_at: null,
          input_tokens: 100,
          output_tokens: 0,
          cache_read_tokens: 0,
          cache_write_tokens: 0,
          reasoning_tokens: 0,
          api_calls: 10,
        },
        {
          session_id: "larger",
          title: "Large",
          model: "m",
          provider: "p",
          started_at: 2,
          ended_at: null,
          input_tokens: 400,
          output_tokens: 0,
          cache_read_tokens: 0,
          cache_write_tokens: 0,
          reasoning_tokens: 0,
          api_calls: 1,
        },
      ],
    }));

    expect(vm.topSessions[0]?.sessionId).toBe("larger");
    expect(vm.topSessions[1]?.title).toBe("smaller");
  });

  it("classifies contract parse failures on a compatible kernel as contract_mismatch, not outdated kernel", () => {
    const zodLikeError = Object.assign(new Error("Invalid analytics payload"), {
      name: "ZodError",
      issues: [
        { path: ["daily", 0, "input_tokens"], code: "invalid_type", message: "Expected number, received string" },
      ],
    });

    const view = describeAnalyticsError(zodLikeError, {
      currentKernelVersion: EXPECTED_BACKEND_VERSION,
      desktopVersion: "1.0.6",
      versionCheckState: { kind: "ok", backendVersion: EXPECTED_BACKEND_VERSION },
    });

    expect(view.kind).toBe("contract_mismatch");
    expect(view.title).toBe("数据分析字段契约不匹配");
    expect(view.message).toContain("并非内核版本过旧");
    expect(view.detail).toContain("daily.0.input_tokens");
    expect(view.showKernelManagementAction).toBe(false);
    expect(analyticsContractErrorMessage(new Error("Required at top_sessions"), {
      currentKernelVersion: EXPECTED_BACKEND_VERSION,
      desktopVersion: "1.0.6",
      versionCheckState: { kind: "ok", backendVersion: EXPECTED_BACKEND_VERSION },
    })).not.toContain("请前往内核管理页");
  });

  it("classifies HTTP 404/501 from /api/analytics/usage as outdated_kernel with version metadata", () => {
    const view = describeAnalyticsError(new Error('HTTP 404: {"detail":"Not Found"}'), {
      currentKernelVersion: "0.23.6",
      desktopVersion: "1.0.6",
      versionCheckState: { kind: "ok", backendVersion: "0.23.6" },
    });

    expect(view.kind).toBe("outdated_kernel");
    expect(view.title).toContain("内核版本过旧");
    expect(view.message).toContain("HTTP 404");
    expect(view.currentKernelVersion).toBe("0.23.6");
    expect(view.requiredKernelVersion).toBe(EXPECTED_BACKEND_VERSION);
    expect(view.showKernelManagementAction).toBe(true);
  });

  it("classifies an actually incompatible kernel version as outdated_kernel", () => {
    const view = describeAnalyticsError(new Error("Required at daily"), {
      currentKernelVersion: "0.21.0",
      desktopVersion: "1.0.6",
      versionCheckState: {
        kind: "mismatch",
        backendVersion: "0.21.0",
        expectedVersion: "1.0.x",
        seriesMismatch: true,
      },
    });

    expect(view.kind).toBe("outdated_kernel");
    expect(view.currentKernelVersion).toBe("0.21.0");
    expect(view.requiredKernelVersion).toBe(EXPECTED_BACKEND_VERSION);
    expect(view.showKernelManagementAction).toBe(true);
  });

  it("classifies server 500/503 errors as request_error and extracts structured detail", () => {
    const view = describeAnalyticsError(
      new Error('HTTP 503: {"detail":{"error":"state_db_corrupt","message":"Session store is corrupt."}}'),
      {
        currentKernelVersion: EXPECTED_BACKEND_VERSION,
        desktopVersion: "1.0.6",
        versionCheckState: { kind: "ok", backendVersion: EXPECTED_BACKEND_VERSION },
      },
    );

    expect(view.kind).toBe("request_error");
    expect(view.title).toBe("数据分析加载失败");
    expect(view.message).toBe("Session store is corrupt.");
    expect(view.showKernelManagementAction).toBe(false);
  });
});

it("keeps zero output and excludes both cache buckets from estimated speed", () => {
  const stats = [0, undefined, -1, NaN, Infinity, 4].map((tokensOutput, index) => ({
    id: String(index), sessionId: String(index), tokensInput: 20, tokensTotal: 110,
    cacheRead: 70, cacheWrite: 10, durationMs: 1000, tokensOutput,
  }));
  const result = buildAnalyticsPerformanceViewModel(buildAnalyticsViewModel(response()), stats);
  expect(result.sessions.map((s) => s.outputTokens)).toEqual([10, 10, 10, 10, 4, 0]);
  expect(result.sessions.at(-1)?.tokPerSec).toBeNull();
  expect(result.speedSamples).toBe(5);
});
