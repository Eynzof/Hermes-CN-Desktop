import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  captureConnectionFence,
  isConnectionFenceValid,
  isConnectionTransitioning,
  type BackendConnectionFence,
} from "@/lib/connection-fence";

/** Delayed archive undo countdown window (4000 ms). */
export const ARCHIVE_COUNTDOWN_MS = 4_000;

/** Matches `--h-duration-slow` (220 ms) for smooth grid-row height collapse. */
export const ARCHIVE_COLLAPSE_MS = 220;

const COUNTDOWN_TICK_MS = 250;

export type PendingArchivePhase = "countdown" | "collapsing";

export interface PendingArchiveEntry {
  sessionId: string;
  startedAt: number;
  durationMs: number;
  phase: PendingArchivePhase;
  /** Whole remaining seconds shown in the tray (`4` -> `1`). */
  remainingSec: number;
  /** Backend connection fence captured when the user queued the archive. */
  fence?: BackendConnectionFence;
}

export interface PendingArchiveCommitMeta {
  /** True when flushed eagerly during component unmount or page unload. */
  fromFlush: boolean;
}

export interface UsePendingArchiveQueueOptions {
  /** Invoked once the countdown + collapse finishes (or on unmount/unload flush). */
  onCommit: (sessionId: string, meta: PendingArchiveCommitMeta) => void;
  /** Currently known non-archived session ids; rows removed externally are pruned without duplicate commits. */
  liveSessionIds?: ReadonlySet<string>;
  /** Override countdown duration (defaults to `ARCHIVE_COUNTDOWN_MS` = 4000 ms). */
  durationMs?: number;
  /** Override collapse transition duration (defaults to `ARCHIVE_COLLAPSE_MS` = 220 ms). */
  collapseMs?: number;
}

export interface PendingArchiveQueue {
  pendingById: ReadonlyMap<string, PendingArchiveEntry>;
  pendingIds: ReadonlySet<string>;
  scheduleArchive: (sessionId: string) => void;
  commitArchiveNow: (sessionId: string) => boolean;
  cancelArchive: (sessionId: string) => boolean;
  cancelLatestArchive: () => boolean;
  flushAllPending: () => void;
}

interface SessionTimers {
  countdown?: number;
  collapse?: number;
}

function computeRemainingSec(startedAt: number, durationMs: number, now: number): number {
  const remainingMs = Math.max(0, startedAt + durationMs - now);
  return Math.max(1, Math.ceil(remainingMs / 1000));
}

function clearSessionTimers(timers: SessionTimers | undefined): void {
  if (!timers) return;
  if (timers.countdown !== undefined) window.clearTimeout(timers.countdown);
  if (timers.collapse !== undefined) window.clearTimeout(timers.collapse);
}

/**
 * Manages independent per-session delayed archive countdowns for sidebar rows:
 * - Zero backend mutations during the countdown window;
 * - Cancelling restores the row losslessly with zero side effects;
 * - Multiple sessions count down independently without interfering;
 * - Expiring transitions through a smooth height-collapse phase before committing;
 * - Unmount / page unload flushes remaining un-cancelled entries idempotently;
 * - Drops queued entries without committing if the backend connection transitions.
 */
export function usePendingArchiveQueue({
  onCommit,
  liveSessionIds,
  durationMs = ARCHIVE_COUNTDOWN_MS,
  collapseMs = ARCHIVE_COLLAPSE_MS,
}: UsePendingArchiveQueueOptions): PendingArchiveQueue {
  const [pendingById, setPendingById] = useState<Map<string, PendingArchiveEntry>>(() => new Map());

  const pendingRef = useRef<Map<string, PendingArchiveEntry>>(new Map());
  const timersRef = useRef<Map<string, SessionTimers>>(new Map());
  const committedRef = useRef<Set<string>>(new Set());
  const onCommitRef = useRef(onCommit);
  onCommitRef.current = onCommit;

  const publish = useCallback(() => {
    setPendingById(new Map(pendingRef.current));
  }, []);

  const commitNow = useCallback(
    (sessionId: string, fromFlush: boolean) => {
      const existing = pendingRef.current.get(sessionId);
      if (!existing) return;
      clearSessionTimers(timersRef.current.get(sessionId));
      timersRef.current.delete(sessionId);
      pendingRef.current.delete(sessionId);

      if (!isConnectionFenceValid(existing.fence, { checkAttachmentGen: true })) {
        if (!fromFlush) publish();
        return;
      }

      if (committedRef.current.has(sessionId)) {
        if (!fromFlush) publish();
        return;
      }
      committedRef.current.add(sessionId);
      if (!fromFlush) publish();
      onCommitRef.current(sessionId, { fromFlush });
    },
    [publish],
  );

  const scheduleArchive = useCallback(
    (sessionId: string) => {
      const cleanId = sessionId.trim();
      if (!cleanId || pendingRef.current.has(cleanId) || isConnectionTransitioning()) return;

      const fence = captureConnectionFence();
      if (!isConnectionFenceValid(fence, { checkAttachmentGen: true })) return;

      committedRef.current.delete(cleanId);
      const startedAt = Date.now();
      const entry: PendingArchiveEntry = {
        sessionId: cleanId,
        startedAt,
        durationMs,
        phase: "countdown",
        remainingSec: computeRemainingSec(startedAt, durationMs, startedAt),
        fence,
      };
      pendingRef.current.set(cleanId, entry);

      const timers: SessionTimers = {};
      timers.countdown = window.setTimeout(() => {
        const current = pendingRef.current.get(cleanId);
        if (!current || current.phase !== "countdown") return;
        if (!isConnectionFenceValid(current.fence, { checkAttachmentGen: true })) {
          clearSessionTimers(timersRef.current.get(cleanId));
          timersRef.current.delete(cleanId);
          pendingRef.current.delete(cleanId);
          publish();
          return;
        }
        pendingRef.current.set(cleanId, {
          ...current,
          phase: "collapsing",
          remainingSec: 0,
        });
        publish();

        if (collapseMs <= 0) {
          commitNow(cleanId, false);
          return;
        }
        timers.collapse = window.setTimeout(() => {
          commitNow(cleanId, false);
        }, collapseMs);
      }, durationMs);

      timersRef.current.set(cleanId, timers);
      publish();
    },
    [collapseMs, commitNow, durationMs, publish],
  );

  const commitArchiveNow = useCallback(
    (sessionId: string): boolean => {
      const existing = pendingRef.current.get(sessionId);
      if (!existing) return false;
      if (!isConnectionFenceValid(existing.fence, { checkAttachmentGen: true })) {
        clearSessionTimers(timersRef.current.get(sessionId));
        timersRef.current.delete(sessionId);
        pendingRef.current.delete(sessionId);
        publish();
        return false;
      }
      if (committedRef.current.has(sessionId)) return false;
      if (existing.phase === "collapsing") return true;

      clearSessionTimers(timersRef.current.get(sessionId));
      const timers: SessionTimers = {};
      pendingRef.current.set(sessionId, {
        ...existing,
        phase: "collapsing",
        remainingSec: 0,
      });
      publish();

      if (collapseMs <= 0) {
        commitNow(sessionId, false);
        return true;
      }
      timers.collapse = window.setTimeout(() => {
        commitNow(sessionId, false);
      }, collapseMs);
      timersRef.current.set(sessionId, timers);
      return true;
    },
    [collapseMs, commitNow, publish],
  );

  const cancelArchive = useCallback(
    (sessionId: string): boolean => {
      const existing = pendingRef.current.get(sessionId);
      if (!existing) return false;
      clearSessionTimers(timersRef.current.get(sessionId));
      timersRef.current.delete(sessionId);
      pendingRef.current.delete(sessionId);
      committedRef.current.delete(sessionId);
      publish();
      return true;
    },
    [publish],
  );

  const cancelLatestArchive = useCallback((): boolean => {
    let latest: PendingArchiveEntry | null = null;
    for (const entry of pendingRef.current.values()) {
      if (entry.phase !== "countdown") continue;
      if (!latest || entry.startedAt >= latest.startedAt) {
        latest = entry;
      }
    }
    if (!latest) return false;
    return cancelArchive(latest.sessionId);
  }, [cancelArchive]);

  const flushAllPending = useCallback(() => {
    const ids = Array.from(pendingRef.current.keys());
    for (const id of ids) {
      commitNow(id, true);
    }
  }, [commitNow]);

  // Prune entries whose session disappeared externally (e.g. deleted or archived elsewhere).
  useEffect(() => {
    if (!liveSessionIds || pendingRef.current.size === 0) return;
    let changed = false;
    for (const sessionId of Array.from(pendingRef.current.keys())) {
      if (!liveSessionIds.has(sessionId)) {
        clearSessionTimers(timersRef.current.get(sessionId));
        timersRef.current.delete(sessionId);
        pendingRef.current.delete(sessionId);
        changed = true;
      }
    }
    if (changed) publish();
  }, [liveSessionIds, publish]);

  // Lightweight shared tick only while at least one entry is actively counting down.
  const hasCountdown = Array.from(pendingById.values()).some((entry) => entry.phase === "countdown");
  useEffect(() => {
    if (!hasCountdown) return;
    const interval = window.setInterval(() => {
      const now = Date.now();
      let changed = false;
      for (const [id, entry] of pendingRef.current.entries()) {
        if (entry.phase !== "countdown") continue;
        const nextSec = computeRemainingSec(entry.startedAt, entry.durationMs, now);
        if (nextSec !== entry.remainingSec) {
          pendingRef.current.set(id, { ...entry, remainingSec: nextSec });
          changed = true;
        }
      }
      if (changed) publish();
    }, COUNTDOWN_TICK_MS);
    return () => window.clearInterval(interval);
  }, [hasCountdown, publish]);

  // Flush pending un-cancelled archives on page unload and component unmount.
  useEffect(() => {
    const handleBeforeUnload = () => {
      flushAllPending();
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    window.addEventListener("pagehide", handleBeforeUnload);
    return () => {
      window.removeEventListener("beforeunload", handleBeforeUnload);
      window.removeEventListener("pagehide", handleBeforeUnload);
      flushAllPending();
    };
  }, [flushAllPending]);

  const pendingIds = useMemo(() => new Set(pendingById.keys()), [pendingById]);

  return {
    pendingById,
    pendingIds,
    scheduleArchive,
    commitArchiveNow,
    cancelArchive,
    cancelLatestArchive,
    flushAllPending,
  };
}
