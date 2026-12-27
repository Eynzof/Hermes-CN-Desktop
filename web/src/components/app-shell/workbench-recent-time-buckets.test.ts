import { describe, expect, it } from "vitest";
import type { SessionSummary } from "@hermes/protocol";
import {
  computeRecentDayBreaks,
  formatRecentDayBucketLabel,
} from "./workbench-recent-time-buckets";

function sessionAt(id: string, date: Date): SessionSummary {
  const sec = Math.floor(date.getTime() / 1000);
  return {
    id,
    title: id,
    model: "claude-opus-5-6",
    started_at: sec - 60,
    ended_at: sec,
    last_active: sec,
    message_count: 2,
    input_tokens: 0,
    output_tokens: 0,
    estimated_cost_usd: null,
  };
}

describe("workbench-recent-time-buckets (Monoid-aligned)", () => {
  // Sunday 2026-12-27 18:00 local time
  const now = new Date(2026, 11, 27, 18, 0, 0);

  it("formats day buckets matching Monoid format_day_label (今天 / 昨天 / 星期X / M月D日)", () => {
    expect(formatRecentDayBucketLabel(new Date(2026, 11, 27, 9, 0, 0).getTime(), now)).toEqual({
      label: "今天",
      daysAgo: 0,
    });
    expect(formatRecentDayBucketLabel(new Date(2026, 11, 26, 23, 59, 0).getTime(), now)).toEqual({
      label: "昨天",
      daysAgo: 1,
    });
    // 2 days ago: Friday 2026-12-25
    expect(formatRecentDayBucketLabel(new Date(2026, 11, 25, 14, 0, 0).getTime(), now)).toEqual({
      label: "星期五",
      daysAgo: 2,
    });
    // 6 days ago: Monday 2026-12-21
    expect(formatRecentDayBucketLabel(new Date(2026, 11, 21, 10, 0, 0).getTime(), now)).toEqual({
      label: "星期一",
      daysAgo: 6,
    });
    // 7 days ago: 2026-12-20 -> month-day
    expect(formatRecentDayBucketLabel(new Date(2026, 11, 20, 10, 0, 0).getTime(), now)).toEqual({
      label: "12月20日",
      daysAgo: 7,
    });
    // Older month: 2026-11-03
    expect(formatRecentDayBucketLabel(new Date(2026, 10, 3, 15, 0, 0).getTime(), now)).toEqual({
      label: "11月3日",
      daysAgo: 54,
    });
  });

  it("omits 今天 heading at index 0 and inserts lightweight breaks for earlier days", () => {
    const sessions = [
      sessionAt("t1", new Date(2026, 11, 27, 17, 30, 0)),
      sessionAt("t2", new Date(2026, 11, 27, 10, 0, 0)),
      sessionAt("y1", new Date(2026, 11, 26, 22, 0, 0)),
      sessionAt("y2", new Date(2026, 11, 26, 9, 0, 0)),
      sessionAt("w1", new Date(2026, 11, 25, 16, 0, 0)),
      sessionAt("o1", new Date(2026, 11, 18, 11, 0, 0)),
    ];

    const breaks = computeRecentDayBreaks(sessions, now);
    expect(breaks.has(0)).toBe(false);
    expect(breaks.has(1)).toBe(false);
    expect(breaks.get(2)).toEqual({ index: 2, label: "昨天", daysAgo: 1 });
    expect(breaks.has(3)).toBe(false);
    expect(breaks.get(4)).toEqual({ index: 4, label: "星期五", daysAgo: 2 });
    expect(breaks.get(5)).toEqual({ index: 5, label: "12月18日", daysAgo: 9 });
  });

  it("shows 昨天 or older heading at index 0 when there are no sessions from today", () => {
    const sessions = [
      sessionAt("y1", new Date(2026, 11, 26, 20, 0, 0)),
      sessionAt("o1", new Date(2026, 11, 15, 11, 0, 0)),
    ];

    const breaks = computeRecentDayBreaks(sessions, now);
    expect(breaks.get(0)).toEqual({ index: 0, label: "昨天", daysAgo: 1 });
    expect(breaks.get(1)).toEqual({ index: 1, label: "12月15日", daysAgo: 12 });
  });
});
