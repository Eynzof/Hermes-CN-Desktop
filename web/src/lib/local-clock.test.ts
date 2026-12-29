import { describe, expect, it } from "vitest";
import {
  formatCumulativeWaitClock,
  formatLocalResetTime,
  formatRemainingDurationZh,
  parseTimestampMs,
} from "./local-clock";

describe("local-clock (H247 0.5)", () => {
  it("formats same-day reset timestamps as HH:MM in local timezone", () => {
    const now = new Date(2026, 11, 29, 10, 15, 0).getTime();
    const sameDayTarget = new Date(2026, 11, 29, 14, 5, 0).getTime();
    expect(formatLocalResetTime(sameDayTarget, now)).toBe("14:05");

    // Accepts Unix seconds too
    const sameDaySeconds = Math.floor(sameDayTarget / 1000);
    expect(formatLocalResetTime(sameDaySeconds, now)).toBe("14:05");

    // Accepts ISO string
    expect(formatLocalResetTime(new Date(sameDayTarget).toISOString(), now)).toBe("14:05");
  });

  it("formats cross-day reset timestamps as MM-DD HH:MM in local timezone", () => {
    const now = new Date(2026, 11, 29, 23, 30, 0).getTime();
    const nextDayTarget = new Date(2026, 11, 30, 1, 5, 0).getTime();
    expect(formatLocalResetTime(nextDayTarget, now)).toBe("12-30 01:05");

    const nextYearTarget = new Date(2027, 0, 2, 8, 9, 0).getTime();
    expect(formatLocalResetTime(nextYearTarget, now)).toBe("01-02 08:09");
  });

  it("handles invalid inputs safely and formats cumulative wait clocks and remaining durations", () => {
    expect(parseTimestampMs(null)).toBeNull();
    expect(parseTimestampMs("")).toBeNull();
    expect(parseTimestampMs("not-a-date")).toBeNull();
    expect(parseTimestampMs(0)).toBeNull();
    expect(parseTimestampMs(Number.NaN)).toBeNull();
    expect(parseTimestampMs(Number.POSITIVE_INFINITY)).toBeNull();
    expect(parseTimestampMs(Number.NEGATIVE_INFINITY)).toBeNull();
    expect(parseTimestampMs(-1)).toBeNull();
    expect(parseTimestampMs(-1_700_000_000_000)).toBeNull();
    expect(formatLocalResetTime("invalid")).toBeNull();
    expect(formatLocalResetTime(Number.NaN)).toBeNull();
    expect(formatLocalResetTime(Number.POSITIVE_INFINITY)).toBeNull();
    expect(formatLocalResetTime(-500)).toBeNull();

    expect(formatCumulativeWaitClock(0)).toBe("0:00");
    expect(formatCumulativeWaitClock(75_000)).toBe("1:15");
    expect(formatCumulativeWaitClock(3_665_000)).toBe("1:01:05");

    expect(formatRemainingDurationZh(45)).toBe("45 秒");
    expect(formatRemainingDurationZh(900)).toBe("15 分钟");
    expect(formatRemainingDurationZh(7_800)).toBe("2 小时 10 分钟");
    expect(formatRemainingDurationZh(97_200)).toBe("1 天 3 小时");
  });
});
