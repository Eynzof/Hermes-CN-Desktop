import type { QueryClient } from "@tanstack/react-query";
import type { SessionDetail, SessionSummary, SessionsResponse } from "@hermes/protocol";
import { patchSessionFenced, type SessionRef } from "@/lib/session-mutations";
import { explicitProfile, wireProfile, withProfileQuery } from "@/lib/session-profile";
import { patchJSON } from "@/lib/transport";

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

/**
 * Optimistically clear unread state in local caches and issue Core's
 * `PATCH /api/sessions/{id} { unread: false }` (carrying `?profile=` + body profile).
 * Gracefully degrades without throwing on older Core builds that lack `unread` or `mutation-snapshot`.
 */
export async function markSessionRead(
  queryClient: QueryClient,
  target: SessionRef,
): Promise<void> {
  const id = target.id.trim();
  if (!id) return;
  const owner = explicitProfile(target.profile);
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

  try {
    await patchSessionFenced({ id, profile: owner }, { unread: false });
  } catch (error) {
    const status = extractHttpStatus(error);
    // Older Core without mutation-snapshot (404/405/501): try direct PATCH fallback,
    // still swallowing unsupported errors so old Core stays error-free.
    if (status === 404 || status === 405 || status === 501) {
      try {
        const wired = wireProfile(owner);
        const path = withProfileQuery(`/api/sessions/${encodeURIComponent(id)}`, owner);
        await patchJSON(path, { unread: false, ...(wired ? { profile: wired } : {}) });
      } catch {
        // Silent graceful degradation on legacy Core.
      }
    }
  }
}
