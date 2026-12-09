import { describe, expect, it } from "vitest";
import { collapseDiff, diffLines, diffStats } from "./line-diff";

describe("diffLines", () => {
  it("reports identical text as unchanged", () => {
    const lines = diffLines("a\nb", "a\nb");
    expect(lines.every((l) => l.type === "same")).toBe(true);
    expect(diffStats(lines)).toEqual({ added: 0, removed: 0 });
  });

  it("finds inserted, removed and changed lines with line numbers", () => {
    const lines = diffLines("# 人格\n直接\n简洁\n结尾", "# 人格\n温和\n简洁\n补充\n结尾");
    expect(lines.map((l) => `${l.type}:${l.text}`)).toEqual([
      "same:# 人格",
      "del:直接",
      "add:温和",
      "same:简洁",
      "add:补充",
      "same:结尾",
    ]);
    expect(diffStats(lines)).toEqual({ added: 2, removed: 1 });
    const added = lines.find((l) => l.text === "补充");
    expect(added?.newNo).toBe(4);
    expect(added?.oldNo).toBeUndefined();
  });

  it("handles empty sides and CRLF", () => {
    expect(diffStats(diffLines("", "a\nb"))).toEqual({ added: 2, removed: 0 });
    expect(diffStats(diffLines("a\r\nb", "a\nb"))).toEqual({ added: 0, removed: 0 });
  });
});

describe("collapseDiff", () => {
  it("collapses long unchanged runs but keeps context around changes", () => {
    const before = Array.from({ length: 20 }, (_, i) => `line ${i}`).join("\n");
    const after = before.replace("line 10", "LINE 10");
    const blocks = collapseDiff(diffLines(before, after), 2);
    expect(blocks.map((b) => b.kind)).toEqual(["collapsed", "lines", "collapsed"]);
    expect(blocks[0].kind === "collapsed" && blocks[0].count).toBe(8);
  });
});
