// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createStore, getDefaultStore, Provider } from "jotai";
import type { GatewayEvent, HermesUIMessage } from "@hermes/protocol";
import { EXPECTED_BACKEND_VERSION } from "@/lib/build-info";
import { buildAssistantRichCopySource, copyRichContentToClipboard } from "@/lib/rich-copy";
import { resetVersionCheck } from "@/lib/version-check";
import { routeCliDelegationGatewayEventAtom } from "@/stores/cli-delegations";
import { gwConnectionAtom } from "@/stores/chat";
import { activeProfileAtom, showReasoningAtom } from "@/stores/ui";
import { sessionBranchMessages } from "@/lib/session-branch";
import type { ChatMessage } from "../chat-types";
import { hermesUIMessageToChatMessage, storedMessageToChatMessage } from "../message-adapter";
import { MediaProfileContext } from "../message-image";
import {
  LONG_THINKING_THRESHOLD_S,
  STEP_DUAL_CLOCK_THRESHOLD_S,
  STUCK_MODEL_THRESHOLD_S,
  STUCK_TOOL_THRESHOLD_S,
  evaluateProgressClock,
  formatClockHHMM,
  getCopyableText,
  localizeProgressLabel,
  MessageBlocks,
  ProgressBlock,
  RichCopyButton,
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

  it("P1-6: omits duplicate thinkingTimer stopwatch and localizes context token counter to Chinese", () => {
    const now = Date.now();
    render(
      <ProgressBlock
        turnStartedAt={now - 12_000}
        sessionUsage={{ context_used: 4200 }}
        progressText="thinking"
        awaitingFirstOutput
      />,
    );
    const status = screen.getByRole("status");
    expect(status.textContent).toContain("Token");
    expect(status.textContent).not.toContain("tokens");
    expect(status.textContent).not.toMatch(/\b0:12\b|\b12s\b/);
    expect(status.querySelector('[class*="thinkingTimer"]')).toBeNull();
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

  it("aggregates MoA reference blocks into MoaTurnPanel with 1-based positions and never shows numerator > denominator", () => {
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
    const panel = screen.getByTestId("moa-turn-panel");
    expect(panel.textContent).toContain("1/1 gpt-6.3-astra");
    expect(panel.textContent).toContain("1/2 gemini-4-neon");
    expect(panel.textContent).toContain("2/2 gpt-6.3-astra");
    expect(panel.textContent).toContain("1/2 legacy-zero");
    expect(screen.queryByText(/2\/1|0\/2/)).toBeNull();
  });

  it("ticks retry countdown every second, calls onRetryNow with disabled state, and clears at 0s", async () => {
    const now = Date.now();
    const onRetryNow = vi.fn(() => new Promise<{ ok: boolean; woke: boolean }>(() => {}));
    const retryWait = {
      attempt: 2,
      maxAttempts: 3,
      retryInS: 15,
      retryAtMs: now + 15_000,
      canRetryNow: true,
      reasonLabel: "模型响应异常",
    };

    const { rerender } = render(
      <ProgressBlock
        turnStartedAt={now - 10_000}
        retryWait={retryWait}
        onRetryNow={onRetryNow}
        awaitingFirstOutput
      />,
    );

    const status = screen.getByRole("status");
    expect(status.textContent).toContain("模型响应异常，第 2/3 次重试 · 15 秒后尝试");
    const button = screen.getByRole("button", { name: "立即重试" }) as HTMLButtonElement;
    expect(button.disabled).toBe(false);

    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    expect(status.textContent).toContain("模型响应异常，第 2/3 次重试 · 14 秒后尝试");

    act(() => {
      vi.advanceTimersByTime(2_000);
    });
    expect(status.textContent).toContain("模型响应异常，第 2/3 次重试 · 12 秒后尝试");

    // Clicking "立即重试" triggers RPC and immediately disables the button with "正在重试…".
    fireEvent.click(button);
    expect(onRetryNow).toHaveBeenCalledTimes(1);
    expect(button.disabled).toBe(true);
    expect(button.textContent).toBe("正在重试…");
    expect(status.textContent).toContain("正在发起第 2/3 次重试…");

    // Clearing retryWait removes the countdown and button immediately.
    rerender(
      <ProgressBlock
        turnStartedAt={now - 10_000}
        retryWait={undefined}
        onRetryNow={onRetryNow}
        replying
      />,
    );
    expect(screen.queryByRole("button", { name: /重试/ })).toBeNull();
    expect(screen.getByRole("status").textContent).toContain("回复中");
  });

  it("transitions smoothly to '正在发起第 2/3 次重试…' when countdown reaches 0", () => {
    const now = Date.now();
    render(
      <ProgressBlock
        turnStartedAt={now - 5_000}
        retryWait={{
          attempt: 2,
          maxAttempts: 3,
          retryInS: 2,
          retryAtMs: now + 2_000,
          canRetryNow: true,
          reasonLabel: "模型服务繁忙",
        }}
        onRetryNow={vi.fn()}
        awaitingFirstOutput
      />,
    );
    expect(screen.getByRole("status").textContent).toContain("模型服务繁忙，第 2/3 次重试 · 2 秒后尝试");

    act(() => {
      vi.advanceTimersByTime(2_000);
    });
    expect(screen.getByRole("status").textContent).toContain("正在发起第 2/3 次重试…");
    expect(screen.queryByRole("button", { name: "立即重试" })).toBeNull();
  });

  it("hides the retry-now button gracefully when an older kernel returns unsupported (-32601)", async () => {
    const now = Date.now();
    const onRetryNow = vi.fn().mockResolvedValue({ ok: false, woke: false, unsupported: true });

    render(
      <ProgressBlock
        turnStartedAt={now - 5_000}
        retryWait={{
          attempt: 1,
          maxAttempts: 3,
          retryInS: 12,
          retryAtMs: now + 12_000,
          canRetryNow: true,
          reasonLabel: "模型服务繁忙",
        }}
        onRetryNow={onRetryNow}
        awaitingFirstOutput
      />,
    );

    const button = screen.getByRole("button", { name: "立即重试" });
    await act(async () => {
      fireEvent.click(button);
      await Promise.resolve();
    });

    expect(onRetryNow).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: /重试/ })).toBeNull();
    expect(screen.getByRole("status").textContent).toContain("模型服务繁忙，第 1/3 次重试 · 12 秒后尝试");
  });

  it("resets retryingNow and shows lightweight feedback when onRetryNow resolves with woke: false", async () => {
    const now = Date.now();
    const onRetryNow = vi.fn().mockResolvedValue({ ok: true, woke: false });

    render(
      <ProgressBlock
        turnStartedAt={now - 5_000}
        retryWait={{
          attempt: 2,
          maxAttempts: 3,
          retryInS: 12,
          retryAtMs: now + 12_000,
          canRetryNow: true,
          reasonLabel: "模型响应异常",
        }}
        onRetryNow={onRetryNow}
        awaitingFirstOutput
      />,
    );

    const button = screen.getByRole("button", { name: "立即重试" }) as HTMLButtonElement;
    await act(async () => {
      fireEvent.click(button);
      await Promise.resolve();
    });

    expect(onRetryNow).toHaveBeenCalledTimes(1);
    expect(button.disabled).toBe(false);
    expect(button.textContent).toBe("立即重试");
    expect(screen.getByRole("status").textContent).toContain("未能立即触发");
  });

  it("resets retryingNow and shows lightweight feedback when onRetryNow rejects", async () => {
    const now = Date.now();
    const onRetryNow = vi.fn().mockRejectedValue(new Error("RPC timeout"));

    render(
      <ProgressBlock
        turnStartedAt={now - 5_000}
        retryWait={{
          attempt: 1,
          maxAttempts: 3,
          retryInS: 10,
          retryAtMs: now + 10_000,
          canRetryNow: true,
          reasonLabel: "请求触发限流",
        }}
        onRetryNow={onRetryNow}
        awaitingFirstOutput
      />,
    );

    const button = screen.getByRole("button", { name: "立即重试" }) as HTMLButtonElement;
    await act(async () => {
      fireEvent.click(button);
      await Promise.resolve();
    });

    expect(onRetryNow).toHaveBeenCalledTimes(1);
    expect(button.disabled).toBe(false);
    expect(button.textContent).toBe("立即重试");
    expect(screen.getByRole("status").textContent).toContain("立即重试失败");
  });

  it("passes live effectiveNowMs to formatRetryWaitLabel so cumulative retry elapsed time ticks up every second (H252)", () => {
    const now = Date.now();
    render(
      <ProgressBlock
        turnStartedAt={now - 30_000}
        retryWait={{
          attempt: 2,
          maxAttempts: 4,
          retryInS: 45,
          retryAtMs: now + 45_000,
          firstWaitStartedAt: now - 15_000,
          carriedFromEarlierAttempt: true,
          canRetryNow: true,
          reasonLabel: "请求触发限流",
        }}
        awaitingFirstOutput
      />,
    );

    const status = screen.getByRole("status");
    expect(status.textContent).toContain("已累计等待 0:15");

    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    expect(status.textContent).toContain("已累计等待 0:16");

    act(() => {
      vi.advanceTimersByTime(4_000);
    });
    expect(status.textContent).toContain("已累计等待 0:20");
  });
});

describe("CLI delegation scope", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  function setup() {
    const store = createStore();
    const emit = (session_id: string, profile: string, kind: string, data: Record<string, unknown>) => {
      store.set(routeCliDelegationGatewayEventAtom, {
        type: `delegation.cli.${kind}`, session_id, profile, payload: { delegation_id: "shared", ...data },
      } as GatewayEvent);
    };
    const pane = (sessionId: string, profile: string, name = "terminal") => {
      const message: ChatMessage = {
        id: "a", role: "assistant", createdAt: 1, status: "complete",
        blocks: [{ type: "tool", tool: { name, tool_id: "shared", status: "done", startedAt: 1 } }],
      };
      return <Provider store={store}><MessageBlocks
        message={message} streaming={false} sessionId={sessionId} profile={profile}
      /></Provider>;
    };
    return { emit, pane };
  }

  it.each([["s2", "work"], ["s1", "other"]])("isolates running and completed cards from %s / %s", async (sid, owner) => {
    const { emit, pane } = setup();
    emit("s1", "work", "started", { agent: "dsh", command_redacted: "dsh headless first" });
    emit(sid, owner, "started", { agent: "gemini", command_redacted: "gemini -p second" });
    emit(sid, owner, "output", { chunk: "second output" });
    emit("s1", "work", "output", { chunk: "first output" });
    const { container, rerender } = render(pane("s1", "work"));
    expect(container.textContent).toContain("DeepSeek Harness");
    expect(container.textContent).toContain("first output");
    rerender(pane(sid, owner));
    expect(container.textContent).toContain("Gemini CLI");
    expect(container.textContent).toContain("second output");

    act(() => emit(sid, owner, "completed", { status: "failed" }));
    rerender(pane("s1", "work"));
    expect(container.querySelector('[data-agent="dsh"][data-status="running"]')).toBeTruthy();
    act(() => emit("s1", "work", "completed", { status: "completed" }));
    rerender(pane(sid, owner));
    expect(container.querySelector('[data-agent="gemini"][data-status="failed"]')).toBeTruthy();
    rerender(pane("s1", "work"));
    expect(container.querySelector('[data-agent="dsh"][data-status="completed"]')).toBeTruthy();
    const header = screen.getByText("DeepSeek Harness").closest("button")!;
    if (header.dataset.open === "false") fireEvent.click(header);
    fireEvent.click(screen.getByText("查看原始输出"));
    expect(container.textContent).toContain("first output");
    expect(container.textContent).not.toMatch(/Gemini CLI|second output/);
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    await act(async () => { fireEvent.click(screen.getByText("复制命令")); });
    expect(writeText).toHaveBeenCalledWith("dsh headless first");
  });

  it("never upgrades a non-terminal tool with the same id", () => {
    const { emit, pane } = setup();
    emit("s1", "work", "started", { agent: "codex", command_redacted: "codex exec test" });
    const { container } = render(pane("s1", "work", "read_file"));
    expect(container.querySelector("[data-agent]")).toBeNull();
  });
});


describe("getCopyableText pure prose extraction", () => {
  it("copies only prose and fenced code blocks, never mixing folded reasoning or tool/progress shells", () => {
    const msg: ChatMessage = {
      id: "pure-1",
      role: "assistant",
      createdAt: 1,
      status: "complete",
      reasoning: "顶层内部思考不该被复制",
      blocks: [
        { type: "reasoning", text: "折叠思考内容：先查一下日志" },
        {
          type: "tool",
          tool: {
            tool_id: "t1",
            name: "terminal",
            status: "done",
            startedAt: 1,
            summary: "运行 terminal exit 0",
          },
        },
        { type: "progress", text: "正在分析中…" },
        {
          type: "moa_reference",
          label: "ref-1",
          text: "并行参考意见不进正文复制",
          index: 1,
          count: 1,
        },
        { type: "text", text: "　　这是正式结论。\n\n```ts\nconst ok = true;\n```" },
        { type: "steer", text: "用户中途补充不进助手复制" },
        { type: "text", text: "第二段说明。" },
      ],
    };

    const copied = getCopyableText(msg);
    expect(copied).toBe("　　这是正式结论。\n\n```ts\nconst ok = true;\n```\n\n第二段说明。");
    expect(copied).not.toContain("折叠思考内容");
    expect(copied).not.toContain("顶层内部思考");
    expect(copied).not.toContain("terminal");
    expect(copied).not.toContain("正在分析中");
    expect(copied).not.toContain("并行参考意见");
    expect(copied).not.toContain("用户中途补充");
  });

  it("returns undefined when an assistant message only has reasoning/tool blocks and no prose", () => {
    expect(
      getCopyableText({
        id: "only-reason-blocks",
        role: "assistant",
        createdAt: 1,
        blocks: [
          { type: "reasoning", text: "还在想……" },
          { type: "progress", text: "思考中" },
        ],
      }),
    ).toBeUndefined();

    expect(
      getCopyableText({
        id: "only-reason-field",
        role: "assistant",
        createdAt: 1,
        reasoning: "仅思考字段",
      }),
    ).toBeUndefined();
  });
});


describe("R2 adapter -> getCopyableText & streaming reasoning regressions", () => {
  it("P1-2: preserves leading U+3000, U+00A0, indented code, and triple newlines through adapter to getCopyableText", () => {
    const rawAssistant =
      "　　第一段缩进\u00A0\u00A0留白\n\n```ts\n    const a = 1;\n\n\n    const b = 2;\n```";

    for (const status of ["streaming", "complete"] as const) {
      const uiMsg: HermesUIMessage = {
        id: `a-${status}`,
        sessionId: "s1",
        role: "assistant",
        createdAt: 1000,
        status,
        parts: [{ type: "text", text: rawAssistant }],
      };
      const chatMsg = hermesUIMessageToChatMessage(uiMsg)!;
      expect(getCopyableText(chatMsg)).toBe(rawAssistant);
    }

    const stored = storedMessageToChatMessage({
      id: 7,
      session_id: "s1",
      role: "assistant",
      content: rawAssistant,
      timestamp: 100,
    } as Parameters<typeof storedMessageToChatMessage>[0])!;
    expect(getCopyableText(stored)).toBe(rawAssistant);

    // Indented standalone code snippet must not lose leading spaces
    const indentedOnly: ChatMessage = {
      id: "indent-only",
      role: "assistant",
      createdAt: 1,
      blocks: [{ type: "text", text: "    if (ok) return true;" }],
    };
    expect(getCopyableText(indentedOnly)).toBe("    if (ok) return true;");
  });

  it("P2-5: keeps ReasoningBlock in live streaming mode when only a trailing progress block follows it", () => {
    const store = createStore();
    store.set(showReasoningAtom, true);
    const msg: ChatMessage = {
      id: "reason-live",
      role: "assistant",
      createdAt: 1,
      status: "streaming",
      blocks: [
        { type: "reasoning", text: "正在定位重连状态机游标丢失问题。" },
        { type: "progress", text: "思考中" },
      ],
    };
    render(
      <Provider store={store}>
        <MessageBlocks message={msg} streaming />
      </Provider>,
    );
    expect(screen.getByRole("button").textContent).toContain("正在思考");
  });

  it("P2-4: filters legacy JSON reasoning/moa_reference parts and preserves assistant leading U+3000 without trimming", () => {
    const legacyJsonAssistant = JSON.stringify([
      { type: "reasoning", text: "内部思考不进正文" },
      { type: "moa_reference", text: "并行参考不进正文" },
      { type: "text", text: "　　首行全角缩进\n\n\n保留三连换行" },
    ]);
    const assistantMsg = storedMessageToChatMessage({
      id: 42,
      session_id: "s1",
      role: "assistant",
      content: legacyJsonAssistant,
      timestamp: 200,
    } as Parameters<typeof storedMessageToChatMessage>[0])!;

    expect(getCopyableText(assistantMsg)).toBe("　　首行全角缩进\n\n\n保留三连换行");
    expect(getCopyableText(assistantMsg)).not.toContain("内部思考");
    expect(getCopyableText(assistantMsg)).not.toContain("并行参考");

    const legacyJsonUser = JSON.stringify([{ type: "text", text: "  用户提问  " }]);
    const userMsg = storedMessageToChatMessage({
      id: 43,
      session_id: "s1",
      role: "user",
      content: legacyJsonUser,
      timestamp: 201,
    } as Parameters<typeof storedMessageToChatMessage>[0])!;
    expect(userMsg.text).toBe("用户提问");
  });

  it("R4 P1-1: preserves plain JSON assistant replies ({answer:42}, [1,2,3]) in legacy history and sessionBranchMessages while excluding pure reasoning envelopes", () => {
    const jsonObjMsg = storedMessageToChatMessage({
      id: 50,
      session_id: "s1",
      role: "assistant",
      content: '{"answer":42}',
      timestamp: 300,
    } as Parameters<typeof storedMessageToChatMessage>[0])!;
    expect(jsonObjMsg).not.toBeNull();
    expect(getCopyableText(jsonObjMsg)).toBe('{"answer":42}');

    const jsonArrMsg = storedMessageToChatMessage({
      id: 51,
      session_id: "s1",
      role: "assistant",
      content: "[1,2,3]",
      timestamp: 301,
    } as Parameters<typeof storedMessageToChatMessage>[0])!;
    expect(jsonArrMsg).not.toBeNull();
    expect(getCopyableText(jsonArrMsg)).toBe("[1,2,3]");

    const pureReasoningEnvelope = JSON.stringify([{ type: "reasoning", text: "纯内部推理" }]);
    const branched = sessionBranchMessages({
      session_id: "s1",
      messages: [
        { id: 1, session_id: "s1", role: "user", content: "给我对象", timestamp: 300 },
        { id: 2, session_id: "s1", role: "assistant", content: '{"answer":42}', timestamp: 301 },
        { id: 3, session_id: "s1", role: "user", content: "给我数组", timestamp: 302 },
        { id: 4, session_id: "s1", role: "assistant", content: "[1,2,3]", timestamp: 303 },
        { id: 5, session_id: "s1", role: "user", content: "纯思考", timestamp: 304 },
        { id: 6, session_id: "s1", role: "assistant", content: pureReasoningEnvelope, timestamp: 305 },
      ],
    } as Parameters<typeof sessionBranchMessages>[0]);

    expect(branched.map((m) => m.content)).toEqual([
      "给我对象",
      '{"answer":42}',
      "给我数组",
      "[1,2,3]",
      "纯思考",
    ]);
  });

  it("R12 P1-1 & P1-2: RichCopyButton honors MediaProfileContext over active profile, resolves /api/media* via gatewayOnly, and cancels in-flight copy on profile switch", async () => {
    const prevActive = getDefaultStore().get(activeProfileAtom);
    const pngTwo = "data:image/png;base64,VFdPXzNYMg==";
    const pngOther = "data:image/png;base64,T1RIRVJfNVg0";
    const writtenHtml: Array<{ html: string; plain: string }> = [];

    class FakeClipboardItem {
      data: Record<string, Blob | Promise<Blob>>;
      constructor(data: Record<string, Blob | Promise<Blob>>) {
        this.data = data;
      }
    }
    const readBlobText = (blob: Blob) =>
      new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result ?? ""));
        reader.onerror = () => reject(reader.error ?? new Error("FileReader failed"));
        reader.readAsText(blob);
      });
    const write = vi.fn(async (items: FakeClipboardItem[]) => {
      const item = items[0]!;
      const htmlBlob = await item.data["text/html"]!;
      const plainBlob = await item.data["text/plain"]!;
      writtenHtml.push({
        html: await readBlobText(htmlBlob),
        plain: await readBlobText(plainBlob),
      });
    });

    try {
      cleanup();
      getDefaultStore().set(activeProfileAtom, "other");
      window.__HERMES_RUNTIME__ = { platform: "tauri", backendReady: true };
      window.__TAURI_INTERNALS__ = {};
      vi.stubGlobal("ClipboardItem", FakeClipboardItem);
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: { write },
      });

      const requestedPaths: string[] = [];
      let releaseOne!: () => void;
      const holdOne = new Promise<void>((resolve) => {
        releaseOne = resolve;
      });
      const request = vi.fn(async ({ path }: { path: string }) => {
        requestedPaths.push(path);
        if (path === "/api/version") {
          return {
            ok: true,
            status: 200,
            statusText: "OK",
            headers: {},
            body: JSON.stringify({ version: EXPECTED_BACKEND_VERSION }),
          };
        }
        if (path.includes("profile=one")) {
          await holdOne;
        }
        const data_url = path.includes("profile=two") ? pngTwo : pngOther;
        return {
          ok: true,
          status: 200,
          statusText: "OK",
          headers: {},
          body: JSON.stringify({ data_url }),
        };
      });
      const readMediaDataUrl = vi.fn(async () => pngOther);
      window.hermesDesktop = { windowType: "tauri", request, readMediaDataUrl };

      const msg: ChatMessage = {
        id: "m-r12-profile",
        role: "assistant",
        createdAt: 1,
        status: "complete",
        blocks: [
          {
            type: "text",
            text: "结果：![上传图](/home/uploads/shared.png) ![网关图](/api/media/file?path=%2Fhome%2Fuploads%2Fa%2520b.png&profile=foreign)",
          },
          {
            type: "image",
            image: { url: "/api/media?path=%2Fhome%2Fuploads%2Fblock.png&profile=foreign", alt: "块图" },
          },
        ],
      };

      const { rerender } = render(
        <MediaProfileContext.Provider value="one">
          <RichCopyButton message={msg} />
        </MediaProfileContext.Provider>,
      );

      // Start rich copy under profile "one", then switch context to "two" before "one" finishes.
      fireEvent.click(screen.getByTestId("message-rich-copy-btn"));
      await waitFor(() => {
        expect(requestedPaths.some((p) => p.includes("profile=one"))).toBe(true);
      });
      rerender(
        <MediaProfileContext.Provider value="two">
          <RichCopyButton message={msg} />
        </MediaProfileContext.Provider>,
      );
      releaseOne();
      await holdOne;
      await act(async () => {
        await Promise.resolve();
      });
      expect(writtenHtml).toHaveLength(0);

      // Now trigger rich copy under profile "two" while activeProfileAtom is still "other".
      requestedPaths.length = 0;
      fireEvent.click(screen.getByTestId("message-rich-copy-btn"));
      await waitFor(() => {
        expect(writtenHtml).toHaveLength(1);
      });

      const mediaReqs = requestedPaths.filter((p) => p.startsWith("/api/media"));
      expect(mediaReqs).toEqual([
        "/api/media?path=%2Fhome%2Fuploads%2Fshared.png&profile=two",
        "/api/media?path=%2Fhome%2Fuploads%2Fa%2520b.png&profile=two",
        "/api/media?path=%2Fhome%2Fuploads%2Fblock.png&profile=two",
      ]);
      expect(readMediaDataUrl).not.toHaveBeenCalled();
      expect(writtenHtml[0]!.html).toContain(pngTwo);
      expect(writtenHtml[0]!.html).not.toContain(pngOther);
      expect(writtenHtml[0]!.plain).not.toContain("/api/media");
      expect(writtenHtml[0]!.plain).not.toContain("/home/uploads/");
    } finally {
      cleanup();
      getDefaultStore().set(activeProfileAtom, prevActive);
      resetVersionCheck();
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
      delete window.__HERMES_RUNTIME__;
      delete window.hermesDesktop;
      delete window.__TAURI_INTERNALS__;
    }
  });

  it("R13 P1-1: derives safe filename alt without query/profile leaks for unnamed Core media image parts via hermesUIMessageToChatMessage", async () => {
    const uiMsg: HermesUIMessage = {
      id: "r13-unnamed-media",
      sessionId: "s-r13",
      role: "assistant",
      createdAt: 1,
      status: "complete",
      parts: [
        { type: "text", text: "Intro" },
        { type: "image", url: "/api/media/file?path=%2Fhome%2Fuploads%2Fshared.png&profile=foreign" },
        { type: "image", url: "/api/media?path=%2Fhome%2Fuploads%2Fchart.png&profile=foreign" },
        { type: "image", url: "/api/media/file?path=%2Fhome%2Fuploads%2Fnamed.png&profile=foreign", alt: "显式标题 A/B" },
      ],
    };
    const chatMsg = hermesUIMessageToChatMessage(uiMsg)!;
    const built = buildAssistantRichCopySource(chatMsg);
    const pngTwo = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGMAAQAABQABDQottAAAAABJRU5ErkJggg==";
    const out: Array<{ html: string; plain: string }> = [];
    const res = await copyRichContentToClipboard({
      html: built.html,
      plainText: built.plainText,
      mediaProfile: "two",
      allowLocalFilePaths: true,
      isTauri: false,
      fetchLocalDataUrl: async () => pngTwo,
      writeWebRich: async (html, plain) => { out.push({ html, plain }); },
    });

    expect(res.ok).toBe(true);
    expect(res.missingImages).toBe(0);
    expect(out[0]!.html).toContain('alt="shared.png"');
    expect(out[0]!.html).toContain('alt="chart.png"');
    expect(out[0]!.html).toContain('alt="显式标题 A/B"');
    for (const leak of ["?path=", "%2F", "uploads", "foreign", "file?path", "media?path"]) {
      expect(out[0]!.html).not.toContain(leak);
      expect(out[0]!.plain).not.toContain(leak);
    }
  });
});

describe("ProgressBlock dual-threshold stuck detection, dual clock, and offline frozen timestamp (H250 1.9)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 29, 14, 30, 0));
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("uses 5m (300s) threshold for model silence and 15m (900s) threshold for active tool execution", () => {
    expect(STUCK_MODEL_THRESHOLD_S).toBe(300);
    expect(STUCK_TOOL_THRESHOLD_S).toBe(900);
    expect(STEP_DUAL_CLOCK_THRESHOLD_S).toBe(60);

    const now = Date.now();
    // 4m59s model silence -> NOT stuck yet.
    expect(
      evaluateProgressClock({ turnStartedAt: now - 299_000, hasRunningTool: false, nowMs: now }).isStuck,
    ).toBe(false);
    // 5m00s model silence -> STUCK!
    const modelStuck = evaluateProgressClock({
      turnStartedAt: now - 300_000,
      hasRunningTool: false,
      nowMs: now,
    });
    expect(modelStuck.isStuck).toBe(true);
    expect(modelStuck.stuckMinutes).toBe(5);

    // 10m active tool execution -> NOT stuck (under 15m tool threshold).
    render(
      <ProgressBlock
        turnStartedAt={now - 600_000}
        stepStartedAt={now - 600_000}
        hasRunningTool
        progressText="正在运行终端命令"
      />,
    );
    const toolStatus = screen.getByRole("status");
    expect(toolStatus.getAttribute("data-stuck")).toBeNull();
    expect(toolStatus.textContent).not.toContain("可能已卡住");
    cleanup();

    // 15m active tool execution -> STUCK!
    render(
      <ProgressBlock
        turnStartedAt={now - 900_000}
        stepStartedAt={now - 900_000}
        hasRunningTool
        progressText="正在运行终端命令"
      />,
    );
    const stuckToolStatus = screen.getByRole("status");
    expect(stuckToolStatus.getAttribute("data-stuck")).toBe("true");
    expect(stuckToolStatus.textContent).toContain("可能已卡住（已 15 分钟无进展）");
  });

  it("displays dual clock (step / turn) when a single step exceeds 60s", () => {
    const now = Date.now();
    render(
      <ProgressBlock
        turnStartedAt={now - 185_000} // 3:05 total
        stepStartedAt={now - 75_000} // 1:15 step
        hasRunningTool
        progressText="正在构建"
      />,
    );
    const status = screen.getByRole("status");
    expect(status.textContent).toContain("1:15 / 3:05");
    expect(status.querySelector('[data-dual-clock="true"]')?.getAttribute("title")).toBe(
      "当前步骤耗时 / 本轮总耗时",
    );
  });

  it("freezes the stopwatch and shows '上次进展 HH:MM' when gateway is disconnected/offline", () => {
    const now = Date.now();
    const lastProgress = new Date(2026, 11, 29, 14, 22, 0).getTime();
    const expectedHHMM = formatClockHHMM(lastProgress);

    const store = createStore();
    store.set(gwConnectionAtom, "closed");

    render(
      <Provider store={store}>
        <ProgressBlock
          turnStartedAt={now - 120_000}
          lastProgressAt={lastProgress}
          progressText="正在运行"
        />
      </Provider>,
    );

    const status = screen.getByRole("status");
    expect(status.getAttribute("data-clock-state")).toBe("offline");
    expect(status.textContent).toContain(`上次进展 ${expectedHHMM}`);
    expect(status.textContent).not.toContain("2:00");

    // Advancing wall clock while offline MUST NOT tick the frozen timestamp.
    act(() => {
      vi.advanceTimersByTime(30_000);
    });
    expect(status.textContent).toContain(`上次进展 ${expectedHHMM}`);

    // P1-5: reconnect backoff ("connecting") MUST stay frozen offline without flickering a live stopwatch.
    act(() => {
      store.set(gwConnectionAtom, "connecting");
      vi.advanceTimersByTime(5_000);
    });
    expect(status.getAttribute("data-clock-state")).toBe("offline");
    expect(status.textContent).toContain(`上次进展 ${expectedHHMM}`);

    // Once reconnected ("open"), live ticking resumes.
    act(() => {
      store.set(gwConnectionAtom, "open");
      vi.advanceTimersByTime(1_000);
    });
    expect(status.getAttribute("data-clock-state")).toBe("live");
  });

  it("P0-3: refreshes lastProgressAt synchronously when a long tool inserted before progress finishes, preventing false stuck alert", () => {
    const t0 = Date.now();
    const runningMessage: ChatMessage = {
      id: "turn-tool-stuck-regression",
      role: "assistant",
      createdAt: t0,
      status: "streaming",
      blocks: [
        {
          type: "tool",
          tool: { tool_id: "cmd-1", name: "terminal", status: "running", startedAt: t0 },
        },
        { type: "progress", text: "正在运行终端命令" },
      ],
    };

    const { rerender } = render(
      <MessageBlocks message={runningMessage} streaming turnStartedAt={t0} />,
    );

    // 6 minutes into active tool execution -> under 15m tool threshold, NOT stuck.
    act(() => {
      vi.advanceTimersByTime(360_000);
    });
    expect(screen.getByRole("status").getAttribute("data-stuck")).toBeNull();

    // Tool finishes at t0 + 360s while trailing progress block stays at blocks.at(-1).
    const doneAt = Date.now();
    const afterToolMessage: ChatMessage = {
      ...runningMessage,
      blocks: [
        {
          type: "tool",
          tool: {
            tool_id: "cmd-1",
            name: "terminal",
            status: "done",
            startedAt: t0,
            completedAt: doneAt,
          },
        },
        { type: "progress", text: "思考中" },
      ],
    };

    rerender(<MessageBlocks message={afterToolMessage} streaming turnStartedAt={t0} />);
    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    // MUST NOT falsely report stuck 1s after a 6-minute tool completes!
    expect(screen.getByRole("status").getAttribute("data-stuck")).toBeNull();
    expect(screen.getByRole("status").textContent).not.toContain("可能已卡住");

    // Only after 5 full minutes (300s) of post-tool model silence does it report stuck.
    act(() => {
      vi.advanceTimersByTime(300_000);
    });
    expect(screen.getByRole("status").getAttribute("data-stuck")).toBe("true");
    expect(screen.getByRole("status").textContent).toContain("可能已卡住（已 5 分钟无进展）");
  });
});
