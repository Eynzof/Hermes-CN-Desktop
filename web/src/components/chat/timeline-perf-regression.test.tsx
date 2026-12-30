// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  COMPACTED_DISABLED_ACTION_PLAN,
  DEFAULT_MESSAGE_ACTION_CAPABILITIES,
  DISABLED_ACTION_PLAN,
  planTimelineMessageActions,
} from "@/lib/message-actions";
import type { ChatMessage } from "./chat-types";
import { ComposerPeerCapsules } from "./composer-peer-capsules";
import { MessageTimeline, type TimelineMessageActionsProps } from "./message-timeline";
import * as messageBlocks from "./timeline/message-blocks";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function buildConversation(count: number): ChatMessage[] {
  const messages: ChatMessage[] = [];
  for (let i = 0; i < count; i += 1) {
    const isUser = i % 2 === 0;
    messages.push({
      id: `msg-${i}`,
      rowId: i + 1,
      role: isUser ? "user" : "assistant",
      createdAt: 1_700_000_000_000 + i * 1000,
      status: i === count - 1 ? "streaming" : "complete",
      text: isUser ? `第 ${Math.floor(i / 2) + 1} 轮问题` : `第 ${Math.floor(i / 2) + 1} 轮回复内容`,
    });
  }
  return messages;
}

describe("P0/P1 timeline & streaming render performance", () => {
  it("reuses frozen action plans while busy and achieves 100% React.memo hit rate across 79 historical MessageBubbles", () => {
    const initial = buildConversation(80);
    const actions: TimelineMessageActionsProps = {
      capabilities: DEFAULT_MESSAGE_ACTION_CAPABILITIES,
      busy: true,
      isBotChat: false,
      busyMessageId: null,
      onEditResend: vi.fn().mockResolvedValue(true),
      onRegenerate: vi.fn().mockResolvedValue(true),
      onFork: vi.fn().mockResolvedValue(null),
      onRewind: vi.fn().mockResolvedValue(true),
    };

    // Every message receives the shared frozen disabled plan while busy.
    const plansA = planTimelineMessageActions(initial, DEFAULT_MESSAGE_ACTION_CAPABILITIES, {
      busy: true,
    });
    expect(plansA.get("msg-0")).toBe(DISABLED_ACTION_PLAN);
    expect(plansA.get("msg-78")).toBe(DISABLED_ACTION_PLAN);

    const compactedPlans = planTimelineMessageActions(
      [{ ...initial[0]!, compacted: true }, initial[1]!],
      DEFAULT_MESSAGE_ACTION_CAPABILITIES,
      { busy: true },
    );
    expect(compactedPlans.get("msg-0")).toBe(COMPACTED_DISABLED_ACTION_PLAN);
    expect(compactedPlans.get("msg-1")).toBe(DISABLED_ACTION_PLAN);

    // Spy on getCopyableText(), which executes inside memo(MessageBubble) on
    // every actual bubble render and is skipped whenever React.memo bails out.
    const bubbleRenderSpy = vi.spyOn(messageBlocks, "getCopyableText");

    const { rerender } = render(
      <MemoryRouter>
        <MessageTimeline messages={initial} messageActions={actions} windowInitialSize={80} />
      </MemoryRouter>,
    );

    expect(bubbleRenderSpy.mock.calls.length).toBeGreaterThanOrEqual(80);
    bubbleRenderSpy.mockClear();

    // Stream 5 consecutive deltas to the 80th message only; messages 0..78 keep
    // identical object references (matching message-adapter WeakMap caching).
    let current = initial;
    for (let step = 1; step <= 5; step += 1) {
      current = [
        ...current.slice(0, 79),
        {
          ...current[79]!,
          text: `${current[79]!.text} delta-${step}`,
        },
      ];
      rerender(
        <MemoryRouter>
          <MessageTimeline messages={current} messageActions={actions} windowInitialSize={80} />
        </MemoryRouter>,
      );
    }

    // Only the last streaming bubble should have re-rendered (5 times total).
    // All 79 historical bubbles had 0 re-renders (100% memo hit rate).
    expect(bubbleRenderSpy).toHaveBeenCalledTimes(5);
    const renderedIds = new Set(bubbleRenderSpy.mock.calls.map(([msg]) => msg.id));
    expect([...renderedIds]).toEqual(["msg-79"]);
  });

  it("renders ComposerPeerCapsules compact context micro-capsule with 0 interval re-renders while running", () => {
    vi.useFakeTimers();
    const startTime = Date.now();
    let parentRenders = 0;

    function Harness() {
      parentRenders += 1;
      return (
        <ComposerPeerCapsules
          telemetry={{
            running: true,
            turns: 1,
            steps: 2,
            turnStartedAt: startTime,
            contextUsage: { used: 31_000, max: 100_000, percent: 31 },
          }}
        />
      );
    }

    const { getByTestId } = render(
      <MemoryRouter>
        <Harness />
      </MemoryRouter>,
    );

    const capsule = getByTestId("telemetry-context-capsule");
    expect(capsule.textContent).toContain("上下文");
    expect(capsule.textContent).toContain("31%");
    expect(parentRenders).toBe(1);

    act(() => {
      vi.advanceTimersByTime(1500);
    });

    expect(parentRenders).toBe(1);
  });

  it("does not hard-snap scrollTop to scrollHeight when wheeling downward near the bottom", () => {
    const messages = buildConversation(10);
    const { container } = render(
      <MemoryRouter>
        <MessageTimeline messages={messages} />
      </MemoryRouter>,
    );

    const scrollEl = container.querySelector<HTMLDivElement>('[data-part="timeline-scroll"]')!;
    let currentScrollTop = 1400;
    const scrollTopWrites: number[] = [];

    Object.defineProperty(scrollEl, "clientHeight", { configurable: true, value: 600 });
    Object.defineProperty(scrollEl, "scrollHeight", { configurable: true, value: 2100 });
    Object.defineProperty(scrollEl, "scrollTop", {
      configurable: true,
      get: () => currentScrollTop,
      set: (value: number) => {
        scrollTopWrites.push(value);
        currentScrollTop = value;
      },
    });

    // Scroll up first to detach into "reading" mode.
    fireEvent.wheel(scrollEl, { deltaY: -120 });
    scrollTopWrites.length = 0;

    // Now wheel downward while remaining distance is <= 120px (2100 - 600 - 1400 - 20 = 80px).
    // Must switch back to following WITHOUT hard-writing scrollTop = scrollHeight.
    fireEvent.wheel(scrollEl, { deltaY: 20 });
    expect(scrollTopWrites).toEqual([]);

    // Same for scroll event advancing within 120px of bottom.
    currentScrollTop = 1420;
    fireEvent.scroll(scrollEl);
    expect(scrollTopWrites).toEqual([]);
  });
});
