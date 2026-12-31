import { runtime } from "@/lib/runtime";
import { readUiValue, subscribeUiKey, writeUiValue } from "@/lib/ui-store";
import { parseScopedSessionKey, scopedSessionKey } from "@/lib/session-key";
import { explicitProfile, launchProfile } from "@/lib/session-profile";

const SESSION_TITLE_OVERRIDES_STORAGE_KEY = "hermes-cn-ui.sessionTitleOverrides";
const PINNED_SESSION_IDS_STORAGE_KEY = "hermes-cn-ui.pinnedSessionIds";
const SESSION_UI_STATE_CHANGED_EVENT = "hermes-cn-ui.sessionUiState.changed";

function emitSessionUiStateChange(): void {
  try {
    window.dispatchEvent(new Event(SESSION_UI_STATE_CHANGED_EVENT));
  } catch {}
}

function readJSON<T>(key: string, fallback: T): T {
  return readUiValue<T>(key, fallback);
}

function writeJSON(key: string, value: unknown): void {
  writeUiValue(key, value);
  emitSessionUiStateChange();
}

function isLocalManagedConnection(): boolean {
  if (typeof window === "undefined") return true;
  return runtime.isManaged();
}

/**
 * Legacy bare keys (written prior to composite-key scoping) belong ONLY to
 * the local managed launch profile — never cross Remote URLs (Remote A -> B)
 * and never bleed across sibling profiles.
 */
export function isLegacyBareKeyOwner(profile?: string | null): boolean {
  if (!isLocalManagedConnection()) return false;
  return explicitProfile(profile) === launchProfile();
}

export function readSessionTitleOverrides(): Record<string, string> {
  const raw = readJSON<unknown>(SESSION_TITLE_OVERRIDES_STORAGE_KEY, {});
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  return Object.fromEntries(
    Object.entries(raw as Record<string, unknown>).flatMap(([sessionKey, title]) => {
      const cleanSessionKey = sessionKey.trim();
      const cleanTitle = typeof title === "string" ? title.trim() : "";
      return cleanSessionKey && cleanTitle ? [[cleanSessionKey, cleanTitle]] : [];
    }),
  );
}

/**
 * Resolve a local title override for `(connection, profile, sessionId)`:
 * 1. Exact composite key match first.
 * 2. Legacy bare `sessionId` fallback ONLY when `isLegacyBareKeyOwner(profile)` is true
 *    (local managed launch profile; never crosses Remote URLs or sibling profiles).
 */
export function resolveSessionTitleOverride(
  overrides: Readonly<Record<string, string>>,
  sessionId: string | null | undefined,
  profile?: string | null,
): string | undefined {
  const cleanId = sessionId?.trim();
  if (!cleanId) return undefined;
  const scoped = overrides[scopedSessionKey({ id: cleanId, profile })];
  if (scoped) return scoped;
  if (isLegacyBareKeyOwner(profile)) {
    return overrides[cleanId];
  }
  return undefined;
}

export function rememberSessionTitleOverride(
  sessionId: string,
  title: string,
  profile?: string | null,
): void {
  const cleanSessionId = sessionId.trim();
  const cleanTitle = title.trim();
  if (!cleanSessionId || !cleanTitle) return;
  const overrides = readSessionTitleOverrides();
  const cleanProfile = profile?.trim();
  if (cleanProfile || !isLocalManagedConnection()) {
    overrides[scopedSessionKey({ id: cleanSessionId, profile: cleanProfile })] = cleanTitle;
  } else {
    overrides[cleanSessionId] = cleanTitle;
  }
  writeJSON(SESSION_TITLE_OVERRIDES_STORAGE_KEY, overrides);
}

function normalizeSessionIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  return value.flatMap((item) => {
    if (typeof item !== "string") return [];
    const id = item.trim();
    if (!id || seen.has(id)) return [];
    seen.add(id);
    return [id];
  });
}

export function readPinnedSessionIds(): Set<string> {
  return new Set(normalizeSessionIds(readJSON<unknown>(PINNED_SESSION_IDS_STORAGE_KEY, [])));
}

export function writePinnedSessionIds(ids: Iterable<string>): Set<string> {
  const cleanIds = normalizeSessionIds(Array.from(ids));
  writeJSON(PINNED_SESSION_IDS_STORAGE_KEY, cleanIds);
  return new Set(cleanIds);
}

export function isSessionPinned(
  sessionId: string,
  profile?: string | null,
  pinnedIds?: ReadonlySet<string>,
): boolean {
  const cleanSessionId = sessionId.trim();
  if (!cleanSessionId) return false;
  const ids = pinnedIds ?? readPinnedSessionIds();
  const key = scopedSessionKey({ id: cleanSessionId, profile });
  if (ids.has(key)) return true;
  return isLegacyBareKeyOwner(profile) && ids.has(cleanSessionId);
}

export function togglePinnedSession(sessionId: string, profile?: string | null): Set<string> {
  const cleanSessionId = sessionId.trim();
  const ids = readPinnedSessionIds();
  if (!cleanSessionId) return ids;
  const cleanProfile = profile?.trim();
  if (cleanProfile || !isLocalManagedConnection()) {
    const key = scopedSessionKey({ id: cleanSessionId, profile: cleanProfile });
    const allowBare = isLegacyBareKeyOwner(cleanProfile);
    const currentlyPinned = ids.has(key) || (allowBare && ids.has(cleanSessionId));
    if (currentlyPinned) {
      ids.delete(key);
      if (allowBare) ids.delete(cleanSessionId);
    } else {
      ids.add(key);
    }
    return writePinnedSessionIds(ids);
  }
  if (ids.has(cleanSessionId)) ids.delete(cleanSessionId);
  else ids.add(cleanSessionId);
  return writePinnedSessionIds(ids);
}

export function pinSession(sessionId: string, profile?: string | null): Set<string> {
  const cleanSessionId = sessionId.trim();
  const ids = readPinnedSessionIds();
  if (!cleanSessionId) return ids;
  const cleanProfile = profile?.trim();
  const entry =
    cleanProfile || !isLocalManagedConnection()
      ? scopedSessionKey({ id: cleanSessionId, profile: cleanProfile })
      : cleanSessionId;
  if (ids.has(entry)) return ids;
  ids.add(entry);
  return writePinnedSessionIds(ids);
}

export function unpinSessions(sessionIds: Iterable<string>): Set<string> {
  const ids = readPinnedSessionIds();
  let changed = false;
  const allowBare = isLegacyBareKeyOwner(undefined);
  for (const sessionId of sessionIds) {
    const cleanSessionId = sessionId.trim();
    if (!cleanSessionId) continue;
    // Already-serialized composite keys are removed verbatim (never double-wrapped).
    if (parseScopedSessionKey(cleanSessionId)) {
      if (ids.delete(cleanSessionId)) changed = true;
      continue;
    }
    if (allowBare && ids.delete(cleanSessionId)) changed = true;
    const defaultScoped = scopedSessionKey({ id: cleanSessionId });
    if (ids.delete(defaultScoped)) changed = true;
  }
  return changed ? writePinnedSessionIds(ids) : ids;
}

/**
 * P0-6 profile-safe unpinning: removes only each target's exact `(connection, profile, session_id)`
 * pin entry, plus a legacy bare `id` pin ONLY when that target owns legacy bare keys.
 */
export function unpinScopedSessions(
  targets: Iterable<{ id: string; profile?: string | null }>,
): Set<string> {
  const ids = readPinnedSessionIds();
  let changed = false;
  for (const target of targets) {
    const cleanId = target.id.trim();
    if (!cleanId) continue;
    const cleanProfile = target.profile?.trim();
    const scoped = scopedSessionKey({ id: cleanId, profile: cleanProfile });
    if (ids.delete(scoped)) changed = true;
    if (isLegacyBareKeyOwner(cleanProfile)) {
      if (ids.delete(cleanId)) changed = true;
    }
  }
  return changed ? writePinnedSessionIds(ids) : ids;
}

/** Extract the raw session ID from either a bare pin entry or a P0-6 composite pin entry. */
export function pinEntrySessionId(entry: string): string {
  return parseScopedSessionKey(entry)?.sessionId ?? entry;
}

export function subscribeSessionUiStateChanges(listener: () => void): () => void {
  const onEvent = () => listener();
  window.addEventListener(SESSION_UI_STATE_CHANGED_EVENT, onEvent);
  const unsubTitles = subscribeUiKey(SESSION_TITLE_OVERRIDES_STORAGE_KEY, listener);
  const unsubPinned = subscribeUiKey(PINNED_SESSION_IDS_STORAGE_KEY, listener);
  return () => {
    window.removeEventListener(SESSION_UI_STATE_CHANGED_EVENT, onEvent);
    unsubTitles();
    unsubPinned();
  };
}
