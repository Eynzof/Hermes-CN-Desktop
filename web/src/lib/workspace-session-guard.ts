import { parseScopedSessionKey } from "@/lib/session-key";
import { persistentSessionIdOf, resolveSessionIdAliases, sessionAttachment } from "@/lib/session-map";
import { explicitProfile, isSharedSessionId, sessionProfileOf } from "@/lib/session-profile";

/**
 * Collect every session ID (both stored key and resolved persistent ID) that
 * already has an explicit `(connection, profile, sessionId)` record under `conn`.
 */
export function collectScopedWorkspaceIds(
  rawMap: Readonly<Record<string, string>>,
  conn: string,
): Set<string> {
  const scopedIds = new Set<string>();
  for (const rawKey of Object.keys(rawMap)) {
    const parsed = parseScopedSessionKey(rawKey);
    if (!parsed || parsed.connection !== conn) continue;
    scopedIds.add(parsed.sessionId);
    scopedIds.add(persistentSessionIdOf(parsed.sessionId));
  }
  return scopedIds;
}

/**
 * Full alias equivalence class for a legacy bare workspace key, always including
 * expired (>24h) gateway->persistent mappings so historical aliases cannot bypass
 * sharing, ownership, or superseding scoped-record checks.
 */
export function workspaceAliasIds(rawKey: string): string[] {
  const resolved = persistentSessionIdOf(rawKey);
  const ids = new Set<string>([rawKey, resolved]);
  for (const alias of resolveSessionIdAliases(rawKey, { includeExpired: true })) ids.add(alias);
  if (resolved !== rawKey) {
    for (const alias of resolveSessionIdAliases(resolved, { includeExpired: true })) ids.add(alias);
  }
  return Array.from(ids);
}

/**
 * Returns true when a legacy bare workspace key (no explicit profile owner) is
 * ambiguous, shared across profiles, owned by a profile other than `expectedOwner`,
 * or superseded/claimed by any explicit scoped workspace record.
 */
export function isAmbiguousBareWorkspaceKey(
  rawKey: string,
  expectedOwner: string,
  scopedIds?: ReadonlySet<string>,
): boolean {
  const normalizedOwner = explicitProfile(expectedOwner);
  for (const id of workspaceAliasIds(rawKey)) {
    if (isSharedSessionId(id) || scopedIds?.has(id)) return true;
    const profileOwner = sessionProfileOf(id);
    if (profileOwner && explicitProfile(profileOwner) !== normalizedOwner) return true;
    const attachedOwner = sessionAttachment(id)?.owner;
    if (attachedOwner && explicitProfile(attachedOwner) !== normalizedOwner) return true;
  }
  return false;
}
