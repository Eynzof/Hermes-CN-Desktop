import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PendingRouteView } from "@hermes/protocol";
import type { ChatMessage } from "@/components/chat/chat-types";
import type { RetryModelSwitchAction } from "@/components/chat/timeline/retry-model-switch-button";
import { humanizeGatewayError } from "@/lib/gateway-result";
import type { ChatSessionRuntime } from "@/stores/chat";
import type { QueuedPromptEntry } from "@/stores/composer-queue";
import { STOP_WAIT_MS } from "@/stores/stopping-turn";

const DEFAULT_SETTLE_TIMEOUT_MS = STOP_WAIT_MS;

export interface UseRetryModelSwitchArgs {
  sessionId: string | undefined;
  restSessionId: string | undefined;
  runtimeSessionId: string | undefined;
  ownerProfile: string;
  runtime: ChatSessionRuntime;
  runtimeIsBusy: boolean;
  pendingRoute: PendingRouteView | null | undefined;
  activeRouteModel?: string;
  chatMessages: readonly ChatMessage[];
  queuedPrompts: readonly QueuedPromptEntry[];
  settleTimeoutMs?: number;
  interruptSession: (sessionId: string, ownerProfile?: string) => Promise<void>;
  /** Drain the head queued prompt once idle (MUST NOT call redirectSession). */
  onDrainQueuedPrompt: (entryId: string) => void;
  /** Re-send the unanswered user prompt once idle when the interrupted turn produced zero text & zero tools. */
  onResendLastPrompt: () => boolean | void | Promise<boolean | void>;
  appendNotice: (params: {
    sessionId: string;
    text: string;
    level?: "info" | "warning" | "error" | "system";
  }) => void;
}

export interface UseRetryModelSwitchResult {
  isSwitching: boolean;
  action: RetryModelSwitchAction | undefined;
}

interface ActiveRetrySwitch {
  attemptId: number;
  scopeKey: string;
  targetSessionId: string;
  targetModel: string;
  interruptedAssistantId: string | undefined;
  normalCompletionCountAtClick: number;
  hadSideEffectsAtClick: boolean;
  interruptSettled: boolean;
  timeoutId: ReturnType<typeof setTimeout> | null;
}

function buildScopeKey(ownerProfile: string, sessionId: string | undefined): string {
  return `${ownerProfile}\0${sessionId ?? ""}`;
}

function isTargetRouteConfirmed(
  targetModel: string,
  pendingRoute: PendingRouteView | null | undefined,
  activeRouteModel: string | undefined,
): boolean {
  const want = targetModel.trim();
  if (!want) return false;
  if (pendingRoute) {
    return pendingRoute.state === "queued" && pendingRoute.model.trim() === want;
  }
  return activeRouteModel?.trim() === want;
}

function didTurnAdvancePastInterrupt(
  active: ActiveRetrySwitch,
  runtime: ChatSessionRuntime,
): boolean {
  if ((runtime.normalCompletionCount ?? 0) > active.normalCompletionCountAtClick) {
    return true;
  }
  if (
    active.interruptedAssistantId &&
    runtime.activeAssistantId &&
    runtime.activeAssistantId !== active.interruptedAssistantId
  ) {
    return true;
  }
  return false;
}

/**
 * True when the currently interrupted turn already produced visible assistant text,
 * images, MoA references, or executed/started any tool call. In all such cases we
 * MUST NOT auto-resend the user prompt (prevents duplicate tool side effects).
 */
export function hasInterruptedTurnSideEffects(
  runtime: ChatSessionRuntime,
  chatMessages: readonly ChatMessage[],
): boolean {
  const activeRuntimeAssistant =
    (runtime.activeAssistantId
      ? runtime.messages.find((msg) => msg.id === runtime.activeAssistantId)
      : undefined) ??
    [...runtime.messages]
      .reverse()
      .find((msg) => msg.role === "assistant" && msg.status === "streaming");

  if (activeRuntimeAssistant) {
    for (const part of activeRuntimeAssistant.parts) {
      if (part.type === "tool" || part.type === "image" || part.type === "moa_reference") {
        return true;
      }
      if (part.type === "text" && part.text.trim().length > 0) {
        return true;
      }
    }
  }

  // Also inspect merged chat messages after the latest user prompt to catch
  // persisted tool/text outputs after a mid-turn reconnect.
  let lastUserIndex = -1;
  for (let i = chatMessages.length - 1; i >= 0; i -= 1) {
    if (chatMessages[i]?.role === "user") {
      lastUserIndex = i;
      break;
    }
  }
  const trailing = lastUserIndex >= 0 ? chatMessages.slice(lastUserIndex + 1) : chatMessages;
  for (const msg of trailing) {
    if (msg.role === "tool") return true;
    if (msg.role !== "assistant") continue;
    if (msg.tools?.length || msg.images?.length) return true;
    if (msg.text && msg.text.trim().length > 0) return true;
    if (
      msg.blocks?.some(
        (block) =>
          block.type === "tool" ||
          block.type === "image" ||
          block.type === "moa_reference" ||
          (block.type === "text" && block.text.trim().length > 0),
      )
    ) {
      return true;
    }
  }
  return false;
}

export function useRetryModelSwitch({
  sessionId,
  restSessionId,
  runtimeSessionId,
  ownerProfile,
  runtime,
  runtimeIsBusy,
  pendingRoute,
  activeRouteModel,
  chatMessages,
  queuedPrompts,
  settleTimeoutMs = DEFAULT_SETTLE_TIMEOUT_MS,
  interruptSession,
  onDrainQueuedPrompt,
  onResendLastPrompt,
  appendNotice,
}: UseRetryModelSwitchArgs): UseRetryModelSwitchResult {
  const [isSwitching, setIsSwitching] = useState(false);
  const [activeTargetModel, setActiveTargetModel] = useState<string | null>(null);
  const pendingSwitchRef = useRef<ActiveRetrySwitch | null>(null);
  const attemptSeqRef = useRef(0);
  const mountedRef = useRef(true);

  const scopeKey = buildScopeKey(ownerProfile, restSessionId ?? sessionId);
  const latestRef = useRef({
    scopeKey,
    runtime,
    runtimeIsBusy,
    pendingRoute,
    activeRouteModel,
    chatMessages,
    queuedPrompts,
    onDrainQueuedPrompt,
    onResendLastPrompt,
    appendNotice,
  });
  latestRef.current = {
    scopeKey,
    runtime,
    runtimeIsBusy,
    pendingRoute,
    activeRouteModel,
    chatMessages,
    queuedPrompts,
    onDrainQueuedPrompt,
    onResendLastPrompt,
    appendNotice,
  };

  const clearPendingSwitch = useCallback((resetState: boolean) => {
    const active = pendingSwitchRef.current;
    if (active?.timeoutId !== null && active?.timeoutId !== undefined) {
      clearTimeout(active.timeoutId);
    }
    pendingSwitchRef.current = null;
    if (resetState && mountedRef.current) {
      setIsSwitching(false);
      setActiveTargetModel(null);
    }
  }, []);

  const failSettleTimeout = useCallback(
    (active: ActiveRetrySwitch) => {
      if (!mountedRef.current || pendingSwitchRef.current?.attemptId !== active.attemptId) return;
      clearPendingSwitch(true);
      latestRef.current.appendNotice({
        sessionId: active.targetSessionId,
        text: "中断当前重试超时，请稍候确认会话状态后再试。",
        level: "error",
      });
    },
    [clearPendingSwitch],
  );

  const completeAfterSettle = useCallback(
    (active: ActiveRetrySwitch) => {
      if (!mountedRef.current) return;
      if (pendingSwitchRef.current?.attemptId !== active.attemptId) return;
      const latest = latestRef.current;
      if (latest.scopeKey !== active.scopeKey) {
        clearPendingSwitch(true);
        return;
      }
      clearPendingSwitch(true);

      // Re-verify the authoritative/pending route after settle: if Core refused the
      // deferred pick (falling back to the old model) or downgraded it to awaiting_confirm,
      // exit silently and let the route-refusal / confirmation UI take over.
      if (!isTargetRouteConfirmed(active.targetModel, latest.pendingRoute, latest.activeRouteModel)) {
        return;
      }

      const headQueued = latest.queuedPrompts[0];
      if (headQueued) {
        latest.onDrainQueuedPrompt(headQueued.id);
        return;
      }

      const hasSideEffects =
        active.hadSideEffectsAtClick ||
        hasInterruptedTurnSideEffects(latest.runtime, latest.chatMessages);
      if (hasSideEffects) {
        latest.appendNotice({
          sessionId: active.targetSessionId,
          text: `已中断重试并切换为 ${active.targetModel}，可直接继续发送。`,
          level: "info",
        });
        return;
      }

      void Promise.resolve(latest.onResendLastPrompt())
        .then((sent) => {
          if (sent === false && mountedRef.current && latestRef.current.scopeKey === active.scopeKey) {
            latestRef.current.appendNotice({
              sessionId: active.targetSessionId,
              text: `已中断重试并切换为 ${active.targetModel}，可直接继续发送。`,
              level: "info",
            });
          }
        })
        .catch((error) => {
          if (mountedRef.current && latestRef.current.scopeKey === active.scopeKey) {
            latestRef.current.appendNotice({
              sessionId: active.targetSessionId,
              text: `自动使用新模型重发失败：${humanizeGatewayError(error)}`,
              level: "error",
            });
          }
        });
    },
    [clearPendingSwitch],
  );

  const evaluateActiveSwitch = useCallback(
    (active: ActiveRetrySwitch) => {
      if (!mountedRef.current || pendingSwitchRef.current?.attemptId !== active.attemptId) return;
      const latest = latestRef.current;
      if (latest.scopeKey !== active.scopeKey) {
        clearPendingSwitch(true);
        return;
      }
      if (didTurnAdvancePastInterrupt(active, latest.runtime)) {
        clearPendingSwitch(true);
        return;
      }
      if (!active.interruptSettled || latest.runtimeIsBusy) return;
      // STOP_WAIT_MS fallback sets streamStatus="idle" while leaving interrupted=true
      // (and activeAssistantId set): treat it as an interrupt timeout rather than clean settle.
      if (latest.runtime.interrupted) {
        failSettleTimeout(active);
        return;
      }
      if (!latest.runtime.activeAssistantId) {
        completeAfterSettle(active);
      }
    },
    [clearPendingSwitch, completeAfterSettle, failSettleTimeout],
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearPendingSwitch(false);
    };
  }, [clearPendingSwitch]);

  useEffect(() => {
    const active = pendingSwitchRef.current;
    if (active && active.scopeKey !== scopeKey) {
      clearPendingSwitch(true);
    }
  }, [clearPendingSwitch, scopeKey]);

  useEffect(() => {
    const active = pendingSwitchRef.current;
    if (!active) return;
    evaluateActiveSwitch(active);
  }, [
    evaluateActiveSwitch,
    runtime.activeAssistantId,
    runtime.interrupted,
    runtime.normalCompletionCount,
    runtimeIsBusy,
    scopeKey,
  ]);

  const confirmedPendingModel =
    pendingRoute && pendingRoute.state !== "awaiting_confirm"
      ? pendingRoute.model.trim() || undefined
      : undefined;
  const canStart = Boolean(
    runtimeIsBusy && runtime.retryWait && confirmedPendingModel && (runtimeSessionId ?? sessionId),
  );

  const onInterruptAndSwitch = useCallback(async () => {
    if (pendingSwitchRef.current !== null) return;
    const targetSessionId = runtimeSessionId ?? sessionId;
    if (!canStart || !targetSessionId || !confirmedPendingModel) return;

    const attemptId = (attemptSeqRef.current += 1);
    const hadSideEffectsAtClick = hasInterruptedTurnSideEffects(runtime, chatMessages);
    const active: ActiveRetrySwitch = {
      attemptId,
      scopeKey,
      targetSessionId,
      targetModel: confirmedPendingModel,
      interruptedAssistantId: runtime.activeAssistantId,
      normalCompletionCountAtClick: runtime.normalCompletionCount ?? 0,
      hadSideEffectsAtClick,
      interruptSettled: false,
      timeoutId: null,
    };
    active.timeoutId = setTimeout(() => {
      failSettleTimeout(active);
    }, settleTimeoutMs);
    pendingSwitchRef.current = active;
    setIsSwitching(true);
    setActiveTargetModel(confirmedPendingModel);

    try {
      // Strictly call interruptSession (never redirectSession, which stays on the failing model)
      // and intentionally keep sendQueue unlocked + pendingRoute intact.
      await interruptSession(targetSessionId, ownerProfile);
    } catch (error) {
      if (mountedRef.current && pendingSwitchRef.current?.attemptId === attemptId) {
        clearPendingSwitch(true);
        latestRef.current.appendNotice({
          sessionId: targetSessionId,
          text: `中断并切换模型失败：${humanizeGatewayError(error)}`,
          level: "error",
        });
      }
      return;
    }

    if (!mountedRef.current || pendingSwitchRef.current?.attemptId !== attemptId) return;
    active.interruptSettled = true;
    evaluateActiveSwitch(active);
  }, [
    canStart,
    chatMessages,
    clearPendingSwitch,
    confirmedPendingModel,
    evaluateActiveSwitch,
    failSettleTimeout,
    interruptSession,
    ownerProfile,
    runtime,
    runtimeSessionId,
    scopeKey,
    sessionId,
    settleTimeoutMs,
  ]);

  const effectivePendingModel = isSwitching ? (activeTargetModel ?? confirmedPendingModel) : confirmedPendingModel;
  const action = useMemo<RetryModelSwitchAction | undefined>(() => {
    if (!effectivePendingModel || (!canStart && !isSwitching)) return undefined;
    return {
      pendingModel: effectivePendingModel,
      switching: isSwitching,
      onInterruptAndSwitch,
    };
  }, [canStart, effectivePendingModel, isSwitching, onInterruptAndSwitch]);

  return {
    isSwitching,
    action,
  };
}
