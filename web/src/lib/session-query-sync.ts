import type { QueryClient } from "@tanstack/react-query";
import { getDefaultStore } from "jotai";
import type { GatewayEvent, ProfileSessionsChangePayload, SessionDetail, SessionSummary, SessionsChangedPayload, SessionsResponse } from "@hermes/protocol";
import { currentConnectionScope } from "@/lib/session-key";
import {
  clearGatewayActiveSessions,
  refreshActiveSessionsForProfiles,
  resolveKnownProfileNames,
} from "@/stores/gateway-active-sessions";
import {
  handleSessionsActivityEvent,
  startActivityWatch,
  stopActivityWatch,
} from "@/lib/gateway-activity-watch";

type JotaiStore = ReturnType<typeof getDefaultStore>;

const MAX_SEEN_BROADCAST_IDS = 256;
const lastSeqByProfileKey = new Map<string, number>();
const seenBroadcastIds = new Set<string>();

function profileSeqKey(profile: string): string {
  return JSON.stringify([currentConnectionScope(), profile]);
}

function recordBroadcastId(broadcastId: string): boolean {
  if (seenBroadcastIds.has(broadcastId)) return false;
  if (seenBroadcastIds.size >= MAX_SEEN_BROADCAST_IDS) {
    const oldest = seenBroadcastIds.values().next().value;
    if (oldest !== undefined) seenBroadcastIds.delete(oldest);
  }
  seenBroadcastIds.add(broadcastId);
  return true;
}

export function resetSessionsChangedSyncState(): void {
  lastSeqByProfileKey.clear();
  seenBroadcastIds.clear();
}

/** Refresh every cached session-list variant (sidebar, history, archived). */
export function invalidateSessionListQueries(queryClient: QueryClient): Promise<void> {
  return queryClient.invalidateQueries({ queryKey: ["sessions"] });
}

/** Gateway terminal events and canonical `sessions.changed` broadcasts refresh session lists. */
export function gatewayEventChangesSessionList(event: GatewayEvent): boolean {
  return (
    event.type === "message.complete" ||
    event.type === "error" ||
    event.type === "sessions.changed"
  );
}

/**
 * Consume Core's canonical `/api/ws` `sessions.changed` broadcast (`profile`,
 * `session_ids`, `deleted_ids`, `seq`, `broadcast_id`) and invalidate only the
 * affected profile caches and session detail queries. Gracefully falls back to
 * full list invalidation when older kernels emit an empty `{}` payload.
 *
 * Returns the list of affected profile names (`["*"]` on legacy full fallback,
 * `[]` when deduplicated/stale).
 */
export function syncSessionsChangedEvent(
  queryClient: QueryClient,
  event: GatewayEvent,
): string[] {
  if (event.type !== "sessions.changed") return [];
  const rawPayload =
    event.payload && typeof event.payload === "object" && !Array.isArray(event.payload)
      ? (event.payload as SessionsChangedPayload)
      : undefined;

  const broadcastId =
    typeof rawPayload?.broadcast_id === "string" && rawPayload.broadcast_id.trim()
      ? rawPayload.broadcast_id.trim()
      : undefined;
  if (broadcastId && !recordBroadcastId(broadcastId)) {
    return [];
  }

  const rawChanges = Array.isArray(rawPayload?.changes)
    ? rawPayload.changes.filter(
        (entry): entry is ProfileSessionsChangePayload =>
          Boolean(entry && typeof entry === "object" && typeof entry.profile === "string" && entry.profile.trim()),
      )
    : [];

  if (rawChanges.length > 0) {
    const affectedProfiles: string[] = [];
    for (const change of rawChanges) {
      const profile = change.profile.trim();
      const seqKey = profileSeqKey(profile);
      if (typeof change.seq === "number" && Number.isFinite(change.seq)) {
        const prevSeq = lastSeqByProfileKey.get(seqKey);
        if (prevSeq !== undefined && change.seq <= prevSeq) continue;
        lastSeqByProfileKey.set(seqKey, change.seq);
      }
      affectedProfiles.push(profile);
      void queryClient.invalidateQueries({ queryKey: ["sessions", profile] });
      void queryClient.invalidateQueries({ queryKey: ["sessions-search", profile] });
      const touchedIds = new Set<string>();
      for (const id of change.session_ids ?? []) {
        if (typeof id === "string" && id.trim()) touchedIds.add(id.trim());
      }
      for (const id of change.deleted_ids ?? []) {
        if (typeof id === "string" && id.trim()) touchedIds.add(id.trim());
      }
      for (const sid of touchedIds) {
        void queryClient.invalidateQueries({ queryKey: ["session", profile, sid], exact: true });
      }
    }
    return affectedProfiles;
  }

  const listedProfiles = Array.isArray(rawPayload?.profiles)
    ? rawPayload.profiles
        .filter((name): name is string => typeof name === "string" && name.trim().length > 0)
        .map((name) => name.trim())
    : [];
  if (listedProfiles.length > 0) {
    for (const profile of listedProfiles) {
      void queryClient.invalidateQueries({ queryKey: ["sessions", profile] });
      void queryClient.invalidateQueries({ queryKey: ["sessions-search", profile] });
    }
    return listedProfiles;
  }

  // Legacy Core or unscoped full_refresh broadcast without profile list.
  void invalidateSessionListQueries(queryClient);
  return ["*"];
}

/** Unified gateway-runtime hook for session-list sync and per-profile active alignment. */
export function handleGatewaySessionListSync(
  event: GatewayEvent,
  store: JotaiStore,
  queryClient: QueryClient,
): void {
  if (event.type === "gateway.ready") {
    resetSessionsChangedSyncState();
    return;
  }
  if (event.type === "sessions.activity") {
    handleSessionsActivityEvent(event, store, queryClient);
    return;
  }
  if (event.type === "sessions.changed") {
    const affected = syncSessionsChangedEvent(queryClient, event);
    if (affected.length > 0) {
      const profiles = affected.includes("*")
        ? resolveKnownProfileNames(queryClient, store)
        : affected;
      void refreshActiveSessionsForProfiles(store, profiles);
    }
    return;
  }
  if (gatewayEventChangesSessionList(event)) {
    void invalidateSessionListQueries(queryClient);
  }
}

function hasCachedSessionListOrProfiles(queryClient: QueryClient): boolean {
  const cache = queryClient.getQueryCache();
  return Boolean(
    cache.find({ queryKey: ["sessions"] }) || cache.find({ queryKey: ["profiles"] }),
  );
}

export function syncSessionListsOnGatewayOpen(
  store: JotaiStore,
  queryClient: QueryClient,
): void {
  void invalidateSessionListQueries(queryClient);
  if (!hasCachedSessionListOrProfiles(queryClient)) return;
  void startActivityWatch(store, queryClient);
}

export function resyncSessionWatchOnWake(
  store: JotaiStore,
  queryClient: QueryClient,
): Promise<void> {
  if (!hasCachedSessionListOrProfiles(queryClient)) return Promise.resolve();
  return startActivityWatch(store, queryClient);
}

export function resetSessionSyncOnGatewayDisconnect(store: JotaiStore): void {
  resetSessionsChangedSyncState();
  void stopActivityWatch(store, { sendUnwatch: false, clearStore: true });
}

export function teardownSessionWatchOnClose(store: JotaiStore): void {
  resetSessionsChangedSyncState();
  void stopActivityWatch(store, { sendUnwatch: true, clearStore: true });
}

/** Only the stored id is a REST identity. A live handle can be another
 * conversation's stored id, even within the same profile. */
export function syncSessionTitle(client: QueryClient, profile: string, id: string, title: string) {
  const matches = (row: SessionSummary) => row.id === id && (!row.profile || row.profile === profile);
  const lists = { queryKey: ["sessions", profile] };
  const detail = { queryKey: ["session", profile, id], exact: true };
  // An older in-flight GET must not win the race with a committed title.
  void client.cancelQueries({ ...detail, predicate: q => q.state.data !== undefined });
  void client.cancelQueries({ ...lists, predicate: q => Boolean((q.state.data as SessionsResponse | undefined)?.sessions.some(matches)) });
  client.setQueriesData<SessionDetail>(detail, (row) => row && matches(row) ? { ...row, title } : row);
  client.setQueriesData<SessionsResponse>(lists, (page) => {
    if (!page?.sessions.some(matches)) return undefined;
    return { ...page, sessions: page.sessions.map(row => matches(row) ? { ...row, title } : row) };
  });
  // The first title can precede the new session's appearance on page one.
  void client.invalidateQueries({ ...lists, predicate: (query) => {
    const page = query.state.data as SessionsResponse | undefined;
    return query.queryKey[3] === 0 && !page?.sessions.some(matches);
  } });
}
