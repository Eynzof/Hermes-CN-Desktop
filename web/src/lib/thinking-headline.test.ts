import { describe, expect, it } from "vitest";
import {
  THINKING_HEADLINE_DWELL_MS,
  THINKING_HEADLINE_LOOKBACK,
  scoreThinkingSentence,
  thinkingHeadline,
} from "./thinking-headline";

describe("thinking-headline rule scoring (0 LLM calls)", () => {
  it("exports lookback=12 and positive dwell window", () => {
    expect(THINKING_HEADLINE_LOOKBACK).toBe(12);
    expect(THINKING_HEADLINE_DWELL_MS).toBeGreaterThanOrEqual(1000);
  });

  it("skips empty transition phrases and rule recitations, selecting root-cause / conclusion sentences", () => {
    const trace = [
      "按规则：绝对不能跳过边界检查。",
      "Per system prompt, I should verify the schema first.",
      "排查了连接重试和消息回放两处状态机。",
      "根因在于重连后游标没有按会话世代重置，导致丢消息。",
      "好的，接下来让我来写修复代码并跑测试。",
      "Let me write the edit now.",
    ].join("\n");

    const headline = thinkingHeadline(trace);
    expect(headline).toContain("根因在于重连后游标没有按会话世代重置");
    expect(headline).not.toContain("按规则");
    expect(headline).not.toContain("让我来写");
    expect(headline).not.toContain("Let me write");
  });

  it("only scores the last 12 candidate sentences when a newer finding exists in the tail window", () => {
    const earlyFinding = "结论是早期缓存结构有问题，需要彻底重构。";
    const fillerStatements = Array.from(
      { length: 12 },
      (_, idx) => `第 ${idx + 1} 步检查了模块接口参数与返回值对齐情况。`,
    );
    const trace = [earlyFinding, ...fillerStatements].join("\n");

    // All 12 tail statements are valid score=1 prose, so the early finding
    // outside the 12-sentence lookback window must not override them.
    const headline = thinkingHeadline(trace);
    expect(headline).toContain("第 12 步检查了模块接口参数与返回值对齐情况");
    expect(headline).not.toContain("早期缓存结构");
  });

  it("ignores fenced code blocks and preserves English findings with in-word apostrophes", () => {
    const trace = [
      "So the bug is that the user's session doesn't get restored on reconnect.",
      "```ts",
      "// 根因在于这行注释不能上标题",
      "const rootCause = true;",
      "```",
      "Let me run the tests.",
    ].join("\n");

    const headline = thinkingHeadline(trace);
    expect(headline).toContain("user's session doesn't get restored");
    expect(headline).not.toContain("这行注释不能上标题");
  });

  it("returns empty string for empty input, pure rule recitation, or pure empty transitions", () => {
    expect(thinkingHeadline("")).toBe("");
    expect(thinkingHeadline("   \n\n  ")).toBe("");
    expect(thinkingHeadline("好的。\n接下来让我来写代码。\nLet me edit now.")).toBe("");
    expect(thinkingHeadline("按规则：必须保持只读。\nThe instruction says do not skip tests.")).toBe("");
  });

  it("in live streaming mode skips incomplete trailing sentence fragments to avoid character-by-character jitter", () => {
    const streamingText = "正在排查 WebSocket 重连超时问题。\n接下来查看心跳";
    expect(thinkingHeadline(streamingText, { live: true })).toBe("正在排查 WebSocket 重连超时问题");
  });

  it("gives finding/conclusion > normal prose > side/question > transition > rule recitation", () => {
    const finding = scoreThinkingSentence("根因在于连接池未释放导致句柄泄漏");
    const prose = scoreThinkingSentence("检查了消息气泡组件的渲染逻辑与样式变量");
    const side = scoreThinkingSentence("另外还需要确认移动端宽度表现是否正常");
    const transition = scoreThinkingSentence("让我来写修改并运行测试");
    const rule = scoreThinkingSentence("按规则：修改前必须先核对权限边界");

    expect(finding).toBeGreaterThan(prose);
    expect(prose).toBeGreaterThan(side);
    expect(side).toBeGreaterThan(transition);
    expect(transition).toBeGreaterThan(rule);
  });
});


describe("thinking-headline R2 strict tail-12 & long single-line boundaries", () => {
  it("P2-5: returns empty when all last 12 sentences are empty transitions instead of resurrecting stale earlier findings", () => {
    const staleOpening = "结论是早期缓存结构有问题，需要彻底重构。";
    const twelveTransitions = Array.from(
      { length: 12 },
      (_, idx) => `好的，接下来让我来写第 ${idx + 1} 步代码。`,
    );
    expect(thinkingHeadline([staleOpening, ...twelveTransitions].join("\n"))).toBe("");
  });

  it("P2-5: retains complete trailing sentences on a single line exceeding 6,000 chars without newlines", () => {
    const longSingleLine =
      `${"前置推导过程非常冗长且没有换行，持续检查各个模块边界。".repeat(320)}根因在于重连状态机未重置游标。`;
    expect(longSingleLine.length).toBeGreaterThan(6000);
    expect(thinkingHeadline(longSingleLine)).toContain("根因在于重连状态机未重置游标");
  });

  it("P2-8: enforces strict tail-12 window in live streaming mode and skips chopped leading word on >6000-char single line without sentence boundary", () => {
    const staleFinding = "根因在于旧的连接池锁未释放。";
    const twelveTransitions = Array.from(
      { length: 12 },
      (_, idx) => `好的，接下来让我来写第 ${idx + 1} 步代码。`,
    );
    expect(thinkingHeadline([staleFinding, ...twelveTransitions].join("\n"), { live: true })).toBe("");

    // Single >6000-char line with no internal sentence boundary -> after slicing tail, skip chopped leading word
    const hugeNoPunct = `${"unbrokenword ".repeat(500)}root cause confirmed in cursor state`;
    expect(hugeNoPunct.length).toBeGreaterThan(6000);
    const extracted = thinkingHeadline(hugeNoPunct);
    expect(extracted).toBeTruthy();
    expect(extracted.startsWith("brokenword")).toBe(false);
    expect(extracted.startsWith("kenword")).toBe(false);
  });

  it("R4 P2-3: counts rejected short heading lines in the tail-12 window so settled mode matches live mode and does not resurrect stale findings", () => {
    const staleFinding = "根因在于旧的连接池锁未释放。";
    const twelveShortHeadings = Array.from({ length: 12 }, () => "## OK");
    const trace = [staleFinding, ...twelveShortHeadings].join("\n");
    expect(thinkingHeadline(trace, { live: true })).toBe("");
    expect(thinkingHeadline(trace, { live: false })).toBe("");
  });
});
