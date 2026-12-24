import { createStore } from "jotai/vanilla";
import type { GatewayEvent } from "@hermes/protocol";
import { describe, expect, it } from "vitest";
import { parseGatewayFrameParams } from "@/lib/gateway-client";
import { applyGatewayEventAtom, bindPromptReceiptAtom, chatRuntimeBySessionAtom, startPromptAtom } from "./chat";

function setup() {
  const store = createStore();
  let seq = 0;
  const send = (turn: string, type: string, payload: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) =>
    store.set(applyGatewayEventAtom, parseGatewayFrameParams({
      type, session_id: "s", session_seq: ++seq, turn_id: turn, message_id: `${turn}:assistant`, payload, ...extra,
    }) as GatewayEvent);
  const ask = (id: string, text = "合成提问") => store.set(startPromptAtom, { sessionId: "s", text, clientMessageId: id });
  const receipt = (id: string, value: Record<string, unknown>) =>
    store.set(bindPromptReceiptAtom, { sessionId: "s", clientMessageId: id, receipt: value });
  const runtime = () => store.get(chatRuntimeBySessionAtom).s!;
  const shape = () => runtime().messages.map((message) => [
    message.role, message.metadata?.gatewayTurnId ?? null, message.status,
    message.parts.map((part) => ("text" in part ? part.text : part.type)).join("|"),
  ]);
  return { send, ask, receipt, runtime, shape, skip: (count: number) => { seq += count; } };
}

describe("流式事件按回合编号写入", () => {
  it("后台回合抢在刚发的提问前面开始时各写各的", () => {
    const { send, ask, receipt, shape, runtime } = setup();
    ask("c1");
    send("后台", "message.start");
    send("后台", "message.delta", { text: "后台回复" });
    receipt("c1", { status: "queued", client_message_id: "c1" });
    send("后台", "message.complete", { text: "后台回复" });
    expect(runtime().streamStatus).toBe("streaming");
    send("提问", "message.start");
    send("提问", "message.delta", { text: "提问的回复" });
    send("提问", "message.complete", { text: "提问的回复" });
    expect(shape()).toEqual([
      ["assistant", "后台", "complete", "后台回复"],
      ["user", "提问", "complete", "合成提问"],
      ["assistant", "提问", "complete", "提问的回复"],
    ]);
    expect(runtime().streamStatus).toBe("complete");
  });

  it("上一回合的结束事件丢了，下一回合也不会写进它的气泡", () => {
    const { send, shape } = setup();
    send("一", "message.start");
    send("一", "message.delta", { text: "第一段" });
    send("二", "message.start");
    send("二", "message.delta", { text: "第二段" });
    send("一", "message.delta", { text: "迟到" });
    expect(shape()).toEqual([["assistant", "一", "complete", "第一段"], ["assistant", "二", "streaming", "第二段"]]);
  });

  it("事件比回执先到时认客户端编号，回执再到也不变", () => {
    const { send, ask, receipt, shape } = setup();
    ask("c1");
    send("一", "message.start", {}, { client_message_id: "c1" });
    receipt("c1", { status: "streaming", turn_id: "一", message_id: "一:assistant" });
    send("一", "message.delta", { text: "回复" });
    expect(shape()).toEqual([["user", "一", "complete", "合成提问"], ["assistant", "一", "streaming", "回复"]]);
  });

  it("Core 把提问当成中途补充时，放进正在跑的那条回复", () => {
    const { send, ask, receipt, shape, runtime } = setup();
    send("一", "message.start");
    send("一", "message.delta", { text: "前半" });
    ask("c1", "补充一句");
    receipt("c1", { status: "redirected" });
    send("一", "message.delta", { text: "后半" });
    expect(shape()).toEqual([["assistant", "一", "streaming", "前半|补充一句|后半"]]);
    expect(runtime().messages[0]!.parts.map((part) => part.type)).toEqual(["text", "steer", "text"]);
  });

  it("回执和事件都没有编号（旧内核）时照旧写进当前回复", () => {
    const { ask, receipt, shape } = setup();
    const store = createStore();
    ask("c1");
    receipt("c1", { status: "streaming" });
    expect(shape().map(([role]) => role)).toEqual(["user", "assistant"]);
    store.set(startPromptAtom, { sessionId: "s", text: "提问", clientMessageId: "c" });
    for (const [type, payload] of [["message.start", {}], ["message.delta", { text: "回复" }], ["message.complete", { text: "回复" }]] as const) {
      store.set(applyGatewayEventAtom, { type, session_id: "s", payload } as GatewayEvent);
    }
    expect(store.get(chatRuntimeBySessionAtom).s!.messages.map((message) => [message.role, message.status]))
      .toEqual([["user", "complete"], ["assistant", "complete"]]);
  });

  it("序号跳了就记下这条回复不完整，缺口前后的文字不连在一起", () => {
    const { send, skip, shape, runtime } = setup();
    send("一", "message.start");
    send("一", "message.delta", { text: "缺口前" });
    skip(3);
    send("一", "message.delta", { text: "缺口后" });
    expect(runtime().messages[0]!.metadata?.joinedMidway).toBe(true);
    expect(shape()[0]![3]).toBe("缺口前|缺口后");
  });
});
