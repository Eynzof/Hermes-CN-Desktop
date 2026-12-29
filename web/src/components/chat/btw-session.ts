import { useCallback, useEffect, useMemo } from "react";
import { useAtomValue, useSetAtom } from "jotai";
import { useNavigate } from "react-router-dom";
import type { SessionBranchResult } from "@hermes/protocol";
import { composerDraftStorageKey, writeComposerDraftByKey } from "@/lib/composer-drafts";
import { getGatewayClient } from "@/lib/gateway-client";
import { humanizeGatewayError } from "@/lib/gateway-result";
import { isMethodUnsupportedError } from "@/lib/message-actions";
import { resolvePersistentSessionId } from "@/lib/session-map";
import { sessionRoute, wireProfile } from "@/lib/session-profile";
import type { CreatedBranchSession, CreateBranchSessionOptions } from "@/hooks/use-gateway";
import {
  bindBtwTaskIdAtom,
  btwBySessionKeyAtom,
  clearBtwSessionAtom,
  completeBtwQuestionAtom,
  dismissBtwItemAtom,
  failBtwQuestionAtom,
  readBtwSessionState,
  setBtwPanelOpenAtom,
  startBtwQuestionAtom,
  type BtwItem,
} from "@/stores/btw";
import type { ChatMessage } from "./chat-types";

export interface UseBtwSessionOptions {
  ownerProfile: string;
  taskId?: string;
  restSessionId?: string;
  runtimeSessionId?: string;
  sessionWorkspace?: string;
  chatMessages: readonly ChatMessage[];
  ensureGatewaySession: () => Promise<string>;
  branchLiveSession: (
    sessionId: string,
    opts?: { profile?: string | null; persistentSessionId?: string },
  ) => Promise<SessionBranchResult>;
  createBranchSession: (opts: CreateBranchSessionOptions) => Promise<CreatedBranchSession>;
}

function makeBtwItemId(): string {
  return `btw-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function buildBranchFollowUpDraft(item: BtwItem): string {
  const parts = [`基于刚才的侧边提问继续深入：`, `问题：${item.question}`];
  if (item.answer.trim()) {
    parts.push(`先前回答：\n${item.answer.trim()}`);
  }
  parts.push("请继续展开：");
  return parts.join("\n\n");
}

export function useBtwSession({
  ownerProfile,
  taskId,
  restSessionId,
  runtimeSessionId,
  sessionWorkspace,
  chatMessages,
  ensureGatewaySession,
  branchLiveSession,
  createBranchSession,
}: UseBtwSessionOptions) {
  const navigate = useNavigate();
  const btwMap = useAtomValue(btwBySessionKeyAtom);
  const startBtw = useSetAtom(startBtwQuestionAtom);
  const bindBtwTaskId = useSetAtom(bindBtwTaskIdAtom);
  const completeBtw = useSetAtom(completeBtwQuestionAtom);
  const failBtw = useSetAtom(failBtwQuestionAtom);
  const dismissBtwItem = useSetAtom(dismissBtwItemAtom);
  const clearBtwSession = useSetAtom(clearBtwSessionAtom);
  const setBtwPanelOpen = useSetAtom(setBtwPanelOpenAtom);

  const primarySessionId = restSessionId ?? taskId ?? runtimeSessionId;
  const sessionIds = useMemo(
    () => [primarySessionId, taskId, restSessionId, runtimeSessionId],
    [primarySessionId, restSessionId, runtimeSessionId, taskId],
  );
  const state = useMemo(
    () => readBtwSessionState(btwMap, ownerProfile, sessionIds),
    [btwMap, ownerProfile, sessionIds],
  );

  // Subscribe to Gateway `btw.complete` events without touching main chat history or focus.
  useEffect(() => {
    const client = getGatewayClient();
    if (typeof client.on !== "function") return;
    const unsub = client.on("btw.complete", (event) => {
      const payload =
        event.payload && typeof event.payload === "object"
          ? (event.payload as Record<string, unknown>)
          : {};
      const taskIdStr = typeof payload.task_id === "string" ? payload.task_id : "";
      const text = typeof payload.text === "string" ? payload.text : "";
      const question = typeof payload.question === "string" ? payload.question : null;
      if (!taskIdStr) return;

      const eventSid = event.session_id?.trim();
      const persistent = eventSid ? resolvePersistentSessionId(eventSid) : undefined;
      completeBtw({
        taskId: taskIdStr,
        text,
        question,
        profile: ownerProfile,
        sessionIds: [eventSid, persistent],
      });
    });
    return unsub;
  }, [completeBtw, ownerProfile]);

  const ask = useCallback(
    async (rawQuestion: string) => {
      const question = rawQuestion.trim();
      if (!question || !primarySessionId) return;
      const itemId = makeBtwItemId();
      startBtw({
        profile: ownerProfile,
        sessionId: primarySessionId,
        id: itemId,
        question,
      });

      try {
        const gatewaySessionId = await ensureGatewaySession();
        const profile = wireProfile(ownerProfile);
        const result = await getGatewayClient().request<{ task_id?: string }>("prompt.btw", {
          session_id: gatewaySessionId,
          text: question,
          ...(profile ? { profile } : {}),
        });
        const taskIdResult = typeof result?.task_id === "string" ? result.task_id.trim() : "";
        if (!taskIdResult) {
          throw new Error("内核未返回侧边提问任务 ID");
        }
        bindBtwTaskId({
          profile: ownerProfile,
          sessionId: primarySessionId,
          id: itemId,
          taskId: taskIdResult,
        });
      } catch (error) {
        const message = isMethodUnsupportedError(error)
          ? "当前内核暂不支持 /btw 侧边提问。"
          : humanizeGatewayError(error);
        failBtw({
          profile: ownerProfile,
          sessionId: primarySessionId,
          id: itemId,
          error: message,
        });
      }
    },
    [bindBtwTaskId, ensureGatewaySession, failBtw, ownerProfile, primarySessionId, startBtw],
  );

  const dismiss = useCallback(
    (id: string) => {
      dismissBtwItem({ profile: ownerProfile, sessionIds, id });
    },
    [dismissBtwItem, ownerProfile, sessionIds],
  );

  const clearAll = useCallback(() => {
    clearBtwSession({ profile: ownerProfile, sessionIds });
  }, [clearBtwSession, ownerProfile, sessionIds]);

  const setOpen = useCallback(
    (open: boolean) => {
      setBtwPanelOpen({ profile: ownerProfile, sessionIds, open });
    },
    [ownerProfile, sessionIds, setBtwPanelOpen],
  );

  const forkItem = useCallback(
    async (item: BtwItem) => {
      const followUpDraft = buildBranchFollowUpDraft(item);
      let targetSessionId = "";
      try {
        const gatewaySessionId = await ensureGatewaySession();
        const branched = await branchLiveSession(gatewaySessionId, {
          profile: ownerProfile,
          persistentSessionId: restSessionId,
        });
        targetSessionId = branched.stored_session_id?.trim() || branched.session_id;
      } catch {
        const parentId = restSessionId ?? taskId ?? runtimeSessionId;
        const branchMessages = chatMessages
          .filter((m) => (m.role === "user" || m.role === "assistant") && Boolean(m.text?.trim()))
          .map((m) => {
            const role = m.role as "user" | "assistant";
            const content = m.text!.trim();
            return {
              role,
              content,
              source: {
                id: m.id,
                sessionId: parentId ?? "",
                role,
                status: "complete" as const,
                parts: [{ type: "text" as const, text: content }],
                createdAt: m.createdAt,
              },
            };
          });
        if (!parentId || branchMessages.length === 0) {
          throw new Error("当前会话暂无可分叉的对话历史。");
        }
        const created = await createBranchSession({
          parentSessionId: parentId,
          cwd: sessionWorkspace || undefined,
          messages: branchMessages,
        });
        targetSessionId = created.storedSessionId || created.runtimeSessionId;
      }

      if (!targetSessionId) throw new Error("未能创建分叉会话。");
      const draftKey = composerDraftStorageKey({
        kind: "session",
        sessionId: targetSessionId,
        profile: ownerProfile,
      });
      writeComposerDraftByKey(draftKey, followUpDraft);
      navigate(sessionRoute(targetSessionId, ownerProfile));
    },
    [
      branchLiveSession,
      chatMessages,
      createBranchSession,
      ensureGatewaySession,
      navigate,
      ownerProfile,
      restSessionId,
      runtimeSessionId,
      sessionWorkspace,
      taskId,
    ],
  );

  const loadingCount = useMemo(
    () => state.items.filter((item) => item.status === "loading").length,
    [state.items],
  );

  return {
    items: state.items,
    open: state.open,
    loadingCount,
    ask,
    dismiss,
    clearAll,
    setOpen,
    forkItem,
  };
}
