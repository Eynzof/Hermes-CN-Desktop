// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { getDefaultStore } from "jotai";
import type { PropsWithChildren } from "react";
import type { MessagesResponse } from "@hermes/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatMessage } from "@/components/chat/chat-types";
import { chatRuntimeBySessionAtom } from "@/stores/chat";

const request = vi.hoisted(() => vi.fn());
vi.mock("@/lib/gateway-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/gateway-client")>();
  return { ...actual, getGatewayClient: () => ({ request, on: () => () => {} }) };
});
const rememberSessionMapping = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session-map", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/session-map")>()),
  rememberSessionMapping,
}));

import { GatewayRpcError } from "@/lib/gateway-client";
import {
  conversationActionErrorMessage,
  truncateMessagesResponse,
  useConversationActions,
} from "./use-conversation-actions";

const KEY = ["session-messages", "default", "rest-1"];

function history(): MessagesResponse {
  return {
    session_id: "rest-1",
    messages: [
      { id: 1, session_id: "rest-1", role: "user", content: "记住 7" },
      { id: 2, session_id: "rest-1", role: "assistant", content: "好的" },
      { id: 3, session_id: "rest-1", role: "user", content: "数字是几" },
      { id: 4, session_id: "rest-1", role: "assistant", content: "7" },
    ],
  } as unknown as MessagesResponse;
}

const user3: ChatMessage = { id: "u3", role: "user", createdAt: 3, text: "数字是几", rowId: 3 };
const assistant2: ChatMessage = { id: "a2", role: "assistant", createdAt: 2, text: "好的", rowId: 2 };

let queryClient: QueryClient;
const onPrefill = vi.fn();

function mount() {
  const wrapper = ({ children }: PropsWithChildren) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return renderHook(() => useConversationActions({ restSessionId: "rest-1", profile: "default", onPrefill }), { wrapper });
}

function liveMessages(sessionId: string) {
  return getDefaultStore().get(chatRuntimeBySessionAtom)[sessionId]?.messages ?? [];
}

beforeEach(() => {
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  queryClient.setQueryData(KEY, history());
  request.mockReset();
  onPrefill.mockReset();
  rememberSessionMapping.mockReset();
});
afterEach(() => cleanup());

describe("truncateMessagesResponse", () => {
  it("drops rows from the given row id on, in both raw and ui messages", () => {
    const data = { ...history(), ui_messages: [
      { id: "x1", role: "user", parts: [], createdAt: 1, metadata: { persistedId: 1 } },
      { id: "x3", role: "user", parts: [], createdAt: 3, metadata: { persistedId: "3" } },
    ] } as unknown as MessagesResponse;
    const out = truncateMessagesResponse(data, 3)!;
    expect(out.messages.map((m) => m.id)).toEqual([1, 2]);
    expect(out.ui_messages?.map((m) => m.id)).toEqual(["x1"]);
  });
});

describe("conversationActionErrorMessage", () => {
  it("explains the P-097 error codes in plain words", () => {
    expect(conversationActionErrorMessage("regenerate", new GatewayRpcError(4018, "x"))).toContain("编辑");
    expect(conversationActionErrorMessage("undo", new GatewayRpcError(4018, "x"))).toContain("压缩");
    expect(conversationActionErrorMessage("edit", new GatewayRpcError(4009, "x"))).toContain("停止");
    expect(conversationActionErrorMessage("branch", new GatewayRpcError(-32601, "x"))).toContain("更新内核");
  });
});

describe("useConversationActions", () => {
  it("regenerate drops the last turn locally, shows a pending turn and calls session.regenerate", async () => {
    request.mockResolvedValue({ status: "streaming", regenerated: true, removed: 2, text: "数字是几" });
    const { result } = mount();
    let ok = false;
    await act(async () => { ok = await result.current.regenerate("gw-1", user3); });
    expect(ok).toBe(true);
    expect(request).toHaveBeenCalledWith("session.regenerate", { session_id: "gw-1" });
    expect(queryClient.getQueryData<MessagesResponse>(KEY)!.messages.map((m) => m.id)).toEqual([1, 2]);
    const live = liveMessages("gw-1");
    expect(live[0]?.role).toBe("user");
    expect(live[0]?.parts).toEqual([{ type: "text", text: "数字是几" }]);
  });

  it("a failed regenerate restores history, puts the question back and reports the error", async () => {
    request.mockRejectedValue(new GatewayRpcError(4018, "has images"));
    const { result } = mount();
    let ok = true;
    await act(async () => { ok = await result.current.regenerate("gw-2", user3); });
    expect(ok).toBe(false);
    expect(onPrefill).toHaveBeenCalledWith("数字是几");
    // 本地摆出的「发送中」提问已撤掉，只剩错误行。
    expect(liveMessages("gw-2").some((message) => message.role === "user")).toBe(false);
    expect(queryClient.getQueryState(KEY)?.isInvalidated).toBe(true);
  });

  it("edit resubmits from the edited user row with the new text", async () => {
    request.mockResolvedValue({ status: "streaming", edited: true, survivor_user_row_ids: [1] });
    const { result } = mount();
    await act(async () => { await result.current.edit("gw-3", user3, "  数字乘以 3 是几  "); });
    expect(request).toHaveBeenCalledWith("session.edit", { session_id: "gw-3", row_id: 3, text: "数字乘以 3 是几" });
    expect(queryClient.getQueryData<MessagesResponse>(KEY)!.messages.map((m) => m.id)).toEqual([1, 2]);
  });

  it("branch forks through the chosen reply and remembers the new session", async () => {
    request.mockResolvedValue({ session_id: "gw-new", stored_session_id: "stored-new" });
    const { result } = mount();
    let branched: Awaited<ReturnType<typeof result.current.branch>> = null;
    await act(async () => { branched = await result.current.branch("gw-4", assistant2); });
    expect(request).toHaveBeenCalledWith("session.branch", { session_id: "gw-4", through_row_id: 2 });
    expect(branched).toEqual({ runtimeSessionId: "gw-new", storedSessionId: "stored-new" });
    expect(rememberSessionMapping).toHaveBeenCalledWith("gw-new", "stored-new");
    expect(queryClient.getQueryData<MessagesResponse>(KEY)!.messages).toHaveLength(4);
  });

  it("undo removes the last turn and prefills the composer with the undone question", async () => {
    request.mockResolvedValue({ removed: 2, turns: 1, text: "数字是几" });
    const { result } = mount();
    await act(async () => { await result.current.undo("gw-5"); });
    expect(request).toHaveBeenCalledWith("session.undo", { session_id: "gw-5", turns: 1 });
    expect(onPrefill).toHaveBeenCalledWith("数字是几");
    expect(queryClient.getQueryState(KEY)?.isInvalidated).toBe(true);
  });

  it("does nothing for messages that are not persisted yet", async () => {
    const { result } = mount();
    await act(async () => { await result.current.regenerate("gw-6", { ...user3, rowId: undefined }); });
    expect(request).not.toHaveBeenCalled();
  });
});
