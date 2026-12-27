import type { GroupRoom } from "@hermes/protocol";
import { sessionStorageKey } from "@/lib/connection-scope";

interface RememberedGroupEntry {
  roomId: string;
  path: string;
  profile: string;
}

const lastGroupByScope = new Map<string, RememberedGroupEntry>();

function normalizeProfile(profile: string | null | undefined): string {
  const trimmed = typeof profile === "string" ? profile.trim() : "";
  return trimmed || "default";
}

function groupMemoryKey(profile: string | null | undefined): string {
  return sessionStorageKey(`${normalizeProfile(profile)}:group`);
}

/**
 * Extract the decoded room id from a `/groups/:roomId` route,
 * or return `null` for `/groups` or non-group routes.
 */
export function extractGroupRouteRoomId(rawPath: string): string | null {
  const pathname = rawPath.split(/[?#]/, 1)[0] || "";
  if (!pathname.startsWith("/groups/")) return null;
  const encoded = pathname.slice("/groups/".length);
  if (!encoded || encoded.includes("/")) return null;
  try {
    return decodeURIComponent(encoded);
  } catch {
    return encoded;
  }
}

/** True when `rawPath` is a `群聊` rail route (`/groups` or `/groups/:roomId`). */
export function isGroupRoutePath(rawPath: string): boolean {
  const pathname = rawPath.split(/[?#]/, 1)[0] || "/";
  return pathname === "/groups" || extractGroupRouteRoomId(pathname) !== null;
}

export function groupRoomRoute(roomId: string): string {
  return `/groups/${encodeURIComponent(roomId)}`;
}

/**
 * Remember the last visited group room (`/groups/:roomId`) scoped by active profile
 * and backend connection. Visiting `/groups` (the launcher) does NOT overwrite the
 * last visited room so switching tabs and returning can still reopen the room if desired,
 * unless no room was ever visited.
 */
export function rememberGroupPath(
  profile: string | null | undefined,
  rawPath: string,
): void {
  const roomId = extractGroupRouteRoomId(rawPath);
  if (!roomId) return;
  const normalized = normalizeProfile(profile);
  const path = groupRoomRoute(roomId);
  lastGroupByScope.set(groupMemoryKey(normalized), {
    roomId,
    path,
    profile: normalized,
  });
}

export function getRememberedGroupRoomId(
  profile: string | null | undefined,
): string | undefined {
  return lastGroupByScope.get(groupMemoryKey(profile))?.roomId;
}

export function getRememberedGroupPath(
  profile: string | null | undefined,
): string | undefined {
  return lastGroupByScope.get(groupMemoryKey(profile))?.path;
}

function activeCandidateRooms(
  rooms: readonly GroupRoom[] | undefined,
  archivedRoomIds?: ReadonlySet<string>,
): GroupRoom[] {
  if (!rooms?.length) return [];
  return rooms
    .filter((room) => !room.disbanded_at && !archivedRoomIds?.has(room.room_id))
    .sort((a, b) => b.updated_at - a.updated_at);
}

/**
 * Target path when clicking the `群聊` rail item:
 * - Already on `/groups` or `/groups/:roomId` -> stay on `currentPath`.
 * - Remembered room still exists (not disbanded / not archived) -> `/groups/:lastRoomId`.
 * - No valid remembered room, but active rooms exist -> most recently active room.
 * - Zero active rooms -> `/groups` (Group Launcher & template workbench).
 */
export function groupRailDestination(
  profile: string | null | undefined,
  currentPath: string,
  rooms?: readonly GroupRoom[],
  archivedRoomIds?: ReadonlySet<string>,
): string {
  if (isGroupRoutePath(currentPath)) {
    return currentPath;
  }

  const rememberedId = getRememberedGroupRoomId(profile);
  const activeRooms = activeCandidateRooms(rooms, archivedRoomIds);

  if (rememberedId) {
    if (!rooms) {
      // Room list hasn't loaded yet: trust the remembered path unless locally archived.
      if (!archivedRoomIds?.has(rememberedId)) {
        return groupRoomRoute(rememberedId);
      }
    } else if (activeRooms.some((room) => room.room_id === rememberedId)) {
      return groupRoomRoute(rememberedId);
    }
  }

  if (activeRooms.length > 0) {
    return groupRoomRoute(activeRooms[0]!.room_id);
  }

  return "/groups";
}

/**
 * Compute the next destination after disbanding or archiving the currently viewed group:
 * picks the next most recently updated active group, or falls back to `/groups`.
 */
export function nextActiveGroupDestination(
  excludedRoomId: string,
  rooms: readonly GroupRoom[] | undefined,
  archivedRoomIds?: ReadonlySet<string>,
): string {
  const candidates = activeCandidateRooms(rooms, archivedRoomIds).filter(
    (room) => room.room_id !== excludedRoomId,
  );
  if (candidates.length > 0) {
    return groupRoomRoute(candidates[0]!.room_id);
  }
  return "/groups";
}

/** Clear remembered group paths pointing at any disbanded or archived rooms. */
export function forgetRememberedGroupRooms(roomIds: Iterable<string>): void {
  const targets = new Set<string>();
  for (const id of roomIds) {
    const clean = id.trim();
    if (clean) targets.add(clean);
  }
  if (targets.size === 0) return;

  for (const [key, entry] of lastGroupByScope.entries()) {
    if (targets.has(entry.roomId)) {
      lastGroupByScope.delete(key);
    }
  }
}

export function resetRememberedGroupPaths(): void {
  lastGroupByScope.clear();
}

export function resetAllGroupNavMemoryForTests(): void {
  lastGroupByScope.clear();
}
