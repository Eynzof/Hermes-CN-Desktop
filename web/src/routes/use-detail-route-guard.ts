import { useCallback, useRef, type Dispatch, type SetStateAction } from "react";
import { useStore } from "jotai";
import type { SessionDetail, SessionUsageResult } from "@hermes/protocol";
import type { ComposerAttachment, ComposerDraftController } from "@/components/chat/composer-types";
import { useSessionModelConfirmation } from "@/hooks/use-session-model-confirmation";
import { writeComposerDraftByKey } from "@/lib/composer-drafts";
import { effectiveRouteTargetOf } from "@/lib/session-route";
import {
  currentRouteObservationSeq,
  readSessionRouteFromStore,
} from "@/stores/session-route";

export interface ComposerPrefillState {
  text: string;
  attachments?: ComposerAttachment[];
  nonce: number;
  sessionId?: string;
}

interface UseDetailRouteGuardArgs {
  ownerProfile: string;
  taskId?: string;
  restSessionId?: string;
  usageGatewaySessionId?: string;
  sessionData?: SessionDetail;
  sessionFetching: boolean;
  sessionUpdatedAt: number;
  sessionError: boolean;
  historyModel?: string;
  sessionUsage: SessionUsageResult | null;
  usageRequestSeq?: number;
  switchingModel: boolean;
  supportsRouteGuard: boolean;
  refreshUsage: (gatewayId: string) => Promise<void>;
  ensureGatewaySession: () => Promise<string>;
  composerDraftKey: string | null;
  setComposerPrefill: Dispatch<SetStateAction<ComposerPrefillState>>;
}

export function useDetailRouteGuard({
  ownerProfile,
  taskId,
  restSessionId,
  usageGatewaySessionId,
  sessionData,
  sessionFetching,
  sessionUpdatedAt,
  sessionError,
  historyModel,
  sessionUsage,
  usageRequestSeq,
  switchingModel,
  supportsRouteGuard,
  refreshUsage,
  ensureGatewaySession,
  composerDraftKey,
  setComposerPrefill,
}: UseDetailRouteGuardArgs) {
  const store = useStore();
  const draftControllerRef = useRef<ComposerDraftController | null>(null);
  const detailRequestSeqRef = useRef<number | undefined>(undefined);
  const prevDetailFetchingRef = useRef(false);
  if (sessionFetching && !prevDetailFetchingRef.current) {
    detailRequestSeqRef.current = currentRouteObservationSeq();
  }
  prevDetailFetchingRef.current = sessionFetching;

  const confirmation = useSessionModelConfirmation({
    profile: ownerProfile,
    sessionId: restSessionId,
    gatewaySessionId: usageGatewaySessionId,
    sessionDetail: sessionData,
    detailUpdatedAt: sessionUpdatedAt,
    detailRequestSeq: detailRequestSeqRef.current,
    history: historyModel,
    usage: sessionUsage,
    usageRequestSeq,
    switching: switchingModel,
    supportsRouteGuard,
    refresh: refreshUsage,
  });

  const model = confirmation.model?.model;
  const unresolvedModelStatus: "failed" | "unrecorded" | "loading" = sessionError
    ? "failed"
    : sessionData || !restSessionId
      ? "unrecorded"
      : "loading";
  const effectiveModelStatus = confirmation.status ?? (model ? undefined : unresolvedModelStatus);

  const connectForPrompt = useCallback(
    () => confirmation.confirm(ensureGatewaySession),
    [confirmation, ensureGatewaySession],
  );

  const confirmRouteForWrite = useCallback(async () => {
    const sessionId = await confirmation.confirm(ensureGatewaySession);
    const live = readSessionRouteFromStore(store, ownerProfile, [
      sessionId,
      restSessionId,
      taskId,
    ]);
    const target = effectiveRouteTargetOf(live?.route ?? confirmation.route);
    return {
      sessionId,
      expectedRoute: (live?.fromWireRouteView ? target?.token : undefined) ?? confirmation.expectedRouteToken,
      model: target?.model ?? confirmation.model?.model,
      provider: target?.provider ?? confirmation.model?.provider,
    };
  }, [confirmation, ensureGatewaySession, ownerProfile, restSessionId, store, taskId]);

  const restoreComposerDraft = useCallback(
    (draft: { text: string; attachments?: ComposerAttachment[] }) => {
      setComposerPrefill((prefill) => ({
        text: draft.text,
        attachments: draft.attachments,
        nonce: prefill.nonce + 1,
        sessionId: taskId,
      }));
    },
    [setComposerPrefill, taskId],
  );

  const clearComposerDraft = useCallback(
    (acceptedVersion?: number) => {
      if (acceptedVersion !== undefined && draftControllerRef.current) {
        draftControllerRef.current.clearDraftIfVersion(acceptedVersion);
        if (draftControllerRef.current.readDraft().text === "") {
          writeComposerDraftByKey(composerDraftKey, "");
        }
        return;
      }
      writeComposerDraftByKey(composerDraftKey, "");
      setComposerPrefill((prefill) => ({ text: "", nonce: prefill.nonce + 1, sessionId: taskId }));
    },
    [composerDraftKey, setComposerPrefill, taskId],
  );

  const readLiveDraft = useCallback(
    () => draftControllerRef.current?.readDraft() ?? null,
    [],
  );

  return {
    ...confirmation,
    modelName: model,
    effectiveModelStatus,
    connectForPrompt,
    confirmRouteForWrite,
    draftControllerRef,
    restoreComposerDraft,
    clearComposerDraft,
    readLiveDraft,
  };
}
