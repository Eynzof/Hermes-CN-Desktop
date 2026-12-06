import { createStore } from "jotai/vanilla";
import { describe, expect, it } from "vitest";
import type { GatewayEvent } from "@hermes/protocol";
import {
  appendSteerAtom,
  chatRuntimeBySessionAtom,
  recoverCompletedTurnFromStoredMessagesAtom,
  reduceGatewayEvent,
  startPromptAtom,
  type ChatSessionRuntime,
} from "./chat";

// 回合结束后迟到的流式事件（Enzo 0.9.7 实测：完整回复之后又多出一条
// 「正在输出」的助手消息，输入框一直「Hermes 思考中」，90 秒后弹卡住横幅）。

const SID = "s1";
const TURN = "turn-a";
const REPLY = "我是豆包模型。";

function ev(type: string, payload: Record<string, unknown> = {}, extra: Record<string, unknown> = {}): GatewayEvent {
  return { type, session_id: SID, payload, ...extra } as GatewayEvent;
}

function apply(store: ReturnType<typeof createStore>, event: GatewayEvent, now: number) {
  store.set(chatRuntimeBySessionAtom, (state) => ({ ...state, [SID]: reduceGatewayEvent(state[SID], event, now) }));
}

function runtimeOf(store: ReturnType<typeof createStore>): ChatSessionRuntime {
  return store.get(chatRuntimeBySessionAtom)[SID];
}

function assistants(runtime: ChatSessionRuntime) {
  return runtime.messages.filter((message) => message.role === "assistant");
}

function textOf(runtime: ChatSessionRuntime, index: number): string {
  return assistants(runtime)[index].parts
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join("");
}

/** startPrompt → message.start → reasoning/message.delta → message.complete。 */
function completedTurn(turnId: string | undefined = TURN, text = REPLY, startAt = 100) {
  const store = createStore();
  store.set(startPromptAtom, { sessionId: SID, text: "你是什么模型？", now: startAt });
  const stamp = turnId ? { turn_id: turnId } : {};
  apply(store, ev("message.start", stamp), startAt + 10);
  apply(store, ev("thinking.delta", { text: "想一想", ...stamp }), startAt + 20);
  apply(store, ev("message.delta", { text, ...stamp }), startAt + 30);
  apply(store, ev("message.complete", { text, status: "complete", ...stamp }), startAt + 40);
  return store;
}

function expectSettled(runtime: ChatSessionRuntime, before: ChatSessionRuntime) {
  expect(runtime.streamStatus).toBe("complete");
  expect(runtime.activeAssistantId).toBeUndefined();
  expect(runtime.turnStartedAt).toBeUndefined();
  expect(assistants(runtime)).toHaveLength(1);
  expect(assistants(runtime)[0].status).toBe("complete");
  expect(runtime.messages).toBe(before.messages);
}

const LATE_EVENTS: Array<[string, Record<string, unknown>]> = [
  ["thinking.delta", { text: "" }],
  ["thinking.delta", { text: "还在想" }],
  ["reasoning.delta", { text: " " }],
  ["reasoning.delta", { text: "补一段推理" }],
  ["reasoning.available", { text: REPLY }],
  ["message.interim", { text: REPLY }],
  ["message.delta", { text: "迟到的正文" }],
  ["tool.complete", { tool_id: "t1", result: "ok" }],
  ["tool.generating", { name: "terminal" }],
  ["moa.aggregating", { aggregator: "x" }],
  ["message.complete", { text: REPLY, status: "complete" }],
];

describe("回合结束后迟到的流式事件", () => {
  describe.each([
    ["同一 turn_id", TURN, { turn_id: TURN }],
    ["envelope 上的同一 turn_id", TURN, {}, { turn_id: TURN }],
    ["不带 turn_id", undefined, {}],
  ] as Array<[string, string | undefined, Record<string, unknown>, Record<string, unknown>?]>)(
    "%s",
    (_label, turnId, stamp, envelope = {}) => {
      it.each(LATE_EVENTS)("丢弃迟到的 %s", (type, payload) => {
        const store = completedTurn(turnId);
        const before = runtimeOf(store);
        apply(store, ev(type, { ...payload, ...stamp }, envelope), 5_000);
        const after = runtimeOf(store);
        expectSettled(after, before);
        expect(after.normalCompletionCount).toBe(1);
        expect(after.lastActivityAt).toBe(before.lastActivityAt);
      });

      it("丢弃迟到的 message.start，后面跟空增量也不开新回合", () => {
        const store = completedTurn(turnId);
        const before = runtimeOf(store);
        apply(store, ev("message.start", { ...stamp }, envelope), 5_000);
        apply(store, ev("thinking.delta", { text: "", ...stamp }, envelope), 5_001);
        apply(store, ev("reasoning.delta", { text: " ", ...stamp }, envelope), 5_002);
        apply(store, ev("message.interim", { text: REPLY, ...stamp }, envelope), 5_003);
        apply(store, ev("message.delta", { text: "", ...stamp }, envelope), 5_004);
        const after = runtimeOf(store);
        expectSettled(after, before);
      });
    },
  );

  it("Core 为迟到 start 新开的 turn_id：空增量和重复全文都不开新回合", () => {
    const store = completedTurn();
    const before = runtimeOf(store);
    apply(store, ev("message.start", { turn_id: "phantom" }), 5_000);
    apply(store, ev("thinking.delta", { text: "", turn_id: "phantom" }), 5_001);
    apply(store, ev("message.interim", { text: `${REPLY}\n`, turn_id: "phantom" }), 5_002);
    apply(store, ev("message.complete", { text: REPLY, status: "complete", turn_id: "phantom" }), 5_003);
    const after = runtimeOf(store);
    expectSettled(after, before);
    expect(after.pendingTurnStart).toBeUndefined();
  });

  it("不改会话状态：error 结束的回合同样丢弃迟到事件", () => {
    const store = createStore();
    store.set(startPromptAtom, { sessionId: SID, text: "hi", now: 100 });
    apply(store, ev("message.start", { turn_id: TURN }), 110);
    apply(store, ev("error", { message: "boom" }), 120);
    const before = runtimeOf(store);
    apply(store, ev("thinking.delta", { text: "", turn_id: TURN }), 200);
    apply(store, ev("message.start", {}), 201);
    apply(store, ev("reasoning.delta", { text: " " }), 202);
    const after = runtimeOf(store);
    expect(after.streamStatus).toBe("error");
    expect(after.activeAssistantId).toBeUndefined();
    expect(after.messages).toBe(before.messages);
  });
});

describe("新回合不被误伤", () => {
  it("正常多轮：第二轮 startPrompt 后事件照常流入", () => {
    const store = completedTurn();
    store.set(startPromptAtom, { sessionId: SID, text: "再说一遍", now: 1_000 });
    apply(store, ev("message.start", { turn_id: "turn-b" }), 1_010);
    apply(store, ev("thinking.delta", { text: "", turn_id: "turn-b" }), 1_015);
    expect(runtimeOf(store).streamStatus).toBe("streaming");
    apply(store, ev("message.delta", { text: "第二条", turn_id: "turn-b" }), 1_020);
    apply(store, ev("message.complete", { text: "第二条", status: "complete", turn_id: "turn-b" }), 1_030);
    const runtime = runtimeOf(store);
    expect(runtime.streamStatus).toBe("complete");
    expect(assistants(runtime).map((message) => message.status)).toEqual(["complete", "complete"]);
    expect(textOf(runtime, 1)).toBe("第二条");
    expect(runtime.normalCompletionCount).toBe(2);
  });

  it("排队消息：结束后立刻发出的下一条（同样经过 startPrompt），旧回合迟到事件不串进来也不卡住", () => {
    const store = completedTurn();
    store.set(startPromptAtom, { sessionId: SID, text: "排队的", now: 1_000 });
    apply(store, ev("message.start", { turn_id: "turn-b" }), 1_010);
    apply(store, ev("message.delta", { text: "排队回复", turn_id: "turn-b" }), 1_020);
    apply(store, ev("message.complete", { text: "排队回复", status: "complete", turn_id: "turn-b" }), 1_030);
    apply(store, ev("thinking.delta", { text: "", turn_id: "turn-b" }), 1_040);
    const runtime = runtimeOf(store);
    expect(runtime.streamStatus).toBe("complete");
    expect(assistants(runtime)).toHaveLength(2);
  });

  it("没有 startPrompt 的新回合（另一端发起）：start 之后有真实内容就开新回合", () => {
    const store = completedTurn();
    apply(store, ev("message.start", { turn_id: "turn-remote" }), 2_000);
    apply(store, ev("thinking.delta", { text: "", turn_id: "turn-remote" }), 2_001);
    expect(runtimeOf(store).streamStatus).toBe("complete");
    apply(store, ev("message.delta", { text: "远端回合", turn_id: "turn-remote" }), 2_010);
    let runtime = runtimeOf(store);
    expect(runtime.streamStatus).toBe("streaming");
    expect(runtime.turnStartedAt).toBe(2_000);
    expect(assistants(runtime)[1].metadata?.gatewayTurnId).toBe("turn-remote");
    apply(store, ev("message.complete", { text: "远端回合", status: "complete", turn_id: "turn-remote" }), 2_020);
    runtime = runtimeOf(store);
    expect(runtime.streamStatus).toBe("complete");
    expect(assistants(runtime).map((message) => textOf(runtime, assistants(runtime).indexOf(message))))
      .toEqual([REPLY, "远端回合"]);
  });

  it("没有 turn_id 的旧 Core：start + 推理文本开新回合", () => {
    const store = completedTurn(undefined);
    apply(store, ev("message.start"), 2_000);
    apply(store, ev("reasoning.delta", { text: "真正的推理" }), 2_010);
    const runtime = runtimeOf(store);
    expect(runtime.streamStatus).toBe("streaming");
    expect(assistants(runtime)).toHaveLength(2);
  });

  it("漏掉 start 但带新 turn_id 的工具调用开新回合", () => {
    const store = completedTurn();
    apply(store, ev("tool.start", { tool_id: "t9", name: "terminal", turn_id: "turn-c" }), 2_000);
    const runtime = runtimeOf(store);
    expect(runtime.streamStatus).toBe("streaming");
    expect(assistants(runtime)[1].parts.some((part) => part.type === "tool")).toBe(true);
  });

  it("重连 resume：Core 报告结束之后才开始的回合在运行，事件照常处理", () => {
    const store = completedTurn();
    apply(store, ev("session.info", { running: true, turn_started_at: 3 }), 3_100);
    expect(runtimeOf(store).settledTurn).toBeUndefined();
    apply(store, ev("thinking.delta", { text: "", turn_id: "turn-d" }), 3_200);
    expect(runtimeOf(store).streamStatus).toBe("streaming");
  });

  it("旧回合的 session.info（开始时间在结束之前）不解除屏蔽", () => {
    const store = completedTurn();
    apply(store, ev("session.info", { running: true, turn_started_at: 0.1 }), 3_100);
    apply(store, ev("thinking.delta", { text: "" }), 3_200);
    expect(runtimeOf(store).streamStatus).toBe("complete");
    expect(assistants(runtimeOf(store))).toHaveLength(1);
  });

  it("steer / 立即发送：回合进行中挂上 steer，之后的输出落在同一条消息上", () => {
    const store = createStore();
    store.set(startPromptAtom, { sessionId: SID, text: "写个脚本", now: 100 });
    apply(store, ev("message.start", { turn_id: TURN }), 110);
    apply(store, ev("message.delta", { text: "先这样", turn_id: TURN }), 120);
    expect(store.set(appendSteerAtom, { sessionId: SID, text: "改用 Python" })).toBe(true);
    apply(store, ev("message.delta", { text: "，改成 Python", turn_id: TURN }), 130);
    apply(store, ev("message.complete", { text: "先这样，改成 Python", status: "complete", turn_id: TURN }), 140);
    const runtime = runtimeOf(store);
    expect(runtime.streamStatus).toBe("complete");
    expect(assistants(runtime)).toHaveLength(1);
    expect(assistants(runtime)[0].parts.some((part) => part.type === "steer")).toBe(true);
    // 回合结束后再「立即发送」被拒绝，调用方回落到排队 + startPrompt。
    expect(store.set(appendSteerAtom, { sessionId: SID, text: "再改" })).toBe(false);
  });

  it("错误后重试：retry 的 startPrompt 解除屏蔽，重试回合正常完成", () => {
    const store = createStore();
    store.set(startPromptAtom, { sessionId: SID, text: "hi", now: 100 });
    apply(store, ev("message.start", { turn_id: TURN }), 110);
    apply(store, ev("error", { message: "rate limited" }), 120);
    expect(runtimeOf(store).streamStatus).toBe("error");
    store.set(startPromptAtom, { sessionId: SID, text: "hi", now: 100, retry: true });
    apply(store, ev("message.start", { turn_id: "turn-retry" }), 210);
    apply(store, ev("thinking.delta", { text: "", turn_id: "turn-retry" }), 215);
    expect(runtimeOf(store).streamStatus).toBe("streaming");
    apply(store, ev("message.delta", { text: "好了", turn_id: "turn-retry" }), 220);
    apply(store, ev("message.complete", { text: "好了", status: "complete", turn_id: "turn-retry" }), 230);
    const runtime = runtimeOf(store);
    expect(runtime.streamStatus).toBe("complete");
    expect(assistants(runtime).at(-1)?.status).toBe("complete");
  });
});

describe("自愈：完成的回复之后挂着空的 streaming 残片", () => {
  function stranded(parts: ChatSessionRuntime["messages"][number]["parts"]) {
    const store = completedTurn();
    store.set(chatRuntimeBySessionAtom, (state) => ({
      ...state,
      [SID]: {
        ...state[SID],
        streamStatus: "streaming",
        activeAssistantId: "live-assistant-9000",
        turnStartedAt: 9_000,
        lastActivityAt: 9_000,
        settledTurn: undefined,
        messages: [
          ...state[SID].messages,
          { id: "live-assistant-9000", sessionId: SID, role: "assistant", createdAt: 9_000, status: "streaming", parts },
        ],
      },
    }));
    return store;
  }

  it.each([
    ["空消息", []],
    ["只有空推理", [{ type: "reasoning", text: " " }]],
    ["只有进度", [{ type: "progress", text: "思考中" }]],
    ["与完成回复正文相同", [{ type: "text", text: REPLY }]],
  ] as Array<[string, ChatSessionRuntime["messages"][number]["parts"]]>)("%s：删掉残片并收尾（无需已存历史）", (_label, parts) => {
    const store = stranded(parts);
    store.set(recoverCompletedTurnFromStoredMessagesAtom, { sessionId: SID, storedMessages: [], now: 9_500 });
    const runtime = runtimeOf(store);
    expect(runtime.streamStatus).toBe("complete");
    expect(runtime.activeAssistantId).toBeUndefined();
    expect(runtime.turnStartedAt).toBeUndefined();
    expect(assistants(runtime)).toHaveLength(1);
    expect(textOf(runtime, 0)).toBe(REPLY);
    // 收尾后再来的迟到事件仍被丢弃。
    apply(store, ev("thinking.delta", { text: "" }), 9_600);
    expect(runtimeOf(store).streamStatus).toBe("complete");
  });

  it("残片有不同的正文时不动它", () => {
    const store = stranded([{ type: "text", text: "完全不同的新内容" }]);
    store.set(recoverCompletedTurnFromStoredMessagesAtom, { sessionId: SID, storedMessages: [], now: 9_500 });
    expect(runtimeOf(store).streamStatus).toBe("streaming");
  });

  it("新一轮刚发出的乐观占位（前面是用户消息）不当成残片", () => {
    const store = completedTurn();
    store.set(startPromptAtom, { sessionId: SID, text: "下一条", now: 1_000 });
    store.set(recoverCompletedTurnFromStoredMessagesAtom, { sessionId: SID, storedMessages: [], now: 1_100 });
    const runtime = runtimeOf(store);
    expect(runtime.streamStatus).toBe("streaming");
    expect(runtime.activeAssistantId).toBe("live-assistant-1000");
  });
});
