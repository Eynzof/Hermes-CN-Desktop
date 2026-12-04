/**
 * Streaming deltas (`message.delta`, `reasoning.delta`, `thinking.delta`)
 * arrive once per token. Logging each one to the Debug tab floods it and,
 * because the bus keeps only the newest 500 entries, evicts every useful
 * entry within seconds. Instead, count the deltas of a stream and log one
 * summary line ("reasoning.delta ×312 · sid=…") when that stream ends — at
 * the next non-delta event of the same session, or on an explicit flush.
 */
export const STREAMING_DELTA_EVENTS: ReadonlySet<string> = new Set([
  "message.delta",
  "reasoning.delta",
  "thinking.delta",
]);

export interface CoalescedDelta {
  eventType: string;
  sessionId: string | null;
  count: number;
  chars: number;
  firstAt: number;
  lastAt: number;
}

interface PendingDelta extends CoalescedDelta {}

function deltaChars(payload: unknown): number {
  if (!payload || typeof payload !== "object") return 0;
  const p = payload as Record<string, unknown>;
  for (const key of ["text", "delta", "content"]) {
    const value = p[key];
    if (typeof value === "string") return value.length;
  }
  return 0;
}

export function createDebugStreamCoalescer(
  emit: (summary: CoalescedDelta) => void,
  now: () => number = Date.now,
) {
  const pending = new Map<string, PendingDelta>();
  const keyOf = (eventType: string, sessionId: string | null) => `${sessionId ?? ""}\u0000${eventType}`;

  function flushSession(sessionId: string | null): void {
    for (const [key, entry] of pending) {
      if (entry.sessionId === sessionId) {
        pending.delete(key);
        emit(entry);
      }
    }
  }

  return {
    /** Returns true when the event was absorbed and must not be logged on its own. */
    accept(eventType: string, sessionId: string | null, payload: unknown): boolean {
      if (!STREAMING_DELTA_EVENTS.has(eventType)) {
        flushSession(sessionId);
        return false;
      }
      const key = keyOf(eventType, sessionId);
      const at = now();
      const entry = pending.get(key);
      if (entry) {
        entry.count += 1;
        entry.chars += deltaChars(payload);
        entry.lastAt = at;
      } else {
        pending.set(key, { eventType, sessionId, count: 1, chars: deltaChars(payload), firstAt: at, lastAt: at });
      }
      return true;
    },
    flushAll(): void {
      const entries = [...pending.values()];
      pending.clear();
      for (const entry of entries) emit(entry);
    },
  };
}
