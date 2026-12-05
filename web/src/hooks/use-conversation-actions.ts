import { useCallback, useMemo } from "react";
import { useSetAtom } from "jotai";
import { useQueryClient } from "@tanstack/react-query";
import type { MessagesResponse } from "@hermes/protocol";
import { getGatewayClient, GatewayRpcError } from "@/lib/gateway-client";
import { humanizeGatewayError } from "@/lib/gateway-result";
import { rememberSessionMapping } from "@/lib/session-map";
import { invalidateSessionListQueries } from "@/lib/session-query-sync";
import { resetChatSessionAtom, setSessionErrorAtom, startPromptAtom } from "@/stores/chat";
import type { ChatMessage } from "@/components/chat/chat-types";

/**
 * P2-6 对话操作（Core P-097 / Hermes-CN-Core#236）：重新生成、编辑重发、从这里分叉、撤销最后一轮。
 *
 * 消息用落库行 id（row_id，即 REST 消息的 id，适配层里的 persistedId）定位。
 * 编辑 / 重新生成会丢掉某条用户消息及之后的内容并重新提交：先在本地把这段从界面上去掉、
 * 摆出新的「发送中」气泡，再调 RPC；失败就恢复历史、把文字放回输入框，并在现有的错误行里说明原因。
 */
export type ConversationAction = "regenerate" | "edit" | "branch" | "undo";

export function conversationActionErrorMessage(action: ConversationAction, error: unknown): string {
  if (error instanceof GatewayRpcError) {
    switch (error.code) {
      case -32601:
        return "当前内核还不支持这个操作，请更新内核后再试。";
      case 4008:
        return "这里没有可以操作的内容。";
      case 4009:
        return "回复还在进行中，请先停止再操作。";
      case 4018:
        if (action === "regenerate") return "含附件的消息不能直接重新生成，请用「编辑」重新发送。";
        if (action === "branch") return "这条消息已经不在对话里了，请刷新后再试。";
        return "这一轮已经被压缩成摘要，不能再编辑或撤销；可以从这里分叉。";
      case 4030:
        return "消息位置已经变化，请刷新后再试。";
      case 5008:
        return "保存对话失败，请稍后再试。";
      default:
        break;
    }
  }
  return humanizeGatewayError(error);
}

/** ChatMessage 的落库行 id；还没落库（正在流式输出）的消息没有。 */
export function messageRowId(message: Pick<ChatMessage, "rowId">): number | undefined {
  return typeof message.rowId === "number" && Number.isFinite(message.rowId) ? message.rowId : undefined;
}

export interface BranchedSession {
  runtimeSessionId: string;
  storedSessionId: string;
}

export interface UndoResult {
  removed: number;
  text: string | null;
}

interface Options {
  /** 落库会话 id（REST 消息查询的 key）。 */
  restSessionId: string | undefined;
  profile: string;
  /** 把文字放回输入框（失败恢复、撤销后预填）。 */
  onPrefill: (text: string) => void;
}

function rowIdOf(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && /^\d+$/.test(value)) return Number(value);
  return undefined;
}

/** 本地先把 row_id ≥ fromRowId 的历史从界面上去掉（REST 原始行和 ui_messages 都要去）。 */
export function truncateMessagesResponse(data: MessagesResponse | undefined, fromRowId: number): MessagesResponse | undefined {
  if (!data) return data;
  const keep = (id: unknown) => {
    const row = rowIdOf(id);
    return row === undefined || row < fromRowId;
  };
  return {
    ...data,
    messages: data.messages.filter((message) => keep(message.id)),
    ...(data.ui_messages
      ? { ui_messages: data.ui_messages.filter((message) => keep(message.metadata?.persistedId)) }
      : {}),
  };
}

export function useConversationActions({ restSessionId, profile, onPrefill }: Options) {
  const queryClient = useQueryClient();
  const resetChatSession = useSetAtom(resetChatSessionAtom);
  const startPrompt = useSetAtom(startPromptAtom);
  const setSessionError = useSetAtom(setSessionErrorAtom);
  const messagesKey = useMemo(() => ["session-messages", profile, restSessionId] as const, [profile, restSessionId]);

  const fail = useCallback((gatewaySessionId: string, action: ConversationAction, error: unknown) => {
    setSessionError({ sessionId: gatewaySessionId, message: conversationActionErrorMessage(action, error) });
  }, [setSessionError]);

  const restoreHistory = useCallback(async (gatewaySessionId: string) => {
    resetChatSession(gatewaySessionId);
    await queryClient.invalidateQueries({ queryKey: messagesKey });
  }, [messagesKey, queryClient, resetChatSession]);

  /** 丢掉 fromRowId 起的内容并以 text 重新提交（重新生成 / 编辑重发共用）。 */
  const resubmit = useCallback(async (
    gatewaySessionId: string,
    action: "regenerate" | "edit",
    fromRowId: number,
    text: string,
    request: () => Promise<unknown>,
  ): Promise<boolean> => {
    queryClient.setQueryData<MessagesResponse>(messagesKey, (data) => truncateMessagesResponse(data, fromRowId));
    resetChatSession(gatewaySessionId);
    startPrompt({ sessionId: gatewaySessionId, text });
    try {
      await request();
      return true;
    } catch (error) {
      await restoreHistory(gatewaySessionId);
      onPrefill(text);
      fail(gatewaySessionId, action, error);
      return false;
    }
  }, [fail, messagesKey, onPrefill, queryClient, resetChatSession, restoreHistory, startPrompt]);

  const regenerate = useCallback((gatewaySessionId: string, lastUser: ChatMessage): Promise<boolean> => {
    const rowId = messageRowId(lastUser);
    if (rowId === undefined) return Promise.resolve(false);
    return resubmit(gatewaySessionId, "regenerate", rowId, lastUser.text ?? "", () =>
      getGatewayClient().request("session.regenerate", { session_id: gatewaySessionId }));
  }, [resubmit]);

  const edit = useCallback((gatewaySessionId: string, message: ChatMessage, text: string): Promise<boolean> => {
    const rowId = messageRowId(message);
    const next = text.trim();
    if (rowId === undefined || !next) return Promise.resolve(false);
    return resubmit(gatewaySessionId, "edit", rowId, next, () =>
      getGatewayClient().request("session.edit", { session_id: gatewaySessionId, row_id: rowId, text: next }));
  }, [resubmit]);

  const branch = useCallback(async (gatewaySessionId: string, message: ChatMessage): Promise<BranchedSession | null> => {
    const rowId = messageRowId(message);
    if (rowId === undefined) return null;
    try {
      const result = await getGatewayClient().request<{ session_id?: string; stored_session_id?: string | null }>(
        "session.branch",
        { session_id: gatewaySessionId, through_row_id: rowId },
      );
      const runtimeSessionId = result?.session_id?.trim();
      if (!runtimeSessionId) throw new Error("分叉没有返回新的会话");
      const storedSessionId = result.stored_session_id?.trim() || runtimeSessionId;
      rememberSessionMapping(runtimeSessionId, storedSessionId);
      void invalidateSessionListQueries(queryClient);
      return { runtimeSessionId, storedSessionId };
    } catch (error) {
      fail(gatewaySessionId, "branch", error);
      return null;
    }
  }, [fail, queryClient]);

  const undo = useCallback(async (gatewaySessionId: string): Promise<UndoResult | null> => {
    try {
      const result = await getGatewayClient().request<{ removed?: number; text?: string | null }>(
        "session.undo",
        { session_id: gatewaySessionId, turns: 1 },
      );
      await restoreHistory(gatewaySessionId);
      const text = typeof result?.text === "string" ? result.text : null;
      if (text) onPrefill(text);
      return { removed: result?.removed ?? 0, text };
    } catch (error) {
      fail(gatewaySessionId, "undo", error);
      return null;
    }
  }, [fail, onPrefill, restoreHistory]);

  return useMemo(() => ({ regenerate, edit, branch, undo }), [regenerate, edit, branch, undo]);
}
