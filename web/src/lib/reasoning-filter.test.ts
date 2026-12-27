import { describe, expect, it } from "vitest";
import {
  isCliThinkingPlaceholder,
  normalizeCliThinkingProgress,
  normalizeReasoningText,
} from "./reasoning-filter";

describe("reasoning filter", () => {
  it("detects CLI spinner placeholders including Chinese locale thinking verbs", () => {
    const placeholder = "ಠ_ಠ deliberating... (⌐■_■) contemplating...";
    const zhPlaceholder = "ヽ(>∀<☆)☆ 头脑风暴...";

    expect(isCliThinkingPlaceholder(placeholder)).toBe(true);
    expect(normalizeCliThinkingProgress(placeholder)).toBe(placeholder);
    expect(normalizeReasoningText(placeholder)).toBe("");

    expect(isCliThinkingPlaceholder(zhPlaceholder)).toBe(true);
    expect(normalizeCliThinkingProgress(zhPlaceholder)).toBe(zhPlaceholder);
    expect(normalizeReasoningText(zhPlaceholder)).toBe("");
  });

  it("keeps real reasoning text including Chinese sentences ending in 推理 or 分析", () => {
    const reasoning = "Analyzing the request and checking constraints...";
    const zhReasoning = "真正的推理";

    expect(isCliThinkingPlaceholder(reasoning)).toBe(false);
    expect(normalizeReasoningText(reasoning)).toBe(reasoning);
    expect(isCliThinkingPlaceholder(zhReasoning)).toBe(false);
    expect(normalizeReasoningText(zhReasoning)).toBe(zhReasoning);
  });
});
