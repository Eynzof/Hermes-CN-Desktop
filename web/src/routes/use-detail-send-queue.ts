import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
import { useStore } from "jotai";
import type { ComposerAttachment, ComposerSubmitPayload } from "@/components/chat/composer-types";
import { humanizeGatewayError } from "@/lib/gateway-result";
import { RouteMismatchError } from "@/lib/session-route";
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
  submitPayload,
  redirectSession,
  timelineRef,
  onPrefillQueuedEntry,
}: UseDetailSendQueueArgs) {
  const store = useStore();
  const queuedPrompts = useQueuedPrompts(queueKey);
  const drainingRef = useRef(false);
  const previousTurnRef = useRef({ queueKey, taskId, busy: runtimeIsBusy, normalCompletions });
  const userInterruptedRef = useRef(false);
  const [drainError, setDrainError] = useState<string | undefined>(undefined);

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
  }, [currentRouteToken, enabledSkillNames, ownerProfile, queueKey, store, submitPayload, supportsRouteGuard, taskId]);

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
  // unless an explicit Stop interrupted the turn or external route drift paused the queue.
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
  }, [drainEntry, hasExternalRouteDrift, normalCompletions, queueKey, queuedPrompts, runtimeIsBusy, taskId]);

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
    steerQueuedEntry,
    onQueueSendNow,
    onQueueEdit,
    onQueueDelete,
    markUserInterrupted,
  };
}
