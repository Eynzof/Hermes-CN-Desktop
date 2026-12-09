import { describe, expect, it } from "vitest";
import type { GatewayEvent } from "@hermes/protocol";
import { createEmptyChatRuntime, reduceGatewayEvent } from "./chat";

const ev = (type: string, payload: Record<string, unknown>) =>
  ({ type, session_id: "s1", payload }) as unknown as GatewayEvent;

describe("sudo / 密钥卡片与审批撤回", () => {
  it("sudo.request 与 secret.request 各显示一张卡片，过期时收起", () => {
    let runtime = createEmptyChatRuntime(1);
    runtime = reduceGatewayEvent(runtime, ev("sudo.request", { request_id: "srq-1", command: "sudo apt install x" }), 2);
    runtime = reduceGatewayEvent(runtime, ev("secret.request", { request_id: "srq-2", env_var: "TAVILY_API_KEY", prompt: "搜索需要密钥" }), 3);
    expect(runtime.pendingSecrets).toEqual([
      { requestId: "srq-1", sessionId: "s1", kind: "sudo", command: "sudo apt install x" },
      { requestId: "srq-2", sessionId: "s1", kind: "secret", envVar: "TAVILY_API_KEY", prompt: "搜索需要密钥" },
    ]);
    runtime = reduceGatewayEvent(runtime, ev("sudo.expire", { request_id: "srq-1" }), 4);
    runtime = reduceGatewayEvent(runtime, ev("secret.expire", { request_id: "srq-2" }), 5);
    expect(runtime.pendingSecrets).toEqual([]);
  });

  it("旧内核的 sudo.request 没有 command 也能显示", () => {
    const runtime = reduceGatewayEvent(createEmptyChatRuntime(1), ev("sudo.request", { request_id: "ab12cd34" }), 2);
    expect(runtime.pendingSecrets).toEqual([{ requestId: "ab12cd34", sessionId: "s1", kind: "sudo" }]);
  });

  it("回合结束时清掉残留的 sudo / 密钥卡片", () => {
    let runtime = reduceGatewayEvent(createEmptyChatRuntime(1), ev("sudo.request", { request_id: "srq-1" }), 2);
    runtime = reduceGatewayEvent(runtime, ev("message.complete", { text: "done", status: "complete" }), 3);
    expect(runtime.pendingSecrets).toEqual([]);
  });

  it("approval.expire 只收起对应的审批卡片", () => {
    let runtime = createEmptyChatRuntime(1);
    runtime = reduceGatewayEvent(runtime, ev("approval.request", { request_id: "ap-1", command: "rm a" }), 2);
    runtime = reduceGatewayEvent(runtime, ev("approval.request", { request_id: "ap-2", command: "rm b" }), 3);
    runtime = reduceGatewayEvent(runtime, ev("approval.expire", { request_id: "ap-1" }), 4);
    expect(runtime.pendingApprovals.map((item) => item.requestId)).toEqual(["ap-2"]);
  });

  it("新内核的批量提问回放带已锁定答案时从下一题继续", () => {
    let runtime = createEmptyChatRuntime(1);
    runtime = reduceGatewayEvent(runtime, ev("clarify.request", {
      request_id: "srq-9",
      questions: [{ qid: "q1", question: "a?", choices: null, multi_select: false }, { qid: "q2", question: "b?" }],
      answers: { q1: "" },
    }), 2);
    expect(runtime.pendingClarifications).toEqual([expect.objectContaining({
      requestId: "srq-9",
      answers: { q1: "" },
      questions: [
        { qid: "q1", question: "a?", choices: [], multiSelect: false },
        { qid: "q2", question: "b?", choices: [], multiSelect: false },
      ],
    })]);
  });
});
