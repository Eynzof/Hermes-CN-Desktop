import type { QueryClient } from "@tanstack/react-query";
import type { SessionDetail, SessionSummary, SessionsResponse } from "@hermes/protocol";
import {
  captureConnectionFence,
  isConnectionFenceValid,
  isConnectionSwitchedError,
} from "@/lib/connection-fence";
import { scopedSessionKey } from "@/lib/session-key";
import { patchSessionFenced, type SessionRef } from "@/lib/session-mutations";
import { explicitProfile, wireProfile, withProfileQuery } from "@/lib/session-profile";
import { patchJSON } from "@/lib/transport";

export interface MarkSessionReadOptions {
  signal?: AbortSignal;
}

class ReadClearAbortedError extends Error {
  constructor() {
    super("mutation_aborted");
    this.name = "ReadClearAbortedError";
  }
}

interface InFlightReadClear {
  promise: Promise<void>;
  callers: number;
  abortedCallers: number;
  cleanups: Array<() => void>;
}

const inFlightReadClears = new Map<string, InFlightReadClear>();

function extractHttpStatus(error: unknown): number | null {
  const message = error instanceof Error ? error.message : String(error ?? "");
  const match = message.match(/^HTTP\s+(\d{3})\b/i);
  return match ? Number(match[1]) : null;
}

function sessionActivityTimestamp(session: SessionSummary): number {
  return session.last_active ?? session.last_activity_at ?? session.ended_at ?? session.started_at ?? 0;
}

/**
 * Determine whether a session has unread external/IM activity.
 *
 * Priority:
 * 1. Explicit Core `unread` boolean when present.
 * 2. Core `last_read_at` watermark (`0` => unread when session has messages/activity;
 *    otherwise `last_active > last_read_at`).
 * 3. Old Core omitting both fields => `false` (graceful degradation).
 */
export function isSessionUnread(session: SessionSummary | null | undefined): boolean {
  if (!session || session.archived) return false;
  if (typeof session.unread === "boolean") return session.unread;
  if (typeof session.last_read_at === "number" && Number.isFinite(session.last_read_at)) {
    if (session.last_read_at === 0) {
      return session.message_count > 0 || sessionActivityTimestamp(session) > 0;
    }
    return sessionActivityTimestamp(session) > session.last_read_at;
  }
  return false;
}

function applyReadStateToRow<T extends SessionSummary>(row: T, nowSec: number): T {
  if (row.unread === false && typeof row.last_read_at === "number" && row.last_read_at >= sessionActivityTimestamp(row)) {
    return row;
  }
  return { ...row, unread: false, last_read_at: nowSec };
}

function registerCallerSignal(entry: InFlightReadClear, signal: AbortSignal | undefined): void {
  if (!signal) return;
  if (signal.aborted) {
    entry.abortedCallers += 1;
    return;
  }
  const onAbort = () => {
    entry.abortedCallers += 1;
  };
  signal.addEventListener("abort", onAbort, { once: true });
  entry.cleanups.push(() => signal.removeEventListener("abort", onAbort));
}

/**
 * Optimistically clear unread state in local caches and issue Core's
 * `PATCH /api/sessions/{id} { unread: false }` (carrying `?profile=` + body profile).
 *
 * - Coalesces concurrent clears for the same `(connection, profile, session_id)` key.
 * - Re-checks abort signal, attachment/UI-store generation, and backend fence after
 *   every await before issuing PATCH.
 * - Rolls back optimistic cache state and invalidates queries on server rejection
 *   (e.g. 409/5xx), while still degrading cleanly on legacy Core (404/405/501).
 */
export async function markSessionRead(
  queryClient: QueryClient,
  target: SessionRef,
  options?: MarkSessionReadOptions,
): Promise<void> {
  const id = target.id.trim();
  if (!id || options?.signal?.aborted) return;
  const owner = explicitProfile(target.profile);
  const fence = captureConnectionFence();
  const coalesceKey = scopedSessionKey({ id, profile: owner, connection: fence.connectionScope });

  const existing = inFlightReadClears.get(coalesceKey);
  if (existing) {
    existing.callers += 1;
    registerCallerSignal(existing, options?.signal);
    return existing.promise;
  }

  const entry: InFlightReadClear = {
    promise: Promise.resolve(),
    callers: 1,
    abortedCallers: 0,
    cleanups: [],
  };
  registerCallerSignal(entry, options?.signal);

  const isStillValid = () =>
    entry.abortedCallers < entry.callers &&
    isConnectionFenceValid(fence, { checkAttachmentGen: true, checkUiStoreGen: true });

  const sessionSnapshots = queryClient.getQueriesData<SessionsResponse>({ queryKey: ["sessions", owner] });
  const detailSnapshot = queryClient.getQueryData<SessionDetail>(["session", owner, id]);
  const rollback = (invalidate: boolean) => {
    // Never write stale backend snapshots onto a newly switched connection.
    if (!isConnectionFenceValid(fence)) return;
    for (const [queryKey, data] of sessionSnapshots) {
      queryClient.setQueryData(queryKey, data);
    }
    if (detailSnapshot !== undefined) {
      queryClient.setQueryData(["session", owner, id], detailSnapshot);
    }
    if (invalidate) {
      void queryClient.invalidateQueries({ queryKey: ["sessions", owner] });
      void queryClient.invalidateQueries({ queryKey: ["session", owner, id], exact: true });
    }
  };

  const nowSec = Math.floor(Date.now() / 1000);
  const matches = (row: SessionSummary) =>
    row.id === id && (!row.profile || row.profile === owner);

  queryClient.setQueriesData<SessionsResponse>(
    { queryKey: ["sessions", owner] },
    (page) => {
      if (!page?.sessions.some(matches)) return page;
      return {
        ...page,
        sessions: page.sessions.map((row) => (matches(row) ? applyReadStateToRow(row, nowSec) : row)),
      };
    },
  );
  queryClient.setQueryData<SessionDetail>(
    ["session", owner, id],
    (detail) => (detail && matches(detail) ? applyReadStateToRow(detail, nowSec) : detail),
  );

  const run = (async () => {
    try {
      await patchSessionFenced(
        { id, profile: owner },
        { unread: false },
        undefined,
        undefined,
        {
          fence,
          checkAttachmentGen: true,
          checkUiStoreGen: true,
          beforeSend: () => {
            if (!isStillValid()) throw new ReadClearAbortedError();
          },
        },
      );
    } catch (error) {
      if (error instanceof ReadClearAbortedError || isConnectionSwitchedError(error) || !isStillValid()) {
        rollback(false);
        return;
      }
      const status = extractHttpStatus(error);
      // Older Core without mutation-snapshot (404/405/501): try direct PATCH fallback
      // only while still valid; swallow unsupported errors so old Core stays error-free,
      // but roll back & invalidate on real rejections (e.g. 409/5xx).
      if (status === 404 || status === 405 || status === 501) {
        if (!isStillValid()) {
          rollback(false);
          return;
        }
        try {
          const wired = wireProfile(owner);
          const path = withProfileQuery(`/api/sessions/${encodeURIComponent(id)}`, owner);
          await patchJSON(path, { unread: false, ...(wired ? { profile: wired } : {}) });
          return;
        } catch (fallbackError) {
          const fallbackStatus = extractHttpStatus(fallbackError);
          if (fallbackStatus === 404 || fallbackStatus === 405 || fallbackStatus === 501) {
            return;
          }
          rollback(true);
          return;
        }
      }
      rollback(true);
    } finally {
      for (const cleanup of entry.cleanups) cleanup();
      entry.cleanups.length = 0;
      if (inFlightReadClears.get(coalesceKey) === entry) {
        inFlightReadClears.delete(coalesceKey);
      }
    }
  })();

  entry.promise = run;
  inFlightReadClears.set(coalesceKey, entry);
  return run;
}
