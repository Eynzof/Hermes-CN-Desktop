import { createStore } from "jotai/vanilla";
import { describe, expect, it } from "vitest";
import type { GatewayEvent } from "@hermes/protocol";
import { appendSteerAtom, bindPromptReceiptAtom, chatRuntimeBySessionAtom, createEmptyChatRuntime, reduceGatewayEvent, startPromptAtom } from "./chat";

function apply(store: ReturnType<typeof createStore>, event: GatewayEvent, now: number) {
  store.set(chatRuntimeBySessionAtom, (state) => ({
    ...state,
    s1: reduceGatewayEvent(state.s1 ?? createEmptyChatRuntime(now), event, now),
  }));
}

function assistantParts(store: ReturnType<typeof createStore>) {
  const runtime = store.get(chatRuntimeBySessionAtom).s1!;
  return runtime.messages.filter((message) => message.role === "assistant").flatMap((message) => message.parts);
}

describe("appendSteerAtom (回复途中「立即发送」)", () => {
  it("anchors the steer after what was already streamed; later output lands below it", () => {
    const store = createStore();
    store.set(startPromptAtom, { sessionId: "s1", text: "写个脚本", now: 5 });
    apply(store, { type: "message.delta", session_id: "s1", payload: { text: "好的，我先" } }, 6);

    expect(store.set(appendSteerAtom, { sessionId: "s1", text: "  改用 Python  " })).toBe(true);
    apply(store, { type: "message.delta", session_id: "s1", payload: { text: "用 Python 写。" } }, 7);
    apply(store, { type: "message.complete", session_id: "s1", payload: { text: "用 Python 写。", status: "complete" } }, 8);

    expect(assistantParts(store)).toEqual([
      { type: "text", text: "好的，我先" },
      { type: "steer", text: "改用 Python" },
      { type: "text", text: "用 Python 写。" },
    ]);
    // steer 不会开出新的一轮：仍然只有一条用户消息
    const runtime = store.get(chatRuntimeBySessionAtom).s1!;
    expect(runtime.messages.filter((message) => message.role === "user")).toHaveLength(1);
  });

  it("keeps a running tool in place and completes it after the steer", () => {
    const store = createStore();
    store.set(startPromptAtom, { sessionId: "s1", text: "跑测试", now: 5 });
    apply(store, { type: "tool.start", session_id: "s1", payload: { tool_id: "t1", name: "terminal", context: "npm test" } }, 6);
    store.set(appendSteerAtom, { sessionId: "s1", text: "只跑 unit" });
    apply(store, { type: "tool.complete", session_id: "s1", payload: { tool_id: "t1", name: "terminal", summary: "ok" } }, 7);

    const parts = assistantParts(store);
    expect(parts.map((part) => part.type)).toEqual(["tool", "steer"]);
    expect(parts[0]).toMatchObject({ toolCallId: "t1", state: "done" });
  });

  it("refuses when no reply is in flight, so the caller keeps the prompt queued", () => {
    const store = createStore();
    expect(store.set(appendSteerAtom, { sessionId: "s1", text: "hi" })).toBe(false);

    store.set(startPromptAtom, { sessionId: "s1", text: "q", now: 5 });
    apply(store, { type: "message.complete", session_id: "s1", payload: { text: "a", status: "complete" } }, 6);
    expect(store.set(appendSteerAtom, { sessionId: "s1", text: "hi" })).toBe(false);
    expect(store.set(appendSteerAtom, { sessionId: "s1", text: "   " })).toBe(false);
  });

  it("deduplicates against the immediately preceding user bubble when the assistant has no visible output yet", () => {
    const store = createStore();
    store.set(startPromptAtom, { sessionId: "s1", text: "检查这一项", now: 5 });

    expect(store.set(appendSteerAtom, { sessionId: "s1", text: "检查这一项" })).toBe(true);
    apply(store, { type: "message.delta", session_id: "s1", payload: { text: "已完成检查。" } }, 6);
    apply(store, { type: "message.complete", session_id: "s1", payload: { text: "已完成检查。", status: "complete" } }, 7);

    const runtime = store.get(chatRuntimeBySessionAtom).s1!;
    expect(runtime.messages.filter((message) => message.role === "user").map((m) => m.parts)).toEqual([
      [{ type: "text", text: "检查这一项" }],
    ]);
    expect(assistantParts(store)).toEqual([{ type: "text", text: "已完成检查。" }]);
  });

  it("promotes a steer to a standalone user bubble before an empty in-flight assistant reply", () => {
    const store = createStore();
    apply(store, { type: "message.start", session_id: "s1", payload: { turn_id: "t-bg" } }, 5);

    expect(store.set(appendSteerAtom, { sessionId: "s1", text: "检查这一项" })).toBe(true);
    apply(store, { type: "message.delta", session_id: "s1", payload: { turn_id: "t-bg", text: "好的，马上检查。" } }, 6);
    apply(store, { type: "message.complete", session_id: "s1", payload: { turn_id: "t-bg", text: "好的，马上检查。", status: "complete" } }, 7);

    const runtime = store.get(chatRuntimeBySessionAtom).s1!;
    expect(runtime.messages.map((m) => [m.role, m.parts])).toEqual([
      ["user", [{ type: "text", text: "检查这一项" }]],
      ["assistant", [{ type: "text", text: "好的，马上检查。" }]],
    ]);
  });

  it("keeps a redirected prompt as a standalone user bubble when the in-flight reply has no output yet", () => {
    const store = createStore();
    apply(store, { type: "message.start", session_id: "s1", payload: { turn_id: "t-bg" } }, 5);
    store.set(startPromptAtom, { sessionId: "s1", text: "检查这一项", now: 6, clientMessageId: "cm-1" });
    store.set(bindPromptReceiptAtom, {
      sessionId: "s1",
      clientMessageId: "cm-1",
      receipt: { status: "redirected" },
    });
    apply(store, { type: "message.delta", session_id: "s1", payload: { turn_id: "t-bg", text: "收到，开始检查。" } }, 7);

    const runtime = store.get(chatRuntimeBySessionAtom).s1!;
    expect(runtime.messages.map((m) => [m.role, m.metadata?.gatewayTurnId, m.parts])).toEqual([
      ["user", "t-bg", [{ type: "text", text: "检查这一项" }]],
      ["assistant", "t-bg", [{ type: "text", text: "收到，开始检查。" }]],
    ]);
  });
});
