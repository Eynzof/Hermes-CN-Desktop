// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatMessage } from "../chat-types";
import {
  LONG_THINKING_THRESHOLD_S,
  localizeProgressLabel,
  MessageBlocks,
  ProgressBlock,
} from "./message-blocks";

describe("ProgressBlock slow wait feedback", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-28T01:30:00.000Z"));
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("lowers LONG_THINKING_THRESHOLD_S into the 20-30s range", () => {
    expect(LONG_THINKING_THRESHOLD_S).toBeGreaterThanOrEqual(20);
    expect(LONG_THINKING_THRESHOLD_S).toBeLessThanOrEqual(30);
  });

  it("strips kaomoji and converges playful verbs into plain engineering status before slow wait threshold", () => {
    const now = Date.now();
    // Before threshold (10s): strips kaomoji and converges brainstorming -> 思考中.
    const early = render(
      <ProgressBlock
        turnStartedAt={now - 10_000}
        progressText="ヽ(>∀<☆)☆ brainstorming..."
        awaitingFirstOutput
      />,
    );
    expect(early.container.textContent).toContain("思考中");
    expect(early.container.textContent).not.toContain("ヽ(>∀<☆)☆");
    expect(early.container.textContent).not.toContain("头脑风暴");
    expect(early.container.textContent).not.toContain("等待模型响应");
    cleanup();

    // At/after threshold (30s) with no output yet: shows explicit waiting/queue feedback.
    render(
      <ProgressBlock
        turnStartedAt={now - 30_000}
        progressText="◉_◉ brainstorming..."
        awaitingFirstOutput
      />,
    );
    const status = screen.getByRole("status");
    expect(status.textContent).toContain("等待模型响应");
    expect(status.textContent).toContain("排队");
    expect(status.textContent).not.toContain("◉_◉");
  });

  it("renders provider_wait status immediately without duplicating long-thinking suffix", () => {
    const now = Date.now();
    render(
      <ProgressBlock
        turnStartedAt={now - 15_000}
        progressText="仍在等待 demo-model 响应（已 15 秒）…"
        awaitingFirstOutput
      />,
    );
    const status = screen.getByRole("status");
    expect(status.textContent).toContain("仍在等待 demo-model 响应（已 15 秒）…");
    expect(status.textContent).not.toContain("耗时较长");
  });

  it("marks MessageBlocks as awaitingFirstOutput only before any text or tool block arrives", () => {
    const now = Date.now();
    const awaitingMsg: ChatMessage = {
      id: "a1",
      role: "assistant",
      createdAt: now - 30_000,
      status: "streaming",
      blocks: [{ type: "progress", text: "◉_◉ brainstorming..." }],
    };
    render(<MessageBlocks message={awaitingMsg} streaming turnStartedAt={now - 30_000} />);
    expect(screen.getByRole("status").textContent).toContain("等待模型响应");
    cleanup();

    const replyingMsg: ChatMessage = {
      id: "a2",
      role: "assistant",
      createdAt: now - 30_000,
      status: "streaming",
      blocks: [{ type: "text", text: "已经开始回复内容" }],
    };
    render(<MessageBlocks message={replyingMsg} streaming turnStartedAt={now - 30_000} />);
    const status = screen.getByRole("status");
    expect(status.textContent).toContain("回复中");
    expect(status.textContent).not.toContain("等待模型响应");
  });

  it("strips kaomoji prefixes and normalizes playful English/Chinese verbs in localizeProgressLabel", () => {
    expect(localizeProgressLabel("ヽ(>∀<☆)☆ brainstorming...")).toBe("思考中");
    expect(localizeProgressLabel("ヽ(>∀<☆)☆ 头脑风暴中")).toBe("思考中");
    expect(localizeProgressLabel("( •_•)>⌐■-■ musing...")).toBe("思考中");
    expect(localizeProgressLabel("( ˘▽˘)っ processing...")).toBe("处理中");
    expect(localizeProgressLabel("ಠ_ಠ synthesizing...")).toBe("综合分析中");
    expect(localizeProgressLabel("并行参考中 (1/2)")).toBe("并行参考中 (1/2)");
    expect(localizeProgressLabel("正在综合参考意见…")).toBe("正在综合参考意见…");
  });

  it("renders MoaReferenceBlock with 1-based positions and never shows numerator > denominator", () => {
    const now = Date.now();
    const msg: ChatMessage = {
      id: "moa-1",
      role: "assistant",
      createdAt: now,
      status: "complete",
      blocks: [
        {
          type: "moa_reference",
          label: "openai-codex:gpt-6.3-astra",
          text: "单席参考意见",
          index: 1,
          count: 1,
        },
        {
          type: "moa_reference",
          label: "google-ai-ultra:gemini-4-neon",
          text: "双席第一意见",
          index: 1,
          count: 2,
        },
        {
          type: "moa_reference",
          label: "openai-codex:gpt-6.3-astra",
          text: "双席第二意见",
          index: 2,
          count: 2,
        },
        {
          type: "moa_reference",
          label: "legacy-zero",
          text: "旧零基容错",
          index: 0,
          count: 2,
        },
      ],
    };

    render(<MessageBlocks message={msg} streaming={false} />);
    expect(screen.getByText("参考模型 openai-codex:gpt-6.3-astra（1/1）")).toBeTruthy();
    expect(screen.getByText("参考模型 google-ai-ultra:gemini-4-neon（1/2）")).toBeTruthy();
    expect(screen.getByText("参考模型 openai-codex:gpt-6.3-astra（2/2）")).toBeTruthy();
    expect(screen.getByText("参考模型 legacy-zero（1/2）")).toBeTruthy();
    expect(screen.queryByText(/2\/1|0\/2/)).toBeNull();
  });
});
