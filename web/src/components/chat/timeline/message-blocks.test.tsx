// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatMessage } from "../chat-types";
import { LONG_THINKING_THRESHOLD_S, MessageBlocks, ProgressBlock } from "./message-blocks";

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

  it("switches to clear Chinese waiting/queue feedback after threshold when awaiting first output", () => {
    const now = Date.now();
    // Before threshold (10s): keeps normal progress label.
    const early = render(
      <ProgressBlock
        turnStartedAt={now - 10_000}
        progressText="◉_◉ brainstorming..."
        awaitingFirstOutput
      />,
    );
    expect(early.container.textContent).toContain("头脑风暴中");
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
    expect(status.textContent).not.toContain("头脑风暴中");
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
});
