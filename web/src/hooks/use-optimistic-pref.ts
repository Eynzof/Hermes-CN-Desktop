import { useCallback, useEffect, useRef, useState } from "react";

export interface UseOptimisticPrefOptions<T> {
  /** Authoritative value from server, config query, or persistent store. */
  value: T;
  /** Persist callback (sync or async). */
  onCommit: (next: T) => Promise<unknown> | unknown;
  /** Optional value comparator (defaults to `Object.is`). */
  isEqual?: (a: T, b: T) => boolean;
  /** Invoked ONLY if the latest generation fails (stale earlier errors are ignored). */
  onError?: (error: unknown, attempted: T) => void;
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
  /** Snapshot of authoritative `value` when the queue drained to 0, to detect later external updates. */
  authoritativeAtSettle?: T;
  hasAuthoritativeAtSettle?: boolean;
}

/**
 * Optimistic anti-bounce preference hook (`H247` / Monoid `chosen_pending` pattern).
 *
 * Tracks `inFlightCount` and `latestGeneration` so rapid toggles (e.g.
 * Light -> Dark -> Light) never bounce back when an earlier response or stale
 * server echo arrives out of order.
 */
export function useOptimisticPref<T>({
  value: authoritativeValue,
  onCommit,
  isEqual = Object.is,
  onError,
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

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Reconcile optimistic override only after ALL in-flight requests have drained.
  // While `inFlightCount > 0`, stale echoes from earlier generations are ignored completely.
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
      // Authoritative state changed externally after our queue drained; yield to it.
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
    setOverride({ value: next, generation: gen, settled: false });

    try {
      await onCommitRef.current(next);
      if (!mountedRef.current) return true;
      inFlightRef.current = Math.max(0, inFlightRef.current - 1);
      const remaining = inFlightRef.current;
      setInFlightCount(remaining);

      if (remaining === 0) {
        setOverride((current) => {
          if (!current) return null;
          if (isEqualRef.current(authoritativeRef.current, current.value)) {
            return null;
          }
          return {
            ...current,
            settled: true,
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
        setOverride((current) => {
          if (!current) return null;
          if (isEqualRef.current(authoritativeRef.current, current.value)) {
            return null;
          }
          return {
            ...current,
            settled: true,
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
