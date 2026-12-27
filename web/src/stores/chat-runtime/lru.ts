import {
  isPersistentErrorNotice,
  type ChatRuntimeBySession,
  type ChatSessionRuntime,
} from "./types";

export const SESSION_ATOM_CACHE_LIMIT = 64;

/** Maximum number of session runtimes kept resident in memory before idle LRU pruning runs. */
export const MAX_CACHED_SESSION_RUNTIMES = 24;

export function touchLru<T>(
  cache: Map<string, T>,
  key: string,
  value: T,
  limit = SESSION_ATOM_CACHE_LIMIT,
): T {
  cache.delete(key);
  cache.set(key, value);
  if (cache.size > limit) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== undefined) cache.delete(oldestKey);
  }
  return value;
}

function isSessionRuntimeEvictable(runtime: ChatSessionRuntime): boolean {
  if (runtime.streamStatus === "streaming" || runtime.streamStatus === "connecting") return false;
  if (runtime.pendingApprovals.length > 0) return false;
  if ((runtime.pendingClarifications?.length ?? 0) > 0) return false;
  if ((runtime.pendingSecrets?.length ?? 0) > 0) return false;
  if (runtime.messages.some(isPersistentErrorNotice)) return false;
  return true;
}

/**
 * Evict the oldest idle background session runtimes once the map exceeds
 * `maxSessions`, preventing unbounded heap growth during multi-day desktop
 * uptime. Never evicts pinned sessions, active/reconnecting turns, sessions
 * with pending approvals/clarifications/secrets, or unread persistent errors.
 */
export function pruneIdleSessionRuntimes(
  state: ChatRuntimeBySession,
  pinnedSessionIds: Iterable<string | null | undefined> = [],
  maxSessions = MAX_CACHED_SESSION_RUNTIMES,
): ChatRuntimeBySession {
  const keys = Object.keys(state);
  if (keys.length <= maxSessions) return state;

  const pinned = new Set<string>();
  for (const id of pinnedSessionIds) {
    if (id) pinned.add(id);
  }

  const evictable: Array<[string, number]> = [];
  for (const id of keys) {
    if (pinned.has(id)) continue;
    const rt = state[id];
    if (rt && isSessionRuntimeEvictable(rt)) {
      evictable.push([id, rt.updatedAt]);
    }
  }
  if (evictable.length === 0) return state;

  const excess = keys.length - maxSessions;
  evictable.sort((a, b) => a[1] - b[1]);
  const toDrop = new Set(evictable.slice(0, excess).map(([id]) => id));
  if (toDrop.size === 0) return state;

  const next: ChatRuntimeBySession = {};
  for (const id of keys) {
    if (!toDrop.has(id)) next[id] = state[id]!;
  }
  return next;
}
