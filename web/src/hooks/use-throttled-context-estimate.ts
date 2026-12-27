import { useEffect, useRef, useState } from "react";
import {
  estimateRenderedContextTokens,
  type ContextEstimateMessage,
} from "@/lib/context-usage";

const STREAMING_ESTIMATE_INTERVAL_MS = 1000;

/**
 * Compute rendered context tokens only when the runtime has not yet reported
 * an authoritative `sessionUsage.context_used > 0`. During busy streaming
 * fallback, throttle estimation to at most 1Hz so 60Hz deltas do not re-run
 * `JSON.stringify` over full conversation history every frame.
 */
export function useThrottledContextEstimate(
  messages: readonly ContextEstimateMessage[],
  skip: boolean,
  busy: boolean,
  sessionKey: string | undefined,
): number | undefined {
  const [throttled, setThrottled] = useState<number | undefined>(() =>
    skip ? undefined : estimateRenderedContextTokens(messages),
  );
  const stateRef = useRef<{
    sessionKey: string | undefined;
    lastComputedAt: number;
    value: number | undefined;
  }>({
    sessionKey,
    lastComputedAt: skip ? 0 : Date.now(),
    value: throttled,
  });

  useEffect(() => {
    if (skip) {
      stateRef.current = { sessionKey, lastComputedAt: 0, value: undefined };
      setThrottled(undefined);
      return;
    }

    const computeNow = () => {
      const next = estimateRenderedContextTokens(messages);
      stateRef.current = { sessionKey, lastComputedAt: Date.now(), value: next };
      setThrottled((prev) => (prev === next ? prev : next));
    };

    if (!busy || stateRef.current.sessionKey !== sessionKey) {
      computeNow();
      return;
    }

    const elapsed = Date.now() - stateRef.current.lastComputedAt;
    if (elapsed >= STREAMING_ESTIMATE_INTERVAL_MS) {
      computeNow();
      return;
    }

    const delay = Math.max(50, STREAMING_ESTIMATE_INTERVAL_MS - elapsed);
    const timer = window.setTimeout(computeNow, delay);
    return () => window.clearTimeout(timer);
  }, [busy, messages, sessionKey, skip]);

  if (skip) return undefined;
  return throttled;
}
