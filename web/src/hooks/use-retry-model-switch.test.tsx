// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { PendingRouteView } from "@hermes/protocol";
import type { ChatMessage } from "@/components/chat/chat-types";
import { createEmptyChatRuntime, type ChatSessionRuntime } from "@/stores/chat";
import type { QueuedPromptEntry } from "@/stores/composer-queue";
import { hasInterruptedTurnSideEffects, useRetryModelSwitch } from "./use-retry-model-switch";

function retryRuntime(overrides: Partial<ChatSessionRuntime> = {}): ChatSessionRuntime {
  return {
    ...createEmptyChatRuntime(1000),
    streamStatus: "streaming",
    activeAssistantId: "live-a1",
    retryWait: {
      attempt: 2,
      maxAttempts: 3,
      retryInS: 15,
      retryAtMs: Date.now() + 15_000,
      canRetryNow: true,
      reasonLabel: "模型响应异常",
    },
    messages: [
      {
        id: "live-u1",
        sessionId: "gw-1",
        role: "user",
        createdAt: 1000,
        status: "complete",
        parts: [{ type: "text", text: "帮我检查日志" }],
      },
      {
        id: "live-a1",
        sessionId: "gw-1",
        role: "assistant",
        createdAt: 1001,
        status: "streaming",
        parts: [{ type: "progress", text: "模型响应异常，第 2/3 次重试 · 15 秒后尝试" }],
      },
    ],
    ...overrides,
  };
}

const pendingQueued: PendingRouteView = {
  model: "openai/gpt-5.4",
  provider: "openai",
  token: "rt1:new",
  state: "queued",
};

const baseChatMessages: ChatMessage[] = [
  { id: "live-u1", role: "user", createdAt: 1000, text: "帮我检查日志" },
  {
    id: "live-a1",
    role: "assistant",
    createdAt: 1001,
    status: "streaming",
    blocks: [{ type: "progress", text: "模型响应异常，第 2/3 次重试 · 15 秒后尝试" }],
  },
];

describe("useRetryModelSwitch (H319)", () => {
  it("exposes action only when busy + retryWait + confirmed pendingRoute", () => {
    const interruptSession = vi.fn(async () => {});
    const { result, rerender } = renderHook(
      (props: { busy: boolean; runtime: ChatSessionRuntime; pending: PendingRouteView | null }) =>
        useRetryModelSwitch({
          sessionId: "sess-1",
          restSessionId: "sess-1",
          runtimeSessionId: "gw-1",
          ownerProfile: "default",
          runtime: props.runtime,
          runtimeIsBusy: props.busy,
          pendingRoute: props.pending,
          chatMessages: baseChatMessages,
          queuedPrompts: [],
          interruptSession,
          onDrainQueuedPrompt: vi.fn(),
          onResendLastPrompt: vi.fn(() => true),
          appendNotice: vi.fn(),
        }),
      { initialProps: { busy: true, runtime: retryRuntime(), pending: pendingQueued } },
    );

    expect(result.current.action?.pendingModel).toBe("openai/gpt-5.4");

    // Normal streaming without retryWait -> must NOT expose interrupt-switch action.
    rerender({ busy: true, runtime: retryRuntime({ retryWait: undefined }), pending: pendingQueued });
    expect(result.current.action).toBeUndefined();

    // awaiting_confirm pendingRoute -> must NOT expose interrupt-switch action.
    rerender({
      busy: true,
      runtime: retryRuntime(),
      pending: { ...pendingQueued, state: "awaiting_confirm" },
    });
    expect(result.current.action).toBeUndefined();
  });

  it("calls interruptSession (never redirectSession) and drains queued prompt once idle", async () => {
    const interruptSession = vi.fn(async () => {});
    const onDrainQueuedPrompt = vi.fn();
    const onResendLastPrompt = vi.fn(() => true);
    const appendNotice = vi.fn();
    const queued: QueuedPromptEntry[] = [
      { id: "q-1", text: "接着分析", attachments: [], queuedAt: 2000 },
    ];

    const { result, rerender } = renderHook(
      (props: { busy: boolean; runtime: ChatSessionRuntime; pending?: PendingRouteView | null; activeModel?: string }) =>
        useRetryModelSwitch({
          sessionId: "sess-1",
          restSessionId: "sess-1",
          runtimeSessionId: "gw-1",
          ownerProfile: "work",
          runtime: props.runtime,
          runtimeIsBusy: props.busy,
          pendingRoute: props.pending !== undefined ? props.pending : pendingQueued,
          activeRouteModel: props.activeModel ?? "old-bad-model",
          chatMessages: baseChatMessages,
          queuedPrompts: queued,
          interruptSession,
          onDrainQueuedPrompt,
          onResendLastPrompt,
          appendNotice,
        }),
      {
        initialProps: {
          busy: true,
          runtime: retryRuntime(),
          pending: pendingQueued as PendingRouteView | null,
          activeModel: "old-bad-model",
        },
      },
    );

    await act(async () => {
      await result.current.action!.onInterruptAndSwitch();
    });
    expect(interruptSession).toHaveBeenCalledTimes(1);
    expect(interruptSession).toHaveBeenCalledWith("gw-1", "work");
    expect(result.current.isSwitching).toBe(true);
    // Double-click while switching is ignored.
    await act(async () => {
      await result.current.action?.onInterruptAndSwitch();
    });
    expect(interruptSession).toHaveBeenCalledTimes(1);
    expect(onDrainQueuedPrompt).not.toHaveBeenCalled();

    // Turn finishes cleanly (activeAssistantId cleared, route promoted) -> drains head queued entry.
    rerender({
      busy: false,
      runtime: retryRuntime({ streamStatus: "complete", retryWait: undefined, activeAssistantId: undefined }),
      pending: null,
      activeModel: "openai/gpt-5.4",
    });
    expect(onDrainQueuedPrompt).toHaveBeenCalledTimes(1);
    expect(onDrainQueuedPrompt).toHaveBeenCalledWith("q-1");
    expect(onResendLastPrompt).not.toHaveBeenCalled();
    expect(result.current.isSwitching).toBe(false);
  });

  it("auto-resends unanswered prompt when queue is empty and interrupted turn emitted no text and no tools", async () => {
    const interruptSession = vi.fn(async () => {});
    const onDrainQueuedPrompt = vi.fn();
    const onResendLastPrompt = vi.fn(() => true);
    const appendNotice = vi.fn();

    const { result, rerender } = renderHook(
      (props: { busy: boolean; runtime: ChatSessionRuntime }) =>
        useRetryModelSwitch({
          sessionId: "sess-1",
          restSessionId: "sess-1",
          runtimeSessionId: "gw-1",
          ownerProfile: "default",
          runtime: props.runtime,
          runtimeIsBusy: props.busy,
          pendingRoute: pendingQueued,
          activeRouteModel: "old-bad-model",
          chatMessages: baseChatMessages,
          queuedPrompts: [],
          interruptSession,
          onDrainQueuedPrompt,
          onResendLastPrompt,
          appendNotice,
        }),
      { initialProps: { busy: true, runtime: retryRuntime() } },
    );

    await act(async () => {
      await result.current.action!.onInterruptAndSwitch();
    });

    rerender({
      busy: false,
      runtime: retryRuntime({ streamStatus: "idle", retryWait: undefined, activeAssistantId: undefined }),
    });
    expect(onResendLastPrompt).toHaveBeenCalledTimes(1);
    expect(onDrainQueuedPrompt).not.toHaveBeenCalled();
    expect(appendNotice).not.toHaveBeenCalled();
  });

  it("stops cleanly in idle with info notice and NEVER auto-resends if interrupted turn ran tools or emitted text", async () => {
    const toolRuntime = retryRuntime({
      messages: [
        {
          id: "live-u1",
          sessionId: "gw-1",
          role: "user",
          createdAt: 1000,
          status: "complete",
          parts: [{ type: "text", text: "删除临时文件" }],
        },
        {
          id: "live-a1",
          sessionId: "gw-1",
          role: "assistant",
          createdAt: 1001,
          status: "streaming",
          parts: [
            { type: "tool", toolCallId: "t-1", name: "terminal", state: "done", output: "ok" },
            { type: "progress", text: "模型响应异常，第 2/3 次重试 · 15 秒后尝试" },
          ],
        },
      ],
    });
    expect(hasInterruptedTurnSideEffects(toolRuntime, baseChatMessages)).toBe(true);

    const textMessages: ChatMessage[] = [
      { id: "live-u1", role: "user", createdAt: 1000, text: "写一段总结" },
      { id: "live-a1", role: "assistant", createdAt: 1001, status: "streaming", text: "前半段正文" },
    ];
    expect(hasInterruptedTurnSideEffects(retryRuntime(), textMessages)).toBe(true);

    const interruptSession = vi.fn(async () => {});
    const onResendLastPrompt = vi.fn(() => true);
    const appendNotice = vi.fn();

    const { result, rerender } = renderHook(
      (props: { busy: boolean; runtime: ChatSessionRuntime }) =>
        useRetryModelSwitch({
          sessionId: "sess-1",
          restSessionId: "sess-1",
          runtimeSessionId: "gw-1",
          ownerProfile: "default",
          runtime: props.runtime,
          runtimeIsBusy: props.busy,
          pendingRoute: pendingQueued,
          chatMessages: baseChatMessages,
          queuedPrompts: [],
          interruptSession,
          onDrainQueuedPrompt: vi.fn(),
          onResendLastPrompt,
          appendNotice,
        }),
      { initialProps: { busy: true, runtime: toolRuntime } },
    );

    await act(async () => {
      await result.current.action!.onInterruptAndSwitch();
    });
    rerender({
      busy: false,
      runtime: { ...toolRuntime, streamStatus: "complete", retryWait: undefined, activeAssistantId: undefined },
    });

    expect(onResendLastPrompt).not.toHaveBeenCalled();
    expect(appendNotice).toHaveBeenCalledWith({
      sessionId: "gw-1",
      text: "已中断重试并切换为 openai/gpt-5.4，可直接继续发送。",
      level: "info",
    });
  });

  it("resets button state with localized error notice on interrupt failure and cancels cleanly on session switch", async () => {
    const interruptSession = vi
      .fn()
      .mockRejectedValueOnce(new Error("gateway offline"))
      .mockResolvedValueOnce(undefined);
    const onResendLastPrompt = vi.fn(() => true);
    const appendNotice = vi.fn();

    const { result, rerender } = renderHook(
      (props: { sessionId: string; busy: boolean }) =>
        useRetryModelSwitch({
          sessionId: props.sessionId,
          restSessionId: props.sessionId,
          runtimeSessionId: `gw-${props.sessionId}`,
          ownerProfile: "default",
          runtime: retryRuntime(),
          runtimeIsBusy: props.busy,
          pendingRoute: pendingQueued,
          chatMessages: baseChatMessages,
          queuedPrompts: [],
          interruptSession,
          onDrainQueuedPrompt: vi.fn(),
          onResendLastPrompt,
          appendNotice,
        }),
      { initialProps: { sessionId: "sess-1", busy: true } },
    );

    await act(async () => {
      await result.current.action!.onInterruptAndSwitch();
    });
    expect(result.current.isSwitching).toBe(false);
    expect(appendNotice).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: "gw-sess-1",
        level: "error",
        text: expect.stringContaining("中断并切换模型失败"),
      }),
    );

    // Trigger again, then switch session before settle -> must NOT ghost-resend on sess-2.
    await act(async () => {
      await result.current.action!.onInterruptAndSwitch();
    });
    expect(result.current.isSwitching).toBe(true);

    rerender({ sessionId: "sess-2", busy: false });
    expect(result.current.isSwitching).toBe(false);
    expect(onResendLastPrompt).not.toHaveBeenCalled();
  });

  it("handles settle timeout, unmount cleanup, and late side effects arriving before settle safely", async () => {
    vi.useFakeTimers();
    try {
      const interruptSession = vi.fn(async () => {});
      const onResendLastPrompt = vi.fn(() => true);
      const appendNotice = vi.fn();

      // 1. Settle timeout -> resets switching state and appends localized error notice.
      const { result, unmount } = renderHook(() =>
        useRetryModelSwitch({
          sessionId: "sess-1",
          restSessionId: "sess-1",
          runtimeSessionId: "gw-1",
          ownerProfile: "default",
          runtime: retryRuntime(),
          runtimeIsBusy: true,
          pendingRoute: pendingQueued,
          chatMessages: baseChatMessages,
          queuedPrompts: [],
          settleTimeoutMs: 500,
          interruptSession,
          onDrainQueuedPrompt: vi.fn(),
          onResendLastPrompt,
          appendNotice,
        }),
      );

      await act(async () => {
        await result.current.action!.onInterruptAndSwitch();
      });
      expect(result.current.isSwitching).toBe(true);

      act(() => {
        vi.advanceTimersByTime(600);
      });
      expect(result.current.isSwitching).toBe(false);
      expect(appendNotice).toHaveBeenCalledWith(
        expect.objectContaining({
          sessionId: "gw-1",
          level: "error",
          text: expect.stringContaining("超时"),
        }),
      );

      // 2. Unmount while waiting -> no ghost timeout or resend.
      appendNotice.mockClear();
      await act(async () => {
        await result.current.action!.onInterruptAndSwitch();
      });
      unmount();
      act(() => {
        vi.advanceTimersByTime(1000);
      });
      expect(appendNotice).not.toHaveBeenCalled();
      expect(onResendLastPrompt).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }

    // 3. Side effect arrives AFTER click, right before settle -> still blocks auto-resend.
    const interruptSession2 = vi.fn(async () => {});
    const onResend2 = vi.fn(() => true);
    const appendNotice2 = vi.fn();
    const { result: result2, rerender: rerender2 } = renderHook(
      (props: { busy: boolean; runtime: ChatSessionRuntime; messages: ChatMessage[] }) =>
        useRetryModelSwitch({
          sessionId: "sess-1",
          restSessionId: "sess-1",
          runtimeSessionId: "gw-1",
          ownerProfile: "default",
          runtime: props.runtime,
          runtimeIsBusy: props.busy,
          pendingRoute: pendingQueued,
          activeRouteModel: "old-bad-model",
          chatMessages: props.messages,
          queuedPrompts: [],
          interruptSession: interruptSession2,
          onDrainQueuedPrompt: vi.fn(),
          onResendLastPrompt: onResend2,
          appendNotice: appendNotice2,
        }),
      { initialProps: { busy: true, runtime: retryRuntime(), messages: baseChatMessages } },
    );

    await act(async () => {
      await result2.current.action!.onInterruptAndSwitch();
    });
    rerender2({
      busy: false,
      runtime: retryRuntime({ streamStatus: "complete", retryWait: undefined, activeAssistantId: undefined }),
      messages: [
        ...baseChatMessages,
        { id: "live-a1-text", role: "assistant", createdAt: 1002, status: "complete", text: "已经吐出半段内容" },
      ],
    });
    expect(onResend2).not.toHaveBeenCalled();
    expect(appendNotice2).toHaveBeenCalledWith({
      sessionId: "gw-1",
      text: "已中断重试并切换为 openai/gpt-5.4，可直接继续发送。",
      level: "info",
    });
  });

  it("P1-1: treats STOP_WAIT_MS dirty interrupted idle state as timeout error instead of clean settle", async () => {
    const interruptSession = vi.fn(async () => {});
    const onDrainQueuedPrompt = vi.fn();
    const onResendLastPrompt = vi.fn(() => true);
    const appendNotice = vi.fn();

    const { result, rerender } = renderHook(
      (props: { busy: boolean; runtime: ChatSessionRuntime }) =>
        useRetryModelSwitch({
          sessionId: "sess-1",
          restSessionId: "sess-1",
          runtimeSessionId: "gw-1",
          ownerProfile: "default",
          runtime: props.runtime,
          runtimeIsBusy: props.busy,
          pendingRoute: pendingQueued,
          activeRouteModel: "old-bad-model",
          chatMessages: baseChatMessages,
          queuedPrompts: [{ id: "q-1", text: "排队消息", attachments: [], queuedAt: 2000 }],
          interruptSession,
          onDrainQueuedPrompt,
          onResendLastPrompt,
          appendNotice,
        }),
      { initialProps: { busy: true, runtime: retryRuntime() } },
    );

    await act(async () => {
      await result.current.action!.onInterruptAndSwitch();
    });

    // Simulate 10s STOP_WAIT_MS timeout: markSessionInterruptedAtom flips streamStatus -> idle
    // while keeping interrupted: true and activeAssistantId non-empty.
    rerender({
      busy: false,
      runtime: retryRuntime({
        streamStatus: "idle",
        retryWait: undefined,
        interrupted: true,
        activeAssistantId: "live-a1",
      }),
    });

    expect(onDrainQueuedPrompt).not.toHaveBeenCalled();
    expect(onResendLastPrompt).not.toHaveBeenCalled();
    expect(result.current.isSwitching).toBe(false);
    expect(appendNotice).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: "gw-1",
        level: "error",
        text: expect.stringContaining("超时"),
      }),
    );
  });

  it("P1-2: aborts silently after settle if Core refused deferred model switch or requires confirmation", async () => {
    const interruptSession = vi.fn(async () => {});
    const onDrainQueuedPrompt = vi.fn();
    const onResendLastPrompt = vi.fn(() => true);
    const appendNotice = vi.fn();

    // Case 1: deferred pick refused -> pendingRoute cleared and activeRouteModel remains old bad model.
    const { result, rerender, unmount } = renderHook(
      (props: { busy: boolean; runtime: ChatSessionRuntime; pending: PendingRouteView | null; activeModel: string }) =>
        useRetryModelSwitch({
          sessionId: "sess-1",
          restSessionId: "sess-1",
          runtimeSessionId: "gw-1",
          ownerProfile: "default",
          runtime: props.runtime,
          runtimeIsBusy: props.busy,
          pendingRoute: props.pending,
          activeRouteModel: props.activeModel,
          chatMessages: baseChatMessages,
          queuedPrompts: [],
          interruptSession,
          onDrainQueuedPrompt,
          onResendLastPrompt,
          appendNotice,
        }),
      {
        initialProps: {
          busy: true,
          runtime: retryRuntime(),
          pending: pendingQueued as PendingRouteView | null,
          activeModel: "old-bad-model",
        },
      },
    );

    await act(async () => {
      await result.current.action!.onInterruptAndSwitch();
    });
    rerender({
      busy: false,
      runtime: retryRuntime({ streamStatus: "complete", retryWait: undefined, activeAssistantId: undefined }),
      pending: null,
      activeModel: "old-bad-model",
    });

    expect(onResendLastPrompt).not.toHaveBeenCalled();
    expect(onDrainQueuedPrompt).not.toHaveBeenCalled();
    expect(appendNotice).not.toHaveBeenCalled();
    expect(result.current.isSwitching).toBe(false);
    unmount();

    // Case 2: deferred pick turned awaiting_confirm -> must NOT auto-resend or drain.
    const { result: res2, rerender: rerender2 } = renderHook(
      (props: { busy: boolean; runtime: ChatSessionRuntime; pending: PendingRouteView | null }) =>
        useRetryModelSwitch({
          sessionId: "sess-1",
          restSessionId: "sess-1",
          runtimeSessionId: "gw-1",
          ownerProfile: "default",
          runtime: props.runtime,
          runtimeIsBusy: props.busy,
          pendingRoute: props.pending,
          activeRouteModel: "old-bad-model",
          chatMessages: baseChatMessages,
          queuedPrompts: [{ id: "q-1", text: "排队", attachments: [], queuedAt: 2000 }],
          interruptSession,
          onDrainQueuedPrompt,
          onResendLastPrompt,
          appendNotice,
        }),
      { initialProps: { busy: true, runtime: retryRuntime(), pending: pendingQueued } },
    );

    await act(async () => {
      await res2.current.action!.onInterruptAndSwitch();
    });
    rerender2({
      busy: false,
      runtime: retryRuntime({ streamStatus: "complete", retryWait: undefined, activeAssistantId: undefined }),
      pending: { ...pendingQueued, state: "awaiting_confirm" },
    });
    expect(onDrainQueuedPrompt).not.toHaveBeenCalled();
    expect(onResendLastPrompt).not.toHaveBeenCalled();
    expect(res2.current.isSwitching).toBe(false);
  });

  it("P1-3: surfaces localized error notice and resets state when async onResendLastPrompt rejects", async () => {
    const interruptSession = vi.fn(async () => {});
    const onResendLastPrompt = vi.fn(async () => {
      throw new Error("gateway busy");
    });
    const appendNotice = vi.fn();

    const { result, rerender } = renderHook(
      (props: { busy: boolean; runtime: ChatSessionRuntime }) =>
        useRetryModelSwitch({
          sessionId: "sess-1",
          restSessionId: "sess-1",
          runtimeSessionId: "gw-1",
          ownerProfile: "default",
          runtime: props.runtime,
          runtimeIsBusy: props.busy,
          pendingRoute: pendingQueued,
          activeRouteModel: "old-bad-model",
          chatMessages: baseChatMessages,
          queuedPrompts: [],
          interruptSession,
          onDrainQueuedPrompt: vi.fn(),
          onResendLastPrompt,
          appendNotice,
        }),
      { initialProps: { busy: true, runtime: retryRuntime() } },
    );

    await act(async () => {
      await result.current.action!.onInterruptAndSwitch();
    });
    await act(async () => {
      rerender({
        busy: false,
        runtime: retryRuntime({ streamStatus: "complete", retryWait: undefined, activeAssistantId: undefined }),
      });
      await Promise.resolve();
    });

    expect(onResendLastPrompt).toHaveBeenCalledTimes(1);
    expect(result.current.isSwitching).toBe(false);
    expect(appendNotice).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: "gw-1",
        level: "error",
        text: expect.stringContaining("自动使用新模型重发失败"),
      }),
    );
  });

  it("P1-4: cancels pending switch immediately if interrupted turn finishes normally or a new turn begins", async () => {
    const interruptSession = vi.fn(async () => {});
    const onDrainQueuedPrompt = vi.fn();
    const onResendLastPrompt = vi.fn(() => true);
    const appendNotice = vi.fn();

    // Case 1: turn completes normally (normalCompletionCount increments) before settle triggers.
    const { result, rerender, unmount } = renderHook(
      (props: { busy: boolean; runtime: ChatSessionRuntime }) =>
        useRetryModelSwitch({
          sessionId: "sess-1",
          restSessionId: "sess-1",
          runtimeSessionId: "gw-1",
          ownerProfile: "default",
          runtime: props.runtime,
          runtimeIsBusy: props.busy,
          pendingRoute: pendingQueued,
          activeRouteModel: "old-bad-model",
          chatMessages: baseChatMessages,
          queuedPrompts: [],
          interruptSession,
          onDrainQueuedPrompt,
          onResendLastPrompt,
          appendNotice,
        }),
      { initialProps: { busy: true, runtime: retryRuntime({ normalCompletionCount: 1 }) } },
    );

    await act(async () => {
      await result.current.action!.onInterruptAndSwitch();
    });
    expect(result.current.isSwitching).toBe(true);

    rerender({
      busy: false,
      runtime: retryRuntime({
        streamStatus: "complete",
        retryWait: undefined,
        activeAssistantId: undefined,
        normalCompletionCount: 2,
      }),
    });
    expect(result.current.isSwitching).toBe(false);
    expect(onResendLastPrompt).not.toHaveBeenCalled();
    expect(onDrainQueuedPrompt).not.toHaveBeenCalled();
    unmount();

    // Case 2: a brand-new turn starts (activeAssistantId switches live-a1 -> live-a2) -> cancels immediately.
    const { result: res2, rerender: rerender2 } = renderHook(
      (props: { busy: boolean; runtime: ChatSessionRuntime }) =>
        useRetryModelSwitch({
          sessionId: "sess-1",
          restSessionId: "sess-1",
          runtimeSessionId: "gw-1",
          ownerProfile: "default",
          runtime: props.runtime,
          runtimeIsBusy: props.busy,
          pendingRoute: pendingQueued,
          activeRouteModel: "old-bad-model",
          chatMessages: baseChatMessages,
          queuedPrompts: [{ id: "q-2", text: "后续消息", attachments: [], queuedAt: 3000 }],
          interruptSession,
          onDrainQueuedPrompt,
          onResendLastPrompt,
          appendNotice,
        }),
      { initialProps: { busy: true, runtime: retryRuntime({ activeAssistantId: "live-a1" }) } },
    );

    await act(async () => {
      await res2.current.action!.onInterruptAndSwitch();
    });
    expect(res2.current.isSwitching).toBe(true);

    rerender2({
      busy: true,
      runtime: retryRuntime({ activeAssistantId: "live-a2", retryWait: undefined }),
    });
    expect(res2.current.isSwitching).toBe(false);

    rerender2({
      busy: false,
      runtime: retryRuntime({ streamStatus: "complete", activeAssistantId: undefined, retryWait: undefined }),
    });
    expect(onDrainQueuedPrompt).not.toHaveBeenCalled();
    expect(onResendLastPrompt).not.toHaveBeenCalled();
  });
});
