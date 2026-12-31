import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAtomValue, useSetAtom, useStore } from "jotai";
import type { ConfigSetResult, SessionUsageResult } from "@hermes/protocol";
import type {
  ComposerAttachment,
  ComposerLiveDraftSnapshot,
  ComposerModelSelection,
  ComposerSubmitPayload,
} from "@/components/chat/composer-types";
import { confirmSessionModel, ModelSelectionCancelled } from "@/lib/confirm-session-model";
import { getGatewayClient } from "@/lib/gateway-client";
import { humanizeGatewayError } from "@/lib/gateway-result";
import { recordModelUsage } from "@/lib/model-usage-log";
import {
  effectiveRouteTargetOf,
  expectedRouteTokenOf,
  extractRouteMismatch,
  parseRouteView,
  RouteMismatchError,
  RouteUnconfirmedError,
} from "@/lib/session-route";
import { PostRewindSubmitError } from "@/lib/session-rewind-rpc";
import { pausedDeliveriesAtom, sessionPauses } from "@/stores/paused-deliveries";
import { appendNoticeAtom } from "@/stores/chat";
import { rebindQueuedPromptsRoute, removeQueuedPrompt } from "@/stores/composer-queue";
import { clearPromptNoticesForQueueEntry, clearPromptNoticesForRecovery } from "@/stores/prompt-recovery";
import {
  clearRouteMismatchAtom,
  currentRouteObservationSeq,
  deletePendingRouteSubmission,
  readRouteMismatch,
  readSessionRouteFromStore,
  recordSessionRouteAtom,
  registerPendingRouteSubmission,
  routeMismatchByKeyAtom,
  setRouteMismatchAtom,
  type ActiveRouteMismatch,
} from "@/stores/session-route";
import type { ConfirmApi } from "@/lib/use-confirm";
import { formatInterruptSwitchButtonLabel } from "@/components/chat/timeline/retry-model-switch-button";
import { makeActionSubmissionId } from "./message-action-route-guard";

interface UseRouteMismatchRecoveryArgs {
  ownerProfile: string;
  taskId?: string;
  restSessionId?: string;
  runtimeSessionId?: string;
  queueKey: string | null;
  enabledSkillNames: string[];
  ensureGatewaySession: () => Promise<string>;
  setSessionModel: (
    sessionId: string,
    model: string,
    provider?: string,
    confirmed?: boolean,
    ownerProfile?: string | null,
  ) => Promise<ConfigSetResult>;
  confirmModel: ConfirmApi["confirm"];
  submitPayload: (
    payload: ComposerSubmitPayload,
    updateAttachment?: undefined,
    delivery?: {
      queued?: boolean;
      queuedEntryId?: string;
      queueKey?: string;
      expectedRoute?: string;
      onDelivered?: () => void;
      awaitAdmission?: boolean;
      recoveryGroupId?: string;
    },
  ) => Promise<void>;
  editSessionMessage: (
    sessionId: string,
    params: {
      rowId: number;
      text: string;
      keepOriginal?: boolean;
      originalText?: string;
      userOrdinal?: number;
      expectedRoute?: string;
      skipRewind?: boolean;
      submissionId?: string;
      persistentSessionId?: string;
      profile?: string | null;
    },
  ) => Promise<unknown>;
  regenerateSessionMessage: (
    sessionId: string,
    params?: {
      targetRowId?: number;
      targetText?: string;
      userOrdinal?: number;
      expectedRoute?: string;
      skipRewind?: boolean;
      submissionId?: string;
      persistentSessionId?: string;
      profile?: string | null;
    },
  ) => Promise<unknown>;
  getSessionUsage: (sessionId: string, ownerProfile?: string | null) => Promise<SessionUsageResult>;
  setSessionUsage: (usage: SessionUsageResult, requestSeq?: number) => void;
  onRestoreDraft: (draft: { text: string; attachments?: ComposerAttachment[] }) => void;
  onClearDraft: (acceptedVersion?: number) => void;
  /** Read current live Composer text/attachments/version so user edits after restore are respected (P1-7). */
  readLiveDraft?: () => ComposerLiveDraftSnapshot | null;
  onSwitchingChange?: (switching: boolean) => void;
  /** True only when the session actually has a turn running (prevents idle compute-host deferred mis-copy). */
  runtimeIsBusy?: boolean;
  /** True when the active turn is currently waiting in API error retry backoff (`runtime.retryWait`). */
  retryWaitActive?: boolean;
}

export function useRouteMismatchRecovery({
  ownerProfile,
  taskId,
  restSessionId,
  runtimeSessionId,
  queueKey,
  enabledSkillNames,
  ensureGatewaySession,
  setSessionModel,
  confirmModel,
  submitPayload,
  editSessionMessage,
  regenerateSessionMessage,
  getSessionUsage,
  setSessionUsage,
  onRestoreDraft,
  onClearDraft,
  readLiveDraft,
  onSwitchingChange,
  runtimeIsBusy = false,
  retryWaitActive = false,
}: UseRouteMismatchRecoveryArgs) {
  const store = useStore();
  const runtimeIsBusyRef = useRef(runtimeIsBusy);
  runtimeIsBusyRef.current = runtimeIsBusy;
  const retryWaitActiveRef = useRef(retryWaitActive);
  retryWaitActiveRef.current = retryWaitActive;
  const mismatchMap = useAtomValue(routeMismatchByKeyAtom);
  const clearRouteMismatch = useSetAtom(clearRouteMismatchAtom);
  const recordSessionRoute = useSetAtom(recordSessionRouteAtom);
  const setRouteMismatch = useSetAtom(setRouteMismatchAtom);
  const appendNotice = useSetAtom(appendNoticeAtom);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const restoredSeqRef = useRef<number | null>(null);

  const sessionIds = useMemo(
    () => [restSessionId, taskId, runtimeSessionId],
    [restSessionId, runtimeSessionId, taskId],
  );
  const mismatch = useMemo(
    () => readRouteMismatch(mismatchMap, ownerProfile, sessionIds),
    [mismatchMap, ownerProfile, sessionIds],
  );

  const notices = useAtomValue(pausedDeliveriesAtom);
  const pauses = sessionPauses(notices, ownerProfile, sessionIds);
  const blocked = pauses.find(p => p.paused === "route_mismatch" && p.submission_id === mismatch?.submissionId);
  const paused = pauses.find(p => p !== blocked);

  // Restore draft text & attachments back into the Composer once per mismatch event
  // (covers both admission-stage and claim-stage 4009 route_mismatch).
  useEffect(() => {
    if (!mismatch) {
      restoredSeqRef.current = null;
      setError(undefined);
      return;
    }
    if (
      mismatch.actionKind === "send" &&
      !mismatch.unmatchedClaim &&
      mismatch.draft &&
      restoredSeqRef.current !== (mismatch.seq ?? 0)
    ) {
      restoredSeqRef.current = mismatch.seq ?? 0;
      onRestoreDraft({
        text: mismatch.draft.text,
        attachments: mismatch.draft.attachments,
      });
    }
  }, [mismatch, onRestoreDraft]);

  const dismiss = useCallback(() => {
    if (!mismatch) return;
    setError(undefined);
    clearRouteMismatch({ profile: ownerProfile, sessionIds, onlyIfSeq: mismatch.seq ?? 0 });
    // A failed local deletion leaves the standalone notice available. Never
    // repeat an already successful send to retry the housekeeping.
    if (blocked) void getGatewayClient().clearPaused?.(blocked).catch(() => {});
  }, [blocked, clearRouteMismatch, mismatch, ownerProfile, sessionIds]);

  const executeBlockedAction = useCallback(
    async (
      active: ActiveRouteMismatch,
      expectedRoute: string | undefined,
      targetSelection?: { model?: string; provider?: string },
    ) => {
      if (active.unmatchedClaim) {
        throw new Error("无法自动定位原请求内容，请确认输入框后手动重新发送。");
      }
      if (active.actionKind === "edit" && active.editParams) {
        const gatewaySessionId = await ensureGatewaySession();
        // H192 P1-2: Re-check live resumed route BEFORE editSessionMessage runs branch (keepOriginal) or rewind!
        const liveRecord = readSessionRouteFromStore(store, ownerProfile, [
          gatewaySessionId,
          restSessionId,
          taskId,
        ]);
        const liveTarget = effectiveRouteTargetOf(liveRecord?.route);
        if (liveTarget?.awaitingConfirm) {
          throw new RouteUnconfirmedError("待切换模型尚需确认，请先完成确认后再发送。");
        }
        if (
          expectedRoute &&
          liveRecord?.fromWireRouteView &&
          liveTarget?.token &&
          liveTarget.token !== expectedRoute
        ) {
          throw new RouteMismatchError(
            {
              expectedToken: expectedRoute,
              actualModel: liveTarget.model,
              actualProvider: liveTarget.provider,
              actualRoute: liveRecord.route,
              reason: "route_mismatch",
            },
            targetSelection?.model
              ? { model: targetSelection.model, provider: targetSelection.provider }
              : undefined,
          );
        }
        const submissionId = makeActionSubmissionId("edit");
        const submittedText = active.submittedText ?? active.editParams.text;
        // H192 P1-3: Register recovery edit submission so any subsequent claim-stage 4009 correlates cleanly.
        registerPendingRouteSubmission({
          profile: ownerProfile,
          sessionIds: [gatewaySessionId, restSessionId ?? "", taskId ?? ""].filter(Boolean),
          submissionId,
          actionKind: "edit",
          expectedModel: targetSelection?.model,
          expectedProvider: targetSelection?.provider,
          expectedToken: expectedRoute,
          rewindCompleted: true,
          submittedText,
          editParams: active.editParams,
          createdAt: Date.now(),
        });
        try {
          await editSessionMessage(gatewaySessionId, {
            ...active.editParams,
            ...(blocked?.branch_confirmed ? { keepOriginal: false } : {}),
            // H192 P1-2: If rewind already committed before submit hit 4009, never rewind twice.
            skipRewind: active.rewindCompleted === true,
            submissionId,
            expectedRoute,
            persistentSessionId: restSessionId,
            profile: ownerProfile,
          });
        } catch (err) {
          deletePendingRouteSubmission(ownerProfile, submissionId);
          throw err;
        }
        return;
      }
      if (active.actionKind === "regenerate") {
        const gatewaySessionId = await ensureGatewaySession();
        // H192 P1-2: Re-check live resumed route before regenerate rewind/submit!
        const liveRecord = readSessionRouteFromStore(store, ownerProfile, [
          gatewaySessionId,
          restSessionId,
          taskId,
        ]);
        const liveTarget = effectiveRouteTargetOf(liveRecord?.route);
        if (liveTarget?.awaitingConfirm) {
          throw new RouteUnconfirmedError("待切换模型尚需确认，请先完成确认后再发送。");
        }
        if (
          expectedRoute &&
          liveRecord?.fromWireRouteView &&
          liveTarget?.token &&
          liveTarget.token !== expectedRoute
        ) {
          throw new RouteMismatchError(
            {
              expectedToken: expectedRoute,
              actualModel: liveTarget.model,
              actualProvider: liveTarget.provider,
              actualRoute: liveRecord.route,
              reason: "route_mismatch",
            },
            targetSelection?.model
              ? { model: targetSelection.model, provider: targetSelection.provider }
              : undefined,
          );
        }
        const submissionId = makeActionSubmissionId("regen");
        const submittedText = active.submittedText ?? active.regenerateParams?.targetText;
        // H192 P1-3: Register recovery regenerate submission for claim-stage correlation.
        registerPendingRouteSubmission({
          profile: ownerProfile,
          sessionIds: [gatewaySessionId, restSessionId ?? "", taskId ?? ""].filter(Boolean),
          submissionId,
          actionKind: "regenerate",
          expectedModel: targetSelection?.model,
          expectedProvider: targetSelection?.provider,
          expectedToken: expectedRoute,
          rewindCompleted: true,
          submittedText,
          regenerateParams: active.regenerateParams,
          createdAt: Date.now(),
        });
        try {
          if (active.rewindCompleted === true) {
            await regenerateSessionMessage(gatewaySessionId, {
              targetRowId: active.regenerateParams?.targetRowId,
              targetText: submittedText,
              userOrdinal: active.regenerateParams?.userOrdinal,
              skipRewind: true,
              submissionId,
              expectedRoute,
              persistentSessionId: restSessionId,
              profile: ownerProfile,
            });
            return;
          }
          if (
            active.regenerateParams?.isLastTurn === false &&
            active.regenerateParams.targetRowId !== undefined &&
            active.regenerateParams.targetText?.trim()
          ) {
            await editSessionMessage(gatewaySessionId, {
              rowId: active.regenerateParams.targetRowId,
              text: active.regenerateParams.targetText.trim(),
              originalText: active.regenerateParams.targetText,
              userOrdinal: active.regenerateParams.userOrdinal,
              submissionId,
              expectedRoute,
              persistentSessionId: restSessionId,
              profile: ownerProfile,
            });
          } else {
            await regenerateSessionMessage(gatewaySessionId, {
              targetRowId: active.regenerateParams?.targetRowId,
              targetText: active.regenerateParams?.targetText,
              userOrdinal: active.regenerateParams?.userOrdinal,
              submissionId,
              expectedRoute,
              persistentSessionId: restSessionId,
              profile: ownerProfile,
            });
          }
        } catch (err) {
          deletePendingRouteSubmission(ownerProfile, submissionId);
          throw err;
        }
        return;
      }
      if (active.draft) {
        // H192 P1-7: For interactive `send` recovery, prefer the user's live edited text &
        // attachments in the Composer if the draft was restored there, and only clear that exact version.
        const live =
          active.actionKind === "send" && restoredSeqRef.current === (active.seq ?? 0)
            ? readLiveDraft?.() ?? null
            : null;
        const submitText = live ? live.text : active.draft.text;
        const submitAttachments = live ? live.attachments : active.draft.attachments;
        if (!submitText.trim() && submitAttachments.length === 0) {
          throw new Error("输入框内容为空，请补充内容后重新发送。");
        }
        const isQueuedAction = active.actionKind === "queue" || Boolean(active.queuedEntryId);
        const recoveryGroupId = active.recoveryGroupId ?? "rec-" + (active.seq ?? 0);
        const settleQueued =
          active.queuedEntryId && queueKey
            ? () => {
                removeQueuedPrompt(queueKey, active.queuedEntryId!);
                clearPromptNoticesForQueueEntry(store, ownerProfile, taskId, active.queuedEntryId);
              }
            : undefined;
        // H192 P1-6: Always await admission receipt before clearing Composer draft,
        // and clear/dismiss all stale busy/unsent notices left by earlier banner attempts!
        await submitPayload(
          {
            text: submitText,
            attachments: submitAttachments,
            workspacePath: active.draft.workspacePath,
            reasoningEffort: active.draft.reasoningEffort,
            skillCommandNames: active.draft.skillCommandNames ?? enabledSkillNames,
          },
          undefined,
          {
            queued: isQueuedAction,
            queuedEntryId: active.queuedEntryId,
            queueKey: queueKey ?? undefined,
            expectedRoute,
            onDelivered: settleQueued,
            awaitAdmission: true,
            recoveryGroupId,
          },
        );
        settleQueued?.();
        clearPromptNoticesForRecovery(
          store,
          ownerProfile,
          [taskId, restSessionId, runtimeSessionId],
          { recoveryGroupId, queuedEntryId: active.queuedEntryId },
        );
        // The admission handler can already have dismissed the old banner.
        // A claim failure arriving before its receipt owns the new draft.
        const current = readRouteMismatch(store.get(routeMismatchByKeyAtom), ownerProfile, sessionIds);
        if (active.actionKind === "send" && (!current || current.seq === active.seq)) {
          onClearDraft(live?.version);
        }
      }
    },
    [
      blocked,
      editSessionMessage,
      enabledSkillNames,
      ensureGatewaySession,
      onClearDraft,
      ownerProfile,
      queueKey,
      readLiveDraft,
      regenerateSessionMessage,
      restSessionId,
      runtimeSessionId,
      sessionIds,
      store,
      submitPayload,
      taskId,
    ],
  );

  const recordNestedEditOrRegenMismatch = useCallback(
    (active: ActiveRouteMismatch, err: unknown, expectedModel?: string, expectedProvider?: string) => {
      const nested = extractRouteMismatch(err);
      if (!nested || (active.actionKind !== "edit" && active.actionKind !== "regenerate")) return false;
      recordSessionRoute({
        profile: ownerProfile,
        sessionIds,
        route: nested.actualRoute,
        fromWireRouteView: Boolean(nested.actualRoute.token),
        origin: "route_mismatch",
      });
      setRouteMismatch({
        ...active,
        expectedModel: expectedModel ?? active.expectedModel,
        expectedProvider: expectedProvider ?? active.expectedProvider,
        expectedToken: nested.expectedToken,
        actualRoute: nested.actualRoute,
        rewindCompleted: active.rewindCompleted === true || err instanceof PostRewindSubmitError,
        submissionId: !active.rewindCompleted && err instanceof PostRewindSubmitError ? err.submissionId : active.submissionId,
        submittedText:
          err instanceof PostRewindSubmitError ? err.submittedText : active.submittedText,
        recoveryGroupId: active.recoveryGroupId,
        createdAt: Date.now(),
      });
      return true;
    },
    [ownerProfile, recordSessionRoute, sessionIds, setRouteMismatch],
  );

  const switchAndSend = useCallback(async () => {
    if (!mismatch || !mismatch.expectedModel || mismatch.unmatchedClaim || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      const gatewaySessionId = await ensureGatewaySession();
      const result = await confirmSessionModel(
        (sid, model, provider, confirmed) => setSessionModel(sid, model, provider, confirmed, ownerProfile),
        confirmModel,
        gatewaySessionId,
        mismatch.expectedModel,
        mismatch.expectedProvider,
        {
          profile: ownerProfile,
          onCancel: () => getGatewayClient().clearModelConfirmToken?.(gatewaySessionId, ownerProfile),
        },
      );
      const nextRoute =
        parseRouteView(result.route) ??
        readSessionRouteFromStore(store, ownerProfile, [gatewaySessionId, restSessionId, taskId])?.route;
      const nextTarget = effectiveRouteTargetOf(nextRoute);
      if (nextTarget?.awaitingConfirm) {
        setError("待切换模型尚需确认，请先完成确认后再发送。");
        return;
      }
      // H192 P1-2: Wait for executeBlockedAction to succeed before clearing the banner;
      // H192 P1-5: Do NOT silently rebind unrelated queued entries during a single mismatch recovery.
      await executeBlockedAction(mismatch, nextTarget?.token, {
        model: nextTarget?.model ?? mismatch.expectedModel,
        provider: nextTarget?.provider ?? mismatch.expectedProvider,
      });
      dismiss();
    } catch (err) {
      if (!(err instanceof ModelSelectionCancelled)) {
        if (!recordNestedEditOrRegenMismatch(mismatch, err, mismatch.expectedModel, mismatch.expectedProvider)) {
          setError(humanizeGatewayError(err));
        }
      }
    } finally {
      setBusy(false);
    }
  }, [
    busy,
    dismiss,
    confirmModel,
    ensureGatewaySession,
    executeBlockedAction,
    mismatch,
    ownerProfile,
    recordNestedEditOrRegenMismatch,
    restSessionId,
    sessionIds,
    setSessionModel,
    store,
    taskId,
  ]);

  const useActualAndSend = useCallback(async () => {
    if (!mismatch || mismatch.unmatchedClaim || busy) return;
    // H192 P1-6: Target model & expected_route token come from the same effectiveRouteTargetOf.
    const target = effectiveRouteTargetOf(mismatch.actualRoute);
    if (!target || target.awaitingConfirm) {
      setError("待切换模型尚需确认，请先完成确认后再发送。");
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      // H192 P1-5: Never rebind unrelated queued prompts on a single-message mismatch recovery.
      // H192 P1-2: Clear banner only after executeBlockedAction resolves.
      await executeBlockedAction(mismatch, target.token, {
        model: target.model,
        provider: target.provider,
      });
      dismiss();
    } catch (err) {
      if (!recordNestedEditOrRegenMismatch(mismatch, err, target.model, target.provider)) {
        setError(humanizeGatewayError(err));
      }
    } finally {
      setBusy(false);
    }
  }, [
    busy,
    dismiss,
    executeBlockedAction,
    mismatch,
    ownerProfile,
    recordNestedEditOrRegenMismatch,
    sessionIds,
  ]);

  const onModelSelect = useCallback(async (selection: ComposerModelSelection) => {
    onSwitchingChange?.(true);
    try {
      const gatewaySessionId = await ensureGatewaySession();
      const result = await confirmSessionModel(
        (sid, m, p, confirmed) => setSessionModel(sid, m, p, confirmed, ownerProfile),
        confirmModel,
        gatewaySessionId,
        selection.model,
        selection.provider,
        {
          profile: ownerProfile,
          onCancel: () => getGatewayClient().clearModelConfirmToken?.(gatewaySessionId, ownerProfile),
        },
      );
      recordModelUsage(selection);
      const nextRoute =
        parseRouteView(result.route) ??
        readSessionRouteFromStore(store, ownerProfile, [gatewaySessionId, restSessionId, taskId])?.route;
      const nextTarget = effectiveRouteTargetOf(nextRoute);
      // H192 P1-5: Explicit model pick in this Composer rebinds pending queue entries to the new target.
      if (queueKey && nextTarget && !nextTarget.awaitingConfirm) {
        rebindQueuedPromptsRoute(queueKey, {
          token: nextTarget.token ?? expectedRouteTokenOf(nextRoute),
          model: nextTarget.model,
          provider: nextTarget.provider,
        });
      }
      clearRouteMismatch({ profile: ownerProfile, sessionIds: [restSessionId, taskId, gatewaySessionId] });
      if (result.deferred || result.status === "deferred") {
        const isBusyNow = runtimeIsBusyRef.current;
        const isRetryWaitNow = isBusyNow && retryWaitActiveRef.current;
        appendNotice({
          sessionId: gatewaySessionId,
          text: isBusyNow
            ? `这次回复结束后，将改用 ${selection.model}。`
            : `已切换为 ${selection.model}，下一条消息生效。`,
          level: "info",
          ...(isRetryWaitNow
            ? {
                action: {
                  kind: "interrupt_and_switch_model" as const,
                  label: formatInterruptSwitchButtonLabel(selection.model),
                  model: selection.model,
                },
              }
            : {}),
        });
      } else if (result.warning?.trim()) {
        appendNotice({ sessionId: gatewaySessionId, text: result.warning.trim(), level: "warning" });
      }
      const usageReqSeq = currentRouteObservationSeq();
      await getSessionUsage(gatewaySessionId, ownerProfile)
        .then((u) => setSessionUsage(u, usageReqSeq))
        .catch(() => {});
    } finally {
      onSwitchingChange?.(false);
    }
  }, [
    appendNotice,
    clearRouteMismatch,
    confirmModel,
    ensureGatewaySession,
    getSessionUsage,
    onSwitchingChange,
    ownerProfile,
    queueKey,
    restSessionId,
    setSessionModel,
    setSessionUsage,
    store,
    taskId,
  ]);

  const recordRetryMismatch = useCallback(
    (
      err: unknown,
      params: {
        sessionId: string;
        expectedModel?: string;
        expectedProvider?: string;
        expectedToken?: string;
        targetRowId?: number;
        targetText?: string;
        userOrdinal?: number;
        submissionId?: string;
      },
    ): boolean => {
      const found = extractRouteMismatch(err);
      if (!found) return false;
      const rewindCompleted = err instanceof PostRewindSubmitError;
      const submittedText =
        err instanceof PostRewindSubmitError ? err.submittedText : params.targetText?.trim();
      recordSessionRoute({
        profile: ownerProfile,
        sessionIds: [params.sessionId, restSessionId, taskId],
        route: found.actualRoute,
        fromWireRouteView: Boolean(found.actualRoute.token),
        origin: "route_mismatch",
      });
      setRouteMismatch({
        profile: ownerProfile,
        sessionId: restSessionId ?? taskId ?? params.sessionId,
        expectedModel: params.expectedModel,
        expectedProvider: params.expectedProvider,
        expectedToken: found.expectedToken ?? params.expectedToken,
        actualRoute: found.actualRoute,
        actionKind: "regenerate",
        rewindCompleted,
        submittedText,
        submissionId: params.submissionId,
        regenerateParams: {
          targetRowId: params.targetRowId,
          targetText: submittedText ?? params.targetText,
          userOrdinal: params.userOrdinal,
          isLastTurn: true,
        },
        createdAt: Date.now(),
      });
      return true;
    },
    [ownerProfile, recordSessionRoute, restSessionId, setRouteMismatch, taskId],
  );

  const runSlashRetry = useCallback(
    async (params: {
      confirmRouteForWrite: () => Promise<{
        sessionId: string;
        expectedRoute?: string;
        model?: string;
        provider?: string;
      }>;
      targetRowId?: number;
      targetText?: string;
      userOrdinal?: number;
      fallbackSessionId: string;
    }) => {
      const submissionId = `retry-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      let confirmed:
        | { sessionId: string; expectedRoute?: string; model?: string; provider?: string }
        | undefined;
      try {
        confirmed = await params.confirmRouteForWrite();
        registerPendingRouteSubmission({
          profile: ownerProfile,
          sessionIds: [confirmed.sessionId, restSessionId ?? "", taskId ?? ""].filter(Boolean),
          submissionId,
          actionKind: "regenerate",
          expectedModel: confirmed.model,
          expectedProvider: confirmed.provider,
          expectedToken: confirmed.expectedRoute,
          rewindCompleted: true,
          submittedText: params.targetText?.trim(),
          regenerateParams: {
            targetRowId: params.targetRowId,
            targetText: params.targetText,
            userOrdinal: params.userOrdinal,
            isLastTurn: true,
          },
          createdAt: Date.now(),
        });
        await regenerateSessionMessage(confirmed.sessionId, {
          targetRowId: params.targetRowId,
          targetText: params.targetText,
          userOrdinal: params.userOrdinal,
          expectedRoute: confirmed.expectedRoute,
          submissionId,
          persistentSessionId: restSessionId,
          profile: ownerProfile,
        });
      } catch (err) {
        deletePendingRouteSubmission(ownerProfile, submissionId);
        const sid = confirmed?.sessionId ?? params.fallbackSessionId;
        const handled = recordRetryMismatch(err, {
          sessionId: sid,
          expectedModel: confirmed?.model,
          expectedProvider: confirmed?.provider,
          expectedToken: confirmed?.expectedRoute,
          targetRowId: params.targetRowId,
          targetText: params.targetText,
          userOrdinal: params.userOrdinal,
          submissionId,
        });
        if (!handled) {
          appendNotice({
            sessionId: sid,
            text: `重新生成失败：${humanizeGatewayError(err)}`,
            level: "error",
          });
        }
      }
    },
    [appendNotice, ownerProfile, recordRetryMismatch, regenerateSessionMessage, restSessionId, taskId],
  );

  return {
    mismatch,
    paused,
    clearPaused: async () => {
      if (paused) await getGatewayClient().clearPaused?.(paused);
    },
    busy,
    error,
    onModelSelect,
    switchAndSend,
    useActualAndSend,
    recordRetryMismatch,
    runSlashRetry,
    dismiss,
  };
}
