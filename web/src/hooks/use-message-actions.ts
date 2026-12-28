import { useCallback, useRef, useState } from "react";
import { atom, useAtom, useSetAtom } from "jotai";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import type {
  MessagesResponse,
  RollbackRestoreResult,
  SessionSummary,
  SessionsResponse,
} from "@hermes/protocol";
import type { ChatMessage } from "@/components/chat/chat-types";
import type { ComposerModelSelection } from "@/components/chat/composer-types";
import type {
  RewindConfirmDecision,
  RewindConfirmRequest,
} from "@/components/chat/rewind-confirm-dialog";
import { appendNoticeAtom } from "@/stores/chat";
import {
  deletePendingRouteSubmission,
  recordSessionRouteAtom,
  registerPendingRouteSubmission,
  setRouteMismatchAtom,
} from "@/stores/session-route";
import { activeSessionIdAtom } from "@/stores/ui";
import {
  makeActionSubmissionId,
  recordActionRouteMismatch,
  resolveActionRouteForWrite,
  restoreBoundCheckpointBeforeHistory,
  type ConfirmedWriteRoute,
} from "./message-action-route-guard";
import { useOptionalConfirm } from "@/lib/use-confirm";
import { fetchSessionMessages } from "@/hooks/use-sessions";
import type { useGateway } from "@/hooks/use-gateway";
import { sessionBranchMessages, withOptimisticBranch } from "@/lib/session-branch";
import { rememberSessionWorkspace } from "@/lib/workspaces";
import { launchProfile, sessionRoute } from "@/lib/session-profile";
import { formatChangedFilesSummary, formatRollbackRestoreSummary } from "@/lib/rollback-slash";
import {
  buildEditConfirmSpec,
  buildRegenerateConfirmSpec,
  buildRewindConfirmSpec,
  collectRewindImpact,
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
  expectedRouteToken?: string;
  currentModelSelection?: ComposerModelSelection | null;
  sessionSummary?: SessionSummary;
  workspacePath?: string;
  messages: readonly ChatMessage[];
  gateway: ReturnType<typeof useGateway>;
  ensureGatewaySession: () => Promise<string>;
  /** Confirms and freezes the authoritative route before destructive rewind/edit/regenerate writes (P0-2). */
  confirmRouteForWrite?: () => Promise<ConfirmedWriteRoute>;
  onPrefillComposer?: (text: string) => void;
  onBeforeMutate?: () => void;
  /** Rich rewind confirmation dialog requester (renders turns preview + file restore toggle). */
  confirmRewind?: (request: RewindConfirmRequest) => Promise<RewindConfirmDecision>;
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
  expectedRouteToken,
  currentModelSelection,
  sessionSummary,
  workspacePath,
  messages,
  gateway,
  ensureGatewaySession,
  confirmRouteForWrite,
  onPrefillComposer,
  onBeforeMutate,
  confirmRewind,
}: UseMessageActionsOptions): MessageActionHandlers {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const confirm = useOptionalConfirm()?.confirm;
  const setActiveSessionId = useSetAtom(activeSessionIdAtom);
  const appendNotice = useSetAtom(appendNoticeAtom);
  const recordSessionRoute = useSetAtom(recordSessionRouteAtom);
  const setRouteMismatch = useSetAtom(setRouteMismatchAtom);
  const [capabilities, setCapabilities] = useAtom(messageActionCapabilitiesAtom);
  const [busyMessageId, setBusyMessageId] = useState<string | null>(null);
  // Keep latest messages in a ref so action handlers stay referentially stable
  // across streaming deltas (preserving React.memo on historical MessageBubbles).
  const messagesRef = useRef(messages);
  messagesRef.current = messages;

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

  const restoreBoundCheckpointFirst = useCallback(
    (sessionId: string, checkpointHash: string) =>
      restoreBoundCheckpointBeforeHistory({
        sessionId,
        checkpointHash,
        ownerProfile,
        rollbackRestore: gateway.rollbackRestore,
        appendNotice,
      }),
    [appendNotice, gateway, ownerProfile],
  );

  const askConfirmation = useCallback(
    async (
      request: RewindConfirmRequest,
      fallbackSpec: ReturnType<typeof buildRewindConfirmSpec>,
    ): Promise<RewindConfirmDecision> => {
      if (confirmRewind) {
        return await confirmRewind(request);
      }
      if (confirm) {
        const ok = await confirm(fallbackSpec);
        return { confirmed: ok, restoreFiles: false };
      }
      return { confirmed: true, restoreFiles: false };
    },
    [confirm, confirmRewind],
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

      const fallbackSpec = buildEditConfirmSpec(plan, keepOriginal);
      const impact = collectRewindImpact(messagesRef.current, message, "edit", plan);
      const decision = await askConfirmation(
        {
          kind: "edit",
          title: fallbackSpec.title,
          description: typeof fallbackSpec.body === "string" ? fallbackSpec.body : "",
          confirmLabel: fallbackSpec.confirmLabel ?? "确认重发",
          danger: fallbackSpec.danger,
          removedTurns: impact.removedTurns,
          firstImpactedRowId: impact.firstImpactedUser?.rowId,
          firstImpactedCreatedAt: impact.firstImpactedUser?.createdAt,
          boundCheckpoint: impact.boundCheckpoint,
        },
        fallbackSpec,
      );
      if (!decision.confirmed) return false;

      setBusyMessageId(message.id);
      onBeforeMutate?.();
      let sessionId = taskId ?? "";
      let frozen: ConfirmedWriteRoute = {
        sessionId,
        expectedRoute: expectedRouteToken,
        model: currentModelSelection?.model,
        provider: currentModelSelection?.provider,
      };
      const profile = ownerProfile ?? launchProfile();
      const submissionId = makeActionSubmissionId("edit");
      try {
        frozen = await resolveActionRouteForWrite({
          confirmRouteForWrite,
          ensureGatewaySession,
          expectedRouteToken,
          currentModelSelection,
        });
        sessionId = frozen.sessionId;
        let fileRestoreResult: RollbackRestoreResult | null = null;
        if (decision.restoreFiles && decision.checkpointHash) {
          const restored = await restoreBoundCheckpointFirst(sessionId, decision.checkpointHash);
          if (!restored.ok) return false;
          fileRestoreResult = restored.result;
        }
        const editParams = {
          rowId: message.rowId,
          text: cleanText,
          keepOriginal,
          originalText: message.text,
          userOrdinal: plan.userOrdinal,
        };
        registerPendingRouteSubmission({
          profile,
          sessionIds: [sessionId, restSessionId ?? "", taskId ?? ""].filter(Boolean),
          submissionId,
          actionKind: "edit",
          expectedModel: frozen.model,
          expectedProvider: frozen.provider,
          expectedToken: frozen.expectedRoute,
          rewindCompleted: true,
          submittedText: cleanText,
          editParams,
          createdAt: Date.now(),
        });

        const result = await gateway.editSessionMessage(sessionId, {
          ...editParams,
          expectedRoute: frozen.expectedRoute,
          submissionId,
          persistentSessionId: restSessionId,
          profile: ownerProfile,
        });
        if (result.original?.stored_session_id) {
          appendNotice({
            sessionId,
            text: `已保留原对话分叉「${result.original.title || result.original.stored_session_id}」。`,
            level: "system",
          });
        }
        if (fileRestoreResult) {
          appendNotice({
            sessionId,
            text: formatRollbackRestoreSummary(fileRestoreResult, {
              target: decision.checkpointHash,
              all: false,
            }),
            level: fileRestoreResult.skipped_user_edits?.length ? "warning" : "system",
            action: {
              kind: "open_checkpoints",
              label: "查看 / 恢复文件 →",
              focusHash: decision.checkpointHash,
            },
          });
        }
        return true;
      } catch (error) {
        deletePendingRouteSubmission(profile, submissionId);
        const handledMismatch = recordActionRouteMismatch({
          error,
          profile,
          sessionId,
          restSessionId,
          taskId,
          expectedModel: frozen.model,
          expectedProvider: frozen.provider,
          expectedToken: frozen.expectedRoute,
          actionKind: "edit",
          submissionId,
          submittedText: cleanText,
          editParams: {
            rowId: message.rowId,
            text: cleanText,
            keepOriginal,
            originalText: message.text,
            userOrdinal: plan.userOrdinal,
          },
          recordSessionRoute,
          setRouteMismatch,
        });
        if (!handledMismatch && isMethodUnsupportedError(error)) {
          degradeCapability("edit", sessionId || taskId || "", "编辑重发");
        } else if (!handledMismatch) {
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
      askConfirmation,
      busyMessageId,
      confirmRouteForWrite,
      currentModelSelection,
      degradeCapability,
      ensureGatewaySession,
      expectedRouteToken,
      gateway,
      onBeforeMutate,
      ownerProfile,
      recordSessionRoute,
      restSessionId,
      restoreBoundCheckpointFirst,
      setRouteMismatch,
      taskId,
    ],
  );

  const regenerate = useCallback(
    async (message: ChatMessage, plan: MessageActionPlan): Promise<boolean> => {
      if (busyMessageId || !plan.canRegenerate) return false;

      const fallbackSpec = buildRegenerateConfirmSpec(plan);
      const impact = collectRewindImpact(messagesRef.current, message, "regenerate", plan);
      const decision = await askConfirmation(
        {
          kind: "regenerate",
          title: fallbackSpec.title,
          description: typeof fallbackSpec.body === "string" ? fallbackSpec.body : "",
          confirmLabel: fallbackSpec.confirmLabel ?? "重新生成",
          danger: fallbackSpec.danger,
          removedTurns: impact.removedTurns,
          firstImpactedRowId: impact.firstImpactedUser?.rowId,
          firstImpactedCreatedAt: impact.firstImpactedUser?.createdAt,
          boundCheckpoint: impact.boundCheckpoint,
        },
        fallbackSpec,
      );
      if (!decision.confirmed) return false;

      setBusyMessageId(message.id);
      onBeforeMutate?.();
      let sessionId = taskId ?? "";
      let frozen: ConfirmedWriteRoute = {
        sessionId,
        expectedRoute: expectedRouteToken,
        model: currentModelSelection?.model,
        provider: currentModelSelection?.provider,
      };
      const profile = ownerProfile ?? launchProfile();
      const submissionId = makeActionSubmissionId("regen");
      const regenerateParams = {
        targetRowId: plan.regenerateSourceUser?.rowId,
        targetText: plan.regenerateSourceUser?.text,
        userOrdinal: plan.userOrdinal,
        isLastTurn: plan.regenerateIsLastTurn,
      };
      try {
        frozen = await resolveActionRouteForWrite({
          confirmRouteForWrite,
          ensureGatewaySession,
          expectedRouteToken,
          currentModelSelection,
        });
        sessionId = frozen.sessionId;
        let fileRestoreResult: RollbackRestoreResult | null = null;
        if (decision.restoreFiles && decision.checkpointHash) {
          const restored = await restoreBoundCheckpointFirst(sessionId, decision.checkpointHash);
          if (!restored.ok) return false;
          fileRestoreResult = restored.result;
        }
        registerPendingRouteSubmission({
          profile,
          sessionIds: [sessionId, restSessionId ?? "", taskId ?? ""].filter(Boolean),
          submissionId,
          actionKind: "regenerate",
          expectedModel: frozen.model,
          expectedProvider: frozen.provider,
          expectedToken: frozen.expectedRoute,
          rewindCompleted: true,
          submittedText: plan.regenerateSourceUser?.text?.trim(),
          regenerateParams,
          createdAt: Date.now(),
        });

        if (plan.regenerateIsLastTurn) {
          await gateway.regenerateSessionMessage(sessionId, {
            targetRowId: plan.regenerateSourceUser?.rowId,
            targetText: plan.regenerateSourceUser?.text,
            userOrdinal: plan.userOrdinal,
            expectedRoute: frozen.expectedRoute,
            submissionId,
            persistentSessionId: restSessionId,
            profile: ownerProfile,
          });
        } else if (plan.regenerateSourceUser?.rowId !== undefined && plan.regenerateSourceUser.text?.trim()) {
          await gateway.editSessionMessage(sessionId, {
            rowId: plan.regenerateSourceUser.rowId,
            text: plan.regenerateSourceUser.text.trim(),
            originalText: plan.regenerateSourceUser.text,
            userOrdinal: plan.userOrdinal,
            expectedRoute: frozen.expectedRoute,
            submissionId,
            persistentSessionId: restSessionId,
            profile: ownerProfile,
          });
        } else {
          deletePendingRouteSubmission(profile, submissionId);
          return false;
        }

        if (fileRestoreResult) {
          appendNotice({
            sessionId,
            text: formatRollbackRestoreSummary(fileRestoreResult, {
              target: decision.checkpointHash,
              all: false,
            }),
            level: fileRestoreResult.skipped_user_edits?.length ? "warning" : "system",
            action: {
              kind: "open_checkpoints",
              label: "查看 / 恢复文件 →",
              focusHash: decision.checkpointHash,
            },
          });
        }
        return true;
      } catch (error) {
        deletePendingRouteSubmission(profile, submissionId);
        const handledMismatch = recordActionRouteMismatch({
          error,
          profile,
          sessionId,
          restSessionId,
          taskId,
          expectedModel: frozen.model,
          expectedProvider: frozen.provider,
          expectedToken: frozen.expectedRoute,
          actionKind: "regenerate",
          submissionId,
          submittedText: plan.regenerateSourceUser?.text?.trim(),
          regenerateParams,
          recordSessionRoute,
          setRouteMismatch,
        });
        if (!handledMismatch && isMethodUnsupportedError(error)) {
          degradeCapability(
            plan.regenerateIsLastTurn ? "regenerate" : "edit",
            sessionId || taskId || "",
            "重新生成",
          );
        } else if (!handledMismatch) {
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
      askConfirmation,
      busyMessageId,
      confirmRouteForWrite,
      currentModelSelection,
      degradeCapability,
      ensureGatewaySession,
      expectedRouteToken,
      gateway,
      onBeforeMutate,
      ownerProfile,
      recordSessionRoute,
      restSessionId,
      restoreBoundCheckpointFirst,
      setRouteMismatch,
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

        if (message.rowId !== undefined) {
          try {
            const branched = await gateway.branchLiveSession(liveSessionId, {
              throughRowId: message.rowId,
              matchRole: message.role === "user" ? "user" : "assistant",
              matchText: message.text,
              persistentSessionId: restSessionId,
              profile: ownerProfile,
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
            const visiblePrefix = messagesRef.current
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
        const preview = messagesRef.current.find((item) => item.role === "user" && item.text?.trim())?.text?.trim();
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

      const fallbackSpec = buildRewindConfirmSpec(plan);
      const impact = collectRewindImpact(messagesRef.current, message, "rewind", plan);
      const decision = await askConfirmation(
        {
          kind: "rewind",
          title: fallbackSpec.title,
          description: typeof fallbackSpec.body === "string" ? fallbackSpec.body : "",
          confirmLabel: fallbackSpec.confirmLabel ?? "确认回溯",
          danger: fallbackSpec.danger,
          removedTurns: impact.removedTurns,
          firstImpactedRowId: impact.firstImpactedUser?.rowId,
          firstImpactedCreatedAt: impact.firstImpactedUser?.createdAt,
          boundCheckpoint: impact.boundCheckpoint,
        },
        fallbackSpec,
      );
      if (!decision.confirmed) return false;

      setBusyMessageId(message.id);
      onBeforeMutate?.();
      let sessionId = taskId ?? "";
      let frozenRouteToken = expectedRouteToken;
      try {
        if (confirmRouteForWrite) {
          const confirmed = await confirmRouteForWrite();
          sessionId = confirmed.sessionId;
          frozenRouteToken = confirmed.expectedRoute;
        } else {
          sessionId = await ensureGatewaySession();
        }
        let fileRestoreResult: RollbackRestoreResult | null = null;
        if (decision.restoreFiles && decision.checkpointHash) {
          const restored = await restoreBoundCheckpointFirst(sessionId, decision.checkpointHash);
          if (!restored.ok) return false;
          fileRestoreResult = restored.result;
        }

        const result = await gateway.undoSessionTurns(sessionId, {
          turns: plan.rewindTurns,
          intent: "undo",
          targetRowId: plan.rewindTargetUser?.rowId,
          targetText: plan.rewindTargetUser?.text,
          targetUserOrdinal: plan.userOrdinal,
          expectedRoute: frozenRouteToken,
          persistentSessionId: restSessionId,
          profile: ownerProfile,
        });

        const shouldPrefill = plan.rewindRole === "user" || !plan.rewindKeepsCurrentTurn;
        if (shouldPrefill) {
          const refillText =
            (plan.rewindRole === "user" ? message.text?.trim() : undefined) ||
            result.text?.trim();
          if (refillText) onPrefillComposer?.(refillText);
        }

        const removedTurns = result.turns ?? plan.rewindTurns;
        const baseText =
          plan.rewindRole === "user"
            ? `已回溯到此提问，撤回了 ${removedTurns} 轮对话并已将原提问填回输入框`
            : plan.rewindKeepsCurrentTurn
              ? `已回溯到此条回复，移除了其后 ${removedTurns} 轮对话`
              : "已撤回最近一轮对话";

        if (fileRestoreResult) {
          const restoreSummary = formatRollbackRestoreSummary(fileRestoreResult, {
            target: decision.checkpointHash,
            all: false,
          });
          appendNotice({
            sessionId,
            text: `${baseText}。\n${restoreSummary}`,
            level: fileRestoreResult.skipped_user_edits?.length ? "warning" : "system",
            action: {
              kind: "open_checkpoints",
              label: "查看 / 恢复文件 →",
              focusHash: decision.checkpointHash,
              files: fileRestoreResult.restored_files ?? undefined,
            },
          });
        } else {
          const changedFiles = result.undo_hint?.files ?? [];
          const fileSummary = formatChangedFilesSummary(changedFiles, 3);
          const hintSuffix = fileSummary
            ? `（涉及已改动文件：${fileSummary}）`
            : "";
          appendNotice({
            sessionId,
            text: `${baseText}${hintSuffix}。`,
            level: "system",
            ...(changedFiles.length > 0
              ? {
                  action: {
                    kind: "open_checkpoints" as const,
                    label: "查看 / 恢复文件 →",
                    files: changedFiles,
                  },
                }
              : {}),
          });
        }
        return true;
      } catch (error) {
        const handledMismatch = recordActionRouteMismatch({
          error,
          profile: ownerProfile ?? launchProfile(),
          sessionId,
          restSessionId,
          taskId,
          expectedModel: currentModelSelection?.model,
          expectedProvider: currentModelSelection?.provider,
          expectedToken: frozenRouteToken,
          actionKind: "send",
          recordSessionRoute,
          setRouteMismatch,
        });
        if (!handledMismatch && isMethodUnsupportedError(error)) {
          degradeCapability("rewind", sessionId || taskId || "", "回溯对话");
        } else if (!handledMismatch) {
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
      askConfirmation,
      busyMessageId,
      degradeCapability,
      ensureGatewaySession,
      gateway,
      onBeforeMutate,
      onPrefillComposer,
      ownerProfile,
      restSessionId,
      restoreBoundCheckpointFirst,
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
