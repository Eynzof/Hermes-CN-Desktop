import { createStore } from "jotai/vanilla";
import { describe, expect, it } from "vitest";
import type { GatewayEvent } from "@hermes/protocol";
import { presentError } from "@/lib/error-presentation";
import { isRuntimeRunning } from "@/lib/session-activity";
import {
  chatRuntimeBySessionAtom,
  createEmptyChatRuntime,
  recoverCompletedTurnFromStoredMessagesAtom,
  reduceGatewayEvent,
  removeApprovalAtom,
} from "./chat";

const ev = (type: string, payload: Record<string, unknown>) =>
  ({ type, session_id: "s1", payload }) as unknown as GatewayEvent;

describe("Canonical prompt routing", () => {
  it("uses prompt_id for approval and clarify and leaves legacy request_id usable", () => {
    let runtime = createEmptyChatRuntime(1);
    for (const identity of [{ prompt_id: "a" }, { request_id: "b" }, { prompt_id: "c", request_id: "other" }]) {
      runtime = reduceGatewayEvent(runtime, ev("approval.request", { ...identity, command: "echo test" }), 2);
      runtime = reduceGatewayEvent(runtime, ev("clarify.request", { ...identity, question: "Q?" }), 3);
    }
    expect(runtime.pendingApprovals.map(card => card.requestId)).toEqual(["a", "b", "c"]);
    expect(runtime.pendingClarifications?.map(card => card.requestId)).toEqual(["a", "b", "c"]);
  });

  it("does not invent a response address for missing or blank prompt IDs", () => {
    const empty = createEmptyChatRuntime(1);
    for (const type of ["approval.request", "clarify.request"]) {
      const next = reduceGatewayEvent(empty, ev(type, { prompt_id: " ", question: "Q?", command: "echo" }));
      expect(next).toBe(empty);
    }
  });

  it("processes approval.settled while interrupted without unblocking late stream content", () => {
    const payload = { prompt_id: "a", execution_generation: 7 };
    const waiting = reduceGatewayEvent(createEmptyChatRuntime(1), ev("approval.request", { ...payload, command: "echo" }));
    const next = reduceGatewayEvent({ ...waiting, interrupted: true }, ev("approval.settled", payload));
    expect(next.pendingApprovals).toEqual([]);
    expect(next.interrupted).toBe(true);
  });

  it.each(["approval", "clarify"])("settles only the matching %s card, even across generations", (kind) => {
    let runtime = createEmptyChatRuntime(1);
    for (const id of ["one", "two"]) {
      runtime = reduceGatewayEvent(runtime, ev(kind + ".request", {
        request_id: id, execution_generation: 7, question: "Q?", command: "echo",
      }));
    }
    const ids = () => (kind === "approval" ? runtime.pendingApprovals : runtime.pendingClarifications!)
      .map(card => card.requestId);
    const settle = (execution_generation: number) => {
      runtime = reduceGatewayEvent(runtime, ev(kind + ".settled", { prompt_id: "one", execution_generation }));
    };
    settle(6);
    expect(ids()).toEqual(["one", "two"]);
    settle(7);
    settle(7);
    expect(ids()).toEqual(["two"]);
    runtime = reduceGatewayEvent(runtime, ev(kind + ".settled", { request_id: "two" }));
    expect(ids()).toEqual([]);
  });
});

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

  it("后台子代理 approval.request 不污染空闲/已完成父会话的 streamStatus，放行后可正常发送不触发死锁", () => {
    const store = createStore();
    let runtime = reduceGatewayEvent(createEmptyChatRuntime(100), ev("message.start", {}), 100);
    runtime = reduceGatewayEvent(runtime, ev("message.complete", { text: "已派发子任务", status: "complete" }), 200);
    expect(runtime.streamStatus).toBe("complete");
    expect(isRuntimeRunning(runtime)).toBe(false);

    // Background subagent triggers approval after parent turn already finished
    runtime = reduceGatewayEvent(
      runtime,
      ev("approval.request", { request_id: "sub-ap-1", command: "cargo check" }),
      5_000,
    );
    expect(runtime.streamStatus).toBe("complete");
    expect(runtime.pendingApprovals).toHaveLength(1);
    expect(isRuntimeRunning(runtime)).toBe(false);

    // User approves and removes card via atom + gateway approval.expire
    store.set(chatRuntimeBySessionAtom, { s1: runtime });
    store.set(removeApprovalAtom, { sessionId: "s1", requestId: "sub-ap-1" });
    const afterRemove = reduceGatewayEvent(
      store.get(chatRuntimeBySessionAtom).s1!,
      ev("approval.expire", { request_id: "sub-ap-1", reason: "resolved" }),
      6_000,
    );
    expect(afterRemove.pendingApprovals).toEqual([]);
    expect(afterRemove.streamStatus).toBe("complete");
    // Parent stays non-busy: composer sends directly via prompt.submit instead of deadlocking on session.redirect
    expect(isRuntimeRunning(afterRemove)).toBe(false);

    // Idle runtime also stays idle on approval.request
    const idleApproval = reduceGatewayEvent(
      createEmptyChatRuntime(1),
      ev("approval.request", { request_id: "sub-ap-2", command: "ls" }),
      2,
    );
    expect(idleApproval.streamStatus).toBe("idle");
    expect(idleApproval.pendingApprovals).toHaveLength(1);
    expect(isRuntimeRunning(idleApproval)).toBe(false);
  });

  it("运行中回合收到 approval.request 时保持 streaming 与 turnStartedAt 不变", () => {
    let runtime = reduceGatewayEvent(createEmptyChatRuntime(100), ev("message.start", {}), 100);
    runtime = reduceGatewayEvent(
      runtime,
      ev("approval.request", { request_id: "main-ap-1", command: "git status" }),
      500,
    );
    expect(runtime.streamStatus).toBe("streaming");
    expect(runtime.turnStartedAt).toBe(100);
    expect(runtime.pendingApprovals).toHaveLength(1);
  });

  it("session.info(running: false) 收敛无活跃流且无待批项的幽灵 streaming 为 idle，不误伤活跃流或待批会话", () => {
    const phantom = {
      ...createEmptyChatRuntime(100),
      streamStatus: "streaming" as const,
      statusMessage: "残留状态",
      statusKind: "provider_wait",
    };
    const converged = reduceGatewayEvent(phantom, ev("session.info", { running: false }), 200);
    expect(converged.streamStatus).toBe("idle");
    expect(converged.statusMessage).toBe("");
    expect(isRuntimeRunning(converged)).toBe(false);

    // Active pending approval must NOT be cleared by session.info(running: false)
    const withApproval = {
      ...phantom,
      pendingApprovals: [{ requestId: "ap-keep", sessionId: "s1", command: "rm tmp" }],
    };
    expect(reduceGatewayEvent(withApproval, ev("session.info", { running: false }), 200).streamStatus).toBe("streaming");

    // Genuine active stream with activeAssistantId must NOT be cleared
    const liveStream = reduceGatewayEvent(createEmptyChatRuntime(100), ev("message.start", {}), 100);
    expect(reduceGatewayEvent(liveStream, ev("session.info", { running: false }), 200).streamStatus).toBe("streaming");
  });

  it("recoverCompletedTurnFromStoredMessagesAtom 兜底收敛无气泡幽灵 streaming，不误伤真实中途接管回合", () => {
    const store = createStore();
    store.set(chatRuntimeBySessionAtom, {
      phantom: {
        ...createEmptyChatRuntime(100),
        streamStatus: "streaming",
        messages: [
          {
            id: "a1",
            sessionId: "phantom",
            role: "assistant",
            createdAt: 50,
            status: "complete",
            parts: [{ type: "text", text: "上轮已完成" }],
          },
        ],
      },
      midway: {
        ...createEmptyChatRuntime(100),
        streamStatus: "streaming",
        turnStartedAt: 90,
        turnJoinedMidway: true,
      },
    });

    store.set(recoverCompletedTurnFromStoredMessagesAtom, { sessionId: "phantom", storedMessages: [], now: 500 });
    store.set(recoverCompletedTurnFromStoredMessagesAtom, { sessionId: "midway", storedMessages: [], now: 500 });

    const state = store.get(chatRuntimeBySessionAtom);
    expect(state.phantom?.streamStatus).toBe("complete");
    expect(isRuntimeRunning(state.phantom)).toBe(false);
    expect(state.midway?.streamStatus).toBe("streaming");
    expect(isRuntimeRunning(state.midway)).toBe(true);
  });

  it("重复循环截断的 message.complete 不重复渲染英文正文并产出单张中文化错误卡", () => {
    let runtime = reduceGatewayEvent(createEmptyChatRuntime(100), ev("message.start", {}), 100);
    runtime = reduceGatewayEvent(runtime, ev("message.delta", { text: "先检查文件列表。" }), 120);
    runtime = reduceGatewayEvent(runtime, ev("tool.start", { tool_id: "t1", name: "terminal" }), 130);
    runtime = reduceGatewayEvent(runtime, ev("tool.complete", { tool_id: "t1", summary: "ok" }), 140);
    runtime = reduceGatewayEvent(
      runtime,
      ev("message.complete", {
        status: "error",
        text:
          "⚠️ **Response Stopped — Repetition Detected**\n\nThe model fell into a repetition loop while writing this response, so the stream was stopped instead of running on. The partial response was discarded.",
        error: "Model output entered a repetition loop and the stream was cut mid-loop; discarding the degenerate response.",
      }),
      200,
    );

    const assistant = runtime.messages.find((m) => m.role === "assistant");
    expect(assistant).toBeDefined();
    // Keeps pre-cut commentary + tool without appending the duplicate English banner
    expect(assistant?.parts).toEqual([
      { type: "text", text: "先检查文件列表。" },
      expect.objectContaining({ type: "tool", toolCallId: "t1", state: "done" }),
    ]);

    const notices = runtime.messages.filter((m) => m.role === "system");
    expect(notices).toHaveLength(1);
    const noticePart = notices[0]?.parts[0];
    expect(noticePart?.type).toBe("notice");
    const presented = presentError(noticePart?.type === "notice" ? noticePart.text : "");
    expect(presented.title).toBe("模型输出陷入重复循环，已自动停止");
    expect(presented.retryable).toBe(true);
  });
});
