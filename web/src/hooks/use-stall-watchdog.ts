import { useEffect, useRef, useState } from "react";
import type { ChatSessionRuntime } from "@/stores/chat";
import { STALL_WATCHDOG_THRESHOLD_MS, streamSilenceMs } from "@/lib/session-activity";

/** How often the watchdog re-evaluates silence while a turn is running. */
const TICK_MS = 2_000;

export interface StallState {
  /** True once the backend has been silent for >= threshold on a running turn. */
  isStalled: boolean;
  /** Current backend-silence in ms (0 when not running). */
  silenceMs: number;
}

/**
 * Task-level stall watchdog, independent of the connection heartbeat.
 *
 * Reads the latest `runtime` via ref inside a steady 2s timer instead of
 * depending on `runtime.lastActivityAt` (which bumps on every streaming frame),
 * avoiding synchronous double-renders and `setInterval` churn during 60 FPS
 * token streaming. Only triggers React state updates when the stall banner is
 * visible or transitioning out of a stalled state.
 */
export function useStallWatchdog(
  runtime: ChatSessionRuntime | undefined,
  thresholdMs: number = STALL_WATCHDOG_THRESHOLD_MS,
): StallState {
  const runtimeRef = useRef(runtime);
  runtimeRef.current = runtime;

  const running = streamSilenceMs(runtime) !== null;
  const turnStartedAt = runtime?.turnStartedAt;

  const [silenceMs, setSilenceMs] = useState(() => {
    const initial = streamSilenceMs(runtime) ?? 0;
    return initial >= thresholdMs ? initial : 0;
  });

  useEffect(() => {
    if (!running) {
      setSilenceMs((prev) => (prev === 0 ? prev : 0));
      return;
    }
    const evaluate = () => {
      const current = streamSilenceMs(runtimeRef.current) ?? 0;
      const reported = current >= thresholdMs ? current : 0;
      setSilenceMs((prev) => (prev === reported ? prev : reported));
    };
    evaluate();
    const id = window.setInterval(evaluate, TICK_MS);
    return () => window.clearInterval(id);
  }, [running, turnStartedAt, thresholdMs]);

  return { isStalled: running && silenceMs >= thresholdMs, silenceMs };
}
