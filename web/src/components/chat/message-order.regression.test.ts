// 回归：聊天窗口「正文和工具调用顺序全乱」（Enzo-Win 会话 20261205_012155_a9261c）。
//
// 落库顺序本身完全正确（id / timestamp / display_order 单调递增，tool 行紧跟
// 它所属的 assistant 调用，大多数 assistant 行同时带正文和 tool_calls，并有
// 一步并行发起两个工具）。乱序全部来自 Desktop 的拼装：
//   1. 实时流：Core 的 reasoning.available 携带的是这一步的**正文**，旧 reducer
//      把它覆盖写进本轮第一段推理；message.complete 又把（最后一步的）推理写回
//      第一段。推理增量还被逐块 trim，空格全丢。
//   2. 回合中途 resume（重新打开会话 / F5 / 切回来）清空 live 运行时，之后的
//      事件写进一条没有 user 的孤立 assistant，与已落库的半个回合对不上：工具
//      重复、正文跑到工具前后、一个回复裂成两个气泡，直到回合结束。
//   3. 历史重载：每一步被拼成「正文 → 推理 → 工具」，推理应在正文之前。
//
// 下面的行结构、事件顺序照搬该会话与 Core cn.25 实测事件流，内容为通用文本。
import { describe, expect, it } from "vitest";
import type { GatewayEvent, HermesUIMessage, SessionMessage } from "@hermes/protocol";
import { createEmptyChatRuntime, reduceGatewayEvent, type ChatSessionRuntime } from "@/stores/chat";
import {
  hermesUIMessagesToChatMessages,
  legacySessionMessagesToHermesUIMessages,
  mergeHermesUIMessages,
} from "./message-adapter";

const SID = "s1";
const T0 = 1_796_404_916;

function call(id: string, name = "terminal") {
  return { id, type: "function" as const, function: { name, arguments: JSON.stringify({ command: `run ${id}` }) } };
}

function row(id: number, ts: number, overrides: Partial<SessionMessage>): SessionMessage {
  return {
    id,
    session_id: SID,
    role: "assistant",
    content: null,
    tool_call_id: null,
    tool_calls: null,
    tool_name: null,
    timestamp: T0 + ts,
    token_count: null,
    finish_reason: null,
    reasoning: null,
    reasoning_details: null,
    codex_reasoning_items: null,
    reasoning_content: null,
    ...overrides,
  } as SessionMessage;
}

const toolRow = (id: number, ts: number, callId: string, name = "terminal", content = `{"output":"out ${callId}"}`) =>
  row(id, ts, { role: "tool", tool_call_id: callId, tool_name: name, content });

// 与该会话同构：skill → 正文+并行两条命令 → 只有工具 → 正文+工具 ×N（含一次失败）→ 最终正文。
const ROWS: SessionMessage[] = [
  row(1099, 0, { role: "user", content: "跑一下 benchmark" }),
  row(1101, 14, { reasoning_content: "R1", tool_calls: [call("c_skill", "skill_view")], finish_reason: "tool_calls" }),
  toolRow(1102, 14.1, "c_skill", "skill_view"),
  row(1104, 23, { content: "T1 先看看", reasoning_content: "R2", tool_calls: [call("c_a"), call("c_b")], finish_reason: "tool_calls" }),
  toolRow(1105, 25, "c_a"),
  toolRow(1106, 25.5, "c_b"),
  row(1108, 31, { reasoning_content: "R3", tool_calls: [call("c_c")], finish_reason: "tool_calls" }),
  toolRow(1109, 32, "c_c"),
  row(1111, 40, { content: "T2 直接跑", reasoning_content: "R4", tool_calls: [call("c_d")], finish_reason: "tool_calls" }),
  toolRow(1113, 55, "c_d"),
  row(1121, 81, { content: "T3 补几项", reasoning_content: "R5", tool_calls: [call("c_e")], finish_reason: "tool_calls" }),
  toolRow(1122, 81.1, "c_e", "terminal", '{"output":"","exit_code":-1,"error":"blocked"}'),
  row(1124, 99, { content: "T4 改用 xargs", reasoning_content: "R6", tool_calls: [call("c_f")], finish_reason: "tool_calls" }),
  toolRow(1125, 100, "c_f"),
  row(1137, 192, { content: "T5 跑完了", reasoning_content: "R7", finish_reason: "stop" }),
];

const EXPECTED = [
  "reasoning:R1", "tool:c_skill",
  "reasoning:R2", "text:T1 先看看", "tool:c_a", "tool:c_b",
  "reasoning:R3", "tool:c_c",
  "reasoning:R4", "text:T2 直接跑", "tool:c_d",
  "reasoning:R5", "text:T3 补几项", "tool:c_e",
  "reasoning:R6", "text:T4 改用 xargs", "tool:c_f",
  "reasoning:R7", "text:T5 跑完了",
];
const VISIBLE = EXPECTED.filter((item) => !item.startsWith("reasoning:"));

function sequence(messages: HermesUIMessage[]): string[][] {
  return hermesUIMessagesToChatMessages(messages)
    .filter((message) => message.role === "assistant")
    .map((message) => (message.blocks ?? []).flatMap((block) => {
      if (block.type === "tool") return [`tool:${block.tool.tool_id}`];
      if (block.type === "text" || block.type === "reasoning") return [`${block.type}:${block.text}`];
      return [];
    }));
}

const visible = (messages: HermesUIMessage[]) =>
  sequence(messages).flat().filter((item) => !item.startsWith("reasoning:"));

interface TimedEvent {
  event: GatewayEvent;
  at: number;
}

/** 按 Core cn.25 实测顺序把这些行回放成网关事件。 */
function liveEvents(rows: SessionMessage[]): TimedEvent[] {
  const events: TimedEvent[] = [];
  const push = (type: string, payload: Record<string, unknown>, at: number) =>
    events.push({ event: { type, session_id: SID, payload } as GatewayEvent, at: Math.round(at * 1000) });
  push("message.start", {}, T0);
  let lastReasoning = "";
  for (const r of rows) {
    const at = r.timestamp ?? T0;
    if (r.role === "assistant") {
      const reasoning = typeof r.reasoning_content === "string" ? r.reasoning_content : "";
      if (reasoning) {
        // 两个增量，第二个以空格开头：增量边界上的空格必须保留
        push("reasoning.delta", { text: reasoning.slice(0, 1) }, at - 2);
        push("reasoning.delta", { text: ` ${reasoning.slice(1)}` }, at - 2);
        lastReasoning = `${reasoning.slice(0, 1)} ${reasoning.slice(1)}`;
      }
      const content = typeof r.content === "string" ? r.content : "";
      if (content) push("message.delta", { text: content }, at - 1);
      const calls = (r.tool_calls as ReturnType<typeof call>[] | null) ?? [];
      if (content && calls.length) {
        push("reasoning.available", { text: content }, at - 0.5);
        push("message.interim", { text: content, already_streamed: true }, at - 0.5);
      }
      for (const c of calls) push("tool.start", { tool_id: c.id, name: c.function.name, context: "x" }, at);
      if (r.finish_reason === "stop") {
        push("message.complete", { text: content, reasoning: lastReasoning, status: "complete" }, at + 0.2);
      }
    } else if (r.role === "tool") {
      push("tool.complete", { tool_id: r.tool_call_id, name: r.tool_name, summary: "ok" }, at);
    }
  }
  return events;
}

function replay(events: TimedEvent[], runtime: ChatSessionRuntime): ChatSessionRuntime {
  return events.reduce((current, { event, at }) => reduceGatewayEvent(current, event, at), runtime);
}

function withLiveUser(): ChatSessionRuntime {
  return {
    ...createEmptyChatRuntime(T0 * 1000),
    turnStartedAt: T0 * 1000,
    messages: [{
      id: "live-user",
      sessionId: SID,
      role: "user",
      createdAt: T0 * 1000,
      status: "complete",
      parts: [{ type: "text", text: "跑一下 benchmark" }],
      metadata: { historyBoundaryId: null },
    }],
  };
}

function storedAt(at: number): HermesUIMessage[] {
  return legacySessionMessagesToHermesUIMessages(ROWS.filter((r) => (r.timestamp ?? 0) * 1000 <= at));
}

const isStreamingDelta = (event: GatewayEvent) => event.type === "message.delta" || event.type === "reasoning.delta";

describe("chat message order regression", () => {
  it("reloads history in the true order: reasoning → text → tool calls, step by step", () => {
    expect(sequence(legacySessionMessagesToHermesUIMessages(ROWS))).toEqual([EXPECTED]);
  });

  it("streams live in the same order as history, without rewriting the first reasoning", () => {
    const runtime = replay(liveEvents(ROWS.slice(1)), withLiveUser());
    expect(sequence(runtime.messages)).toEqual([
      EXPECTED.map((item) => (item.startsWith("reasoning:") ? `reasoning:${item.slice(10, 11)} ${item.slice(11)}` : item)),
    ]);
  });

  it("ignores reasoning.available, which carries the step's visible text, not reasoning", () => {
    const runtime = replay(liveEvents(ROWS.slice(1, 6)), withLiveUser());
    const reasoning = sequence(runtime.messages).flat().filter((item) => item.startsWith("reasoning:"));
    expect(reasoning).toEqual(["reasoning:R 1", "reasoning:R 2"]);
  });

  it("fills in interim text a non-streaming provider never streamed, before its tool calls", () => {
    const events = liveEvents(ROWS.slice(1, 6))
      .filter(({ event }) => event.type !== "message.delta")
      .map((entry) =>
        entry.event.type === "message.interim"
          ? { ...entry, event: { ...entry.event, payload: { text: "T1 先看看", already_streamed: false } } as GatewayEvent }
          : entry,
      );
    expect(visible(replay(events, withLiveUser()).messages)).toEqual(["tool:c_skill", "text:T1 先看看", "tool:c_a", "tool:c_b"]);
  });

  it("merges live and history in order at every point of the turn", () => {
    let runtime = withLiveUser();
    for (const { event, at } of liveEvents(ROWS.slice(1))) {
      runtime = reduceGatewayEvent(runtime, event, at);
      const merged = visible(mergeHermesUIMessages(storedAt(at), runtime.messages));
      expect(merged).toEqual(VISIBLE.slice(0, merged.length));
    }
  });

  describe("after a mid-turn session.resume (live runtime cleared)", () => {
    const events = liveEvents(ROWS.slice(1));
    const resumePoints = events.flatMap(({ event }, index) => (isStreamingDelta(event) ? [] : [index]));

    it("never duplicates a tool, splits the reply or moves text across tools", () => {
      for (const resumeAt of resumePoints) {
        let runtime = createEmptyChatRuntime(T0 * 1000);
        for (const { event, at } of events.slice(resumeAt)) {
          runtime = reduceGatewayEvent(runtime, event, at);
          if (isStreamingDelta(event)) continue;
          const merged = mergeHermesUIMessages(storedAt(at), runtime.messages);
          const label = `resume@${resumeAt} → ${event.type}@${at}`;
          expect(merged.filter((message) => message.role === "assistant").length, label).toBeLessThanOrEqual(1);
          const shown = visible(merged);
          expect(shown, label).toEqual(VISIBLE.slice(0, shown.length));
        }
      }
    });

    it("ends with exactly the persisted turn", () => {
      for (const resumeAt of resumePoints) {
        const runtime = replay(events.slice(resumeAt), createEmptyChatRuntime(T0 * 1000));
        expect(visible(mergeHermesUIMessages(storedAt(Number.MAX_SAFE_INTEGER), runtime.messages))).toEqual(VISIBLE);
      }
    });

    it("does not glue an unrelated live reply onto a finished turn", () => {
      const unrelated: HermesUIMessage = {
        id: "live-assistant-x",
        sessionId: SID,
        role: "assistant",
        createdAt: (T0 + 500) * 1000,
        status: "streaming",
        parts: [{ type: "text", text: "另一轮的后台回复" }],
      };
      const merged = mergeHermesUIMessages(storedAt(Number.MAX_SAFE_INTEGER), [unrelated]);
      expect(merged.filter((message) => message.role === "assistant")).toHaveLength(2);
      expect(visible(merged)).toEqual([...VISIBLE, "text:另一轮的后台回复"]);
    });
  });
});

describe("single source of truth: turn-normalized merge (P0-1)", () => {
  // 推理用不带空格的版本，live 与历史逐字一致，才能比较「刷新前后完全一致」。
  const plainEvents = () => liveEvents(ROWS.slice(1)).map((entry) =>
    entry.event.type === "reasoning.delta"
      ? { ...entry, event: { ...entry.event, payload: { text: String((entry.event.payload as { text: string }).text).trim() } } as GatewayEvent }
      : entry.event.type === "message.complete"
        ? { ...entry, event: { ...entry.event, payload: { ...(entry.event.payload as object), reasoning: "R7" } } as GatewayEvent }
        : entry,
  );
  const withBoundary = (): ChatSessionRuntime => {
    const runtime = withLiveUser();
    return { ...runtime, messages: runtime.messages.map((m) => ({ ...m, metadata: { historyBoundaryId: null } })) };
  };
  const rendered = (messages: HermesUIMessage[]) =>
    messages.map((message) => [message.role, ...sequence([message]).flat()]);

  it("never renders a reply or tool card twice while history is refetched mid-stream", () => {
    let runtime = withBoundary();
    for (const { event, at } of plainEvents()) {
      runtime = reduceGatewayEvent(runtime, event, at);
      const merged = mergeHermesUIMessages(storedAt(at), runtime.messages);
      const label = `${event.type}@${at}`;
      expect(merged.filter((m) => m.role === "user"), label).toHaveLength(1);
      expect(merged.filter((m) => m.role === "assistant").length, label).toBeLessThanOrEqual(1);
      const tools = visible(merged).filter((item) => item.startsWith("tool:"));
      expect(new Set(tools).size, label).toBe(tools.length);
    }
  });

  it("renders the finished turn exactly as a fresh reload does", () => {
    const runtime = replay(plainEvents(), withBoundary());
    const history = storedAt(Number.MAX_SAFE_INTEGER);
    expect(rendered(mergeHermesUIMessages(history, runtime.messages))).toEqual(rendered(history));
  });

  it("keeps a live-only error when the persisted turn takes over", () => {
    let runtime = replay(plainEvents(), withBoundary());
    runtime = {
      ...runtime,
      messages: runtime.messages.map((m) => (m.role === "assistant" ? { ...m, status: "error" as const } : m)),
    };
    const merged = mergeHermesUIMessages(storedAt(Number.MAX_SAFE_INTEGER), runtime.messages);
    expect(merged.filter((m) => m.role === "assistant").map((m) => m.status)).toEqual(["error"]);
  });

  it("keeps identical replies of different turns apart", () => {
    const history = legacySessionMessagesToHermesUIMessages([
      row(1, 0, { role: "user", content: "继续" }),
      row(2, 1, { content: "好的。", finish_reason: "stop" }),
    ]);
    const live: HermesUIMessage[] = [
      { id: "u2", sessionId: SID, role: "user", createdAt: (T0 + 5) * 1000, status: "complete",
        parts: [{ type: "text", text: "继续" }], metadata: { historyBoundaryId: history.at(-1)!.id } },
      { id: "a2", sessionId: SID, role: "assistant", createdAt: (T0 + 5) * 1000, status: "complete",
        parts: [{ type: "text", text: "好的。" }] },
    ];
    expect(mergeHermesUIMessages(history, live).map((m) => m.role)).toEqual(["user", "assistant", "user", "assistant"]);
  });
});
