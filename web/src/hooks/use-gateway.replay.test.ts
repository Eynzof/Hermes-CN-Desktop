// @vitest-environment jsdom
// 断线重连：从最后收到的序号接着补，补不全就标记缺口并重新拉历史。
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDefaultStore } from "jotai";
import type { GatewayEvent } from "@hermes/protocol";
import { chatRuntimeBySessionAtom, gwSessionIdAtom } from "@/stores/chat";
import { rememberSessionMapping } from "@/lib/session-map";
import { queryClient } from "@/lib/query-client";

const client = vi.hoisted(() => ({
  request: vi.fn(),
  any: undefined as undefined | ((event: unknown) => void),
}));
vi.mock("@/lib/gateway-client", async (original) => ({
  ...await original<typeof import("@/lib/gateway-client")>(),
  getGatewayClient: () => ({
    state: "open",
    replayEpoch: "e1",
    connect: vi.fn(async () => {}),
    enableAutoReconnect: vi.fn(),
    disableAutoReconnect: vi.fn(),
    onState: () => () => {},
    onAny: (listener: (event: unknown) => void) => { client.any = listener; return () => {}; },
    on: () => () => {},
    request: client.request,
    forceReconnect: vi.fn(),
  }),
}));

import { parseGatewayFrameParams } from "@/lib/gateway-client";
import { normalizeCanonicalResult } from "@/lib/gateway-canonical";
import { act, renderHook } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { Provider } from "jotai";
import { createElement, type ReactNode } from "react";
import { reattachActiveSessionAfterReconnect, useGateway } from "./use-gateway";

const store = getDefaultStore();
const persistent = "20260101_000000_synth";
const frame = (seq: number, type: string, payload: Record<string, unknown> = {}) => ({
  type, session_id: "gw", session_seq: seq, seq, turn_id: "t", message_id: "t:assistant", payload,
});
const emit = (raw: Record<string, unknown>) => act(() => { client.any?.(parseGatewayFrameParams(raw) as GatewayEvent); });
const texts = () => store.get(chatRuntimeBySessionAtom).gw!.messages.flatMap((message) =>
  message.parts.flatMap((part) => (part.type === "text" ? [part.text] : [])));

describe("断线重连补事件", () => {
  const approval = {
    kind: "approval", prompt_id: "a", execution_generation: 7, command: "echo ok",
    choices: ["once", "deny", "session"], why: "检查命令", runs_on: "local",
  };
  const clarify = {
    kind: "clarify", prompt_id: "c", execution_generation: 7, question: "选择目标",
    choices: ["甲", "乙"], multi_select: true,
  };
  const resumeSnapshot = (prompts: unknown[], extra = {}) => normalizeCanonicalResult("session.resume", {
    session_id: "gw", stored_session_id: persistent, running: true, execution_generation: 7,
    prompts, pending: [], open_requests: [], ...extra,
  }, {});
  let resumeSession: ReturnType<typeof useGateway>["resumeSession"];

  beforeEach(() => {
    client.request.mockReset();
    store.set(chatRuntimeBySessionAtom, {});
    store.set(gwSessionIdAtom, "gw");
    rememberSessionMapping("gw", persistent);
    const wrapper = ({ children }: { children: ReactNode }) => createElement(Provider, { store },
      createElement(QueryClientProvider, { client: queryClient }, children));
    resumeSession = renderHook(() => useGateway(), { wrapper }).result.current.resumeSession;
  });

  it("普通打开会话从 Core prompts 恢复所有审批和澄清，保留顺序和作用域", async () => {
    client.request.mockResolvedValue(resumeSnapshot([
      approval, clarify, { ...approval, prompt_id: "a2" }, { ...clarify, prompt_id: "c2" },
    ]));
    await act(async () => { await resumeSession(persistent); });
    const runtime = store.get(chatRuntimeBySessionAtom).gw!;
    expect(runtime.pendingApprovals).toMatchObject([
      { requestId: "a", command: "echo ok", why: "检查命令", runsOn: "local", choices: approval.choices },
      { requestId: "a2" },
    ]);
    expect(runtime.pendingClarifications).toMatchObject([
      { requestId: "c", question: "选择目标", multiSelect: true }, { requestId: "c2" },
    ]);
  });

  it("普通打开同 ID 对话时，先提交快照再释放提前送达的流式内容", async () => {
    client.request.mockImplementation(async () => {
      for (const event of [frame(1, "message.start"), frame(2, "message.delta", { text: "early" }),
        frame(3, "message.complete", { status: "complete" })]) {
        client.any?.(parseGatewayFrameParams(event));
      }
      return resumeSnapshot([], { last_sequence: 3, running: false });
    });
    await act(async () => { await resumeSession("gw"); });
    expect(texts()).toEqual(["early"]);
    expect(store.get(chatRuntimeBySessionAtom).gw?.streamStatus).toBe("complete");
  });

  it("重连时 prompts 快照取代旧卡，快照之后的结算优先，空列表清掉剩余卡片", async () => {
    emit(frame(1, "approval.request", { ...approval, request_id: "old", prompt_id: "old" }));
    client.request.mockImplementation(async () => {
      client.any?.(parseGatewayFrameParams(frame(4, "clarify.settled", { prompt_id: "c", execution_generation: 7 })));
      return resumeSnapshot([approval, clarify], {
        last_sequence: 3, replay: { session_id: "gw", reset: true, last_sequence: 3, events: [] },
      });
    });
    await act(async () => { await reattachActiveSessionAfterReconnect(); });
    const current = () => store.get(chatRuntimeBySessionAtom).gw!;
    expect(current().pendingApprovals.map(card => card.requestId)).toEqual(["a"]);
    expect(current().pendingClarifications).toEqual([]);
    client.request.mockResolvedValue(resumeSnapshot([], { replay: { session_id: "gw", events: [] } }));
    await act(async () => { await reattachActiveSessionAfterReconnect(); });
    expect(current().pendingApprovals).toEqual([]);
  });

  it("同时恢复 Core prompts 和 open_requests 中已部分作答的批量提问", async () => {
    const pending = {
      request_id: "srq-batch", answers: { city: "杭州" },
      questions: [{ qid: "city", question: "去哪？" }, { qid: "days", question: "几天？" }],
    };
    client.request.mockResolvedValue(resumeSnapshot([approval, clarify], { pending_clarify: pending }));
    await act(async () => { await resumeSession(persistent); });
    const runtime = store.get(chatRuntimeBySessionAtom).gw!;
    expect(runtime.pendingApprovals).toHaveLength(1);
    expect(runtime.pendingClarifications).toMatchObject([
      { requestId: "c" }, { requestId: pending.request_id, answers: pending.answers },
    ]);
  });

  it("带上最后的序号，漏掉的事件排在重连后新到的事件前面，且只算一次", async () => {
    emit(frame(1, "message.start"));
    emit(frame(2, "message.interim", { text: "一" }));
    emit(frame(3, "tool.start", { tool_id: "a", name: "demo" }));
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    client.request.mockImplementation(async (method: string) => {
      if (method !== "session.resume") return {};
      // 补漏的结果回来之前，新事件已经到了。
      client.any?.(parseGatewayFrameParams(frame(6, "tool.start", { tool_id: "b", name: "demo" })));
      return {
        session_id: "gw", resumed: persistent, messages: [], running: true,
        replay: {
          session_id: "gw", epoch: "e1", latest_seq: 6, reset: false, truncated: false,
          events: [frame(3, "tool.start", { tool_id: "a", name: "demo" }), frame(4, "tool.complete", { tool_id: "a", name: "demo" }),
            frame(5, "message.interim", { text: "二" }), frame(6, "tool.start", { tool_id: "b", name: "demo" })],
        },
      };
    });
    await act(async () => { await reattachActiveSessionAfterReconnect(); });
    const resume = client.request.mock.calls.find(([method]) => method === "session.resume")!;
    expect(resume[1]).toMatchObject({ session_id: persistent, since_seq: 3, since_session_id: "gw", epoch: "e1" });
    const reply = store.get(chatRuntimeBySessionAtom).gw!.messages.at(-1)!;
    expect(reply.parts.map((part) => (part.type === "tool" ? part.toolCallId : "text" in part ? part.text : part.type)))
      .toEqual(["一", "a", "二", "b"]);
    expect(reply.metadata?.joinedMidway).toBeUndefined();
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["session-messages"] });
  });

  it("补不全时标记缺口", async () => {
    emit(frame(1, "message.start"));
    emit(frame(2, "message.interim", { text: "一" }));
    client.request.mockImplementation(async (method: string) => method === "session.resume"
      ? { session_id: "gw", resumed: persistent, messages: [], running: true, replay: { session_id: "gw", epoch: "e2", reset: true, events: [] } }
      : {});
    await act(async () => { await reattachActiveSessionAfterReconnect(); });
    expect(texts()[0]).toBe("一");
    expect(store.get(chatRuntimeBySessionAtom).gw!.messages.at(-1)!.metadata?.joinedMidway).toBe(true);
  });

  it("replay.reset 时将 lastEventSeq 重置到新快照水位，避免丢弃新代次低序号缓冲事件 (#4)", async () => {
    emit(frame(1, "message.start"));
    emit(frame(100, "message.interim", { text: "old" }));
    expect(store.get(chatRuntimeBySessionAtom).gw?.lastEventSeq).toBe(100);

    client.request.mockImplementation(async (method: string) => {
      if (method !== "session.resume") return {};
      // 服务端换新 replay_epoch，序号回到 2；期间已缓冲到达 seq=3 的新事件。
      client.any?.(parseGatewayFrameParams(frame(3, "message.interim", { text: "after-reset" })));
      return {
        session_id: "gw",
        resumed: persistent,
        messages: [],
        running: true,
        last_sequence: 2,
        replay: {
          session_id: "gw",
          epoch: "e2",
          reset: true,
          last_sequence: 2,
          events: [],
        },
      };
    });

    await act(async () => { await reattachActiveSessionAfterReconnect(); });
    expect(store.get(chatRuntimeBySessionAtom).gw?.lastEventSeq).toBe(3);
    expect(texts()).toContain("after-reset");
  });

  it("慢重连超过 5 秒后仍保持缓冲直到 session.resume 返回，避免提前按旧高水位丢弃低序号事件", async () => {
    vi.useFakeTimers();
    try {
      emit(frame(1, "message.start"));
      emit(frame(100, "message.interim", { text: "old" }));
      expect(store.get(chatRuntimeBySessionAtom).gw?.lastEventSeq).toBe(100);

      let resolveResume!: (value: unknown) => void;
      client.request.mockImplementation((method: string) => {
        if (method !== "session.resume") return Promise.resolve({});
        return new Promise((resolve) => {
          resolveResume = resolve;
        });
      });

      const pending = reattachActiveSessionAfterReconnect();
      await Promise.resolve();
      // 服务端已切换新代次并推送 seq=3，但 session.resume 响应延迟超过旧 5s 上限。
      client.any?.(parseGatewayFrameParams(frame(3, "message.interim", { text: "after-slow-reset" })));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_500);
      });

      resolveResume({
        session_id: "gw",
        resumed: persistent,
        messages: [],
        running: true,
        last_sequence: 2,
        replay: {
          session_id: "gw",
          epoch: "e2",
          reset: true,
          last_sequence: 2,
          events: [],
        },
      });
      await act(async () => { await pending; });

      expect(store.get(chatRuntimeBySessionAtom).gw?.lastEventSeq).toBe(3);
      expect(texts()).toContain("after-slow-reset");
    } finally {
      vi.useRealTimers();
    }
  });
});
