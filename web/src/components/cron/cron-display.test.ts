import { describe, expect, it } from "vitest";
import type { CronJob } from "@hermes/protocol";
import { catchUpLabel, humanizeSchedule, lastStatusBadge, parseMissedRun, rawScheduleExpr } from "./cron-display";

function makeJob(overrides: Partial<CronJob> = {}): CronJob {
  return {
    id: "job-1",
    enabled: true,
    schedule: "0 8 * * *",
    ...overrides,
  };
}

describe("humanizeSchedule", () => {
  it("formats daily, weekday, weekend, weekly, and monthly 5-field cron expressions", () => {
    expect(humanizeSchedule("0 8 * * *")).toEqual({ label: "每天 08:00", raw: "0 8 * * *" });
    expect(humanizeSchedule("30 23 * * *")).toEqual({ label: "每天 23:30", raw: "30 23 * * *" });
    expect(humanizeSchedule("15 9 * * 1-5")).toEqual({ label: "工作日 09:15", raw: "15 9 * * 1-5" });
    expect(humanizeSchedule("0 10 * * 0,6")).toEqual({ label: "周末 10:00", raw: "0 10 * * 0,6" });
    expect(humanizeSchedule("0 10 * * 6,0")).toEqual({ label: "周末 10:00", raw: "0 10 * * 6,0" });
    expect(humanizeSchedule("5 14 * * 1")).toEqual({ label: "每周一 14:05", raw: "5 14 * * 1" });
    expect(humanizeSchedule("0 7 * * 0")).toEqual({ label: "每周日 07:00", raw: "0 7 * * 0" });
    expect(humanizeSchedule("0 7 * * 7")).toEqual({ label: "每周日 07:00", raw: "0 7 * * 7" });
    expect(humanizeSchedule("45 6 15 * *")).toEqual({ label: "每月 15 日 06:45", raw: "45 6 15 * *" });
    expect(humanizeSchedule("0 9 * * 1,3,5")).toEqual({ label: "每周一、三、五 09:00", raw: "0 9 * * 1,3,5" });
  });

  it("formats step cron expressions and hourly minutes", () => {
    expect(humanizeSchedule("*/15 * * * *")).toEqual({ label: "每 15 分钟", raw: "*/15 * * * *" });
    expect(humanizeSchedule("*/1 * * * *")).toEqual({ label: "每分钟", raw: "*/1 * * * *" });
    expect(humanizeSchedule("0 */2 * * *")).toEqual({ label: "每 2 小时", raw: "0 */2 * * *" });
    expect(humanizeSchedule("0 */1 * * *")).toEqual({ label: "每小时", raw: "0 */1 * * *" });
    expect(humanizeSchedule("20 * * * *")).toEqual({ label: "每小时 :20", raw: "20 * * * *" });
    expect(humanizeSchedule("* * * * *")).toEqual({ label: "每分钟", raw: "* * * * *" });
    expect(humanizeSchedule("00 */3 * * *")).toEqual({ label: "每 3 小时", raw: "00 */3 * * *" });
  });

  it("formats interval strings, keywords, and every_minutes / minutes objects", () => {
    expect(humanizeSchedule("every 30m")).toEqual({ label: "每 30 分钟", raw: "every 30m" });
    expect(humanizeSchedule("every 1h")).toEqual({ label: "每小时", raw: "every 1h" });
    expect(humanizeSchedule("every 12h")).toEqual({ label: "每 12 小时", raw: "every 12h" });
    expect(humanizeSchedule("every 1d")).toEqual({ label: "每天", raw: "every 1d" });
    expect(humanizeSchedule("every 2d")).toEqual({ label: "每 2 天", raw: "every 2d" });
    expect(humanizeSchedule("@daily")).toEqual({ label: "每天 00:00", raw: "@daily" });
    expect(humanizeSchedule("@hourly")).toEqual({ label: "每小时", raw: "@hourly" });
    expect(humanizeSchedule(makeJob({ schedule: { kind: "interval", every_minutes: 45 } }))).toEqual({
      label: "每 45 分钟",
      raw: "every 45m",
    });
    expect(humanizeSchedule(makeJob({ schedule: { kind: "interval", minutes: 20 } }))).toEqual({
      label: "每 20 分钟",
      raw: "every 20m",
    });
  });

  it("formats once schedules cleanly including run_at, once at prefix, and ISO strings", () => {
    const job = makeJob({
      schedule: { kind: "once", value: "2026-12-30T09:30:00" },
    });
    const result = humanizeSchedule(job);
    expect(result.label.startsWith("单次 · ")).toBe(true);
    expect(result.label).toContain("09:30");
    expect(result.raw).toBe("2026-12-30T09:30:00");

    const runAtJob = makeJob({
      schedule: { kind: "once", run_at: "2026-12-31T14:20:00" },
    });
    const runAtResult = humanizeSchedule(runAtJob);
    expect(runAtResult.label.startsWith("单次 · ")).toBe(true);
    expect(runAtResult.label).toContain("14:20");
    expect(runAtResult.raw).toBe("2026-12-31T14:20:00");
    expect(rawScheduleExpr(runAtJob)).toBe("2026-12-31T14:20:00");

    const prefixed = humanizeSchedule("once at 2026-12-30T08:15:00");
    expect(prefixed.label.startsWith("单次 · ")).toBe(true);
    expect(prefixed.label).toContain("08:15");
    expect(prefixed.raw).toBe("once at 2026-12-30T08:15:00");

    const iso = humanizeSchedule("2026-12-30T18:45:00");
    expect(iso.label.startsWith("单次 · ")).toBe(true);
    expect(iso.label).toContain("18:45");
    expect(iso.raw).toBe("2026-12-30T18:45:00");
  });

  it("falls back to raw expression for unsupported, complex, or malformed inputs", () => {
    expect(humanizeSchedule("0 9-17/2 * 1,6 *")).toEqual({ label: "0 9-17/2 * 1,6 *", raw: "0 9-17/2 * 1,6 *" });
    expect(humanizeSchedule("99 99 * * *")).toEqual({ label: "99 99 * * *", raw: "99 99 * * *" });
    expect(humanizeSchedule("custom rule")).toEqual({ label: "custom rule", raw: "custom rule" });
    expect(humanizeSchedule("")).toEqual({ label: "未设置", raw: "未设置" });
  });

  it("preserves raw expressions via rawScheduleExpr for edit round-tripping", () => {
    const job = makeJob({
      schedule_display: "0 8 * * *",
      schedule: { kind: "cron", expr: "0 8 * * *", display: "0 8 * * *" },
    });
    expect(rawScheduleExpr(job)).toBe("0 8 * * *");
    expect(humanizeSchedule(job)).toEqual({ label: "每天 08:00", raw: "0 8 * * *" });
    expect(rawScheduleExpr(makeJob({ schedule: null }))).toBe("未设置");

    const onceWithDisplay = makeJob({
      schedule: { kind: "once", run_at: "2026-12-30T11:00:00+09:00", display: "once at 2026-12-30 11:00" },
      schedule_display: "once at 2026-12-30 11:00",
    });
    expect(rawScheduleExpr(onceWithDisplay)).toBe("2026-12-30T11:00:00+09:00");

    const naturalPhraseCron = makeJob({
      schedule: { kind: "cron", expr: "0 9 * * 1" },
      schedule_display: "every monday 9am",
    });
    expect(rawScheduleExpr(naturalPhraseCron)).toBe("0 9 * * 1");
  });
});

describe("lastStatusBadge", () => {
  it("maps known last_status values to clean badges and returns null when unrun", () => {
    expect(lastStatusBadge(makeJob({ last_status: null }))).toBeNull();
    expect(lastStatusBadge(makeJob({ last_status: "ok" }))).toEqual({ label: "成功", tone: "success" });
    expect(lastStatusBadge(makeJob({ last_status: "success" }))).toEqual({ label: "成功", tone: "success" });
    expect(lastStatusBadge(makeJob({ last_status: "delivery_failed" }))).toEqual({ label: "投递失败", tone: "danger" });
    expect(lastStatusBadge(makeJob({ last_status: "error" }))).toEqual({ label: "失败", tone: "danger" });
    expect(lastStatusBadge(makeJob({ last_status: "cancelled" }))).toEqual({ label: "已取消", tone: "warning" });
    expect(lastStatusBadge(makeJob({ last_status: "missed" }))).toEqual({ label: "已错过", tone: "warning" });
    expect(lastStatusBadge(makeJob({ last_status: "blocked_config" }))).toEqual({ label: "被拦截", tone: "danger" });
  });
});

describe("catchUpLabel and parseMissedRun", () => {
  it("describes tri-state catch_up policy clearly", () => {
    expect(catchUpLabel({ catch_up: true, schedule: "0 9 * * *" })).toBe("离线错过时补跑一次");
    expect(catchUpLabel({ catch_up: false, schedule: "0 9 * * *" })).toBe("跳过错过的执行");
    expect(catchUpLabel({ catch_up: null, schedule: { kind: "once" } })).toBe("跟随默认（单次任务逾期跳过）");
    expect(catchUpLabel({ catch_up: undefined, grace_minutes: 30, schedule: "0 9 * * *" }))
      .toBe("跟随默认（超过 30 分钟跳过）");
    expect(catchUpLabel({ catch_up: undefined, schedule: "0 9 * * *" }))
      .toBe("跟随默认（周期任务合并补跑一次，单次任务跳过）");
  });

  it("parses Core missed ×N ledger reasons into calm Chinese explanations", () => {
    const skipped = parseMissedRun("missed ×3 (skipped, catch-up off; next run 2026-12-30T09:00:00+08:00)");
    expect(skipped).toMatchObject({ count: 3, capped: false, action: "skipped", badgeLabel: "错过 ×3", actionLabel: "已跳过" });
    expect(skipped?.explanation).toContain("离线期间错过 3 次，已跳过");

    const collapsed = parseMissedRun("missed ×2 (collapsed into one catch-up run)");
    expect(collapsed).toMatchObject({ count: 2, capped: false, action: "collapsed", badgeLabel: "错过 ×2", actionLabel: "已合并补跑" });

    expect(parseMissedRun("已离线")).toBeNull();
  });
});
