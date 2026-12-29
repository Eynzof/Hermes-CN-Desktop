import { useCallback, useEffect, useRef, useState } from "react";

export const DEFAULT_OPTIMISTIC_ECHO_WINDOW_MS = 3_000;

export interface UseOptimisticPrefOptions<T> {
  /** Authoritative value from server, config query, or persistent store. */
  value: T;
  /** Persist callback (sync or async). */
  onCommit: (next: T) => Promise<unknown> | unknown;
  /** Optional value comparator (defaults to `Object.is`). */
  isEqual?: (a: T, b: T) => boolean;
  /** Invoked ONLY if the latest generation fails (stale earlier errors are ignored). */
  onError?: (error: unknown, attempted: T) => void;
  /**
   * Post-drain reconciliation window (ms) during which delayed server/WS echoes of
   * intermediate values committed earlier in the same rapid burst are ignored
   * instead of bouncing the UI back (`P1-7`). Defaults to 3000ms.
   */
  echoWindowMs?: number;
}

export interface UseOptimisticPrefResult<T> {
  /** Displayed value (optimistic while in-flight / awaiting matching echo, else authoritative). */
  value: T;
  /** Number of currently in-flight commit promises. */
  inFlightCount: number;
  /** Convenience boolean: `inFlightCount > 0`. */
  pending: boolean;
  /** Latest monotonic generation issued by `set()`. */
  generation: number;
  /** Error from the latest failed generation, or `null`. */
  error: unknown;
  /** Optimistically set and commit a new preference value. Resolves `true` on success. */
  set: (next: T) => Promise<boolean>;
  /** Clear any displayed error state. */
  resetError: () => void;
}

interface OptimisticOverride<T> {
  value: T;
  generation: number;
  settled: boolean;
  /** Intermediate values committed earlier in this burst (excluding the latest `value`). */
  supersededValues: T[];
  /** Epoch ms when the in-flight queue drained to 0. */
  settledAtMs?: number;
  /** Snapshot of authoritative `value` when the queue drained (or after ignoring a stale intermediate echo). */
  authoritativeAtSettle?: T;
  hasAuthoritativeAtSettle?: boolean;
}

function appendUnique<T>(list: readonly T[], item: T, isEqual: (a: T, b: T) => boolean): T[] {
  if (list.some((existing) => isEqual(existing, item))) {
    return [...list];
  }
  return [...list, item];
}

/**
 * Optimistic anti-bounce preference hook (`H247` / Monoid `chosen_pending` pattern).
 *
 * Tracks `inFlightCount`, `latestGeneration`, and burst `supersededValues` so rapid
 * toggles (e.g. `light -> dark -> system`) never bounce back when an earlier response
 * settles out of order OR a delayed intermediate server echo arrives after the queue drains.
 */
export function useOptimisticPref<T>({
  value: authoritativeValue,
  onCommit,
  isEqual = Object.is,
  onError,
  echoWindowMs = DEFAULT_OPTIMISTIC_ECHO_WINDOW_MS,
}: UseOptimisticPrefOptions<T>): UseOptimisticPrefResult<T> {
  const [override, setOverride] = useState<OptimisticOverride<T> | null>(null);
  const [inFlightCount, setInFlightCount] = useState(0);
  const [generation, setGeneration] = useState(0);
  const [error, setError] = useState<unknown>(null);

  const mountedRef = useRef(true);
  const inFlightRef = useRef(0);
  const latestGenRef = useRef(0);
  const authoritativeRef = useRef(authoritativeValue);
  authoritativeRef.current = authoritativeValue;
  const onCommitRef = useRef(onCommit);
  onCommitRef.current = onCommit;
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;
  const isEqualRef = useRef(isEqual);
  isEqualRef.current = isEqual;
  const echoWindowRef = useRef(echoWindowMs);
  echoWindowRef.current = echoWindowMs;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Reconcile optimistic override only after ALL in-flight requests have drained.
  // While `inFlightCount > 0`, stale echoes from earlier generations are ignored completely.
  // After draining, delayed echoes matching an intermediate value from the same burst are
  // also ignored within `echoWindowMs` so `light -> dark -> system` never bounces to `dark`.
  useEffect(() => {
    if (!override || inFlightCount > 0 || !override.settled) return;
    if (isEqualRef.current(authoritativeValue, override.value)) {
      setOverride(null);
      return;
    }
    if (
      override.hasAuthoritativeAtSettle &&
      !isEqualRef.current(authoritativeValue, override.authoritativeAtSettle as T)
    ) {
      const withinEchoWindow =
        override.settledAtMs !== undefined &&
        Date.now() - override.settledAtMs < echoWindowRef.current;
      const isDelayedIntermediateEcho =
        withinEchoWindow &&
        override.supersededValues.some((stale) => isEqualRef.current(stale, authoritativeValue));

      if (isDelayedIntermediateEcho) {
        setOverride((current) =>
          current
            ? {
                ...current,
                authoritativeAtSettle: authoritativeValue,
                hasAuthoritativeAtSettle: true,
              }
            : null,
        );
        return;
      }

      // Authoritative state changed externally to an unrelated value (or past echo window): yield to it.
      setOverride(null);
    }
  }, [authoritativeValue, inFlightCount, override]);

  const resetError = useCallback(() => {
    setError(null);
  }, []);

  const set = useCallback(async (next: T): Promise<boolean> => {
    const gen = latestGenRef.current + 1;
    latestGenRef.current = gen;
    inFlightRef.current += 1;

    setGeneration(gen);
    setInFlightCount(inFlightRef.current);
    setError(null);
    setOverride((current) => {
      let superseded: T[] = current ? [...current.supersededValues] : [];
      if (current && !isEqualRef.current(current.value, next)) {
        superseded = appendUnique(superseded, current.value, isEqualRef.current);
      }
      // Never treat the new target value itself as superseded.
      superseded = superseded.filter((item) => !isEqualRef.current(item, next));
      return {
        value: next,
        generation: gen,
        settled: false,
        supersededValues: superseded,
      };
    });

    try {
      await onCommitRef.current(next);
      if (!mountedRef.current) return true;
      inFlightRef.current = Math.max(0, inFlightRef.current - 1);
      const remaining = inFlightRef.current;
      setInFlightCount(remaining);

      if (remaining === 0) {
        const drainedAt = Date.now();
        setOverride((current) => {
          if (!current) return null;
          if (isEqualRef.current(authoritativeRef.current, current.value)) {
            return null;
          }
          return {
            ...current,
            settled: true,
            settledAtMs: drainedAt,
            authoritativeAtSettle: authoritativeRef.current,
            hasAuthoritativeAtSettle: true,
          };
        });
      }
      return true;
    } catch (cause) {
      if (!mountedRef.current) return false;
      inFlightRef.current = Math.max(0, inFlightRef.current - 1);
      const remaining = inFlightRef.current;
      setInFlightCount(remaining);

      // Only the latest generation is allowed to roll back or surface an error;
      // stale earlier failures must never overwrite a newer user intent.
      if (gen === latestGenRef.current) {
        setError(cause);
        onErrorRef.current?.(cause, next);
        setOverride(null);
      } else if (remaining === 0) {
        const drainedAt = Date.now();
        setOverride((current) => {
          if (!current) return null;
          if (isEqualRef.current(authoritativeRef.current, current.value)) {
            return null;
          }
          return {
            ...current,
            settled: true,
            settledAtMs: drainedAt,
            authoritativeAtSettle: authoritativeRef.current,
            hasAuthoritativeAtSettle: true,
          };
        });
      }
      return false;
    }
  }, []);

  const displayedValue = override ? override.value : authoritativeValue;

  return {
    value: displayedValue,
    inFlightCount,
    pending: inFlightCount > 0,
    generation,
    error,
    set,
    resetError,
  };
}
