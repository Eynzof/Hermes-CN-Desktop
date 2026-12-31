import { createStore } from "jotai/vanilla";
import { describe, expect, it } from "vitest";
import { MessagesResponse, type GatewayEvent, type HermesUIMessage } from "@hermes/protocol";
import {
  bindPromptReceiptAtom, chatRuntimeBySessionAtom, createEmptyChatRuntime, reduceGatewayEvent, startPromptAtom,
} from "@/stores/chat";
import { mergeHermesUIMessages, messagesResponseToHermesUIMessages } from "./message-adapter";

const session_id = "local-session";
const admission_id = "admission";
const submission_id = "submission";
const turn_id = "turn";
const calls = Array.from({ length: 7 }, (_, i) => `call_${i + 1}`);
const tools = (message: HermesUIMessage) => message.parts.filter(part => part.type === "tool");

// Six steps, the first with two calls. Only the prompt has an identity before message.complete.
function history() {
  const rows: Record<string, unknown>[] = Array.from({ length: 130 }, (_, index) => ({
    role: index % 2 ? "assistant" : "user", content: "earlier", timestamp: index,
  }));
  rows.push({ role: "user", content: "click", display_metadata: { submission_id } });
  for (const batch of [calls.slice(0, 2), ...calls.slice(2).map(id => [id])]) {
    rows.push({
      role: "assistant", finish_reason: "tool_calls",
      tool_calls: batch.map(id => ({
        id, type: "function", function: { name: "tool_call", arguments: JSON.stringify({
          calls: [{ name: "computer_use", arguments: { action: "click" } }],
        }) },
      })),
    });
    for (const id of batch) rows.push({ role: "tool", tool_call_id: id, tool_name: "computer_use", content: "ok" });
  }
  rows.push({ role: "assistant", finish_reason: "stop", content: "finished" });
  return rows.map((row, index) => ({ session_id, id: index + 1, timestamp: index, content: "", ...row }));
}

function storedThrough(count: number) {
  const messages = history().slice(0, count).slice(-40);
  return messagesResponseToHermesUIMessages(MessagesResponse.parse({ session_id, messages }));
}

const resume: GatewayEvent = {
  type: "session.info", session_id,
  payload: {
    running: true, execution_generation: 6,
    pending: [{ admission_id, input_id: submission_id, status: "started", text: "click" }],
    active_turn: {
      turn_id, admission_id, segment: 0, attempt: 1, offset: 0, text: "", truncated: false,
      tools: [{ tool_id: calls[6], name: "computer_use" }],
    },
  },
};
const completedTool: GatewayEvent = {
  type: "tool.complete", session_id, admission_id,
  payload: { tool_id: calls[6], name: "computer_use", args: { action: "click" }, duration_s: 1.97, result: "ok" },
};

describe("canonical mid-turn history refresh", () => {
  it("joins the six saved steps to the last tool restored by session.resume", () => {
    const stored = storedThrough(143); // call 7 saved, result still in flight
    const resumed = reduceGatewayEvent(createEmptyChatRuntime(), resume);
    const runtime = reduceGatewayEvent(resumed, completedTool);
    expect(tools(runtime.messages.at(-1)!)).toHaveLength(1);
    expect(tools(stored.at(-1)!).at(-1)).toMatchObject({ name: "tool_call", state: "running" });

    const merged = mergeHermesUIMessages(stored, runtime.messages);
    const reply = merged.slice(merged.map(m => m.role).lastIndexOf("user") + 1);
    expect(reply.map(m => [m.status, tools(m).length])).toEqual([["streaming", 7]]);
    expect(reply[0]!.id).toBe(runtime.activeAssistantId);
    expect(tools(reply[0]!).map(t => t.toolCallId)).toEqual(calls);
    expect(tools(reply[0]!).every(t => t.state === "done" && t.name === "computer_use")).toBe(true);
  });

  it("reconciles the same running tool before and after its result reaches history", () => {
    const runtime = reduceGatewayEvent(createEmptyChatRuntime(), resume);
    for (const count of [142, 143, 144]) {
      const stored = storedThrough(count);
      const merged = mergeHermesUIMessages(stored, runtime.messages);
      expect(merged).toHaveLength(stored.length);
      expect(merged.at(-1)).toMatchObject({ id: runtime.activeAssistantId, status: "streaming" });
      expect(tools(merged.at(-1)!).map(t => t.toolCallId)).toEqual(calls);
      expect(tools(merged.at(-1)!).at(-1)).toMatchObject({
        name: "computer_use", state: count === 144 ? "done" : "running",
      });
    }
  });

  it("keeps one final answer whether the completion receipt or final page arrives first", () => {
    const runtime = reduceGatewayEvent(reduceGatewayEvent(createEmptyChatRuntime(), resume), completedTool);
    const complete = reduceGatewayEvent(runtime, {
      type: "message.complete", session_id, admission_id,
      payload: {
        status: "complete", text: "finished",
        persisted_turn: { submission_id, row_ids: history().slice(130).map(row => row.id),
          user_row_id: 131, final_assistant_row_id: 145, complete: true },
      },
    });
    for (const [count, live] of [[145, runtime], [143, complete], [145, complete]] as const) {
      const stored = storedThrough(count);
      const merged = mergeHermesUIMessages(stored, live.messages);
      expect(merged).toHaveLength(stored.length);
      expect(merged.at(-1)).toMatchObject({ id: runtime.activeAssistantId, status: "complete" });
      const parts = merged.at(-1)!.parts;
      expect(parts.filter(p => p.type === "text")).toEqual([{ type: "text", text: "finished" }]);
      expect(tools(merged.at(-1)!).map(t => t.toolCallId)).toEqual(calls);
    }
  });

  it("does not claim a different turn or cross another prompt, even with a reused tool ID", () => {
    const runtime = reduceGatewayEvent(createEmptyChatRuntime(), resume);
    const [prompt, reply] = storedThrough(143).slice(-2);
    const other = { ...reply!, metadata: { ...reply!.metadata, gatewayTurnId: "other" } };
    const next = { ...prompt!, id: "new", metadata: { clientMessageId: "other" } };
    for (const stored of [[prompt!, other], [prompt!, next, reply!]]) {
      const merged = mergeHermesUIMessages(stored, runtime.messages);
      expect(merged.filter(m => m.role === "assistant").map(m => m.id)).toEqual([runtime.activeAssistantId, reply!.id]);
    }
  });

  it("keeps completed tools but drops the initial placeholder on a tool-only warm resume", () => {
    const store = createStore();
    store.set(startPromptAtom, { sessionId: session_id, text: "click", clientMessageId: submission_id });
    store.set(bindPromptReceiptAtom, {
      sessionId: session_id, clientMessageId: submission_id, receipt: { status: "queued", admission_id },
    });
    let runtime = reduceGatewayEvent(store.get(chatRuntimeBySessionAtom)[session_id]!, {
      type: "message.start", session_id, admission_id, payload: { turn_id },
    });
    for (const tool_id of calls) {
      const payload = { tool_id, name: "computer_use", args: { action: "click" } };
      runtime = reduceGatewayEvent(runtime, { type: "tool.start", session_id, admission_id, payload });
      if (tool_id !== calls[6]) {
        runtime = reduceGatewayEvent(runtime, { type: "tool.complete", session_id, admission_id, payload });
      }
    }
    const resumed = reduceGatewayEvent(runtime, resume);
    expect(tools(resumed.messages.at(-1)!)).toEqual(tools(runtime.messages.at(-1)!));
    expect(resumed.messages.at(-1)!.parts.some(p => p.type === "progress")).toBe(false);
    const merged = mergeHermesUIMessages(storedThrough(143), resumed.messages);
    expect(merged.slice(-2).map(m => m.role)).toEqual(["user", "assistant"]);
    expect(tools(merged.at(-1)!).map(t => t.toolCallId)).toEqual(calls);
  });
});
