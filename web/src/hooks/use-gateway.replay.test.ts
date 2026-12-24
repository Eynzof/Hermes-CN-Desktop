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
  beforeEach(() => {
    client.request.mockReset();
    store.set(chatRuntimeBySessionAtom, {});
    store.set(gwSessionIdAtom, "gw");
    rememberSessionMapping("gw", persistent);
    const wrapper = ({ children }: { children: ReactNode }) => createElement(Provider, { store },
      createElement(QueryClientProvider, { client: queryClient }, children));
    renderHook(() => useGateway(), { wrapper });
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
});
