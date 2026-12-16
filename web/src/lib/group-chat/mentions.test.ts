import { describe, expect, it } from "vitest";
import { activeMentionQuery, filterMentionTargets, insertMention, parseMentions, splitMentions } from "./mentions";

describe("parseMentions", () => {
  it("finds seated handles case-insensitively and @all/@everyone", () => {
    expect(parseMentions("@Alice 和 @bob 说说", ["alice", "bob", "carol"])).toEqual({
      handles: ["alice", "bob"],
      everyone: false,
    });
    expect(parseMentions("@all 大家好", ["alice"]).everyone).toBe(true);
    expect(parseMentions("@nobody 你好", ["alice"]).handles).toEqual([]);
  });
});

describe("activeMentionQuery", () => {
  it("detects an @ being typed at the caret", () => {
    expect(activeMentionQuery("你好 @al", 6)).toEqual({ start: 3, query: "al" });
    expect(activeMentionQuery("@", 1)).toEqual({ start: 0, query: "" });
    expect(activeMentionQuery("你好，@b", 5)).toEqual({ start: 3, query: "b" });
  });

  it("ignores e-mail addresses and finished mentions", () => {
    expect(activeMentionQuery("mail me at a@b", 14)).toBeNull();
    expect(activeMentionQuery("@alice 你好", 9)).toBeNull();
  });
});

describe("insertMention / filterMentionTargets", () => {
  it("replaces the partial @ with the handle and a trailing space", () => {
    expect(insertMention("你好 @al后面", 3, 6, "alice")).toEqual({ text: "你好 @alice 后面", caret: 10 });
    expect(insertMention("@a ok", 0, 2, "alice")).toEqual({ text: "@alice ok", caret: 7 });
  });

  it("matches handle prefixes and display names", () => {
    const targets = [
      { handle: "alice", label: "小爱" },
      { handle: "bob", label: "Bob" },
    ];
    expect(filterMentionTargets(targets, "")).toHaveLength(2);
    expect(filterMentionTargets(targets, "a").map((t) => t.handle)).toEqual(["alice"]);
    expect(filterMentionTargets(targets, "爱").map((t) => t.handle)).toEqual(["alice"]);
  });
});

describe("splitMentions", () => {
  it("highlights only seated handles and @all", () => {
    expect(splitMentions("嗨 @alice 和 @x，@all", ["alice"])).toEqual([
      { text: "嗨 ", mention: false },
      { text: "@alice", mention: true },
      { text: " 和 @x，", mention: false },
      { text: "@all", mention: true },
    ]);
  });
});
