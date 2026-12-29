import type { SessionSummary } from "@hermes/protocol";
import { parseScopedSessionKey, scopedSessionKey } from "@/lib/session-key";
import { isLegacyBareKeyOwner } from "@/lib/session-ui-state";

export const RECENT_SESSION_LIMIT = 8;

export function lastActivitySec(session: SessionSummary): number {
  return session.last_active ?? session.last_activity_at ?? session.ended_at ?? session.started_at;
}

export interface SidebarSessionLists {
  active: SessionSummary[];
  pinned: SessionSummary[];
  recent: SessionSummary[];
}

export function deriveSidebarSessionLists(
  sessions: SessionSummary[],
  pinnedIds: Iterable<string>,
  isRunning: (session: SessionSummary) => boolean,
  recentLimit = RECENT_SESSION_LIMIT,
): SidebarSessionLists {
  const sessionByScopedKey = new Map<string, SessionSummary>();
  const legacyByBareId = new Map<string, SessionSummary>();
  for (const session of sessions) {
    const key = scopedSessionKey({ id: session.id, profile: session.profile });
    sessionByScopedKey.set(key, session);
    if (
      (session.profile === undefined || isLegacyBareKeyOwner(session.profile)) &&
      !legacyByBareId.has(session.id)
    ) {
      legacyByBareId.set(session.id, session);
    }
  }

  const pinned: SessionSummary[] = [];
  const pinnedKeySet = new Set<string>();
  for (const entry of pinnedIds) {
    const exact = sessionByScopedKey.get(entry);
    const matched = exact ?? (parseScopedSessionKey(entry) ? undefined : legacyByBareId.get(entry));
    if (!matched) continue;
    const key = scopedSessionKey({ id: matched.id, profile: matched.profile });
    if (pinnedKeySet.has(key)) continue;
    pinnedKeySet.add(key);
    pinned.push(matched);
  }

  const active: SessionSummary[] = [];
  const recent: SessionSummary[] = [];

  for (const session of sessions) {
    const key = scopedSessionKey({ id: session.id, profile: session.profile });
    if (isRunning(session)) {
      active.push(session);
    } else if (!pinnedKeySet.has(key)) {
      recent.push(session);
    }
  }

  recent.sort((a, b) => lastActivitySec(b) - lastActivitySec(a));
  return {
    active,
    pinned,
    recent: recent.slice(0, recentLimit),
  };
}
