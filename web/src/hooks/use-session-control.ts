import { useCallback, useEffect, useRef, useState } from "react";
import { useAtomValue } from "jotai";
import type { GatewayEvent } from "@hermes/protocol";
import { getGatewayClient } from "@/lib/gateway-client";
import { humanizeGatewayError } from "@/lib/gateway-result";
import { resolvePersistentSessionId } from "@/lib/session-map";
import { launchProfile } from "@/lib/session-profile";
import {
  isControlMethodUnsupportedError,
  isSessionControlEmpty,
  normalizeSessionControlSnapshot,
  requestSessionControlAction,
  requestSessionControlRead,
  requestSetLoopCadence,
  type CadenceOptionKey,
  type SessionControlAction,
  type SessionControlArgs,
  type SessionControlSnapshot,
} from "@/lib/session-control-rpc";
import { gwConnectionAtom } from "@/stores/chat";

export interface SessionControlDispatchSend {
  sessionId: string;
  message: string;
  display?: string | null;
}

export interface UseSessionControlOptions {
  sessionId?: string | null;
  ownerProfile?: string | null;
  enabled?: boolean;
  /**
   * Called when Core returns `dispatch: { type: "send", message }` (e.g. `goal.resume`)
   * so the host composer submits or queues the continuation prompt into the live session.
   */
  onDispatchSend?: (
    dispatch: SessionControlDispatchSend,
  ) => void | { feedback?: string } | Promise<void | { feedback?: string }>;
}

export interface SessionControlController {
  scopeKey: string;
  snapshot: SessionControlSnapshot | null;
  hasControl: boolean;
  loading: boolean;
  busyAction: string | null;
  error: string | null;
  feedback: string | null;
  unsupported: boolean;
  pauseGoal: () => Promise<boolean>;
  resumeGoal: () => Promise<boolean>;
  clearGoal: () => Promise<boolean>;
  unwaitGoal: () => Promise<boolean>;
  addSubgoal: (text: string) => Promise<boolean>;
  removeSubgoal: (index1Based: number) => Promise<boolean>;
  clearSubgoals: () => Promise<boolean>;
  pauseLoop: () => Promise<boolean>;
  resumeLoop: () => Promise<boolean>;
  stopLoop: () => Promise<boolean>;
  pauseHeartbeat: () => Promise<boolean>;
  resumeHeartbeat: () => Promise<boolean>;
  clearHeartbeat: () => Promise<boolean>;
  setCadence: (mode: CadenceOptionKey) => Promise<boolean>;
  refresh: () => Promise<void>;
  dismissFeedback: () => void;
  clearError: () => void;
}

const MAX_CACHE_ENTRIES = 64;
const snapshotCache = new Map<string, SessionControlSnapshot>();

function scopeKeyFor(sessionId: string | null | undefined, ownerProfile: string | null | undefined): string {
  const sid = sessionId?.trim();
  if (!sid) return "";
  const owner = ownerProfile?.trim() || launchProfile();
  return `${owner}\0${sid}`;
}

function writeSnapshotCache(key: string, snapshot: SessionControlSnapshot): void {
  if (!key) return;
  if (snapshotCache.has(key)) snapshotCache.delete(key);
  snapshotCache.set(key, snapshot);
  while (snapshotCache.size > MAX_CACHE_ENTRIES) {
    const oldest = snapshotCache.keys().next().value;
    if (oldest === undefined) break;
    snapshotCache.delete(oldest);
  }
}

function sameSnapshot(a: SessionControlSnapshot | null, b: SessionControlSnapshot | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (a.revision !== b.revision || a.updated_at !== b.updated_at) return false;
  return Boolean(a.goal) === Boolean(b.goal) &&
    Boolean(a.loop) === Boolean(b.loop) &&
    Boolean(a.heartbeat) === Boolean(b.heartbeat);
}

function eventBelongsToSession(
  event: GatewayEvent,
  sessionId: string,
  ownerProfile: string,
  client: ReturnType<typeof getGatewayClient>,
): boolean {
  const eventSid = typeof event.session_id === "string" ? event.session_id.trim() : "";
  if (!eventSid) return false;

  const sameId =
    eventSid === sessionId ||
    Boolean(
      resolvePersistentSessionId(eventSid) &&
        resolvePersistentSessionId(eventSid) === resolvePersistentSessionId(sessionId),
    );
  if (!sameId) return false;

  const meta = event as GatewayEvent & {
    profile?: unknown;
    replay_epoch?: unknown;
    subscription_id?: unknown;
  };
  const eventProfile = typeof meta.profile === "string" ? meta.profile.trim() : "";
  if (eventProfile && eventProfile !== ownerProfile) return false;

  const replayEpoch = typeof meta.replay_epoch === "string" ? meta.replay_epoch : undefined;
  const subscriptionId = typeof meta.subscription_id === "string" ? meta.subscription_id : undefined;

  if (client.isForeignEventForProfile?.(eventSid, ownerProfile, replayEpoch, subscriptionId)) {
    return false;
  }
  const resolvedProfile = client.resolveEventProfile?.(eventSid, replayEpoch, subscriptionId);
  if (resolvedProfile && resolvedProfile !== ownerProfile) return false;

  return true;
}

const ACTION_FEEDBACK: Readonly<Record<SessionControlAction, string>> = {
  "goal.pause": "已暂停长期目标推进",
  "goal.resume": "已恢复长期目标推进",
  "goal.clear": "已停止并清除长期目标",
  "goal.unwait": "已解除等待条件",
  "subgoal.add": "已新增子目标",
  "subgoal.remove": "已删除子目标",
  "subgoal.clear": "已清空子目标列表",
  "loop.pause": "已暂停会话循环",
  "loop.resume": "已恢复会话循环",
  "loop.stop": "已停止会话循环",
  "heartbeat.pause": "已暂停心跳唤醒",
  "heartbeat.resume": "已恢复心跳唤醒",
  "heartbeat.clear": "已关闭心跳唤醒",
};

const CADENCE_LABEL: Readonly<Record<CadenceOptionKey, string>> = {
  off: "关闭",
  "60": "1 分钟",
  "300": "5 分钟",
  "900": "15 分钟",
  "1800": "30 分钟",
  self_paced: "自适应",
};

export function __resetSessionControlCacheForTests(): void {
  snapshotCache.clear();
}

export function useSessionControl({
  sessionId,
  ownerProfile,
  enabled = true,
  onDispatchSend,
}: UseSessionControlOptions): SessionControlController {
  const connectionState = useAtomValue(gwConnectionAtom);
  const cleanSessionId = enabled ? (sessionId?.trim() || "") : "";
  const effectiveOwner = ownerProfile?.trim() || launchProfile();
  const scopeKey = scopeKeyFor(cleanSessionId, effectiveOwner);

  const [activeScopeKey, setActiveScopeKey] = useState(scopeKey);
  const [snapshot, setSnapshot] = useState<SessionControlSnapshot | null>(() =>
    scopeKey ? (snapshotCache.get(scopeKey) ?? null) : null,
  );
  const [loading, setLoading] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [unsupported, setUnsupported] = useState(false);

  const scopeEpochRef = useRef(0);
  const mutationSeqRef = useRef(0);
  const activeScopeKeyRef = useRef(scopeKey);
  const snapshotRef = useRef(snapshot);
  const busyActionRef = useRef<string | null>(busyAction);
  const onDispatchSendRef = useRef(onDispatchSend);
  const mountedRef = useRef(true);

  snapshotRef.current = snapshot;
  onDispatchSendRef.current = onDispatchSend;

  // Synchronous scope reset on session/profile switch so a previous session's
  // goal/loop bar never lingers for even one frame and late RPC responses drop cleanly.
  if (scopeKey !== activeScopeKey) {
    setActiveScopeKey(scopeKey);
    activeScopeKeyRef.current = scopeKey;
    scopeEpochRef.current += 1;
    mutationSeqRef.current += 1;
    busyActionRef.current = null;
    const cached = scopeKey ? (snapshotCache.get(scopeKey) ?? null) : null;
    snapshotRef.current = cached;
    setSnapshot(cached);
    setLoading(false);
    setBusyAction(null);
    setError(null);
    setFeedback(null);
    setUnsupported(false);
  }

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Auto-dismiss transient success feedback after 4s; keep errors until explicitly dismissed or retried.
  useEffect(() => {
    if (!feedback) return;
    const timer = window.setTimeout(() => {
      setFeedback((curr) => (curr === feedback ? null : curr));
    }, 4_000);
    return () => window.clearTimeout(timer);
  }, [feedback]);

  const applySnapshot = useCallback((targetScopeKey: string, next: SessionControlSnapshot) => {
    writeSnapshotCache(targetScopeKey, next);
    if (!mountedRef.current || activeScopeKeyRef.current !== targetScopeKey) return;
    setSnapshot((prev) => (sameSnapshot(prev, next) ? prev : next));
  }, []);

  const refresh = useCallback(async () => {
    if (!cleanSessionId || !scopeKey || connectionState !== "open") return;
    const epoch = scopeEpochRef.current;
    const readMutationSeq = mutationSeqRef.current;
    setLoading(true);
    try {
      const next = await requestSessionControlRead(cleanSessionId, effectiveOwner);
      if (
        !mountedRef.current ||
        scopeEpochRef.current !== epoch ||
        mutationSeqRef.current !== readMutationSeq
      ) {
        return;
      }
      setUnsupported(false);
      applySnapshot(scopeKey, next);
    } catch (err) {
      if (!mountedRef.current || scopeEpochRef.current !== epoch) return;
      if (isControlMethodUnsupportedError(err)) {
        setUnsupported(true);
      }
      // Initial/background read errors stay silent so normal chats without automation never show noise.
    } finally {
      if (mountedRef.current && scopeEpochRef.current === epoch) {
        setLoading(false);
      }
    }
  }, [applySnapshot, cleanSessionId, connectionState, effectiveOwner, scopeKey]);

  // Trigger initial read on session attach and resync whenever the gateway reconnects.
  useEffect(() => {
    if (!cleanSessionId || !scopeKey || connectionState !== "open") return;
    void refresh();
  }, [cleanSessionId, connectionState, refresh, scopeKey]);

  // Real-time `session.control.update` push subscription with strict session & profile isolation.
  useEffect(() => {
    if (!cleanSessionId || !scopeKey) return;
    let client: ReturnType<typeof getGatewayClient>;
    try {
      client = getGatewayClient();
    } catch {
      return;
    }
    if (typeof client?.on !== "function") return;
    const targetScopeKey = scopeKey;
    const unsubscribe = client.on("session.control.update", (event) => {
      if (!eventBelongsToSession(event, cleanSessionId, effectiveOwner, client)) return;
      const parsed = normalizeSessionControlSnapshot(event.payload);
      if (!parsed) return;
      mutationSeqRef.current += 1;
      applySnapshot(targetScopeKey, parsed);
    });
    return unsubscribe;
  }, [applySnapshot, cleanSessionId, effectiveOwner, scopeKey]);

  const runAction = useCallback(
    async (
      action: SessionControlAction,
      args?: SessionControlArgs | null,
      customFeedback?: string,
    ): Promise<boolean> => {
      if (!cleanSessionId || !scopeKey || busyActionRef.current) return false;
      const epoch = scopeEpochRef.current;
      const targetScopeKey = scopeKey;
      // Lock synchronously so same-frame double clicks cannot fire duplicate RPCs.
      busyActionRef.current = action;
      setBusyAction(action);
      setError(null);
      try {
        const result = await requestSessionControlAction(
          cleanSessionId,
          action,
          args,
          effectiveOwner,
        );
        if (!mountedRef.current || scopeEpochRef.current !== epoch) return false;
        mutationSeqRef.current += 1;
        applySnapshot(targetScopeKey, result.control);

        let resolvedFeedback = customFeedback ?? ACTION_FEEDBACK[action];
        const dispatchMsg = result.dispatch.message?.trim();
        if (result.dispatch.type === "send" && dispatchMsg && onDispatchSendRef.current) {
          const sendOutcome = await onDispatchSendRef.current({
            sessionId: cleanSessionId,
            message: dispatchMsg,
            display: result.dispatch.display,
          });
          if (!mountedRef.current || scopeEpochRef.current !== epoch) return false;
          if (sendOutcome && typeof sendOutcome.feedback === "string" && sendOutcome.feedback.trim()) {
            resolvedFeedback = sendOutcome.feedback.trim();
          }
        }
        setFeedback(resolvedFeedback);
        return true;
      } catch (err) {
        if (!mountedRef.current || scopeEpochRef.current !== epoch) return false;
        if (isControlMethodUnsupportedError(err)) {
          setUnsupported(true);
          setError("当前内核版本暂不支持目标与循环控制操作");
        } else {
          setError(humanizeGatewayError(err));
        }
        return false;
      } finally {
        if (scopeEpochRef.current === epoch) {
          busyActionRef.current = null;
          if (mountedRef.current) {
            setBusyAction(null);
          }
        }
      }
    },
    [applySnapshot, cleanSessionId, effectiveOwner, scopeKey],
  );

  const setCadence = useCallback(
    async (mode: CadenceOptionKey): Promise<boolean> => {
      if (!cleanSessionId || !scopeKey || busyActionRef.current) return false;
      const epoch = scopeEpochRef.current;
      const targetScopeKey = scopeKey;
      const lockKey = `cadence.${mode}`;
      busyActionRef.current = lockKey;
      setBusyAction(lockKey);
      setError(null);
      try {
        const result = await requestSetLoopCadence(
          cleanSessionId,
          mode,
          snapshotRef.current,
          effectiveOwner,
        );
        if (!mountedRef.current || scopeEpochRef.current !== epoch) return false;
        mutationSeqRef.current += 1;
        applySnapshot(targetScopeKey, result.control);
        setFeedback(
          mode === "off"
            ? "已关闭周期唤醒"
            : `循环节拍已设为 ${CADENCE_LABEL[mode]}`,
        );
        return true;
      } catch (err) {
        if (!mountedRef.current || scopeEpochRef.current !== epoch) return false;
        setError(humanizeGatewayError(err));
        return false;
      } finally {
        if (scopeEpochRef.current === epoch) {
          busyActionRef.current = null;
          if (mountedRef.current) {
            setBusyAction(null);
          }
        }
      }
    },
    [applySnapshot, cleanSessionId, effectiveOwner, scopeKey],
  );

  const pauseGoal = useCallback(() => runAction("goal.pause"), [runAction]);
  const resumeGoal = useCallback(() => runAction("goal.resume"), [runAction]);
  const clearGoal = useCallback(() => runAction("goal.clear"), [runAction]);
  const unwaitGoal = useCallback(() => runAction("goal.unwait"), [runAction]);
  const addSubgoal = useCallback(
    (text: string) => {
      const clean = text.trim();
      return runAction("subgoal.add", { text: clean }, clean ? `已新增子目标：${clean}` : undefined);
    },
    [runAction],
  );
  const removeSubgoal = useCallback(
    (index1Based: number) => runAction("subgoal.remove", { index: index1Based }),
    [runAction],
  );
  const clearSubgoals = useCallback(() => runAction("subgoal.clear"), [runAction]);
  const pauseLoop = useCallback(() => runAction("loop.pause"), [runAction]);
  const resumeLoop = useCallback(() => runAction("loop.resume"), [runAction]);
  const stopLoop = useCallback(() => runAction("loop.stop"), [runAction]);
  const pauseHeartbeat = useCallback(() => runAction("heartbeat.pause"), [runAction]);
  const resumeHeartbeat = useCallback(() => runAction("heartbeat.resume"), [runAction]);
  const clearHeartbeat = useCallback(() => runAction("heartbeat.clear"), [runAction]);
  const dismissFeedback = useCallback(() => setFeedback(null), []);
  const clearError = useCallback(() => setError(null), []);

  const hasControl = !unsupported && !isSessionControlEmpty(snapshot);

  return {
    scopeKey,
    snapshot,
    hasControl,
    loading,
    busyAction,
    error,
    feedback,
    unsupported,
    pauseGoal,
    resumeGoal,
    clearGoal,
    unwaitGoal,
    addSubgoal,
    removeSubgoal,
    clearSubgoals,
    pauseLoop,
    resumeLoop,
    stopLoop,
    pauseHeartbeat,
    resumeHeartbeat,
    clearHeartbeat,
    setCadence,
    refresh,
    dismissFeedback,
    clearError,
  };
}
