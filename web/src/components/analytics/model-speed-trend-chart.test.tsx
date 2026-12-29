// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { UiTurnStats } from "@/lib/ui-store";
import * as speedBuckets from "./speed-buckets";
import { buildSpeedTrendSeries } from "./speed-buckets";
import { ModelSpeedTrendChart } from "./model-speed-trend-chart";

afterEach(cleanup);

function makeSample(
  id: string,
  provider: string,
  model: string,
  tps: number,
  completedAt: number,
): UiTurnStats {
  return {
    id,
    sessionId: "s-1",
    provider,
    model,
    tokensOutput: Math.round(tps * 2),
    durationMs: 2_000,
    completedAt,
  };
}

describe("ModelSpeedTrendChart & speed-buckets (H247 0.4)", () => {
  const now = 1_800_000_000_000;
  const hour = 3_600_000;
  const minute = 60_000;

  it("leaves natural null gaps for empty buckets instead of plotting fake 0 or bridging across empty runs", () => {
    // Two separate active runs inside 24h separated by empty hours:
    // Run 1: bucket 4 & 5 (-20h, -19h)
    // Empty gap: buckets 6..19
    // Run 2: bucket 20 & 21 (-4h, -3h)
    // Empty gap: bucket 22 (-2h..-1h)
    // Isolated single point: bucket 23 (-10m)
    const rows: UiTurnStats[] = [
      makeSample("a1", "openai-codex", "gpt-6.3-astra", 50, now - 20 * hour + 10 * minute),
      makeSample("a2", "openai-codex", "gpt-6.3-astra", 60, now - 19 * hour + 10 * minute),
      makeSample("b1", "openai-codex", "gpt-6.3-astra", 40, now - 4 * hour + 10 * minute),
      makeSample("b2", "openai-codex", "gpt-6.3-astra", 45, now - 3 * hour + 10 * minute),
      makeSample("c1", "openai-codex", "gpt-6.3-astra", 80, now - 10 * minute),
    ];

    const series = buildSpeedTrendSeries(rows, "24h", "all", now);
    expect(series.buckets).toHaveLength(24);
    expect(series.buckets.filter((b) => b.medianTokPerSec === null).length).toBe(19);
    expect(series.buckets.every((b) => b.medianTokPerSec === null || b.medianTokPerSec > 0)).toBe(true);
    // 3 non-null segments: [2 buckets], [2 buckets], [1 isolated bucket]
    expect(series.segments).toHaveLength(3);
    expect(series.segments.map((seg) => seg.length)).toEqual([2, 2, 1]);

    render(<ModelSpeedTrendChart turnStats={rows} nowMs={now} />);

    // Only the 2 multi-point segments produce SVG <path> polylines (never bridging across gaps!)
    expect(screen.getAllByTestId("speed-trend-segment")).toHaveLength(2);
    // All 5 sampled buckets render interactive points, including the isolated single-bucket point
    expect(screen.getAllByTestId("speed-trend-point")).toHaveLength(5);
  });

  it("supports 6h / 24h / 7d window switching and per-model filtering", () => {
    const rows: UiTurnStats[] = [
      makeSample("1", "openai-codex", "gpt-6.3-astra", 62, now - 30 * minute),
      makeSample("2", "openai-codex", "gpt-6.3-astra", 58, now - 15 * minute),
      makeSample("3", "deepseek", "deepseek-chat", 22, now - 48 * hour),
      makeSample("4", "deepseek", "deepseek-chat", 24, now - 42 * hour),
    ];

    render(<ModelSpeedTrendChart turnStats={rows} nowMs={now} />);

    // Default 24h window: only the 2 recent samples fall in 24h
    expect(screen.getByTestId("speed-trend-median").textContent).toContain("60 tok/s");
    expect(screen.getByTestId("speed-trend-median").textContent).toContain("2 次采样");

    // Switch to 7d window: all 4 samples appear
    fireEvent.click(screen.getByRole("radio", { name: "7d" }));
    expect(screen.getByTestId("speed-trend-median").textContent).toContain("4 次采样");

    // Filter to deepseek-chat only
    const select = screen.getByLabelText("筛选速度趋势模型");
    fireEvent.change(select, { target: { value: "deepseek:deepseek-chat" } });
    expect(screen.getByTestId("speed-trend-median").textContent).toContain("23 tok/s");
    expect(screen.getByTestId("speed-trend-median").textContent).toContain("2 次采样");

    // Switch back to 6h for deepseek-chat -> empty state
    fireEvent.click(screen.getByRole("radio", { name: "6h" }));
    expect(screen.getByTestId("speed-trend-empty").textContent).toContain("最近 6h 内暂无输出速度采样");
  });

  it("does not recompute series or drift buckets when hovering points without explicit nowMs (P0-2)", () => {
    let clock = now;
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => clock);
    const buildSpy = vi.spyOn(speedBuckets, "buildSpeedTrendSeries");
    const rows: UiTurnStats[] = [
      makeSample("h1", "openai-codex", "gpt-6.3-astra", 52, now - 3 * hour + 10 * minute),
      makeSample("h2", "openai-codex", "gpt-6.3-astra", 74, now - 30 * minute),
    ];

    render(<ModelSpeedTrendChart turnStats={rows} />);
    const buildsAfterMount = buildSpy.mock.calls.length;
    const pointsBefore = screen.getAllByTestId("speed-trend-point");
    const firstBucketBefore = pointsBefore[0]?.getAttribute("data-bucket-index");
    const initialAria = pointsBefore[0]?.getAttribute("aria-label");

    // Advance wall clock by 5 hours and hover over the first point
    clock += 5 * hour;
    fireEvent.mouseEnter(pointsBefore[0]!);

    // Series must NOT be recomputed on hover and bucket index/range must stay anchored
    expect(buildSpy.mock.calls.length).toBe(buildsAfterMount);
    const pointsAfter = screen.getAllByTestId("speed-trend-point");
    expect(pointsAfter).toHaveLength(2);
    expect(pointsAfter[0]?.getAttribute("data-bucket-index")).toBe(firstBucketBefore);
    expect(pointsAfter[0]?.getAttribute("aria-label")).toBe(initialAria);
    expect(screen.getByTestId("speed-trend-inspector").textContent).toContain("52 tok/s");

    buildSpy.mockRestore();
    nowSpy.mockRestore();
  });

  it("includes end date in cross-day 7d bucket range labels (P2)", () => {
    const crossDayNow = new Date(2026, 11, 29, 3, 0, 0).getTime();
    const series = buildSpeedTrendSeries([], "7d", "all", crossDayNow);
    // Buckets are 6h wide anchored at 03:00 -> 21:00..03:00 buckets cross midnight!
    const crossMidnight = series.buckets.find((b) => {
      const sDay = new Date(b.startMs).getDate();
      const eDay = new Date(b.endMs).getDate();
      return sDay !== eDay;
    });
    expect(crossMidnight).toBeTruthy();
    expect(crossMidnight!.rangeLabel).toMatch(/^\d{2}-\d{2} \d{2}:\d{2}–\d{2}-\d{2} \d{2}:\d{2}$/);
  });
});
