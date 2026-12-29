import { gatewayAuthority } from "@/lib/connection-scope";
import { explicitProfile } from "@/lib/session-profile";

/**
 * P0-6 global composite key: `(connection, profile, session_id)`.
 *
 * Restored backups and multi-profile / multi-connection hosts can hold identical
 * `session_id` strings in different profiles or backends. Every selection set,
 * batch mutation, organize plan, live-activity map, and list deduplication must
 * key rows by this tuple rather than a bare `session_id`.
 */
export interface ScopedSessionKeyParts {
  connection: string;
  profile: string;
  sessionId: string;
}

export interface ScopedSessionKeyInput {
  id?: string | null;
  sessionId?: string | null;
  profile?: string | null;
  connection?: string | null;
}

export function currentConnectionScope(): string {
  const { backend_id, principal } = gatewayAuthority();
  return `${backend_id}\0${principal}`;
}

export function scopedSessionKey(target: ScopedSessionKeyInput): string {
  const sessionId = (target.sessionId ?? target.id ?? "").trim();
  const profile = explicitProfile(target.profile);
  const connection = target.connection?.trim() || currentConnectionScope();
  return JSON.stringify([connection, profile, sessionId]);
}

export function parseScopedSessionKey(key: string): ScopedSessionKeyParts | null {
  try {
    const parsed: unknown = JSON.parse(key);
    if (
      Array.isArray(parsed) &&
      parsed.length === 3 &&
      typeof parsed[0] === "string" &&
      typeof parsed[1] === "string" &&
      typeof parsed[2] === "string" &&
      parsed[2].length > 0
    ) {
      return {
        connection: parsed[0],
        profile: parsed[1],
        sessionId: parsed[2],
      };
    }
  } catch {
    // Ignore non-composite keys.
  }
  return null;
}

export function sameScopedSession(
  a: ScopedSessionKeyInput | null | undefined,
  b: ScopedSessionKeyInput | null | undefined,
): boolean {
  if (!a || !b) return false;
  const aId = (a.sessionId ?? a.id ?? "").trim();
  const bId = (b.sessionId ?? b.id ?? "").trim();
  if (!aId || !bId) return false;
  return scopedSessionKey(a) === scopedSessionKey(b);
}

/** Partition items into insertion-ordered profile buckets with normalized profile names. */
export function groupByProfile<T>(
  items: Iterable<T>,
  profileOf: (item: T) => string | null | undefined,
): Map<string, T[]> {
  const buckets = new Map<string, T[]>();
  for (const item of items) {
    const profile = explicitProfile(profileOf(item));
    const bucket = buckets.get(profile);
    if (bucket) bucket.push(item);
    else buckets.set(profile, [item]);
  }
  return buckets;
}
