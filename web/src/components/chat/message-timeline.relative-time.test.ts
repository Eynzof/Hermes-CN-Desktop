import { describe, expect, it } from "vitest";
import { formatRelativeTime } from "./message-timeline";

const NOW = new Date(2026, 11, 5, 15, 0, 0).getTime();

describe("formatRelativeTime (§3 消息头)", () => {
  it("says 刚刚 / N 分钟前 within the hour", () => {
    expect(formatRelativeTime(NOW - 20_000, NOW)).toBe("刚刚");
    expect(formatRelativeTime(NOW - 5 * 60_000, NOW)).toBe("5 分钟前");
  });

  it("falls back to a clock time, with 昨天 or the date for older messages", () => {
    expect(formatRelativeTime(new Date(2026, 11, 5, 9, 30).getTime(), NOW)).toMatch(/09:30$/);
    expect(formatRelativeTime(new Date(2026, 11, 4, 21, 5).getTime(), NOW)).toMatch(/^昨天 21:05$/);
    expect(formatRelativeTime(new Date(2026, 10, 30, 8, 0).getTime(), NOW)).toMatch(/^11月30日 08:00$/);
  });
});
