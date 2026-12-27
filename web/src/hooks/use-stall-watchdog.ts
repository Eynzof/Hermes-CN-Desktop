import { useEffect, useMemo, useRef, useState } from "react";
import { useAtomValue } from "jotai";
import type { ChatSessionRuntime } from "@/stores/chat";
import {
  activeCliDelegationCount,
  cliDelegationsBySessionAtom,
  type CliDelegationEntry,
} from "@/stores/cli-delegations";
import {
  activeSubagentCount,
  subagentsBySessionAtom,
  type SubagentProgress,
} from "@/stores/subagents";
import { activeSessionIdAtom } from "@/stores/ui";
import {
  STALL_WATCHDOG_THRESHOLD_MS,
  sessionIdMatches,
  streamSilenceMs,
} from "@/lib/session-activity";
import { resolvePersistentSessionId } from "@/lib/session-map";

/** How often the watchdog re-evaluates silence while a turn is running. */
const TICK_MS = 2_000;

export interface StallState {
  /** True once the backend has been silent for >= threshold on a running turn. */
  isStalled: boolean;
  /** Current backend-silence in ms (0 when not running). */
  silenceMs: number;
}

function sessionIdFromLocation(): string | null {
  if (typeof window === "undefined") return null;
  const pathname = window.location?.pathname ?? "";
  if (!pathname.startsWith("/tasks/")) return null;
  try {
    return decodeURIComponent(pathname.slice("/tasks/".length)) || null;
  } catch {
    return pathname.slice("/tasks/".length) || null;
  }
}

function matchesSessionKey(sessionId: string, entryKey: string): boolean {
  return (
    entryKey === sessionId ||
    resolvePersistentSessionId(entryKey) === sessionId ||
    sessionIdMatches(sessionId, entryKey)
  );
}

function hasActiveBackgroundWorkers(
  sessionId: string | null,
  subagentsBySession: Readonly<Record<string, readonly SubagentProgress[]>>,
  cliDelegationsBySession: Readonly<Record<string, readonly CliDelegationEntry[]>>,
): boolean {
  if (!sessionId) return false;
  for (const [entryKey, items] of Object.entries(subagentsBySession)) {
    if (!items?.length) continue;
    if (matchesSessionKey(sessionId, entryKey) && activeSubagentCount(items) > 0) {
      return true;
    }
  }
  for (const [entryKey, items] of Object.entries(cliDelegationsBySession)) {
    if (!items?.length) continue;
    if (matchesSessionKey(sessionId, entryKey) && activeCliDelegationCount(items) > 0) {
      return true;
    }
  }
  return false;
}

/**
 * Task-level stall watchdog, independent of the connection heartbeat.
 *
 * Reads the latest `runtime` via ref inside a steady 2s timer instead of
 * depending on `runtime.lastActivityAt` (which bumps on every streaming frame),
 * avoiding synchronous double-renders and `setInterval` churn during 60 FPS
 * token streaming. Only triggers React state updates when the stall banner is
 * visible or transitioning out of a stalled state.
 *
 * While any subagent (queued/running) or CLI delegation (running) is active for
 * the current session, the watchdog suppresses `isStalled` and resets the
 * silence clock upon completion so the main model has a fresh window to
 * synthesize subagent results without flashing a false stall alert.
 */
export function useStallWatchdog(
  runtime: ChatSessionRuntime | undefined,
  thresholdMs: number = STALL_WATCHDOG_THRESHOLD_MS,
  sessionId?: string | null,
): StallState {
  const activeSessionId = useAtomValue(activeSessionIdAtom);
  const subagentsBySession = useAtomValue(subagentsBySessionAtom);
  const cliDelegationsBySession = useAtomValue(cliDelegationsBySessionAtom);

  const effectiveSessionId = sessionId ?? activeSessionId ?? sessionIdFromLocation();
  const hasActiveSubagents = useMemo(
    () => hasActiveBackgroundWorkers(effectiveSessionId, subagentsBySession, cliDelegationsBySession),
    [cliDelegationsBySession, effectiveSessionId, subagentsBySession],
  );

  const runtimeRef = useRef(runtime);
  runtimeRef.current = runtime;
  const hasActiveSubagentsRef = useRef(hasActiveSubagents);
  const prevHasActiveSubagentsRef = useRef(hasActiveSubagents);
  const lastSubagentActiveAtRef = useRef<number | null>(null);

  const running = streamSilenceMs(runtime) !== null;
  const turnStartedAt = runtime?.turnStartedAt;

  // Reset the subagent grace-window anchor when a turn ends or a new turn begins.
  const prevTurnRef = useRef<number | undefined>(turnStartedAt);
  if (!running || prevTurnRef.current !== turnStartedAt) {
    prevTurnRef.current = turnStartedAt;
    lastSubagentActiveAtRef.current = null;
  }

  // Stamp the exact completion moment when active subagents transition true -> false,
  // giving the main model a full fresh silence window to synthesize subagent results.
  if (running && hasActiveSubagents) {
    lastSubagentActiveAtRef.current = Date.now();
  } else if (running && prevHasActiveSubagentsRef.current && !hasActiveSubagents) {
    lastSubagentActiveAtRef.current = Date.now();
  }
  prevHasActiveSubagentsRef.current = hasActiveSubagents;
  hasActiveSubagentsRef.current = hasActiveSubagents;

  const computeEffectiveSilence = () => {
    if (hasActiveSubagentsRef.current) {
      lastSubagentActiveAtRef.current = Date.now();
      return 0;
    }
    const now = Date.now();
    const rawSilence = streamSilenceMs(runtimeRef.current, now);
    if (rawSilence === null) return 0;
    const releasedAt = lastSubagentActiveAtRef.current;
    if (releasedAt !== null) {
      return Math.min(rawSilence, Math.max(0, now - releasedAt));
    }
    return rawSilence;
  };

  const [silenceMs, setSilenceMs] = useState(() => {
    const initial = computeEffectiveSilence();
    return initial >= thresholdMs ? initial : 0;
  });

  useEffect(() => {
    if (!running || hasActiveSubagents) {
      if (running && hasActiveSubagents) {
        lastSubagentActiveAtRef.current = Date.now();
      } else {
        lastSubagentActiveAtRef.current = null;
      }
      setSilenceMs((prev) => (prev === 0 ? prev : 0));
      return;
    }
    const evaluate = () => {
      const current = computeEffectiveSilence();
      const reported = current >= thresholdMs ? current : 0;
      setSilenceMs((prev) => (prev === reported ? prev : reported));
    };
    evaluate();
    const id = window.setInterval(evaluate, TICK_MS);
    return () => window.clearInterval(id);
  }, [running, hasActiveSubagents, turnStartedAt, thresholdMs]);

  return {
    isStalled: running && !hasActiveSubagents && silenceMs >= thresholdMs,
    silenceMs: hasActiveSubagents ? 0 : silenceMs,
  };
}
