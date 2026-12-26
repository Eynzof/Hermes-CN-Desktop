import { useCallback, useState } from "react";
import { atom, useAtom, useSetAtom } from "jotai";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import type { MessagesResponse, SessionSummary, SessionsResponse } from "@hermes/protocol";
import type { ChatMessage } from "@/components/chat/chat-types";
import { appendNoticeAtom } from "@/stores/chat";
import { activeSessionIdAtom } from "@/stores/ui";
import { useOptionalConfirm } from "@/lib/use-confirm";
import { fetchSessionMessages } from "@/hooks/use-sessions";
import type { useGateway } from "@/hooks/use-gateway";
import { sessionBranchMessages, withOptimisticBranch } from "@/lib/session-branch";
import { rememberSessionWorkspace } from "@/lib/workspaces";
import { launchProfile, sessionRoute } from "@/lib/session-profile";
import {
  buildEditConfirmSpec,
  buildRegenerateConfirmSpec,
  buildRewindConfirmSpec,
  DEFAULT_MESSAGE_ACTION_CAPABILITIES,
  isMethodUnsupportedError,
  isUnsupportedBranchParamError,
  type MessageActionCapabilities,
  type MessageActionPlan,
} from "@/lib/message-actions";

/**
 * Runtime-detected message action capabilities for the active backend.
 * Defaults to Core `v1.0-stable` support and automatically degrades any
 * sub-action whose RPC returns method-not-found on older runtimes.
 */
export const messageActionCapabilitiesAtom = atom<MessageActionCapabilities>(
  DEFAULT_MESSAGE_ACTION_CAPABILITIES,
);

export interface UseMessageActionsOptions {
  taskId?: string;
  restSessionId?: string;
  ownerProfile?: string;
  sessionSummary?: SessionSummary;
  workspacePath?: string;
  messages: readonly ChatMessage[];
  gateway: ReturnType<typeof useGateway>;
  ensureGatewaySession: () => Promise<string>;
  onPrefillComposer?: (text: string) => void;
  onBeforeMutate?: () => void;
}

export interface MessageActionHandlers {
  capabilities: MessageActionCapabilities;
  busyMessageId: string | null;
  editAndResend: (
    message: ChatMessage,
    nextText: string,
    plan: MessageActionPlan,
    options?: { keepOriginal?: boolean },
  ) => Promise<boolean>;
  regenerate: (message: ChatMessage, plan: MessageActionPlan) => Promise<boolean>;
  forkFromMessage: (message: ChatMessage, messageIndex: number) => Promise<string | null>;
  rewindToMessage: (message: ChatMessage, plan: MessageActionPlan) => Promise<boolean>;
}

function errorTextOf(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

export function useMessageActions({
  taskId,
  restSessionId,
  ownerProfile,
  sessionSummary,
  workspacePath,
  messages,
  gateway,
  ensureGatewaySession,
  onPrefillComposer,
  onBeforeMutate,
}: UseMessageActionsOptions): MessageActionHandlers {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const confirm = useOptionalConfirm()?.confirm;
  const setActiveSessionId = useSetAtom(activeSessionIdAtom);
  const appendNotice = useSetAtom(appendNoticeAtom);
  const [capabilities, setCapabilities] = useAtom(messageActionCapabilitiesAtom);
  const [busyMessageId, setBusyMessageId] = useState<string | null>(null);

  const degradeCapability = useCallback(
    (key: keyof MessageActionCapabilities, sessionId: string, label: string) => {
      setCapabilities((current) => ({ ...current, [key]: false }));
      appendNotice({
        sessionId,
        text: `当前连接的 Hermes 内核暂不支持「${label}」，已自动隐藏该操作。升级内核至 v1.0-stable 后即可启用。`,
        level: "info",
      });
    },
    [appendNotice, setCapabilities],
  );

  const editAndResend = useCallback(
    async (
      message: ChatMessage,
      nextText: string,
      plan: MessageActionPlan,
      options?: { keepOriginal?: boolean },
    ): Promise<boolean> => {
      const cleanText = nextText.trim();
      if (!cleanText || message.rowId === undefined || busyMessageId) return false;
      const keepOriginal = Boolean(options?.keepOriginal);

      if (confirm) {
        const ok = await confirm(buildEditConfirmSpec(plan, keepOriginal));
        if (!ok) return false;
      }

      setBusyMessageId(message.id);
      onBeforeMutate?.();
      let sessionId = taskId ?? "";
      try {
        sessionId = await ensureGatewaySession();
        const result = await gateway.editSessionMessage(sessionId, {
          rowId: message.rowId,
          text: cleanText,
          keepOriginal,
        });
        if (result.original?.stored_session_id) {
          appendNotice({
            sessionId,
            text: `已保留原对话分叉「${result.original.title || result.original.stored_session_id}」。`,
            level: "system",
          });
        }
        return true;
      } catch (error) {
        if (isMethodUnsupportedError(error)) {
          degradeCapability("edit", sessionId || taskId || "", "编辑重发");
        } else {
          appendNotice({
            sessionId: sessionId || taskId || "",
            text: `编辑重发失败：${errorTextOf(error, "请稍后重试")}`,
            level: "error",
          });
        }
        return false;
      } finally {
        setBusyMessageId(null);
      }
    },
    [
      appendNotice,
      busyMessageId,
      confirm,
      degradeCapability,
      ensureGatewaySession,
      gateway,
      onBeforeMutate,
      taskId,
    ],
  );

  const regenerate = useCallback(
    async (message: ChatMessage, plan: MessageActionPlan): Promise<boolean> => {
      if (busyMessageId || !plan.canRegenerate) return false;

      if (confirm) {
        const ok = await confirm(buildRegenerateConfirmSpec(plan));
        if (!ok) return false;
      }

      setBusyMessageId(message.id);
      onBeforeMutate?.();
      let sessionId = taskId ?? "";
      try {
        sessionId = await ensureGatewaySession();
        if (plan.regenerateIsLastTurn) {
          await gateway.regenerateSessionMessage(sessionId);
        } else if (plan.regenerateSourceUser?.rowId !== undefined && plan.regenerateSourceUser.text?.trim()) {
          await gateway.editSessionMessage(sessionId, {
            rowId: plan.regenerateSourceUser.rowId,
            text: plan.regenerateSourceUser.text.trim(),
          });
        } else {
          return false;
        }
        return true;
      } catch (error) {
        if (isMethodUnsupportedError(error)) {
          degradeCapability(
            plan.regenerateIsLastTurn ? "regenerate" : "edit",
            sessionId || taskId || "",
            "重新生成",
          );
        } else {
          appendNotice({
            sessionId: sessionId || taskId || "",
            text: `重新生成失败：${errorTextOf(error, "请稍后重试")}`,
            level: "error",
          });
        }
        return false;
      } finally {
        setBusyMessageId(null);
      }
    },
    [
      appendNotice,
      busyMessageId,
      confirm,
      degradeCapability,
      ensureGatewaySession,
      gateway,
      onBeforeMutate,
      taskId,
    ],
  );

  const forkFromMessage = useCallback(
    async (message: ChatMessage, messageIndex: number): Promise<string | null> => {
      if (busyMessageId) return null;
      const parentId = restSessionId ?? sessionSummary?.id ?? taskId;
      if (!parentId) return null;

      setBusyMessageId(message.id);
      onBeforeMutate?.();
      let liveSessionId = taskId ?? "";
      try {
        liveSessionId = await ensureGatewaySession();
        let storedBranchId: string | null = null;
        let branchTitle = "草稿：分叉";
        let branchMessageCount = messageIndex + 1;

        // Primary path: Core's native `session.branch` at durable `through_row_id`
        // (preserves full reasoning + tool call history and lineage in SQLite).
        if (message.rowId !== undefined) {
          try {
            const branched = await gateway.branchLiveSession(liveSessionId, {
              throughRowId: message.rowId,
            });
            storedBranchId = branched.stored_session_id;
            branchTitle = branched.title?.trim() || branchTitle;
            branchMessageCount = branched.message_count ?? branchMessageCount;
          } catch (branchError) {
            if (!isUnsupportedBranchParamError(branchError)) {
              throw branchError;
            }
          }
        }

        // Fallback path: older Core or unpersisted row → `session.create` with sliced visible spine.
        if (!storedBranchId) {
          let response: MessagesResponse | undefined;
          try {
            response = await fetchSessionMessages(parentId, undefined, ownerProfile ?? null);
          } catch {
            response = undefined;
          }
          const fullSpine = response ? sessionBranchMessages(response) : [];
          let sliced = fullSpine;
          if (fullSpine.length > 0) {
            const cutIndex = fullSpine.findIndex(
              (entry) =>
                (message.rowId !== undefined && entry.source.metadata?.persistedId === message.rowId) ||
                entry.source.id === message.id,
            );
            if (cutIndex >= 0) {
              sliced = fullSpine.slice(0, cutIndex + 1);
            }
          }
          if (sliced.length === 0) {
            const visiblePrefix = messages
              .slice(0, messageIndex + 1)
              .filter((item) => (item.role === "user" || item.role === "assistant") && item.text?.trim());
            if (visiblePrefix.length === 0) {
              throw new Error("当前消息之前没有可分叉的对话内容");
            }
            sliced = visiblePrefix.map((item) => ({
              role: item.role as "user" | "assistant",
              content: item.text!.trim(),
              source: {
                id: item.id,
                sessionId: parentId,
                role: item.role as "user" | "assistant",
                createdAt: item.createdAt,
                status: "complete",
                parts: [{ type: "text", text: item.text!.trim() }],
              },
            }));
          }
          const created = await gateway.createBranchSession({
            parentSessionId: parentId,
            cwd: workspacePath || sessionSummary?.cwd,
            messages: sliced,
          });
          storedBranchId = created.storedSessionId;
          branchMessageCount = sliced.length;
        }

        const owner = ownerProfile ?? sessionSummary?.profile ?? launchProfile();
        const preview = messages.find((item) => item.role === "user" && item.text?.trim())?.text?.trim();
        const summary: SessionSummary = {
          id: storedBranchId,
          parent_session_id: parentId,
          source: "desktop",
          user_id: sessionSummary?.user_id ?? null,
          model: sessionSummary?.model ?? "",
          title: branchTitle,
          preview,
          cwd: workspacePath || sessionSummary?.cwd || null,
          started_at: Date.now() / 1000,
          ended_at: null,
          end_reason: null,
          message_count: branchMessageCount,
          input_tokens: 0,
          output_tokens: 0,
          estimated_cost_usd: null,
          is_active: false,
          profile: owner,
        };
        queryClient.setQueriesData<SessionsResponse>({ queryKey: ["sessions", owner] }, (data) =>
          withOptimisticBranch(data, summary),
        );
        const branchCwd = workspacePath || sessionSummary?.cwd;
        if (branchCwd) rememberSessionWorkspace(storedBranchId, branchCwd);
        setActiveSessionId(storedBranchId);
        navigate(sessionRoute(storedBranchId, ownerProfile));
        return storedBranchId;
      } catch (error) {
        if (isMethodUnsupportedError(error)) {
          degradeCapability("fork", liveSessionId || taskId || "", "从此分叉");
        } else {
          appendNotice({
            sessionId: liveSessionId || taskId || "",
            text: `从此分叉失败：${errorTextOf(error, "请稍后重试")}`,
            level: "error",
          });
        }
        return null;
      } finally {
        setBusyMessageId(null);
      }
    },
    [
      appendNotice,
      busyMessageId,
      degradeCapability,
      ensureGatewaySession,
      gateway,
      messages,
      navigate,
      onBeforeMutate,
      ownerProfile,
      queryClient,
      restSessionId,
      sessionSummary,
      setActiveSessionId,
      taskId,
      workspacePath,
    ],
  );

  const rewindToMessage = useCallback(
    async (message: ChatMessage, plan: MessageActionPlan): Promise<boolean> => {
      if (busyMessageId || !plan.canRewind || plan.rewindTurns < 1) return false;

      if (confirm) {
        const ok = await confirm(buildRewindConfirmSpec(plan));
        if (!ok) return false;
      }

      setBusyMessageId(message.id);
      onBeforeMutate?.();
      let sessionId = taskId ?? "";
      try {
        sessionId = await ensureGatewaySession();
        const result = await gateway.undoSessionTurns(sessionId, {
          turns: plan.rewindTurns,
          intent: "undo",
        });
        if (!plan.rewindKeepsCurrentTurn && result.text?.trim()) {
          onPrefillComposer?.(result.text.trim());
        }
        const changedFiles = result.undo_hint?.files ?? [];
        const hintSuffix =
          changedFiles.length > 0
            ? `（涉及 ${changedFiles.length} 个已改动文件，可用 /rollback 查看或恢复检查点）`
            : "";
        appendNotice({
          sessionId,
          text: plan.rewindKeepsCurrentTurn
            ? `已回溯到此条回复，移除了其后 ${result.turns ?? plan.rewindTurns} 轮对话${hintSuffix}。`
            : `已撤回最近一轮对话${hintSuffix}。`,
          level: "system",
        });
        return true;
      } catch (error) {
        if (isMethodUnsupportedError(error)) {
          degradeCapability("rewind", sessionId || taskId || "", "回溯对话");
        } else {
          appendNotice({
            sessionId: sessionId || taskId || "",
            text: `回溯失败：${errorTextOf(error, "请稍后重试")}`,
            level: "error",
          });
        }
        return false;
      } finally {
        setBusyMessageId(null);
      }
    },
    [
      appendNotice,
      busyMessageId,
      confirm,
      degradeCapability,
      ensureGatewaySession,
      gateway,
      onBeforeMutate,
      onPrefillComposer,
      taskId,
    ],
  );

  return {
    capabilities,
    busyMessageId,
    editAndResend,
    regenerate,
    forkFromMessage,
    rewindToMessage,
  };
}
