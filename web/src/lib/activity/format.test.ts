import { describe, expect, it } from "vitest";
import { formatClock, formatSpan, formatStepDuration, formatTokens } from "./format";

describe("formatSpan", () => {
  it.each([
    [0, "0 秒"],
    [999, "0 秒"],
    [21_000, "21 秒"],
    [60_000, "1 分"],
    [133_000, "2 分 13 秒"],
    [3_900_000, "1 小时 5 分"],
    [7_200_000, "2 小时"],
    [-5, "0 秒"],
    [Number.NaN, "0 秒"],
  ])("%d ms → %s", (ms, text) => {
    expect(formatSpan(ms)).toBe(text);
  });
});

describe("formatStepDuration", () => {
  it.each([
    [undefined, ""],
    [-1, ""],
    [40, "0.1 秒"],
    [400, "0.4 秒"],
    [3_240, "3.2 秒"],
    [21_000, "21 秒"],
    [125_000, "2 分 5 秒"],
  ])("%s → %s", (ms, text) => {
    expect(formatStepDuration(ms)).toBe(text);
  });
});

describe("formatClock", () => {
  it("月/日 时:分，本地时间，分钟补零", () => {
    expect(formatClock(new Date(2026, 11, 4, 13, 7).getTime())).toBe("12/4 13:07");
    expect(formatClock(new Date(2027, 0, 9, 8, 30).getTime())).toBe("1/9 08:30");
  });
});

describe("formatTokens", () => {
  it("uses K and M with at most one decimal", () => {
    expect(formatTokens(512)).toBe("512");
    expect(formatTokens(48213)).toBe("48.2K");
    expect(formatTokens(200000)).toBe("200K");
    expect(formatTokens(1203400)).toBe("1.2M");
    expect(formatTokens(88210)).toBe("88.2K");
    expect(formatTokens(Number.NaN)).toBe("—");
  });
});
