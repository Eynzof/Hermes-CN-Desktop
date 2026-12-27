import { createStore } from "jotai/vanilla";
import { describe, expect, it, vi } from "vitest";
import type { HermesMessagePart, HermesUIMessage } from "@hermes/protocol";
import {
  applyGatewayEventAtom,
  chatRuntimeBySessionAtom,
  createEmptyChatRuntime,
  drainLiveMessagesAtom,
  markSessionInterruptedAtom,
  markStreamsReconnectingAtom,
  recoverCompletedTurnFromStoredMessagesAtom,
  reduceGatewayEvent,
  resetStreamStateAtom,
  startPromptAtom,
  terminateAllStreamsAtom,
} from "./chat";

function assistantMessage(runtime: ReturnType<typeof createEmptyChatRuntime>): HermesUIMessage {
  const message = runtime.messages.find((item) => item.role === "assistant");
  expect(message).toBeDefined();
  return message!;
}

function systemMessage(runtime: ReturnType<typeof createEmptyChatRuntime>): HermesUIMessage {
  const message = runtime.messages.find((item) => item.role === "system");
  expect(message).toBeDefined();
  return message!;
}

function textFromParts(parts: HermesMessagePart[]): string {
  return parts
    .filter((part): part is Extract<HermesMessagePart, { type: "text" }> => part.type === "text")
    .map((part) => part.text)
    .join("");
}

function runtimeMessage(overrides: Partial<HermesUIMessage>): HermesUIMessage {
  return {
    id: "m1",
    sessionId: "s1",
    role: "assistant",
    createdAt: 1,
    status: "complete",
    parts: [{ type: "text", text: "hello" }],
    ...overrides,
  };
}

describe("gwSessionIdAtom (persisted)", () => {
  it("persists writes to the UI store and removes the key when cleared", async () => {
    vi.resetModules();
    const uiStore = await import("@/lib/ui-store");
    uiStore.__resetUiStoreForTests();
    const chat = await import("./chat");
    const store = createStore();
    store.set(chat.gwSessionIdAtom, "gws-live-789");
    expect(uiStore.readUiValue("hermes.gateway-session-id", null)).toBe("gws-live-789");
    store.set(chat.gwSessionIdAtom, null);
    expect(uiStore.readUiValue("hermes.gateway-session-id", "fallback")).toBe("fallback");
  });

  it("restores a persisted gateway session id after a reload (F5)", async () => {
    vi.resetModules();
    const uiStore = await import("@/lib/ui-store");
    uiStore.__resetUiStoreForTests({ "hermes.gateway-session-id": "gws-persisted-456" });
    const chat = await import("./chat");
    expect(createStore().get(chat.gwSessionIdAtom)).toBe("gws-persisted-456");
  });
});

describe("chat runtime reducer", () => {
  it.each([
    ["complete", 1], ["error", 0], ["interrupted", 0], [undefined, 0],
  ] as const)("counts confirmed completions for sending queued messages: %s", (status, count) => {
    const result = reduceGatewayEvent(createEmptyChatRuntime(), {
      type: "message.complete", session_id: "s1", payload: { status, text: "end" },
    });
    expect(result.normalCompletionCount ?? 0).toBe(count);
  });

  it("uses message.complete payload even when no deltas were received", () => {
    const next = reduceGatewayEvent(
      createEmptyChatRuntime(1),
      {
        type: "message.complete",
        session_id: "s1",
        payload: { text: "最终回复", reasoning: "推理", status: "complete" },
      },
      10,
    );

    const message = assistantMessage(next);
    expect(message).toMatchObject({
      role: "assistant",
      status: "complete",
      parts: [
        { type: "reasoning", text: "推理" },
        { type: "text", text: "最终回复" },
      ],
    });
    expect(next.streamStatus).toBe("complete");
  });

  it("replaces a corrupt streamed prefix with the authoritative completion text", () => {
    let runtime = reduceGatewayEvent(
      createEmptyChatRuntime(1),
      {
        type: "reasoning.delta",
        session_id: "s1",
        payload: { text: "同一段推理" },
      },
      10,
    );
    runtime = reduceGatewayEvent(runtime, {
      type: "message.delta",
      session_id: "s1",
      payload: { text: "乱序流式前缀" },
    }, 20);
    runtime = reduceGatewayEvent(runtime, {
      type: "message.complete",
      session_id: "s1",
      payload: {
        text: "这是唯一正确的最终回复。",
        reasoning: "同一段推理",
        status: "complete",
      },
    }, 30);

    const message = assistantMessage(runtime);
    expect(textFromParts(message.parts)).toBe("这是唯一正确的最终回复。");
    expect(textFromParts(message.parts)).not.toContain("乱序流式前缀");
    expect(message.parts).toEqual([
      { type: "reasoning", text: "同一段推理" },
      { type: "text", text: "这是唯一正确的最终回复。" },
    ]);
  });

  it("keeps one assistant id from stream start through completion", () => {
    const started = reduceGatewayEvent(
      createEmptyChatRuntime(1),
      { type: "message.start", session_id: "s1" },
      10,
    );

    const withText = reduceGatewayEvent(
      started,
      {
        type: "message.delta",
        session_id: "s1",
        payload: { text: "hello" },
      },
      20,
    );

    const complete = reduceGatewayEvent(
      withText,
      {
        type: "message.complete",
        session_id: "s1",
        payload: { status: "complete" },
      },
      30,
    );

    expect(assistantMessage(started).id).toBe("live-assistant-10");
    expect(assistantMessage(complete).id).toBe("live-assistant-10");
    expect(assistantMessage(complete).status).toBe("complete");
    expect(complete.activeAssistantId).toBeUndefined();
  });

  it("preserves the optimistic assistant id created when the prompt was sent", () => {
    const runtime = {
      ...createEmptyChatRuntime(1),
      streamStatus: "streaming" as const,
      activeAssistantId: "live-assistant-5",
      turnStartedAt: 5,
    };

    const started = reduceGatewayEvent(
      runtime,
      { type: "message.start", session_id: "s1" },
      10,
    );

    expect(started.activeAssistantId).toBe("live-assistant-5");
    expect(assistantMessage(started).id).toBe("live-assistant-5");
  });

  it("shows CLI spinner thinking placeholders as progress parts and removes them on completion", () => {
    const placeholder = "ಠ_ಠ deliberating... (⌐■_■) contemplating...";
    const thinking = reduceGatewayEvent(
      createEmptyChatRuntime(1),
      {
        type: "thinking.delta",
        session_id: "s1",
        payload: { text: placeholder },
      },
      10,
    );

    expect(assistantMessage(thinking).parts).toEqual([{ type: "progress", text: placeholder }]);

    const complete = reduceGatewayEvent(
      thinking,
      {
        type: "message.complete",
        session_id: "s1",
        payload: { text: "完成", status: "complete" },
      },
      20,
    );

    expect(assistantMessage(complete).parts).toEqual([{ type: "text", text: "完成" }]);
  });

  it("removes progress when real output resumes", () => {
    const thinking = reduceGatewayEvent(
      createEmptyChatRuntime(1),
      {
        type: "thinking.delta",
        session_id: "s1",
        payload: { text: "ಠ_ಠ deliberating..." },
      },
      10,
    );
    const next = reduceGatewayEvent(
      thinking,
      {
        type: "message.delta",
        session_id: "s1",
        payload: { text: "继续回复。" },
      },
      20,
    );

    expect(assistantMessage(next).parts).toEqual([{ type: "text", text: "继续回复。" }]);
  });

  it("updates the same progress part on repeated placeholder deltas", () => {
    const firstPlaceholder = "ಠ_ಠ deliberating...";
    const secondPlaceholder = "(⌐■_■) contemplating...";
    const thinking = reduceGatewayEvent(
      createEmptyChatRuntime(1),
      {
        type: "thinking.delta",
        session_id: "s1",
        payload: { text: firstPlaceholder },
      },
      10,
    );
    const next = reduceGatewayEvent(
      thinking,
      {
        type: "thinking.delta",
        session_id: "s1",
        payload: { text: secondPlaceholder },
      },
      20,
    );

    expect(assistantMessage(next).parts).toEqual([{ type: "progress", text: secondPlaceholder }]);
  });

  it("keeps live progress stable when tools start", () => {
    const thinking = reduceGatewayEvent(
      createEmptyChatRuntime(1),
      {
        type: "thinking.delta",
        session_id: "s1",
        payload: { text: "ಠ_ಠ deliberating..." },
      },
      10,
    );
    const next = reduceGatewayEvent(
      thinking,
      {
        type: "tool.start",
        session_id: "s1",
        payload: { tool_id: "read-1", name: "read_file", context: "app.tsx" },
      },
      20,
    );

    expect(assistantMessage(next).parts).toEqual([
      expect.objectContaining({ type: "tool", toolCallId: "read-1" }),
      { type: "progress", text: "ಠ_ಠ deliberating..." },
    ]);
  });

  it("keeps real reasoning deltas", () => {
    const next = reduceGatewayEvent(
      createEmptyChatRuntime(1),
      {
        type: "reasoning.delta",
        session_id: "s1",
        payload: { text: "正在分析用户输入和约束。" },
      },
      10,
    );

    expect(assistantMessage(next).parts).toEqual([
      { type: "reasoning", text: "正在分析用户输入和约束。" },
    ]);
  });

  it("updates duplicate tool names by toolCallId when available", () => {
    const first = reduceGatewayEvent(
      createEmptyChatRuntime(1),
      {
        type: "tool.start",
        session_id: "s1",
        payload: { tool_id: "a", name: "shell", context: "first" },
      },
      10,
    );
    const started = reduceGatewayEvent(
      first,
      {
        type: "tool.start",
        session_id: "s1",
        payload: { tool_id: "b", name: "shell", context: "second" },
      },
      20,
    );

    const next = reduceGatewayEvent(
      started,
      {
        type: "tool.complete",
        session_id: "s1",
        payload: { tool_id: "b", name: "shell", summary: "done" },
      },
      30,
    );

    expect(assistantMessage(next).parts).toEqual([
      expect.objectContaining({ type: "tool", toolCallId: "a", state: "running" }),
      expect.objectContaining({ type: "tool", toolCallId: "b", state: "done", output: "done" }),
    ]);
  });

  it("uses gateway tool duration when completing live tools", () => {
    const started = reduceGatewayEvent(
      createEmptyChatRuntime(1),
      {
        type: "tool.start",
        session_id: "s1",
        payload: { tool_id: "read-1", name: "read_file", context: "app.tsx" },
      },
      1000,
    );

    const next = reduceGatewayEvent(
      started,
      {
        type: "tool.complete",
        session_id: "s1",
        payload: { tool_id: "read-1", summary: "done", duration_s: 2.25 },
      },
      9000,
    );

    expect(assistantMessage(next).parts[0]).toEqual(
      expect.objectContaining({
        type: "tool",
        state: "done",
        completedAt: 3250,
      }),
    );
  });

  it("keeps text and tool calls in one ordered assistant turn", () => {
    const started = reduceGatewayEvent(
      createEmptyChatRuntime(1),
      {
        type: "message.delta",
        session_id: "s1",
        payload: { text: "我先检查。" },
      },
      10,
    );
    const toolStarted = reduceGatewayEvent(
      started,
      {
        type: "tool.start",
        session_id: "s1",
        payload: { tool_id: "read-1", name: "read_file", context: "app.tsx" },
      },
      20,
    );
    const toolDone = reduceGatewayEvent(
      toolStarted,
      {
        type: "tool.complete",
        session_id: "s1",
        payload: { tool_id: "read-1", summary: "read ok" },
      },
      30,
    );
    const moreText = reduceGatewayEvent(
      toolDone,
      {
        type: "message.delta",
        session_id: "s1",
        payload: { text: "结论如下。" },
      },
      40,
    );
    const complete = reduceGatewayEvent(
      moreText,
      {
        type: "message.complete",
        session_id: "s1",
        payload: { status: "complete" },
      },
      50,
    );

    const message = assistantMessage(complete);
    expect(message.parts).toEqual([
      { type: "text", text: "我先检查。" },
      expect.objectContaining({
        type: "tool",
        toolCallId: "read-1",
        name: "read_file",
        state: "done",
        output: "read ok",
      }),
      { type: "text", text: "结论如下。" },
    ]);
    expect(textFromParts(message.parts)).toBe("我先检查。结论如下。");
  });

  it("preserves pre-tool commentary while replacing a corrupt final segment", () => {
    let runtime = reduceGatewayEvent(
      createEmptyChatRuntime(1),
      {
        type: "message.delta",
        session_id: "s1",
        payload: { text: "我先检查。" },
      },
      10,
    );
    runtime = reduceGatewayEvent(runtime, {
      type: "tool.start",
      session_id: "s1",
      payload: { tool_id: "read-1", name: "read_file" },
    }, 20);
    runtime = reduceGatewayEvent(runtime, {
      type: "tool.complete",
      session_id: "s1",
      payload: { tool_id: "read-1", summary: "ok" },
    }, 30);
    runtime = reduceGatewayEvent(runtime, {
      type: "message.delta",
      session_id: "s1",
      payload: { text: "损坏的尾部" },
    }, 40);
    runtime = reduceGatewayEvent(runtime, {
      type: "message.complete",
      session_id: "s1",
      payload: { text: "最终结论。", status: "complete" },
    }, 50);

    expect(assistantMessage(runtime).parts).toEqual([
      { type: "text", text: "我先检查。" },
      expect.objectContaining({
        type: "tool",
        toolCallId: "read-1",
        state: "done",
      }),
      { type: "text", text: "最终结论。" },
    ]);
  });

  it("records usage and timing metadata on complete", () => {
    let rt = reduceGatewayEvent(
      createEmptyChatRuntime(1),
      { type: "message.start", session_id: "s1" },
      100,
    );
    rt = reduceGatewayEvent(rt, {
      type: "message.delta",
      session_id: "s1",
      payload: { text: "hello" },
    }, 250);
    rt = reduceGatewayEvent(rt, {
      type: "message.complete",
      session_id: "s1",
      payload: {
        status: "complete",
        usage: {
          input: 10,
          output: 20,
          total: 30,
          model: "gpt-5.4",
          cost_usd: 0.01,
          cost_status: "estimated",
          finish_reason: "stop",
        },
      },
    }, 1100);

    expect(assistantMessage(rt).metadata).toMatchObject({
      usage: { tokensInput: 10, tokensOutput: 20, tokensTotal: 30 },
      timing: { startedAt: 100, firstTokenAt: 250, completedAt: 1100, ttftMs: 150, durationMs: 1000 },
      model: "gpt-5.4",
      costUsd: 0.01,
      costStatus: "estimated",
      finishReason: "stop",
    });
  });

  it("records interrupted completions as finishReason metadata", () => {
    let rt = reduceGatewayEvent(
      createEmptyChatRuntime(1),
      { type: "message.delta", session_id: "s1", payload: { text: "处理中" } },
      100,
    );
    rt = reduceGatewayEvent(rt, {
      type: "message.complete",
      session_id: "s1",
      payload: {
        status: "interrupted",
        text: "Operation interrupted: waiting for model response (1.7s elapsed).",
      },
    }, 1_100);

    expect(assistantMessage(rt).status).toBe("complete");
    expect(assistantMessage(rt).metadata?.finishReason).toBe("interrupted");
    expect(rt.streamStatus).toBe("complete");
  });

  it("warning and error completion generate notice messages without replacing assistant content", () => {
    let rt = reduceGatewayEvent(
      createEmptyChatRuntime(1),
      {
        type: "message.delta",
        session_id: "s1",
        payload: { text: "partial" },
      },
      10,
    );
    rt = reduceGatewayEvent(rt, {
      type: "message.complete",
      session_id: "s1",
      payload: { status: "error", warning: "quota low", error: "API key invalid (401)" },
    }, 20);

    expect(assistantMessage(rt).parts).toEqual([{ type: "text", text: "partial" }]);
    expect(rt.messages.filter((message) => message.role === "system")).toEqual([
      expect.objectContaining({ parts: [{ type: "notice", level: "warning", text: "quota low" }] }),
      expect.objectContaining({ parts: [{ type: "notice", level: "error", text: "API key invalid (401)" }] }),
    ]);
  });

  it("keeps multiple pending approvals for one session", () => {
    const first = reduceGatewayEvent(
      createEmptyChatRuntime(1),
      {
        type: "approval.request",
        session_id: "s1",
        payload: { request_id: "r1", command: "rm -rf tmp" },
      },
      10,
    );
    const second = reduceGatewayEvent(
      first,
      {
        type: "approval.request",
        session_id: "s1",
        payload: { request_id: "r2", command: "git push" },
      },
      20,
    );

    expect(second.pendingApprovals.map((item) => item.requestId)).toEqual(["r1", "r2"]);
  });

  it("gateway.disconnected resets streaming sessions to error", () => {
    const streaming = reduceGatewayEvent(
      createEmptyChatRuntime(1),
      { type: "message.start", session_id: "s1" },
      10,
    );
    expect(streaming.streamStatus).toBe("streaming");

    const disconnected = reduceGatewayEvent(
      streaming,
      { type: "gateway.disconnected", payload: { message: "connection lost" } },
      20,
    );
    expect(disconnected.streamStatus).toBe("error");
    expect(disconnected.statusMessage).toBe("连接已断开");
    expect(assistantMessage(disconnected).status).toBe("error");
  });

  it("gateway.disconnected marks live tool parts as errored", () => {
    let runtime = reduceGatewayEvent(
      createEmptyChatRuntime(1),
      {
        type: "tool.start",
        session_id: "s1",
        payload: { tool_id: "read-1", name: "read_file", context: "app.tsx" },
      },
      10,
    );
    runtime = reduceGatewayEvent(
      runtime,
      {
        type: "thinking.delta",
        session_id: "s1",
        payload: { text: "ಠ_ಠ deliberating..." },
      },
      15,
    );

    const disconnected = reduceGatewayEvent(
      runtime,
      { type: "gateway.disconnected", payload: { message: "connection lost" } },
      20,
    );

    expect(assistantMessage(disconnected).parts).toEqual([
      expect.objectContaining({ type: "tool", toolCallId: "read-1", state: "error" }),
    ]);
  });

  it("gateway.disconnected leaves idle sessions unchanged", () => {
    const idle = createEmptyChatRuntime(1);
    const result = reduceGatewayEvent(
      idle,
      { type: "gateway.disconnected", payload: { message: "connection lost" } },
      10,
    );
    expect(result).toBe(idle);
  });

  it("shows provider wait status and clears it when output arrives", () => {
    let rt = reduceGatewayEvent(
      createEmptyChatRuntime(1),
      { type: "message.start", session_id: "s1" },
      10,
    );

    rt = reduceGatewayEvent(rt, {
      type: "status.update",
      session_id: "s1",
      payload: { kind: "provider_wait", text: "仍在等待模型输出" },
    }, 20);

    expect(rt.statusMessage).toBe("仍在等待模型输出");
    expect(rt.statusKind).toBe("provider_wait");
    expect(rt.statusUpdatedAt).toBe(20);

    rt = reduceGatewayEvent(rt, {
      type: "message.delta",
      session_id: "s1",
      payload: { text: "hello" },
    }, 30);

    expect(rt.statusMessage).toBe("");
    expect(rt.statusKind).toBeUndefined();
    expect(rt.statusUpdatedAt).toBeUndefined();
    expect(assistantMessage(rt).parts).toEqual([{ type: "text", text: "hello" }]);
  });
});

describe("full conversation lifecycle", () => {
  it("recovers from mid-stream disconnect and processes new message with a new assistant id", () => {
    let rt = reduceGatewayEvent(
      createEmptyChatRuntime(1),
      { type: "message.start", session_id: "s1" },
      10,
    );
    const firstAssistantId = assistantMessage(rt).id;

    rt = reduceGatewayEvent(rt, {
      type: "message.delta",
      session_id: "s1",
      payload: { text: "开始" },
    }, 20);

    rt = reduceGatewayEvent(rt, {
      type: "gateway.disconnected",
      payload: { message: "connection lost" },
    }, 30);
    expect(rt.streamStatus).toBe("error");
    expect(assistantMessage(rt).status).toBe("error");

    rt = reduceGatewayEvent(rt, { type: "message.start", session_id: "s1" }, 40);
    expect(rt.streamStatus).toBe("streaming");
    expect(rt.activeAssistantId).toBe("live-assistant-40");

    rt = reduceGatewayEvent(rt, {
      type: "message.complete",
      session_id: "s1",
      payload: { text: "恢复后的回复", status: "complete" },
    }, 50);
    expect(rt.streamStatus).toBe("complete");
    expect(rt.messages.map((message) => message.id)).toContain(firstAssistantId);
    expect(assistantMessage({ ...rt, messages: rt.messages.slice(1) }).parts).toEqual([
      { type: "text", text: "恢复后的回复" },
    ]);
  });

  it("handles reasoning followed by tools and text", () => {
    let rt = reduceGatewayEvent(
      createEmptyChatRuntime(1),
      { type: "message.start", session_id: "s1" },
      10,
    );

    rt = reduceGatewayEvent(rt, {
      type: "reasoning.delta",
      session_id: "s1",
      payload: { text: "需要读取文件。" },
    }, 20);

    rt = reduceGatewayEvent(rt, {
      type: "tool.start",
      session_id: "s1",
      payload: { tool_id: "read-1", name: "read_file", context: "config.ts" },
    }, 30);

    rt = reduceGatewayEvent(rt, {
      type: "tool.complete",
      session_id: "s1",
      payload: { tool_id: "read-1", summary: "读取完成" },
    }, 40);

    rt = reduceGatewayEvent(rt, {
      type: "message.delta",
      session_id: "s1",
      payload: { text: "根据文件内容，" },
    }, 50);

    rt = reduceGatewayEvent(rt, {
      type: "message.complete",
      session_id: "s1",
      payload: { status: "complete" },
    }, 60);

    expect(assistantMessage(rt).parts.map((part) => part.type)).toEqual([
      "reasoning",
      "tool",
      "text",
    ]);
    expect(assistantMessage(rt).parts[1]).toEqual(
      expect.objectContaining({ type: "tool", state: "done" }),
    );
  });

  it("approval during streaming preserves buffered canonical content", () => {
    let rt = reduceGatewayEvent(
      createEmptyChatRuntime(1),
      { type: "message.start", session_id: "s1" },
      10,
    );

    rt = reduceGatewayEvent(rt, {
      type: "message.delta",
      session_id: "s1",
      payload: { text: "我需要执行命令。" },
    }, 20);

    rt = reduceGatewayEvent(rt, {
      type: "approval.request",
      session_id: "s1",
      payload: { request_id: "r1", command: "rm -rf tmp" },
    }, 30);

    expect(rt.pendingApprovals).toHaveLength(1);
    expect(assistantMessage(rt).parts).toEqual([{ type: "text", text: "我需要执行命令。" }]);
    expect(rt.streamStatus).toBe("streaming");
  });

  it("error event during streaming appends a notice and transitions to error state", () => {
    let rt = reduceGatewayEvent(
      createEmptyChatRuntime(1),
      { type: "message.start", session_id: "s1" },
      10,
    );

    rt = reduceGatewayEvent(rt, {
      type: "message.delta",
      session_id: "s1",
      payload: { text: "partial" },
    }, 20);

    rt = reduceGatewayEvent(rt, {
      type: "error",
      session_id: "s1",
      payload: { message: "rate limit exceeded" },
    }, 30);

    expect(rt.streamStatus).toBe("error");
    expect(rt.statusMessage).toBe("rate limit exceeded");
    expect(systemMessage(rt).parts).toEqual([
      { type: "notice", level: "error", text: "rate limit exceeded" },
    ]);
  });
});

describe("markStreamsReconnectingAtom", () => {
  it("keeps the in-flight turn alive (transient) instead of erroring it", () => {
    const store = createStore();
    store.set(startPromptAtom, { sessionId: "s1", text: "hi", now: 5 });

    store.set(markStreamsReconnectingAtom);

    const runtime = store.get(chatRuntimeBySessionAtom).s1;
    // status is transient, not terminal
    expect(runtime.streamStatus).toBe("connecting");
    expect(runtime.statusMessage).toBe("连接断开，正在重新连接…");
    expect(runtime.statusKind).toBe("info");
    // the in-flight message + activeAssistantId survive (not cleared / not error)
    expect(runtime.activeAssistantId).toBe("live-assistant-5");
    expect(assistantMessage(runtime).status).not.toBe("error");
  });

  it("lets a post-reconnect delta resume onto the SAME assistant message", () => {
    const store = createStore();
    store.set(startPromptAtom, { sessionId: "s1", text: "hi", now: 5 });
    store.set(markStreamsReconnectingAtom);

    store.set(chatRuntimeBySessionAtom, (state) => ({
      ...state,
      s1: reduceGatewayEvent(
        state.s1,
        { type: "message.delta", session_id: "s1", payload: { text: "world" } },
        10,
      ),
    }));

    const runtime = store.get(chatRuntimeBySessionAtom).s1;
    expect(runtime.activeAssistantId).toBe("live-assistant-5");
    expect(runtime.streamStatus).toBe("streaming");
    expect(textFromParts(assistantMessage(runtime).parts)).toContain("world");
  });

  it("does not touch sessions that are not actively streaming", () => {
    const store = createStore();
    store.set(chatRuntimeBySessionAtom, (state) => ({
      ...state,
      done: { ...createEmptyChatRuntime(), streamStatus: "complete" },
    }));

    store.set(markStreamsReconnectingAtom);

    expect(store.get(chatRuntimeBySessionAtom).done.streamStatus).toBe("complete");
  });
});

describe("startPromptAtom", () => {
  it("adds optimistic user and assistant messages", () => {
    const store = createStore();

    store.set(startPromptAtom, { sessionId: "s1", text: "hello", now: 5 });

    const runtime = store.get(chatRuntimeBySessionAtom).s1;
    expect(runtime.messages).toEqual([
      expect.objectContaining({
        id: "live-user-5",
        role: "user",
        parts: [{ type: "text", text: "hello" }],
      }),
      expect.objectContaining({
        id: "live-assistant-5",
        role: "assistant",
        status: "streaming",
        parts: [{ type: "progress", text: "正在唤醒 Hermes…" }],
      }),
    ]);
    expect(runtime.activeAssistantId).toBe("live-assistant-5");
    expect(runtime.streamStatus).toBe("streaming");
  });


  it.each([true, false])("keeps the active tool stage when the saved user turn is present: %s", (withUser) => {
    const store = createStore();
    store.set(startPromptAtom, { sessionId: "s1", text: "开始", now: 1000, historyBoundaryId: withUser ? null : undefined });
    store.set(applyGatewayEventAtom, { type: "message.delta", session_id: "s1", payload: { text: "第二步" } });
    store.set(applyGatewayEventAtom, { type: "tool.start", session_id: "s1", payload: { tool_id: "step2", name: "terminal" } });
    const active = assistantMessage(store.get(chatRuntimeBySessionAtom).s1);
    const snapshot: HermesUIMessage = { ...active, id: "stored-2", status: "complete", metadata: { finishReason: "tool_calls" } };
    store.set(recoverCompletedTurnFromStoredMessagesAtom, { sessionId: "s1", storedMessages: withUser ? [runtimeMessage({ id: "user", role: "user" }), snapshot] : [snapshot] });
    expect(assistantMessage(store.get(chatRuntimeBySessionAtom).s1)).toEqual(active);
    expect(store.get(chatRuntimeBySessionAtom).s1.streamStatus).toBe("streaming");
  });

  it("does not recover from stored reasoning/tools when the stored final text is still missing", () => {
    const store = createStore();

    store.set(startPromptAtom, { sessionId: "s1", text: "总结", now: 1_000, historyBoundaryId: null });
    store.set(chatRuntimeBySessionAtom, (state) => {
      let rt = state.s1;
      rt = reduceGatewayEvent(rt, {
        type: "reasoning.delta",
        session_id: "s1",
        payload: { text: "先检查。" },
      }, 1_500);
      rt = reduceGatewayEvent(rt, {
        type: "tool.start",
        session_id: "s1",
        payload: { tool_id: "t1", name: "read", context: "a.txt" },
      }, 1_600);
      rt = reduceGatewayEvent(rt, {
        type: "tool.complete",
        session_id: "s1",
        payload: { tool_id: "t1", summary: "ok" },
      }, 1_700);
      rt = reduceGatewayEvent(rt, {
        type: "message.delta",
        session_id: "s1",
        payload: { text: "最终回答不要消失。" },
      }, 1_800);
      return { ...state, s1: rt };
    });

    store.set(recoverCompletedTurnFromStoredMessagesAtom, {
      sessionId: "s1",
      now: 2_000,
      storedMessages: [
        runtimeMessage({ id: "user", role: "user" }),
        runtimeMessage({
          id: "stored-no-final-text-yet",
          sessionId: "s1",
          role: "assistant",
          status: "complete",
          createdAt: 1_900,
          parts: [
            { type: "reasoning", text: "先检查。" },
            { type: "tool", toolCallId: "t1", name: "read", state: "done", output: "ok", startedAt: 1_600, completedAt: 1_700 },
          ],
        }),
      ],
    });

    const runtime = store.get(chatRuntimeBySessionAtom).s1;
    expect(runtime.streamStatus).toBe("streaming");
    expect(textFromParts(assistantMessage(runtime).parts)).toBe("最终回答不要消失。");
  });

  it("does not finish a quick follow-up from the previous saved reply or a partial page", () => {
    const store = createStore();
    const old = runtimeMessage({ id: "db-old", createdAt: 1000 });
    const savedUser = runtimeMessage({ id: "db-new-user", role: "user", createdAt: 1100 });
    const reply = runtimeMessage({ id: "db-new", createdAt: 1200 });
    store.set(startPromptAtom, { sessionId: "s1", text: "再试一次", now: 1100, historyBoundaryId: old.id });
    for (const history of [[old], [savedUser, reply], [old, savedUser]]) {
      store.set(recoverCompletedTurnFromStoredMessagesAtom, { sessionId: "s1", storedMessages: history });
      expect(store.get(chatRuntimeBySessionAtom).s1.streamStatus).toBe("streaming");
    }
    store.set(recoverCompletedTurnFromStoredMessagesAtom, { sessionId: "s1", storedMessages: [old, savedUser, reply] });
    const completed = store.get(chatRuntimeBySessionAtom).s1;
    expect(completed.streamStatus).toBe("complete");
    store.set(recoverCompletedTurnFromStoredMessagesAtom, { sessionId: "s1", storedMessages: [old, savedUser, reply] });
    expect(store.get(chatRuntimeBySessionAtom).s1).toBe(completed);
  });

  it("uses the submission order for identical questions sharing a cached boundary", () => {
    const store = createStore();
    const boundary = runtimeMessage({ id: "boundary" });
    const history = [boundary];
    for (const n of [1, 2]) {
      store.set(startPromptAtom, { sessionId: "s1", text: "再试一次", now: 1000 + n, historyBoundaryId: boundary.id });
      history.push(runtimeMessage({ id: "user-" + n, role: "user", parts: [{ type: "text", text: "再试一次" }] }));
      store.set(recoverCompletedTurnFromStoredMessagesAtom, { sessionId: "s1", storedMessages: history });
      expect(store.get(chatRuntimeBySessionAtom).s1.streamStatus).toBe("streaming");
      history.push(runtimeMessage({ id: "reply-" + n }));
      store.set(recoverCompletedTurnFromStoredMessagesAtom, { sessionId: "s1", storedMessages: history });
      expect(store.get(chatRuntimeBySessionAtom).s1.streamStatus).toBe("complete");
    }
  });

  it("counts an uncached first submission before a follow-up with an empty cached boundary", () => {
    const store = createStore();
    const submit = { sessionId: "s1", text: "再试一次" };
    store.set(startPromptAtom, { ...submit, now: 1000 });
    store.set(applyGatewayEventAtom, { session_id: "s1", type: "message.complete", payload: { text: "上一次的回答" } });
    store.set(startPromptAtom, { ...submit, now: 1100, historyBoundaryId: null });
    const first = [runtimeMessage({ id: "u1", role: "user" }), runtimeMessage({ id: "a1" })];
    const waiting = [...first, runtimeMessage({ id: "u2", role: "user" })];
    for (const history of [first, waiting]) {
      store.set(recoverCompletedTurnFromStoredMessagesAtom, { sessionId: "s1", storedMessages: history });
      expect(store.get(chatRuntimeBySessionAtom).s1.streamStatus).toBe("streaming");
    }
    store.set(recoverCompletedTurnFromStoredMessagesAtom, { sessionId: "s1", storedMessages: [...waiting, runtimeMessage({ id: "a2" })] });
    expect(store.get(chatRuntimeBySessionAtom).s1.streamStatus).toBe("complete");
  });

  it("does not use an older positional reply once a later stored user is visible", () => {
    const store = createStore();
    const anchor = runtimeMessage({ id: "anchor" });
    store.set(startPromptAtom, { sessionId: "s1", text: "继续", now: 1100, historyBoundaryId: anchor.id });
    const history = [anchor, runtimeMessage({ id: "u1", role: "user" }), runtimeMessage({ id: "a1" }), runtimeMessage({ id: "u2", role: "user" })];
    store.set(recoverCompletedTurnFromStoredMessagesAtom, { sessionId: "s1", storedMessages: history });
    expect(store.get(chatRuntimeBySessionAtom).s1.streamStatus).toBe("streaming");
  });

  it("recovers an identified background turn only from its own saved completion", () => {
    const store = createStore();
    store.set(startPromptAtom, { sessionId: "s1", text: "开始", historyBoundaryId: null });
    for (const id of ["first", "second"]) {
      store.set(applyGatewayEventAtom, { session_id: "s1", type: "message.start", payload: { turn_id: id } });
    }
    const history = [runtimeMessage({ id: "user", role: "user" }),
      runtimeMessage({ id: "reply-1", metadata: { gatewayTurnId: "first" } })];
    store.set(recoverCompletedTurnFromStoredMessagesAtom, { sessionId: "s1", storedMessages: history });
    expect(store.get(chatRuntimeBySessionAtom).s1.streamStatus).toBe("streaming");
    history.push(runtimeMessage({ id: "reply-2", metadata: { gatewayTurnId: "second" } }));
    store.set(recoverCompletedTurnFromStoredMessagesAtom, { sessionId: "s1", storedMessages: history });
    expect(store.get(chatRuntimeBySessionAtom).s1.streamStatus).toBe("complete");
  });

  it("requires an identified turn when the submitter had no history snapshot", () => {
    const store = createStore();
    store.set(startPromptAtom, { sessionId: "s1", text: "继续", now: 1000 });
    const stored = [runtimeMessage({ createdAt: 1000, metadata: { gatewayTurnId: "new" } })];
    store.set(recoverCompletedTurnFromStoredMessagesAtom, { sessionId: "s1", storedMessages: stored });
    expect(store.get(chatRuntimeBySessionAtom).s1.streamStatus).toBe("streaming");
    store.set(applyGatewayEventAtom, { session_id: "s1", type: "message.start", payload: { turn_id: "new" } });
    store.set(recoverCompletedTurnFromStoredMessagesAtom, { sessionId: "s1", storedMessages: stored });
    expect(store.get(chatRuntimeBySessionAtom).s1.streamStatus).toBe("complete");
  });

  it("recovers a stale streaming assistant when stored messages already completed the turn", () => {
    const store = createStore();

    store.set(startPromptAtom, { sessionId: "s1", text: "你是什么模型?", now: 1_000, historyBoundaryId: null });
    store.set(chatRuntimeBySessionAtom, (state) => ({
      ...state,
      s1: reduceGatewayEvent(
        state.s1,
        {
          type: "message.delta",
          session_id: "s1",
          payload: { text: "我是 MiniMax-M2.7" },
        },
        2_000,
      ),
    }));

    store.set(recoverCompletedTurnFromStoredMessagesAtom, {
      sessionId: "s1",
      now: 3_000,
      storedMessages: [
        runtimeMessage({ id: "stored-user", role: "user", createdAt: 1_000 }),
        runtimeMessage({
          id: "stored-1",
          sessionId: "s1",
          role: "assistant",
          status: "complete",
          createdAt: 2_500,
          parts: [
            {
              type: "text",
              text: "我是 **MiniMax-M2.7**，通过 **minimax-cn** provider 运行的。",
            },
          ],
        }),
      ],
    });

    const runtime = store.get(chatRuntimeBySessionAtom).s1;
    expect(runtime.streamStatus).toBe("complete");
    expect(runtime.activeAssistantId).toBeUndefined();
    expect(runtime.turnStartedAt).toBeUndefined();
    expect(runtime.messages.map((message) => message.id)).toEqual(["live-user-1000"]);
  });
});

describe("terminateAllStreamsAtom", () => {
  it("terminates all streaming and connecting sessions", () => {
    const store = createStore();
    store.set(chatRuntimeBySessionAtom, {
      s1: { ...createEmptyChatRuntime(1), streamStatus: "streaming" },
      s2: { ...createEmptyChatRuntime(1), streamStatus: "connecting" },
      s3: createEmptyChatRuntime(1),
      s4: { ...createEmptyChatRuntime(1), streamStatus: "complete" },
      s5: { ...createEmptyChatRuntime(1), streamStatus: "error", statusMessage: "原始错误" },
    });

    store.set(terminateAllStreamsAtom);

    const result = store.get(chatRuntimeBySessionAtom);
    expect(result.s1.streamStatus).toBe("error");
    expect(result.s1.statusMessage).toBe("连接已断开");
    expect(result.s2.streamStatus).toBe("error");
    expect(result.s2.statusMessage).toBe("连接已断开");
    expect(result.s3.streamStatus).toBe("idle");
    expect(result.s4.streamStatus).toBe("complete");
    expect(result.s5.streamStatus).toBe("error");
    expect(result.s5.statusMessage).toBe("原始错误");
  });

  it("returns same reference when nothing to terminate", () => {
    const store = createStore();
    const state = {
      s1: createEmptyChatRuntime(1),
      s2: { ...createEmptyChatRuntime(1), streamStatus: "complete" as const },
    };
    store.set(chatRuntimeBySessionAtom, state);

    store.set(terminateAllStreamsAtom);

    expect(store.get(chatRuntimeBySessionAtom)).toBe(state);
  });
});

describe("drainLiveMessagesAtom", () => {
  it("returns and clears canonical runtime messages from session", () => {
    const store = createStore();
    const messages = [
      runtimeMessage({ id: "u1", role: "user", parts: [{ type: "text", text: "hi" }] }),
      runtimeMessage({ id: "a1", role: "assistant", parts: [{ type: "text", text: "hello" }] }),
    ];
    store.set(chatRuntimeBySessionAtom, {
      s1: { ...createEmptyChatRuntime(1), messages },
    });

    const drained = store.set(drainLiveMessagesAtom, "s1");
    expect(drained).toEqual(messages);
    expect(store.get(chatRuntimeBySessionAtom).s1.messages).toEqual([]);
  });

  it("returns empty array for unknown session", () => {
    const store = createStore();
    const drained = store.set(drainLiveMessagesAtom, "nonexistent");
    expect(drained).toEqual([]);
  });

  it("retains error notice rows and drops the rest", () => {
    const store = createStore();
    store.set(chatRuntimeBySessionAtom, {
      s1: {
        ...createEmptyChatRuntime(1),
        messages: [
          runtimeMessage({ id: "u1", role: "user", parts: [{ type: "text", text: "hi" }] }),
          runtimeMessage({ id: "a1", role: "assistant", parts: [{ type: "text", text: "hello" }] }),
          runtimeMessage({
            id: "e1",
            role: "system",
            status: "error",
            parts: [{ type: "notice", level: "error", text: "请求失败" }],
          }),
        ],
      },
    });

    const drained = store.set(drainLiveMessagesAtom, "s1");
    expect(drained.map((message) => message.role)).toEqual(["user", "assistant"]);

    const remaining = store.get(chatRuntimeBySessionAtom).s1.messages;
    expect(remaining).toHaveLength(1);
    expect(remaining[0]).toMatchObject({ role: "system", status: "error" });
  });
});

describe("manual interrupt (markSessionInterruptedAtom)", () => {
  function storeWithStreamingTurn() {
    const store = createStore();
    store.set(startPromptAtom, { sessionId: "s1", text: "你好", now: 1_000 });
    store.set(applyGatewayEventAtom, { type: "message.start", session_id: "s1", payload: {} });
    store.set(applyGatewayEventAtom, {
      type: "message.delta",
      session_id: "s1",
      payload: { text: "部分回复" },
    });
    return store;
  }

  function runtimeOf(store: ReturnType<typeof createStore>) {
    return store.get(chatRuntimeBySessionAtom).s1;
  }

  it("marks the session idle so the composer can send again", () => {
    const store = storeWithStreamingTurn();

    store.set(markSessionInterruptedAtom, "s1");

    const runtime = runtimeOf(store);
    expect(runtime.streamStatus).toBe("idle");
    expect(runtime.interrupted).toBe(true);
    expect(runtime.activeAssistantId).toBeDefined();
  });

  it("drops late stream events from the interrupted turn", () => {
    const store = storeWithStreamingTurn();
    store.set(markSessionInterruptedAtom, "s1");

    store.set(applyGatewayEventAtom, {
      type: "message.delta",
      session_id: "s1",
      payload: { text: "迟到的输出" },
    });
    store.set(applyGatewayEventAtom, {
      type: "tool.start",
      session_id: "s1",
      payload: { id: "t1", name: "shell" },
    });
    store.set(applyGatewayEventAtom, {
      type: "status.update",
      session_id: "s1",
      payload: { text: "处理中" },
    });

    const runtime = runtimeOf(store);
    expect(runtime.streamStatus).toBe("idle");
    expect(runtime.statusMessage).toBe("");
    expect(textFromParts(assistantMessage(runtime).parts)).not.toContain("迟到的输出");
    expect(assistantMessage(runtime).parts.some((part) => part.type === "tool")).toBe(false);
  });

  it("still finalizes the interrupted turn on message.complete", () => {
    const store = storeWithStreamingTurn();
    store.set(markSessionInterruptedAtom, "s1");

    store.set(applyGatewayEventAtom, {
      type: "message.complete",
      session_id: "s1",
      payload: { status: "interrupted", text: "部分回复" },
    });

    const runtime = runtimeOf(store);
    expect(assistantMessage(runtime).status).toBe("complete");
    expect(assistantMessage(runtime).metadata?.finishReason).toBe("interrupted");
    expect(runtime.interrupted).toBeUndefined();
  });

  it("resumes rendering when the next turn starts without a local prompt", () => {
    const store = storeWithStreamingTurn();
    store.set(markSessionInterruptedAtom, "s1");

    store.set(applyGatewayEventAtom, { type: "message.start", session_id: "s1", payload: {} });
    store.set(applyGatewayEventAtom, {
      type: "message.delta",
      session_id: "s1",
      payload: { text: "新回合" },
    });

    const runtime = runtimeOf(store);
    expect(runtime.interrupted).toBeUndefined();
    expect(runtime.streamStatus).toBe("streaming");
  });

  it("clears the interrupt gate when the user sends the next prompt", () => {
    const store = storeWithStreamingTurn();
    store.set(markSessionInterruptedAtom, "s1");

    store.set(startPromptAtom, { sessionId: "s1", text: "再来", now: 2_000 });

    expect(runtimeOf(store).interrupted).toBeUndefined();
  });

  it("keeps resetStreamStateAtom free of interrupt semantics (sendPrompt busy-retry path)", () => {
    const store = createStore();
    store.set(startPromptAtom, { sessionId: "s1", text: "你好", now: 1_000 });

    store.set(resetStreamStateAtom, "s1");
    store.set(applyGatewayEventAtom, { type: "message.start", session_id: "s1", payload: {} });
    store.set(applyGatewayEventAtom, {
      type: "message.delta",
      session_id: "s1",
      payload: { text: "重试回合" },
    });

    const runtime = runtimeOf(store);
    expect(runtime.streamStatus).toBe("streaming");
    const assistants = runtime.messages.filter((message) => message.role === "assistant");
    expect(textFromParts(assistants[assistants.length - 1].parts)).toContain("重试回合");
  });
});

describe("lastActivityAt (stall watchdog source)", () => {
  it("stamps lastActivityAt with the event time for applied backend events", () => {
    const base = createEmptyChatRuntime(0);
    const started = reduceGatewayEvent(base, { type: "message.start", session_id: "s1" }, 1_000);
    expect(started.lastActivityAt).toBe(1_000);

    const delta = reduceGatewayEvent(
      started,
      { type: "message.delta", session_id: "s1", payload: { text: "hi" } },
      2_500,
    );
    expect(delta.lastActivityAt).toBe(2_500);
  });

  it("does not advance lastActivityAt for dropped late events on an interrupted turn", () => {
    const interrupted = {
      ...createEmptyChatRuntime(0),
      streamStatus: "streaming" as const,
      interrupted: true,
      lastActivityAt: 1_000,
    };
    // A late stream delta from the interrupted turn is dropped (no-op) — it must
    // not count as activity, otherwise an interrupted-but-noisy turn would keep
    // resetting the watchdog.
    const next = reduceGatewayEvent(
      interrupted,
      { type: "message.delta", session_id: "s1", payload: { text: "late" } },
      9_000,
    );
    expect(next).toBe(interrupted);
    expect(next.lastActivityAt).toBe(1_000);
  });

  it("appends 1-based moa.reference blocks and keeps them ordered before the aggregator text", () => {
    const ref1 = reduceGatewayEvent(
      createEmptyChatRuntime(1),
      {
        type: "moa.reference",
        session_id: "s1",
        payload: { label: "gpt-6.3-astra", text: "Astra 的分析", index: 1, count: 2 },
      },
      10,
    );
    expect(ref1.statusKind).toBe("moa_reference");
    expect(ref1.statusMessage).toContain("gpt-6.3-astra");
    expect(ref1.statusMessage).toContain("（1/2）");

    const ref2 = reduceGatewayEvent(
      ref1,
      {
        type: "moa.reference",
        session_id: "s1",
        payload: { label: "gemini-4-neon", text: "Neon 的分析", index: 2, count: 2 },
      },
      20,
    );
    expect(ref2.statusMessage).toContain("（2/2）");

    const aggregating = reduceGatewayEvent(
      ref2,
      { type: "moa.aggregating", session_id: "s1", payload: { aggregator: "gemini-4-neon" } },
      30,
    );
    expect(aggregating.statusKind).toBe("moa_aggregating");
    expect(aggregating.statusMessage).toContain("gemini-4-neon");
    expect(aggregating.statusMessage).toContain("正在综合参考意见");

    const answered = reduceGatewayEvent(
      aggregating,
      { type: "message.delta", session_id: "s1", payload: { text: "综合结论" } },
      40,
    );
    // 聚合器开始输出后，MoA 状态提示被 provider-status 清除逻辑收走。
    expect(answered.statusKind).toBeUndefined();
    expect(assistantMessage(answered).parts).toEqual([
      { type: "moa_reference", label: "gpt-6.3-astra", text: "Astra 的分析", index: 1, count: 2 },
      { type: "moa_reference", label: "gemini-4-neon", text: "Neon 的分析", index: 2, count: 2 },
      { type: "text", text: "综合结论" },
    ]);
  });

  it("formats 1-based single reference as (1/1) and guards legacy 0-based index against (0/N) or (2/1)", () => {
    const single = reduceGatewayEvent(
      createEmptyChatRuntime(1),
      {
        type: "moa.reference",
        session_id: "s1",
        payload: { label: "openai-codex:gpt-6.3-astra", text: "单参考输出", index: 1, count: 1 },
      },
      10,
    );
    expect(single.statusMessage).toContain("（1/1）");
    expect(single.statusMessage).not.toContain("2/1");

    const legacyZero = reduceGatewayEvent(
      createEmptyChatRuntime(1),
      {
        type: "moa.reference",
        session_id: "s1",
        payload: { label: "legacy-ref", text: "旧索引", index: 0, count: 2 },
      },
      20,
    );
    expect(legacyZero.statusMessage).toContain("（1/2）");
    expect(legacyZero.statusMessage).not.toContain("0/2");
  });

  it("tracks moa.progress and moa.phase transitions during parallel fan-out and preserves status across spinner ticks", () => {
    let rt = reduceGatewayEvent(
      createEmptyChatRuntime(1),
      {
        type: "moa.progress",
        session_id: "s1",
        payload: { refs_done: 1, refs_total: 2, label: "openai-codex:gpt-6.3-astra" },
      },
      10,
    );
    expect(rt.streamStatus).toBe("streaming");
    expect(rt.statusKind).toBe("moa_progress");
    expect(rt.statusMessage).toBe("并行参考中 (1/2) · openai-codex:gpt-6.3-astra");
    expect(assistantMessage(rt).parts).toEqual([
      { type: "progress", text: "并行参考中 (1/2) · openai-codex:gpt-6.3-astra" },
    ]);

    // A generic CLI spinner tick during MoA fan-out must not wipe out moa_progress status.
    rt = reduceGatewayEvent(
      rt,
      { type: "thinking.delta", session_id: "s1", payload: { text: "ヽ(>∀<☆)☆ brainstorming..." } },
      15,
    );
    expect(rt.statusKind).toBe("moa_progress");
    expect(rt.statusMessage).toBe("并行参考中 (1/2) · openai-codex:gpt-6.3-astra");

    // Fan-out completes and switches to aggregator phase.
    rt = reduceGatewayEvent(
      rt,
      {
        type: "moa.phase",
        session_id: "s1",
        payload: { phase: "aggregator", refs_done: 2, refs_total: 2, aggregator: "google-ai-ultra:gemini-4-neon" },
      },
      20,
    );
    expect(rt.statusKind).toBe("moa_aggregating");
    expect(rt.statusMessage).toBe("汇总模型 google-ai-ultra:gemini-4-neon 正在综合参考意见…");

    // Aggregator delta clears MoA status.
    rt = reduceGatewayEvent(
      rt,
      { type: "message.delta", session_id: "s1", payload: { text: "最终答复" } },
      30,
    );
    expect(rt.statusKind).toBeUndefined();
    expect(rt.statusMessage).toBe("");
  });

  it("ignores empty moa.reference payloads and keeps thinking placeholders working", () => {
    const noop = reduceGatewayEvent(
      createEmptyChatRuntime(1),
      { type: "moa.reference", session_id: "s1", payload: {} },
      10,
    );
    expect(noop.messages).toHaveLength(0);

    // 回归守卫：thinking.delta 仍走 reasoning.delta 的 fallthrough（历史上
    // 在两者之间插分支会截胡 fallthrough）。
    const placeholder = "ಠ_ಠ deliberating...";
    const thinking = reduceGatewayEvent(
      createEmptyChatRuntime(1),
      { type: "thinking.delta", session_id: "s1", payload: { text: placeholder } },
      10,
    );
    expect(assistantMessage(thinking).parts).toEqual([{ type: "progress", text: placeholder }]);
  });

  it("handles progressive moa.started and enriched moa.reference metadata and settles phase on aggregator output", () => {
    let rt = reduceGatewayEvent(
      createEmptyChatRuntime(1),
      {
        type: "moa.started",
        session_id: "s1",
        payload: {
          preset: "Neon × Astra 联合评审",
          fanout: "user_turn",
          aggregator: { provider: "google-ai-ultra", model: "gemini-4-neon", reasoning_effort: "xhigh" },
          references: [
            { index: 1, provider: "google-ai-ultra", model: "gemini-4-neon", reasoning_effort: "xhigh" },
            { index: 2, provider: "openai-codex", model: "gpt-6.3-astra", reasoning_effort: "xhigh" },
          ],
        },
      },
      1_000,
    );
    expect(rt.statusKind).toBe("moa_progress");
    expect(assistantMessage(rt).metadata?.moa?.preset).toBe("Neon × Astra 联合评审");
    expect(assistantMessage(rt).metadata?.moa?.slots).toHaveLength(2);
    expect(assistantMessage(rt).metadata?.moa?.slots?.[0]?.status).toBe("running");

    rt = reduceGatewayEvent(
      rt,
      {
        type: "moa.reference",
        session_id: "s1",
        payload: {
          index: 1,
          count: 2,
          label: "google-ai-ultra:gemini-4-neon",
          provider: "google-ai-ultra",
          model: "gemini-4-neon",
          reasoning_effort: "xhigh",
          duration_ms: 11_200,
          output_tokens: 580,
          status: "ok",
          text: "Neon 独立观点",
        },
      },
      12_200,
    );
    expect(assistantMessage(rt).metadata?.moa?.refsDone).toBe(1);
    expect(assistantMessage(rt).metadata?.moa?.slots?.[0]).toMatchObject({
      status: "ok",
      duration_ms: 11_200,
      output_tokens: 580,
    });

    rt = reduceGatewayEvent(
      rt,
      { type: "message.delta", session_id: "s1", payload: { text: "汇总结论" } },
      24_000,
    );
    expect(assistantMessage(rt).metadata?.moa?.phase).toBe("done");
    expect(assistantMessage(rt).metadata?.moa?.completedAt).toBe(24_000);
  });

  describe("empty message.delta should not create messages", () => {
    it("message.delta with empty text should NOT create a new assistant message when no turn is active", () => {
      // Simulate the real bug: backend emits empty-string deltas during
      // reasoning-to-content transitions, WITHOUT a preceding message.start.
      const now = 1000;
      let runtime = createEmptyChatRuntime(now);
      const messageCountBefore = runtime.messages.length;

      // Send an empty delta — this should be a no-op
      runtime = reduceGatewayEvent(
        runtime,
        {
          type: "message.delta",
          session_id: "s1",
          payload: { text: "" },
        },
        now + 1,
      );

      const messageCountAfter = runtime.messages.length;

      // without the fix, empty delta creates an assistant message with parts: []
      expect(messageCountAfter).toBe(messageCountBefore);
    });

    it("message.delta with real text should create an assistant message normally", () => {
      const now = 1000;
      let runtime = createEmptyChatRuntime(now);

      runtime = reduceGatewayEvent(
        runtime,
        {
          type: "message.delta",
          session_id: "s1",
          payload: { text: "Hello, world!" },
        },
        now + 1,
      );

      const assistant = runtime.messages.find((m) => m.role === "assistant");
      expect(assistant).toBeDefined();
      expect(assistant!.parts.length).toBeGreaterThan(0);
      const text = textFromParts(assistant!.parts);
      expect(text).toBe("Hello, world!");
    });

    it("message.complete removes empty assistant message (existing safety)", () => {
      const now = 1000;
      let runtime = createEmptyChatRuntime(now);
      runtime = reduceGatewayEvent(
        runtime,
        {
          type: "message.start",
          session_id: "s1",
        },
        now,
      );
      // Complete with empty text and no reasoning — parts.length === 0 → removed
      runtime = reduceGatewayEvent(
        runtime,
        {
          type: "message.complete",
          session_id: "s1",
          payload: { text: "" },
        },
        now + 1,
      );

      // Should have no assistant message after complete with empty parts
      const assistants = runtime.messages.filter((m) => m.role === "assistant");
      expect(assistants).toHaveLength(0);
    });

    it("session.info(running=true) midway without activeAssistantId marks busy without fabricating an empty assistant row and resets cleanly on running=false", () => {
      let runtime = createEmptyChatRuntime(0);
      runtime = reduceGatewayEvent(
        runtime,
        { type: "session.info", session_id: "s1", payload: { running: true, turn_started_at: 100 } },
        105_000,
      );

      expect(runtime.streamStatus).toBe("streaming");
      expect(runtime.turnStartedAt).toBe(100_000);
      expect(runtime.turnJoinedMidway).toBe(true);
      expect(runtime.activeAssistantId).toBeUndefined();
      expect(runtime.messages).toHaveLength(0);

      // Running=false resets cleanly to idle because no fake streaming assistant was inserted.
      runtime = reduceGatewayEvent(
        runtime,
        { type: "session.info", session_id: "s1", payload: { running: false } },
        106_000,
      );
      expect(runtime.streamStatus).toBe("idle");
      expect(runtime.turnStartedAt).toBeUndefined();
    });

    it("stale session.info(running=true) on a settled turn does not pollute turnStartedAt or turnJoinedMidway", () => {
      let runtime = reduceGatewayEvent(
        createEmptyChatRuntime(0),
        { type: "message.start", session_id: "s1", payload: { turn_id: "t1" } },
        100_000,
      );
      runtime = reduceGatewayEvent(
        runtime,
        { type: "message.complete", session_id: "s1", payload: { text: "完成", status: "complete", turn_id: "t1" } },
        102_000,
      );
      expect(runtime.settledTurn).toBeDefined();
      expect(runtime.turnStartedAt).toBeUndefined();

      runtime = reduceGatewayEvent(
        runtime,
        { type: "session.info", session_id: "s1", payload: { running: true, turn_started_at: 100 } },
        103_000,
      );
      expect(runtime.streamStatus).toBe("complete");
      expect(runtime.turnStartedAt).toBeUndefined();
      expect(runtime.turnJoinedMidway).toBeUndefined();
    });
  });
});
