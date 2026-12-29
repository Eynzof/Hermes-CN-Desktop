import { describe, expect, it } from "vitest";
import {
  buildDailyExpr,
  buildIntervalExpr,
  buildOnceExpr,
  buildWeeklyExpr,
  catchUpToForm,
  computeNextRuns,
  formToCatchUp,
  formatPreviewRunTime,
  formatTimezoneLabel,
  parseScheduleForBuilder,
  summarizeCronExpression,
} from "./cron-schedule-preview";

describe("computeNextRuns", () => {
  const now = new Date("2026-12-30T00:15:00.000Z"); // 2026-12-30 08:15 Asia/Shanghai

  it("computes deterministic next 3 runs for interval expressions", () => {
    const res = computeNextRuns("every 30m", { now, timeZone: "Asia/Shanghai", count: 3 });
    expect(res.valid).toBe(true);
    if (!res.valid) return;
    expect(res.summary).toBe("每 30 分钟");
    expect(res.timezone).toBe("Asia/Shanghai");
    expect(res.timezoneLabel).toBe("Asia/Shanghai (GMT+8)");
    expect(res.nextRunCountdown).toBe("30 分钟后");
    expect(res.nextRuns.map((d) => d.toISOString())).toEqual([
      "2026-12-30T00:45:00.000Z",
      "2026-12-30T01:15:00.000Z",
      "2026-12-30T01:45:00.000Z",
    ]);
  });

  it("computes daily cron in the active timezone", () => {
    const res = computeNextRuns("0 9 * * *", { now, timeZone: "Asia/Shanghai", count: 3 });
    expect(res.valid).toBe(true);
    if (!res.valid) return;
    expect(res.summary).toBe("每天 09:00");
    expect(res.nextRunCountdown).toBe("45 分钟后");
    expect(res.nextRuns.map((d) => formatPreviewRunTime(d, "Asia/Shanghai"))).toEqual([
      "2026-12-30 09:00 周三",
      "2026-12-31 09:00 周四",
      "2027-01-01 09:00 周五",
    ]);

    const utcRes = computeNextRuns("0 9 * * *", { now, timeZone: "UTC", count: 3 });
    expect(utcRes.valid).toBe(true);
    if (!utcRes.valid) return;
    expect(utcRes.timezoneLabel).toBe("UTC (GMT+0)");
    expect(utcRes.nextRunCountdown).toBe("9 小时后");
    expect(utcRes.nextRuns[0]?.toISOString()).toBe("2026-12-30T09:00:00.000Z");
  });

  it("computes weekday, list, and named-weekday cron expressions", () => {
    const res = computeNextRuns("0 9 * * 1-5", {
      now: new Date("2027-01-01T02:00:00.000Z"), // Fri 10:00 CST -> skips Sat/Sun
      timeZone: "Asia/Shanghai",
      count: 3,
    });
    expect(res.valid).toBe(true);
    if (!res.valid) return;
    expect(res.summary).toBe("工作日 09:00");
    expect(res.nextRuns.map((d) => formatPreviewRunTime(d, "Asia/Shanghai"))).toEqual([
      "2027-01-04 09:00 周一",
      "2027-01-05 09:00 周二",
      "2027-01-06 09:00 周三",
    ]);

    const mwf = computeNextRuns("30 14 * * MON,WED,FRI", {
      now: new Date("2026-12-30T00:00:00.000Z"),
      timeZone: "UTC",
      count: 3,
    });
    expect(mwf.valid).toBe(true);
    if (!mwf.valid) return;
    expect(mwf.summary).toBe("每周一、三、五 14:30");
    expect(mwf.nextRuns.map((d) => d.toISOString())).toEqual([
      "2026-12-30T14:30:00.000Z",
      "2027-01-01T14:30:00.000Z",
      "2027-01-04T14:30:00.000Z",
    ]);
  });

  it("supports cron steps, ranges, aliases, and leap-day dates", () => {
    const step = computeNextRuns("*/15 9-10 * * *", { now, timeZone: "Asia/Shanghai", count: 3 });
    expect(step.valid).toBe(true);
    if (!step.valid) return;
    expect(step.nextRuns.map((d) => formatPreviewRunTime(d, "Asia/Shanghai"))).toEqual([
      "2026-12-30 09:00 周三",
      "2026-12-30 09:15 周三",
      "2026-12-30 09:30 周三",
    ]);

    const range = computeNextRuns("0 9-17/4 * * *", { now, timeZone: "Asia/Shanghai", count: 3 });
    expect(range.valid).toBe(true);
    if (!range.valid) return;
    expect(range.nextRuns.map((d) => formatPreviewRunTime(d, "Asia/Shanghai"))).toEqual([
      "2026-12-30 09:00 周三",
      "2026-12-30 13:00 周三",
      "2026-12-30 17:00 周三",
    ]);

    const leap = computeNextRuns("0 9 29 2 *", {
      now: new Date("2026-01-01T00:00:00.000Z"),
      timeZone: "UTC",
      count: 3,
    });
    expect(leap.valid).toBe(true);
    if (!leap.valid) return;
    expect(leap.nextRuns.map((d) => d.toISOString())).toEqual([
      "2028-02-29T09:00:00.000Z",
      "2032-02-29T09:00:00.000Z",
      "2036-02-29T09:00:00.000Z",
    ]);

    expect(summarizeCronExpression("@hourly")).toBe("每小时");
    expect(summarizeCronExpression("0 9 * * 1,3,5")).toBe("每周一、三、五 09:00");
  });

  it("handles future, naive, past, and invalid ISO one-shot schedules", () => {
    const future = computeNextRuns("2026-12-30T11:15:00+08:00", { now, timeZone: "Asia/Shanghai" });
    expect(future.valid).toBe(true);
    if (!future.valid) return;
    expect(future.nextRuns).toHaveLength(1);
    expect(future.nextRuns[0]?.toISOString()).toBe("2026-12-30T03:15:00.000Z");
    expect(future.nextRunCountdown).toBe("3 小时后");

    const naive = computeNextRuns("2026-12-30T10:00:00", { now, timeZone: "Asia/Shanghai" });
    expect(naive.valid).toBe(true);
    if (!naive.valid) return;
    expect(naive.nextRuns[0]?.toISOString()).toBe("2026-12-30T02:00:00.000Z");

    const past = computeNextRuns("2026-12-29T08:00:00+08:00", { now, timeZone: "Asia/Shanghai" });
    expect(past.valid).toBe(true);
    if (!past.valid) return;
    expect(past.nextRuns).toEqual([]);
    expect(past.nextRunCountdown).toBe("时间已过");

    const badDate = computeNextRuns("2026-02-31T09:00:00+08:00", { now, timeZone: "Asia/Shanghai" });
    expect(badDate.valid).toBe(false);
  });

  it("returns explicit validation errors for invalid and Core-rejected expressions", () => {
    for (const invalid of [
      "",
      "every 0m",
      "every 30s",
      "every 1w",
      "every 1.5h",
      "@daily",
      "@hourly",
      "@weekly",
      "once at 2026-12-30 09:00",
      "99 99 * * *",
      "0 9 * *",
      "0 9 5-2 * *",
      "0 9 31 2 *",
      "0 9 31 4 *",
      "not-a-schedule",
    ]) {
      const res = computeNextRuns(invalid, { now, timeZone: "Asia/Shanghai" });
      expect(res.valid, invalid).toBe(false);
      if (!res.valid) expect(res.error.length).toBeGreaterThan(0);
    }

    for (const bare of ["every minute", "every hour", "every day"]) {
      const res = computeNextRuns(bare, { now, timeZone: "Asia/Shanghai", count: 3 });
      expect(res.valid, bare).toBe(true);
    }
  });

  it("skips duplicate wall-clock minute on DST fall-back and stays stable on spring-forward", () => {
    const fallBack = computeNextRuns("30 1 * * *", {
      now: new Date("2026-10-31T12:00:00.000Z"),
      timeZone: "America/New_York",
      count: 3,
    });
    expect(fallBack.valid).toBe(true);
    if (!fallBack.valid) return;
    expect(fallBack.nextRuns.map((d) => formatPreviewRunTime(d, "America/New_York"))).toEqual([
      "2026-11-01 01:30 周日",
      "2026-11-02 01:30 周一",
      "2026-11-03 01:30 周二",
    ]);

    const springForward = computeNextRuns("30 2 * * *", {
      now: new Date("2026-03-07T12:00:00.000Z"),
      timeZone: "America/New_York",
      count: 3,
    });
    expect(springForward.valid).toBe(true);
    if (!springForward.valid) return;
    expect(springForward.nextRuns.map((d) => formatPreviewRunTime(d, "America/New_York"))).toEqual([
      "2026-03-09 02:30 周一",
      "2026-03-10 02:30 周二",
      "2026-03-11 02:30 周三",
    ]);
  });

  it("uses Vixie OR semantics when both DOM and DOW are restricted", () => {
    const res = computeNextRuns("0 9 1 * 1", {
      now: new Date("2027-01-01T00:00:00.000Z"), // Fri Jan 1, 2027
      timeZone: "UTC",
      count: 2,
    });
    expect(res.valid).toBe(true);
    if (!res.valid) return;
    expect(res.nextRuns.map((d) => formatPreviewRunTime(d, "UTC"))).toEqual([
      "2027-01-01 09:00 周五",
      "2027-01-04 09:00 周一",
    ]);
  });

  it("formats DST-aware timezone labels accurately", () => {
    expect(formatTimezoneLabel("America/New_York", new Date("2026-07-01T12:00:00Z"))).toBe("America/New_York (GMT-4)");
    expect(formatTimezoneLabel("America/New_York", new Date("2026-12-30T12:00:00Z"))).toBe("America/New_York (GMT-5)");
  });
});

describe("schedule builder parsing and round-tripping", () => {
  it("round-trips interval, daily, weekly, and once expressions", () => {
    expect(parseScheduleForBuilder("every 15m")).toEqual({ mode: "interval", value: 15, unit: "m" });
    expect(buildIntervalExpr(15, "m")).toBe("every 15m");
    expect(parseScheduleForBuilder("every 6h")).toEqual({ mode: "interval", value: 6, unit: "h" });
    expect(buildIntervalExpr(6, "h")).toBe("every 6h");

    expect(parseScheduleForBuilder("30 8 * * *")).toEqual({ mode: "daily", time: "08:30" });
    expect(buildDailyExpr("08:30")).toBe("30 8 * * *");

    expect(parseScheduleForBuilder("0 9 * * 1-5")).toEqual({
      mode: "weekly",
      weekdays: [1, 2, 3, 4, 5],
      time: "09:00",
    });
    expect(buildWeeklyExpr([1, 2, 3, 4, 5], "09:00")).toBe("0 9 * * 1-5");

    expect(parseScheduleForBuilder("0 10 * * 0,6")).toEqual({
      mode: "weekly",
      weekdays: [6, 0],
      time: "10:00",
    });
    expect(buildWeeklyExpr([6, 0], "10:00")).toBe("0 10 * * 0,6");

    expect(parseScheduleForBuilder("15 14 * * 1,3,5")).toEqual({
      mode: "weekly",
      weekdays: [1, 3, 5],
      time: "14:15",
    });
    expect(buildWeeklyExpr([5, 1, 3], "14:15")).toBe("15 14 * * 1,3,5");

    expect(parseScheduleForBuilder("2026-12-30T09:30:00+08:00", "Asia/Shanghai")).toEqual({
      mode: "once",
      date: "2026-12-30",
      time: "09:30",
      raw: "2026-12-30T09:30:00+08:00",
    });
    expect(buildOnceExpr("2026-12-30", "09:30", "Asia/Shanghai")).toBe("2026-12-30T09:30:00+08:00");
  });

  it("falls back gracefully to custom mode for complex expressions", () => {
    for (const expr of ["", "*/15 * * * *", "0 9-17/2 * 1,6 *", "45 6 15 * *", "@daily", "0 9 * * 0-6"]) {
      expect(parseScheduleForBuilder(expr)).toEqual({ mode: "custom", expr });
    }
  });

  it("maps tri-state catch_up values faithfully", () => {
    expect(catchUpToForm(true)).toBe("true");
    expect(catchUpToForm(false)).toBe("false");
    expect(catchUpToForm(null)).toBe("default");
    expect(catchUpToForm(undefined)).toBe("default");
    expect(formToCatchUp("true")).toBe(true);
    expect(formToCatchUp("false")).toBe(false);
    expect(formToCatchUp("default")).toBeNull();
  });
});
