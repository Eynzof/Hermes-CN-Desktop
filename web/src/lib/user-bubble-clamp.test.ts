import { describe, expect, it } from "vitest";
import {
  USER_BUBBLE_CLAMP_CHARS,
  USER_BUBBLE_CLAMP_LINES,
  countUserTextLines,
  formatUserClampToggleLabel,
  shouldClampUserText,
} from "./user-bubble-clamp";

describe("user-bubble-clamp boundaries", () => {
  it("exports the exact 16-line and 1,600-char thresholds", () => {
    expect(USER_BUBBLE_CLAMP_LINES).toBe(16);
    expect(USER_BUBBLE_CLAMP_CHARS).toBe(1600);
  });

  it("does not clamp empty text, 16 lines, or 1,600 chars", () => {
    expect(shouldClampUserText("")).toBe(false);
    expect(shouldClampUserText(undefined)).toBe(false);

    const exactly16Lines = Array.from({ length: 16 }, (_, i) => `第 ${i + 1} 行`).join("\n");
    expect(countUserTextLines(exactly16Lines)).toBe(16);
    expect(shouldClampUserText(exactly16Lines)).toBe(false);

    const exactly1600Chars = "测".repeat(1600);
    expect(shouldClampUserText(exactly1600Chars)).toBe(false);
  });

  it("clamps strictly above 16 lines or strictly above 1,600 chars (including CRLF)", () => {
    const seventeenLines = Array.from({ length: 17 }, (_, i) => `line ${i + 1}`).join("\n");
    expect(countUserTextLines(seventeenLines)).toBe(17);
    expect(shouldClampUserText(seventeenLines)).toBe(true);

    const seventeenCrlf = Array.from({ length: 17 }, (_, i) => `line ${i + 1}`).join("\r\n");
    expect(countUserTextLines(seventeenCrlf)).toBe(17);
    expect(shouldClampUserText(seventeenCrlf)).toBe(true);

    const chars1601 = "a".repeat(1601);
    expect(shouldClampUserText(chars1601)).toBe(true);
  });

  it("formats clear expand/collapse toggle labels", () => {
    const longLines = Array.from({ length: 24 }, (_, i) => `行 ${i + 1}`).join("\n");
    expect(formatUserClampToggleLabel(longLines, false)).toContain("展开全部");
    expect(formatUserClampToggleLabel(longLines, false)).toContain("24");
    expect(formatUserClampToggleLabel(longLines, true)).toBe("收起");

    const singleLongLine = "字".repeat(1800);
    expect(formatUserClampToggleLabel(singleLongLine, false)).toContain("展开全部");
    expect(formatUserClampToggleLabel(singleLongLine, false)).toContain("1800");
    expect(formatUserClampToggleLabel(singleLongLine, true)).toBe("收起");
  });
});


describe("user-bubble-clamp Unicode code-point counting (P2-6)", () => {
  it("counts emoji by Unicode code points instead of UTF-16 surrogate length", () => {
    const thousandEmoji = "😀".repeat(1000); // UTF-16 length = 2000, code points = 1000
    expect(thousandEmoji.length).toBe(2000);
    expect(shouldClampUserText(thousandEmoji)).toBe(false);

    const overLimitEmoji = "😀".repeat(1601);
    expect(shouldClampUserText(overLimitEmoji)).toBe(true);
    expect(formatUserClampToggleLabel(overLimitEmoji, false)).toContain("1601");
  });
});
