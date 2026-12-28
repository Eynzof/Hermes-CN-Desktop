import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAtomValue, useSetAtom, useStore } from "jotai";
import type { ConfigSetResult, SessionUsageResult } from "@hermes/protocol";
import type { ComposerAttachment, ComposerModelSelection, ComposerSubmitPayload } from "@/components/chat/composer-types";
import { confirmSessionModel, ModelSelectionCancelled } from "@/lib/confirm-session-model";
import { humanizeGatewayError } from "@/lib/gateway-result";
import { recordModelUsage } from "@/lib/model-usage-log";
import { expectedRouteTokenOf, parseRouteView } from "@/lib/session-route";
import { appendNoticeAtom } from "@/stores/chat";
import { rebindQueuedPromptsRoute, removeQueuedPrompt } from "@/stores/composer-queue";
import {
  clearRouteMismatchAtom,
  readRouteMismatch,
  readSessionRouteFromStore,
  routeMismatchByKeyAtom,
  type ActiveRouteMismatch,
} from "@/stores/session-route";
import type { ConfirmApi } from "@/lib/use-confirm";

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
    delivery?: { queued?: boolean; expectedRoute?: string },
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
      persistentSessionId?: string;
      profile?: string | null;
    },
  ) => Promise<unknown>;
  getSessionUsage: (sessionId: string, ownerProfile?: string | null) => Promise<SessionUsageResult>;
  setSessionUsage: (usage: SessionUsageResult) => void;
  onRestoreDraft: (draft: { text: string; attachments?: ComposerAttachment[] }) => void;
  onClearDraft: () => void;
  onSwitchingChange?: (switching: boolean) => void;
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
  onSwitchingChange,
}: UseRouteMismatchRecoveryArgs) {
  const store = useStore();
  const mismatchMap = useAtomValue(routeMismatchByKeyAtom);
  const clearRouteMismatch = useSetAtom(clearRouteMismatchAtom);
  const appendNotice = useSetAtom(appendNoticeAtom);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const restoredAtRef = useRef<number | null>(null);

  const sessionIds = useMemo(
    () => [restSessionId, taskId, runtimeSessionId],
    [restSessionId, runtimeSessionId, taskId],
  );
  const mismatch = useMemo(
    () => readRouteMismatch(mismatchMap, ownerProfile, sessionIds),
    [mismatchMap, ownerProfile, sessionIds],
  );

  // Restore draft text & attachments back into the Composer once per mismatch event
  // (covers both admission-stage and claim-stage 4009 route_mismatch).
  useEffect(() => {
    if (!mismatch) {
      restoredAtRef.current = null;
      setError(undefined);
      return;
    }
    if (mismatch.actionKind === "send" && mismatch.draft && restoredAtRef.current !== mismatch.createdAt) {
      restoredAtRef.current = mismatch.createdAt;
      onRestoreDraft({
        text: mismatch.draft.text,
        attachments: mismatch.draft.attachments,
      });
    }
  }, [mismatch, onRestoreDraft]);

  const dismiss = useCallback(() => {
    setError(undefined);
    clearRouteMismatch({ profile: ownerProfile, sessionIds });
  }, [clearRouteMismatch, ownerProfile, sessionIds]);

  const executeBlockedAction = useCallback(
    async (active: ActiveRouteMismatch, expectedRoute: string | undefined) => {
      if (active.actionKind === "edit" && active.editParams) {
        const gatewaySessionId = await ensureGatewaySession();
        await editSessionMessage(gatewaySessionId, {
          ...active.editParams,
          expectedRoute,
          persistentSessionId: restSessionId,
          profile: ownerProfile,
        });
        return;
      }
      if (active.actionKind === "regenerate") {
        const gatewaySessionId = await ensureGatewaySession();
        if (active.regenerateParams?.isLastTurn === false && active.regenerateParams.targetRowId !== undefined && active.regenerateParams.targetText?.trim()) {
          await editSessionMessage(gatewaySessionId, {
            rowId: active.regenerateParams.targetRowId,
            text: active.regenerateParams.targetText.trim(),
            originalText: active.regenerateParams.targetText,
            userOrdinal: active.regenerateParams.userOrdinal,
            expectedRoute,
            persistentSessionId: restSessionId,
            profile: ownerProfile,
          });
        } else {
          await regenerateSessionMessage(gatewaySessionId, {
            targetRowId: active.regenerateParams?.targetRowId,
            targetText: active.regenerateParams?.targetText,
            userOrdinal: active.regenerateParams?.userOrdinal,
            expectedRoute,
            persistentSessionId: restSessionId,
            profile: ownerProfile,
          });
        }
        return;
      }
      if (active.draft) {
        await submitPayload(
          {
            text: active.draft.text,
            attachments: active.draft.attachments,
            workspacePath: active.draft.workspacePath,
            reasoningEffort: active.draft.reasoningEffort,
            skillCommandNames: active.draft.skillCommandNames ?? enabledSkillNames,
          },
          undefined,
          { queued: active.actionKind === "queue", expectedRoute },
        );
        if (active.actionKind === "queue" && active.queuedEntryId && queueKey) {
          removeQueuedPrompt(queueKey, active.queuedEntryId);
        }
        if (active.actionKind === "send") {
          onClearDraft();
        }
      }
    },
    [
      editSessionMessage,
      enabledSkillNames,
      ensureGatewaySession,
      onClearDraft,
      ownerProfile,
      queueKey,
      regenerateSessionMessage,
      restSessionId,
      submitPayload,
    ],
  );

  const switchAndSend = useCallback(async () => {
    if (!mismatch || !mismatch.expectedModel || busy) return;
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
      );
      const nextRoute =
        parseRouteView(result.route) ??
        readSessionRouteFromStore(store, ownerProfile, [gatewaySessionId, restSessionId, taskId])?.route;
      const nextToken = expectedRouteTokenOf(nextRoute);
      if (queueKey && nextRoute) {
        rebindQueuedPromptsRoute(queueKey, {
          token: nextToken,
          model: nextRoute.pending?.model ?? nextRoute.model,
          provider: nextRoute.pending?.provider ?? nextRoute.provider,
        });
      }
      clearRouteMismatch({ profile: ownerProfile, sessionIds });
      await executeBlockedAction(mismatch, nextToken);
    } catch (err) {
      if (!(err instanceof ModelSelectionCancelled)) {
        setError(humanizeGatewayError(err));
      }
    } finally {
      setBusy(false);
    }
  }, [
    busy,
    clearRouteMismatch,
    confirmModel,
    ensureGatewaySession,
    executeBlockedAction,
    mismatch,
    ownerProfile,
    queueKey,
    restSessionId,
    sessionIds,
    setSessionModel,
    store,
    taskId,
  ]);

  const useActualAndSend = useCallback(async () => {
    if (!mismatch || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      const actualToken = expectedRouteTokenOf(mismatch.actualRoute);
      if (queueKey) {
        rebindQueuedPromptsRoute(queueKey, {
          token: actualToken,
          model: mismatch.actualRoute.model,
          provider: mismatch.actualRoute.provider,
        });
      }
      clearRouteMismatch({ profile: ownerProfile, sessionIds });
      await executeBlockedAction(mismatch, actualToken);
    } catch (err) {
      setError(humanizeGatewayError(err));
    } finally {
      setBusy(false);
    }
  }, [busy, clearRouteMismatch, executeBlockedAction, mismatch, ownerProfile, queueKey, sessionIds]);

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
      );
      recordModelUsage(selection);
      const nextRoute =
        parseRouteView(result.route) ??
        readSessionRouteFromStore(store, ownerProfile, [gatewaySessionId, restSessionId, taskId])?.route;
      if (queueKey) {
        rebindQueuedPromptsRoute(queueKey, {
          token: expectedRouteTokenOf(nextRoute),
          model: nextRoute?.pending?.model ?? nextRoute?.model ?? selection.model,
          provider: nextRoute?.pending?.provider ?? nextRoute?.provider ?? selection.provider,
        });
      }
      clearRouteMismatch({ profile: ownerProfile, sessionIds: [restSessionId, taskId, gatewaySessionId] });
      if (result.deferred || result.status === "deferred") {
        appendNotice({ sessionId: gatewaySessionId, text: `这次回复结束后，将改用 ${selection.model}。`, level: "info" });
      } else if (result.warning?.trim()) {
        appendNotice({ sessionId: gatewaySessionId, text: result.warning.trim(), level: "warning" });
      }
      await getSessionUsage(gatewaySessionId, ownerProfile)
        .then(setSessionUsage)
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

  return {
    mismatch,
    busy,
    error,
    onModelSelect,
    switchAndSend,
    useActualAndSend,
    dismiss,
  };
}
