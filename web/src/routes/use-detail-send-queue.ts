import { useCallback, useEffect, useRef, useState, type MutableRefObject } from "react";
import type { ComposerAttachment, ComposerSubmitPayload } from "@/components/chat/composer-types";
import {
  canSteerQueuedEntry,
  removeQueuedPrompt,
  shouldAutoDrainOnSettle,
  useQueuedPrompts,
  type QueuedPromptEntry,
} from "@/stores/composer-queue";

interface UseDetailSendQueueArgs {
  queueKey: string | null;
  taskId: string | undefined;
  ownerProfile: string | undefined;
  runtimeSessionId: string | undefined;
  runtimeIsBusy: boolean;
  normalCompletions: number;
  enabledSkillNames: string[];
  submitPayload: (
    payload: ComposerSubmitPayload,
    updateAttachment?: undefined,
    delivery?: { queued?: boolean },
  ) => Promise<void>;
  redirectSession: (sessionId: string, text: string) => Promise<"queued" | "redirected" | "rejected">;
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
  submitPayload,
  redirectSession,
  timelineRef,
  onPrefillQueuedEntry,
}: UseDetailSendQueueArgs) {
  const queuedPrompts = useQueuedPrompts(queueKey);
  const drainingRef = useRef(false);
  const previousTurnRef = useRef({ queueKey, taskId, busy: runtimeIsBusy, normalCompletions });
  const userInterruptedRef = useRef(false);

  const drainEntry = useCallback(async (entry: QueuedPromptEntry, onAccepted?: () => void) => {
    if (!taskId || !queueKey || drainingRef.current) return;
    // Guard against cross-profile auto-drain when equal session IDs exist in multiple profiles.
    if (entry.ownerProfile && entry.ownerProfile !== ownerProfile) return;
    drainingRef.current = true;
    try {
      await submitPayload({
        ...entry,
        skillCommandNames: entry.skillCommandNames ?? enabledSkillNames,
      }, undefined, { queued: true });
      onAccepted?.();
      removeQueuedPrompt(queueKey, entry.id);
    } catch (error) {
      console.error("Failed to drain queued prompt:", error);
    } finally {
      drainingRef.current = false;
    }
  }, [enabledSkillNames, ownerProfile, queueKey, submitPayload, taskId]);

  // Auto-drain the next queued prompt when the agent settles (busy → idle),
  // unless an explicit Stop just interrupted the turn.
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
    if (shouldAutoDrainOnSettle({
      isBusy: runtimeIsBusy,
      wasBusy,
      queueLength: queuedPrompts.length,
      userInterrupted: interrupted,
      completedNormally: normalCompletions > previous.normalCompletions,
    })) {
      void drainEntry(queuedPrompts[0]!);
    }
  }, [drainEntry, normalCompletions, queueKey, queuedPrompts, runtimeIsBusy, taskId]);

  // 「立即发送」：空闲时照旧直接发送；回复进行中则把纯文字消息即时送达
  // agent（session.redirect，Claude Desktop 式 steering）。没送达（回合恰好
  // 结束、旧内核不支持）就留在队列里，回复结束后照常自动发送。
  const [steeringQueuedId, setSteeringQueuedId] = useState<string | null>(null);
  const [steerNotice, setSteerNotice] = useState<string | undefined>(undefined);
  const steerQueuedEntry = useCallback((entry: QueuedPromptEntry) => {
    if (!taskId || !queueKey || !canSteerQueuedEntry(entry) || steeringQueuedId) return;
    if (entry.ownerProfile && entry.ownerProfile !== ownerProfile) return;
    setSteerNotice(undefined);
    setSteeringQueuedId(entry.id);
    void redirectSession(runtimeSessionId ?? taskId, entry.text)
      .then((status) => {
        if (status === "rejected") {
          setSteerNotice("这条消息没能立即送达，会在这次回复结束后自动发送。");
          return;
        }
        removeQueuedPrompt(queueKey, entry.id);
        timelineRef.current?.();
      })
      .finally(() => setSteeringQueuedId(null));
  }, [ownerProfile, queueKey, redirectSession, runtimeSessionId, steeringQueuedId, taskId, timelineRef]);

  const onQueueSendNow = useCallback((id: string) => {
    const entry = queuedPrompts.find((item) => item.id === id);
    if (!entry || !taskId) return;
    setSteerNotice(undefined);
    if (!runtimeIsBusy) {
      void drainEntry(entry, timelineRef.current ?? undefined);
      return;
    }
    steerQueuedEntry(entry);
  }, [drainEntry, queuedPrompts, runtimeIsBusy, steerQueuedEntry, taskId, timelineRef]);

  useEffect(() => {
    setSteerNotice(undefined);
  }, [queueKey, taskId]);

  const onQueueEdit = useCallback((entry: QueuedPromptEntry) => {
    onPrefillQueuedEntry({ text: entry.text, attachments: entry.attachments });
    if (queueKey) removeQueuedPrompt(queueKey, entry.id);
  }, [onPrefillQueuedEntry, queueKey]);

  const onQueueDelete = useCallback((id: string) => {
    if (queueKey) removeQueuedPrompt(queueKey, id);
  }, [queueKey]);

  const markUserInterrupted = useCallback(() => {
    userInterruptedRef.current = true;
  }, []);

  return {
    queuedPrompts,
    steeringQueuedId,
    steerNotice,
    steerQueuedEntry,
    onQueueSendNow,
    onQueueEdit,
    onQueueDelete,
    markUserInterrupted,
  };
}
