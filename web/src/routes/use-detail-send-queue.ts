import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
} from "react";
import { QueryClientContext, type QueryClient } from "@tanstack/react-query";
import { useStore } from "jotai";
import type { SessionDetail, SessionsResponse } from "@hermes/protocol";
import type { ComposerAttachment, ComposerSubmitPayload } from "@/components/chat/composer-types";
import { captureConnectionFence, isConnectionFenceValid } from "@/lib/connection-fence";
import { humanizeGatewayError } from "@/lib/gateway-result";
import { runtime } from "@/lib/runtime";
import { archiveSessionRequest } from "@/lib/session-bulk-ops";
import { resolvePersistentSessionId } from "@/lib/session-map";
import { explicitProfile, launchProfile } from "@/lib/session-profile";
import { RouteMismatchError } from "@/lib/session-route";
import { forgetArchivedSession } from "@/stores/archive-undo";
import {
  canSteerQueuedEntry,
  rebindQueuedPromptsRoute,
  removeQueuedPrompt,
  shouldAutoDrainOnSettle,
  useQueuedPrompts,
  type QueuedPromptEntry,
} from "@/stores/composer-queue";
import { clearPromptNoticesForQueueEntry } from "@/stores/prompt-recovery";

interface UseDetailSendQueueArgs {
  queueKey: string | null;
  taskId: string | undefined;
  ownerProfile: string | undefined;
  runtimeSessionId: string | undefined;
  runtimeIsBusy: boolean;
  normalCompletions: number;
  enabledSkillNames: string[];
  /** Current authoritative RouteView token rendered in Composer. */
  currentRouteToken?: string;
  /** Current authoritative model rendered in Composer. */
  currentRouteModel?: string;
  /** Current authoritative provider rendered in Composer. */
  currentRouteProvider?: string;
  /** True when the active gateway requires route-guard-v1 expected_route tokens (P1-5). */
  supportsRouteGuard?: boolean;
  /** Optional explicit archived flag (defaults to inspecting TanStack Query session caches). */
  isArchived?: boolean;
  /** Optional custom unarchive performer (defaults to `archiveSessionRequest` + cache invalidation). */
  unarchiveSession?: (target: { id: string; profile: string }) => Promise<unknown>;
  submitPayload: (
    payload: ComposerSubmitPayload,
    updateAttachment?: undefined,
    delivery?: {
      queued?: boolean;
      queuedEntryId?: string;
      queueKey?: string;
      expectedRoute?: string;
      onDelivered?: () => void;
    },
  ) => Promise<void>;
  redirectSession: (
    sessionId: string,
    text: string,
    ownerProfile?: string | null,
  ) => Promise<"queued" | "redirected" | "rejected">;
  timelineRef: MutableRefObject<(() => void) | null>;
  onPrefillQueuedEntry: (entry: { text: string; attachments?: ComposerAttachment[] }) => void;
}

/**
 * Inspect profile-scoped TanStack Query caches to determine whether a session is currently archived.
 * Never scans unscoped `["sessions"]` keys across profiles so equal session IDs in sibling profiles
 * cannot falsely trigger an unarchive on an active conversation.
 */
export function isSessionArchivedInCache(
  queryClient: QueryClient | undefined,
  sessionId: string | undefined,
  ownerProfile?: string,
): boolean {
  if (!queryClient || !sessionId) return false;
  const persistentId = resolvePersistentSessionId(sessionId) ?? sessionId;
  const profile = explicitProfile(ownerProfile);

  const detailByProfile = queryClient.getQueryData<SessionDetail>(["session", profile, persistentId]);
  if (typeof detailByProfile?.archived === "boolean") return detailByProfile.archived;

  if (persistentId !== sessionId) {
    const detailByTask = queryClient.getQueryData<SessionDetail>(["session", profile, sessionId]);
    if (typeof detailByTask?.archived === "boolean") return detailByTask.archived;
  }

  const scopedProfile = runtime.isManaged() ? profile : launchProfile();
  let sawArchivedRow = false;
  for (const [queryKey, page] of queryClient.getQueriesData<SessionsResponse>({
    queryKey: ["sessions", scopedProfile],
  })) {
    const row = page?.sessions.find(
      (item) =>
        (item.id === persistentId || item.id === sessionId) &&
        (!item.profile || explicitProfile(item.profile) === profile),
    );
    if (!row) continue;
    // Presence in an active-only list or an explicit non-archived row proves the session is live.
    if (queryKey[4] === "active" || row.archived !== true) {
      return false;
    }
    sawArchivedRow = true;
  }
  return sawArchivedRow;
}

function patchUnarchivedSessionCaches(
  queryClient: QueryClient | undefined,
  sessionId: string,
  profile: string,
): void {
  if (!queryClient) return;
  const scope = runtime.isManaged() ? profile : launchProfile();
  queryClient.setQueryData<SessionDetail>(["session", profile, sessionId], (current) =>
    current ? { ...current, archived: false } : current,
  );
  for (const [queryKey, data] of queryClient.getQueriesData<SessionsResponse>({
    queryKey: ["sessions", scope],
  })) {
    if (!data) continue;
    if (!data.sessions.some((row) => row.id === sessionId && row.archived)) continue;
    queryClient.setQueryData<SessionsResponse>(queryKey, {
      ...data,
      sessions: data.sessions.map((row) =>
        row.id === sessionId ? { ...row, archived: false } : row,
      ),
    });
  }
  void queryClient.invalidateQueries({ queryKey: ["sessions", scope] });
  void queryClient.invalidateQueries({ queryKey: ["sessions-search", scope] });
  void queryClient.invalidateQueries({ queryKey: ["session", profile, sessionId] });
}

export function useDetailSendQueue({
  queueKey,
  taskId,
  ownerProfile,
  runtimeSessionId,
  runtimeIsBusy,
  normalCompletions,
  enabledSkillNames,
  currentRouteToken,
  currentRouteModel,
  currentRouteProvider,
  supportsRouteGuard = false,
  isArchived: isArchivedProp,
  unarchiveSession: unarchiveSessionProp,
  submitPayload,
  redirectSession,
  timelineRef,
  onPrefillQueuedEntry,
}: UseDetailSendQueueArgs) {
  const store = useStore();
  const queryClient = useContext(QueryClientContext);
  const queuedPrompts = useQueuedPrompts(queueKey);
  const drainingRef = useRef(false);
  const previousTurnRef = useRef({ queueKey, taskId, busy: runtimeIsBusy, normalCompletions });
  const userInterruptedRef = useRef(false);
  const unarchiveInFlightRef = useRef<Map<string, Promise<boolean>>>(new Map());
  const [drainError, setDrainError] = useState<string | undefined>(undefined);
  const [isUnarchiving, setIsUnarchiving] = useState(false);
  const [unarchiveError, setUnarchiveError] = useState<string | undefined>(undefined);
  const [locallyUnarchivedKey, setLocallyUnarchivedKey] = useState<string | null>(null);
  const [cachedArchived, setCachedArchived] = useState<boolean>(() =>
    typeof isArchivedProp === "boolean"
      ? isArchivedProp
      : isSessionArchivedInCache(queryClient, taskId, ownerProfile),
  );

  const persistentSessionId = useMemo(
    () => (taskId ? resolvePersistentSessionId(taskId) ?? taskId : undefined),
    [taskId],
  );
  const resolvedOwnerProfile = explicitProfile(ownerProfile);
  const sessionUnarchiveKey = persistentSessionId
    ? `${resolvedOwnerProfile}:${persistentSessionId}`
    : null;
  const currentSessionKeyRef = useRef<string | null>(sessionUnarchiveKey);
  currentSessionKeyRef.current = sessionUnarchiveKey;

  // Reactively observe data writes to `["session", ...]` and `["sessions", ...]` in TanStack Query.
  // Only react to data events (`updated`/`added`/`removed`) and bail out unless the boolean changed
  // so observer lifecycle notifications never trigger redundant re-renders.
  useEffect(() => {
    if (typeof isArchivedProp === "boolean") {
      setCachedArchived(isArchivedProp);
      return;
    }
    const sync = () => {
      const next = isSessionArchivedInCache(queryClient, taskId, ownerProfile);
      setCachedArchived((prev) => (prev === next ? prev : next));
    };
    sync();
    if (!queryClient || !taskId) return;
    const cache = queryClient.getQueryCache();
    return cache.subscribe((event) => {
      if (event.type !== "updated" && event.type !== "added" && event.type !== "removed") return;
      const rootKey = event.query?.queryKey?.[0];
      if (rootKey !== "session" && rootKey !== "sessions") return;
      sync();
    });
  }, [isArchivedProp, ownerProfile, queryClient, taskId]);

  const detectedArchived = typeof isArchivedProp === "boolean" ? isArchivedProp : cachedArchived;

  const isArchived = detectedArchived && locallyUnarchivedKey !== sessionUnarchiveKey;

  useEffect(() => {
    setUnarchiveError(undefined);
    setIsUnarchiving(
      sessionUnarchiveKey ? unarchiveInFlightRef.current.has(sessionUnarchiveKey) : false,
    );
  }, [sessionUnarchiveKey]);

  useEffect(() => {
    if (!detectedArchived && locallyUnarchivedKey === sessionUnarchiveKey) {
      setLocallyUnarchivedKey(null);
    }
  }, [detectedArchived, locallyUnarchivedKey, sessionUnarchiveKey]);

  /**
   * Automatically restore an archived session back to the active list when the user
   * replies (direct idle send, queued drain, or immediate steer) or clicks manual restore.
   * Deduplicated per `(profile, sessionId)` and guarded against stale cross-session settlement.
   */
  const unarchiveNow = useCallback(async (force = false): Promise<boolean> => {
    if (!persistentSessionId || !sessionUnarchiveKey) return false;
    const capturedKey = sessionUnarchiveKey;
    const capturedSessionId = persistentSessionId;
    const capturedProfile = resolvedOwnerProfile;
    const archivedNow =
      force ||
      (typeof isArchivedProp === "boolean"
        ? isArchivedProp
        : isSessionArchivedInCache(queryClient, taskId, ownerProfile));
    if (!archivedNow || locallyUnarchivedKey === capturedKey) return false;

    const existing = unarchiveInFlightRef.current.get(capturedKey);
    if (existing) return existing;

    const run = (async () => {
      if (currentSessionKeyRef.current === capturedKey) {
        setIsUnarchiving(true);
        setUnarchiveError(undefined);
      }
      try {
        if (unarchiveSessionProp) {
          await unarchiveSessionProp({ id: capturedSessionId, profile: capturedProfile });
        } else {
          const fence = captureConnectionFence();
          if (!isConnectionFenceValid(fence)) return false;
          await archiveSessionRequest(capturedSessionId, capturedProfile, false, fence);
          if (!isConnectionFenceValid(fence)) return false;
        }
        forgetArchivedSession(capturedSessionId, capturedProfile);
        patchUnarchivedSessionCaches(queryClient, capturedSessionId, capturedProfile);
        if (currentSessionKeyRef.current === capturedKey) {
          setLocallyUnarchivedKey(capturedKey);
        }
        return true;
      } catch (error) {
        if (currentSessionKeyRef.current === capturedKey) {
          setUnarchiveError(`恢复已归档对话失败：${humanizeGatewayError(error)}`);
        }
        return false;
      } finally {
        unarchiveInFlightRef.current.delete(capturedKey);
        if (currentSessionKeyRef.current === capturedKey) {
          setIsUnarchiving(false);
        }
      }
    })();

    unarchiveInFlightRef.current.set(capturedKey, run);
    return run;
  }, [
    isArchivedProp,
    locallyUnarchivedKey,
    ownerProfile,
    persistentSessionId,
    queryClient,
    resolvedOwnerProfile,
    sessionUnarchiveKey,
    taskId,
    unarchiveSessionProp,
  ]);

  // Pause auto-drain & steering whenever:
  // 1. An existing/pre-upgrade queue entry has no routeToken under route-guard-v1 (P1-5),
  // 2. Current route token is unavailable (e.g. pending.state === "awaiting_confirm", P1-5), or
  // 3. The session route drifted externally (profile edit, another client, deferred pick refused).
  const headEntry = queuedPrompts[0];
  const headMissingRouteToken = Boolean(supportsRouteGuard && headEntry && !headEntry.routeToken);
  const currentRouteUnavailable = Boolean(
    headEntry && !currentRouteToken && (supportsRouteGuard || Boolean(headEntry.routeToken)),
  );
  const hasExternalRouteDrift = Boolean(
    headMissingRouteToken ||
      currentRouteUnavailable ||
      (headEntry?.routeToken &&
        currentRouteToken &&
        headEntry.routeToken !== currentRouteToken),
  );

  const drainEntry = useCallback(async (
    entry: QueuedPromptEntry,
    onAccepted?: () => void,
    expectedRouteOverride?: string,
  ) => {
    if (!taskId || !queueKey || drainingRef.current) return;
    // Guard against cross-profile auto-drain when equal session IDs exist in multiple profiles.
    if (entry.ownerProfile && entry.ownerProfile !== ownerProfile) return;
    // H192 P1-5: Never silently bind an unbound queue entry to currentRouteToken on route-guard-v1;
    // require explicit user confirmation via onContinueWithCurrentRoute.
    const resolvedExpectedRoute =
      expectedRouteOverride ?? (supportsRouteGuard ? entry.routeToken : entry.routeToken ?? currentRouteToken);
    if (supportsRouteGuard && !resolvedExpectedRoute) {
      setDrainError("该排队消息尚未绑定当前会话模型，请先点击下方确认按钮后再发送。");
      return;
    }
    drainingRef.current = true;
    setDrainError(undefined);
    clearPromptNoticesForQueueEntry(store, ownerProfile, taskId, entry.id);
    let settled = false;
    const settleOnce = () => {
      if (settled) return;
      settled = true;
      removeQueuedPrompt(queueKey, entry.id);
      clearPromptNoticesForQueueEntry(store, ownerProfile, taskId, entry.id);
    };
    try {
      void unarchiveNow();
      await submitPayload(
        {
          ...entry,
          skillCommandNames: entry.skillCommandNames ?? enabledSkillNames,
        },
        undefined,
        {
          queued: true,
          queuedEntryId: entry.id,
          queueKey,
          expectedRoute: resolvedExpectedRoute,
          onDelivered: settleOnce,
        },
      );
      onAccepted?.();
      settleOnce();
    } catch (error) {
      if (!(error instanceof RouteMismatchError)) {
        setDrainError(`队列发送失败：${humanizeGatewayError(error)}`);
      }
    } finally {
      drainingRef.current = false;
    }
  }, [
    currentRouteToken,
    enabledSkillNames,
    ownerProfile,
    queueKey,
    store,
    submitPayload,
    supportsRouteGuard,
    taskId,
    unarchiveNow,
  ]);

  const onContinueWithCurrentRoute = useCallback(() => {
    if (!queueKey || !currentRouteToken) return;
    rebindQueuedPromptsRoute(queueKey, {
      token: currentRouteToken,
      model: currentRouteModel,
      provider: currentRouteProvider,
    });
    setDrainError(undefined);
    const next = queuedPrompts[0];
    if (next && !runtimeIsBusy) {
      void drainEntry(
        { ...next, routeToken: currentRouteToken, routeModel: currentRouteModel, routeProvider: currentRouteProvider },
        timelineRef.current ?? undefined,
        currentRouteToken,
      );
    }
  }, [
    currentRouteModel,
    currentRouteProvider,
    currentRouteToken,
    drainEntry,
    queueKey,
    queuedPrompts,
    runtimeIsBusy,
    timelineRef,
  ]);

  const routeDriftHold = useMemo(() => {
    if (!hasExternalRouteDrift) return null;
    if (currentRouteUnavailable) {
      return {
        currentModel: currentRouteModel || "待确认模型",
        queuedModel: headEntry?.routeModel,
        awaitingConfirm: true,
        onContinueWithCurrentRoute,
      };
    }
    if (!currentRouteModel) return null;
    return {
      currentModel: currentRouteModel,
      queuedModel: headEntry?.routeModel,
      onContinueWithCurrentRoute,
    };
  }, [
    currentRouteModel,
    currentRouteUnavailable,
    hasExternalRouteDrift,
    headEntry?.routeModel,
    onContinueWithCurrentRoute,
  ]);

  // Auto-drain the next queued prompt when the agent settles (busy → idle),
  // and auto-unarchive archived sessions when a direct idle send transitions idle → busy.
  useEffect(() => {
    const previous = previousTurnRef.current;
    previousTurnRef.current = { queueKey, taskId, busy: runtimeIsBusy, normalCompletions };
    if (previous.queueKey !== queueKey || previous.taskId !== taskId) {
      userInterruptedRef.current = false;
      return;
    }
    const wasBusy = previous.busy;
    if (runtimeIsBusy && !wasBusy) {
      userInterruptedRef.current = false;
      void unarchiveNow();
      return;
    }
    const interrupted = userInterruptedRef.current;
    if (!runtimeIsBusy && wasBusy && interrupted) {
      userInterruptedRef.current = false;
    }
    if (hasExternalRouteDrift) return;
    if (shouldAutoDrainOnSettle({
      isBusy: runtimeIsBusy,
      wasBusy,
      queueLength: queuedPrompts.length,
      userInterrupted: interrupted,
      completedNormally: normalCompletions > previous.normalCompletions,
    })) {
      void drainEntry(queuedPrompts[0]!);
    }
  }, [
    drainEntry,
    hasExternalRouteDrift,
    normalCompletions,
    queueKey,
    queuedPrompts,
    runtimeIsBusy,
    taskId,
    unarchiveNow,
  ]);

  // 「立即发送」：空闲时照旧直接发送；回复进行中则把纯文字消息即时送达
  // agent（session.redirect，Claude Desktop 式 steering）。没送达（回合恰好
  // 结束、旧内核不支持）就留在队列里，回复结束后照常自动发送。
  const [steeringQueuedId, setSteeringQueuedId] = useState<string | null>(null);
  const [steerNotice, setSteerNotice] = useState<string | undefined>(undefined);
  const steerQueuedEntry = useCallback((entry: QueuedPromptEntry) => {
    if (!taskId || !queueKey || !canSteerQueuedEntry(entry) || steeringQueuedId) return;
    if (entry.ownerProfile && entry.ownerProfile !== ownerProfile) return;
    // H192 P0-5 / P1-5: Block immediate steer when currentRouteToken is absent (e.g. awaiting_confirm),
    // route drifted, or queue entry lacks routeToken!
    const currentUnavailable = Boolean(!currentRouteToken && (supportsRouteGuard || entry.routeToken));
    const missingToken = Boolean(supportsRouteGuard && !entry.routeToken);
    const drifted = Boolean(entry.routeToken && currentRouteToken && entry.routeToken !== currentRouteToken);
    if (hasExternalRouteDrift || currentUnavailable || missingToken || drifted) {
      setDrainError(
        currentUnavailable
          ? "当前会话模型路由尚未确认，请先完成确认后再发送。"
          : "会话模型路由已变化或尚未绑定，请先点击下方确认按钮后再发送。",
      );
      return;
    }
    setSteerNotice(undefined);
    setDrainError(undefined);
    setSteeringQueuedId(entry.id);
    void unarchiveNow();
    void redirectSession(runtimeSessionId ?? taskId, entry.text, ownerProfile)
      .then((status) => {
        if (status === "rejected") {
          setSteerNotice("这条消息没能立即送达，会在这次回复结束后自动发送。");
          return;
        }
        removeQueuedPrompt(queueKey, entry.id);
        clearPromptNoticesForQueueEntry(store, ownerProfile, taskId, entry.id);
        timelineRef.current?.();
      })
      .finally(() => setSteeringQueuedId(null));
  }, [
    currentRouteToken,
    hasExternalRouteDrift,
    ownerProfile,
    queueKey,
    redirectSession,
    runtimeSessionId,
    steeringQueuedId,
    store,
    supportsRouteGuard,
    taskId,
    timelineRef,
    unarchiveNow,
  ]);

  const onQueueSendNow = useCallback((id: string) => {
    const entry = queuedPrompts.find((item) => item.id === id);
    if (!entry || !taskId) return;
    setSteerNotice(undefined);
    setDrainError(undefined);
    if (!runtimeIsBusy) {
      void drainEntry(entry, timelineRef.current ?? undefined);
      return;
    }
    steerQueuedEntry(entry);
  }, [drainEntry, queuedPrompts, runtimeIsBusy, steerQueuedEntry, taskId, timelineRef]);

  /** Drain a queued entry directly via idle submission (never invokes session.redirect). */
  const drainQueuedEntryIdle = useCallback((id: string) => {
    if (hasExternalRouteDrift) return;
    const entry = queuedPrompts.find((item) => item.id === id);
    if (!entry || !taskId) return;
    setSteerNotice(undefined);
    setDrainError(undefined);
    void drainEntry(entry, timelineRef.current ?? undefined);
  }, [drainEntry, hasExternalRouteDrift, queuedPrompts, taskId, timelineRef]);

  useEffect(() => {
    setSteerNotice(undefined);
    setDrainError(undefined);
  }, [queueKey, taskId]);

  const onQueueEdit = useCallback((entry: QueuedPromptEntry) => {
    onPrefillQueuedEntry({ text: entry.text, attachments: entry.attachments });
    if (queueKey) removeQueuedPrompt(queueKey, entry.id);
    clearPromptNoticesForQueueEntry(store, ownerProfile, taskId, entry.id);
  }, [onPrefillQueuedEntry, ownerProfile, queueKey, store, taskId]);

  const onQueueDelete = useCallback((id: string) => {
    if (queueKey) removeQueuedPrompt(queueKey, id);
    clearPromptNoticesForQueueEntry(store, ownerProfile, taskId, id);
  }, [ownerProfile, queueKey, store, taskId]);

  const markUserInterrupted = useCallback(() => {
    userInterruptedRef.current = true;
  }, []);

  return {
    queuedPrompts,
    steeringQueuedId,
    steerNotice,
    drainError,
    routeDriftHold,
    isArchived,
    isUnarchiving,
    unarchiveError,
    unarchiveNow,
    steerQueuedEntry,
    onQueueSendNow,
    drainQueuedEntryIdle,
    onQueueEdit,
    onQueueDelete,
    markUserInterrupted,
  };
}
