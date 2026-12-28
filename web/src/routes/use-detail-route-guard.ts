import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, type Dispatch, type SetStateAction } from "react";
import { useStore } from "jotai";
import type { SessionDetail, SessionUsageResult } from "@hermes/protocol";
import type { ComposerAttachment, ComposerDraftController } from "@/components/chat/composer-types";
import { useSessionModelConfirmation } from "@/hooks/use-session-model-confirmation";
import { BOT_CHAT_TITLE } from "@/lib/bots/roster";
import { writeComposerDraftByKey } from "@/lib/composer-drafts";
import {
  effectiveRouteTargetOf,
  RouteMismatchError,
  RouteUnconfirmedError,
  sameRouteTarget,
} from "@/lib/session-route";
import {
  currentRouteObservationSeq,
  mountedSessionOwnerAtom,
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
  /** Re-evaluates route-guard capability live after ensureGatewaySession resolves (P0-2). */
  hasRouteGuard?: () => boolean;
  refreshUsage: (gatewayId: string) => Promise<void>;
  ensureGatewaySession: () => Promise<string>;
  composerDraftKey: string | null;
  setComposerPrefill: Dispatch<SetStateAction<ComposerPrefillState>>;
}

/**
 * Module-level cache mapping `(profile, sessionId, detailUpdatedAt) -> requestSeq`
 * so unmounting & remounting DetailRoute with a stale React Query cache entry
 * never mints a fresh requestSeq that overwrites a newer live WS RouteView (P1-4).
 */
const MAX_DETAIL_SEQ_CACHE = 128;
const detailUpdatedAtSeqCache = new Map<string, number>();

function rememberDetailUpdatedSeq(cacheKey: string, seq: number): void {
  detailUpdatedAtSeqCache.delete(cacheKey);
  detailUpdatedAtSeqCache.set(cacheKey, seq);
  while (detailUpdatedAtSeqCache.size > MAX_DETAIL_SEQ_CACHE) {
    const oldest = detailUpdatedAtSeqCache.keys().next().value;
    if (oldest === undefined) break;
    detailUpdatedAtSeqCache.delete(oldest);
  }
}

export function __resetDetailRouteSeqCacheForTests(): void {
  detailUpdatedAtSeqCache.clear();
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
  hasRouteGuard,
  refreshUsage,
  ensureGatewaySession,
  composerDraftKey,
  setComposerPrefill,
}: UseDetailRouteGuardArgs) {
  const store = useStore();
  const draftControllerRef = useRef<ComposerDraftController | null>(null);

  useLayoutEffect(() => {
    const binding = { profile: ownerProfile, sessionIds: [taskId, restSessionId, usageGatewaySessionId] };
    store.set(mountedSessionOwnerAtom, binding);
    return () => {
      if (store.get(mountedSessionOwnerAtom) === binding) store.set(mountedSessionOwnerAtom, null);
    };
  }, [store, ownerProfile, taskId, restSessionId, usageGatewaySessionId]);

  // H192 P1-4: Bind detailRequestSeq to the committed sessionUpdatedAt rather than
  // bumping it when a background refetch starts (which would hand a fresh seq to stale cached data).
  const scopeKey = `${ownerProfile}\0${restSessionId ?? ""}`;
  const prevScopeRef = useRef(scopeKey);
  const inFlightDetailSeqRef = useRef<number | undefined>(undefined);
  const settledDetailSeqRef = useRef<number | undefined>(undefined);
  const lastDetailUpdatedAtRef = useRef<number>(0);
  const prevDetailFetchingRef = useRef(false);

  if (prevScopeRef.current !== scopeKey) {
    prevScopeRef.current = scopeKey;
    inFlightDetailSeqRef.current = undefined;
    settledDetailSeqRef.current = undefined;
    lastDetailUpdatedAtRef.current = 0;
    prevDetailFetchingRef.current = false;
  }
  if (sessionUpdatedAt > 0 && sessionUpdatedAt !== lastDetailUpdatedAtRef.current) {
    const cacheKey = `${scopeKey}\0${sessionUpdatedAt}`;
    const cachedSeq = detailUpdatedAtSeqCache.get(cacheKey);
    if (cachedSeq !== undefined) {
      settledDetailSeqRef.current = cachedSeq;
    } else if (inFlightDetailSeqRef.current !== undefined) {
      settledDetailSeqRef.current = inFlightDetailSeqRef.current;
      rememberDetailUpdatedSeq(cacheKey, inFlightDetailSeqRef.current);
    } else {
      // Mounted with pre-existing React Query cache (no witnessed fetch on this mount):
      // assign 0 so any live WS/RPC observation (>= 1) strictly takes precedence on remount (P1-4).
      settledDetailSeqRef.current = 0;
      rememberDetailUpdatedSeq(cacheKey, 0);
    }
    lastDetailUpdatedAtRef.current = sessionUpdatedAt;
  }
  // On first mount React Query may expose a prefetched value and isFetching
  // together. Only a subsequent dataUpdatedAt can belong to this request.
  if (!sessionFetching) inFlightDetailSeqRef.current = undefined;
  else if (!prevDetailFetchingRef.current) inFlightDetailSeqRef.current = currentRouteObservationSeq();
  prevDetailFetchingRef.current = sessionFetching;

  const confirmation = useSessionModelConfirmation({
    profile: ownerProfile,
    sessionId: restSessionId,
    gatewaySessionId: usageGatewaySessionId,
    sessionDetail: sessionData,
    detailUpdatedAt: sessionUpdatedAt,
    detailRequestSeq: settledDetailSeqRef.current,
    history: historyModel,
    usage: sessionUsage,
    usageRequestSeq,
    switching: switchingModel,
    supportsRouteGuard,
    refresh: refreshUsage,
  });

  // Read-only REST flags an old Composer override but cannot reconcile it.
  // On a cold Bot Chat, ask the owning authority once before the first send.
  // Share that resume with any write initiated while it is in flight.
  const legacy = useMemo<{ attempted: boolean; pending?: Promise<string> }>(
    () => ({ attempted: false }), [scopeKey],
  );
  useEffect(() => {
    if (legacy.attempted || !restSessionId || sessionData?.title !== BOT_CHAT_TITLE ||
        confirmation.conflict?.reason !== "legacy_pick_unverified") return;
    legacy.attempted = true;
    legacy.pending = ensureGatewaySession();
    const settled = () => { legacy.pending = undefined; };
    void legacy.pending.then(settled, settled);
  }, [confirmation.conflict, ensureGatewaySession, legacy, restSessionId, sessionData?.title]);
  const connect = useCallback(() => legacy.pending ?? ensureGatewaySession(), [ensureGatewaySession, legacy]);

  const model = confirmation.model?.model;
  const unresolvedModelStatus: "failed" | "unrecorded" | "loading" = sessionError
    ? "failed"
    : sessionData || !restSessionId
      ? "unrecorded"
      : "loading";
  const effectiveModelStatus = confirmation.status ?? (model ? undefined : unresolvedModelStatus);

  const connectForPrompt = useCallback(
    () => confirmation.confirm(connect),
    [confirmation, connect],
  );

  // H192 P0-2: Freeze what the user saw BEFORE ensureGatewaySession/resume runs.
  // After resume & capability negotiation, re-verify awaiting_confirm, wire token
  // availability, and detect any drift from the displayed target BEFORE any
  // checkpoint restore, branch, rewind, or submit side effect executes.
  const confirmRouteForWrite = useCallback(async () => {
    const displayedTarget = effectiveRouteTargetOf(confirmation.route);
    if (displayedTarget?.awaitingConfirm) {
      throw new RouteUnconfirmedError("待切换模型尚需确认，请先完成确认后再继续操作。");
    }
    const displayedModel = displayedTarget?.model ?? confirmation.model?.model;
    const displayedProvider = displayedTarget?.provider ?? confirmation.model?.provider;
    const displayedToken = confirmation.expectedRouteToken;

    const sessionId = await confirmation.confirm(connect);
    const live = readSessionRouteFromStore(store, ownerProfile, [
      sessionId,
      restSessionId,
      taskId,
    ]);
    const liveRoute = live?.route ?? confirmation.route;
    const liveTarget = effectiveRouteTargetOf(liveRoute);

    if (liveTarget?.awaitingConfirm) {
      throw new RouteUnconfirmedError("待切换模型尚需确认，请先完成确认后再继续操作。");
    }

    const needsRouteGuardToken = Boolean(supportsRouteGuard || hasRouteGuard?.());
    const liveToken = live?.fromWireRouteView ? liveTarget?.token : undefined;
    if (needsRouteGuardToken && !liveToken) {
      throw new RouteUnconfirmedError("当前对话模型路由尚未确认，已阻止写入，请刷新后重试。");
    }

    const driftedToken = Boolean(displayedToken && liveToken && liveToken !== displayedToken);
    const driftedTarget = Boolean(
      displayedModel &&
        liveTarget?.model &&
        !sameRouteTarget(liveTarget, { model: displayedModel, provider: displayedProvider }),
    );
    if ((driftedToken || driftedTarget) && liveRoute) {
      throw new RouteMismatchError(
        {
          expectedToken: displayedToken,
          actualModel: liveTarget?.model ?? liveRoute.model,
          actualProvider: liveTarget?.provider ?? liveRoute.provider,
          actualRoute: liveRoute,
          reason: "route_mismatch",
        },
        displayedModel ? { model: displayedModel, provider: displayedProvider } : undefined,
      );
    }

    return {
      sessionId,
      expectedRoute: liveToken,
      model: liveTarget?.model ?? displayedModel,
      provider: liveTarget?.provider ?? displayedProvider,
    };
  }, [
    confirmation,
    connect,
    hasRouteGuard,
    ownerProfile,
    restSessionId,
    store,
    supportsRouteGuard,
    taskId,
  ]);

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
