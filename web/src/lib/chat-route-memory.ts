import { sessionStorageKey } from "@/lib/connection-scope";
import { resolveSessionIdAliases } from "@/lib/session-map";

interface RememberedRouteEntry {
  path: string;
  profile: string;
}

export interface ForgetSessionTarget {
  id: string;
  profile?: string;
}

const lastTabPathByScope = new Map<string, RememberedRouteEntry>();
const lastChatPathByScope = new Map<string, RememberedRouteEntry>();

function normalizeProfile(profile: string | null | undefined): string {
  const trimmed = typeof profile === "string" ? profile.trim() : "";
  return trimmed || "default";
}

function tabMemoryKey(profile: string | null | undefined, tabId: string): string {
  return sessionStorageKey(`${normalizeProfile(profile)}:${tabId}`);
}

function chatMemoryKey(profile: string | null | undefined): string {
  return sessionStorageKey(`${normalizeProfile(profile)}:chat`);
}

/**
 * Extract the decoded session id from a `/tasks/:id` route (preserving query/hash handling),
 * or return `null` when the path is not a conversation detail route.
 */
export function extractChatRouteSessionId(rawPath: string): string | null {
  const pathname = rawPath.split(/[?#]/, 1)[0] || "";
  if (!pathname.startsWith("/tasks/")) return null;
  const encoded = pathname.slice("/tasks/".length);
  if (!encoded || encoded.includes("/")) return null;
  try {
    return decodeURIComponent(encoded);
  } catch {
    return encoded;
  }
}

function extractRouteProfileParam(rawPath: string): string | null {
  const qIndex = rawPath.indexOf("?");
  if (qIndex === -1) return null;
  const hashIndex = rawPath.indexOf("#", qIndex);
  const query = hashIndex === -1 ? rawPath.slice(qIndex + 1) : rawPath.slice(qIndex + 1, hashIndex);
  const profile = new URLSearchParams(query).get("profile")?.trim();
  return profile || null;
}

/** True when `rawPath` is a `对话` rail route (`/` or `/tasks/:id`). */
export function isChatRoutePath(rawPath: string): boolean {
  const pathname = rawPath.split(/[?#]/, 1)[0] || "/";
  return pathname === "/" || extractChatRouteSessionId(pathname) !== null;
}

export function rememberTabPath(
  profile: string | null | undefined,
  tabId: string,
  path: string,
): void {
  const normalized = normalizeProfile(profile);
  lastTabPathByScope.set(tabMemoryKey(normalized, tabId), {
    path,
    profile: normalized,
  });
}

export function getRememberedTabPath(
  profile: string | null | undefined,
  tabId: string,
): string | undefined {
  return lastTabPathByScope.get(tabMemoryKey(profile, tabId))?.path;
}

export function rememberChatPath(
  profile: string | null | undefined,
  path: string,
): void {
  if (!isChatRoutePath(path)) return;
  const normalized = normalizeProfile(profile);
  lastChatPathByScope.set(chatMemoryKey(normalized), {
    path,
    profile: normalized,
  });
}

export function getRememberedChatPath(
  profile: string | null | undefined,
): string | undefined {
  return lastChatPathByScope.get(chatMemoryKey(profile))?.path;
}

/**
 * Target path when returning to the `对话` rail item:
 * - Already on `/` or `/tasks/:id` -> stay on `currentPath` (never reset to `/`).
 * - Otherwise -> return to the last remembered chat route for the current profile & backend, or `/`.
 */
export function chatRailDestination(
  profile: string | null | undefined,
  currentPath: string,
): string {
  if (isChatRoutePath(currentPath)) {
    return currentPath;
  }
  return getRememberedChatPath(profile) ?? "/";
}

function sessionIdMatchesTarget(storedId: string, targetId: string): boolean {
  if (storedId === targetId) return true;
  if (resolveSessionIdAliases(storedId, { includeExpired: true }).includes(targetId)) {
    return true;
  }
  return resolveSessionIdAliases(targetId, { includeExpired: true }).includes(storedId);
}

function normalizeForgetTargets(
  targets: Iterable<string | ForgetSessionTarget>,
): ForgetSessionTarget[] {
  const result: ForgetSessionTarget[] = [];
  for (const target of targets) {
    if (typeof target === "string") {
      const id = target.trim();
      if (id) result.push({ id });
      continue;
    }
    const id = target.id.trim();
    if (!id) continue;
    const profile = target.profile?.trim() || undefined;
    result.push({ id, profile });
  }
  return result;
}

function entryMatchesAnyTarget(
  entry: RememberedRouteEntry,
  targets: readonly ForgetSessionTarget[],
): boolean {
  const storedId = extractChatRouteSessionId(entry.path);
  if (!storedId) return false;
  const storedOwner = extractRouteProfileParam(entry.path) ?? entry.profile;
  for (const target of targets) {
    if (!sessionIdMatchesTarget(storedId, target.id)) continue;
    if (target.profile && storedOwner !== target.profile) continue;
    return true;
  }
  return false;
}

/**
 * Clear remembered chat / workbench return paths pointing at any archived or deleted session
 * so returning to `对话` falls back cleanly to `/`.
 */
export function forgetRememberedChatSessions(
  targets: Iterable<string | ForgetSessionTarget>,
): void {
  const normalized = normalizeForgetTargets(targets);
  if (normalized.length === 0) return;

  for (const [key, entry] of lastChatPathByScope.entries()) {
    if (entryMatchesAnyTarget(entry, normalized)) {
      lastChatPathByScope.delete(key);
    }
  }
  for (const [key, entry] of lastTabPathByScope.entries()) {
    if (entryMatchesAnyTarget(entry, normalized)) {
      lastTabPathByScope.delete(key);
    }
  }
}

/**
 * Reset all remembered chat routes (and any `/tasks/:id` top-tab return paths).
 * Called when switching profiles or backend connections so we never navigate to a
 * session ID belonging to a different profile/backend.
 */
export function resetRememberedChatPaths(): void {
  lastChatPathByScope.clear();
  for (const [key, entry] of lastTabPathByScope.entries()) {
    if (extractChatRouteSessionId(entry.path) !== null) {
      lastTabPathByScope.delete(key);
    }
  }
}

export function resetAllNavMemoryForTests(): void {
  lastTabPathByScope.clear();
  lastChatPathByScope.clear();
}
