import { readUiValue, subscribeUiKey, writeUiValue } from "@/lib/ui-store";

const PINNED_GROUP_IDS_STORAGE_KEY = "hermes-cn-ui.pinnedGroupIds";
const MUTED_GROUP_IDS_STORAGE_KEY = "hermes-cn-ui.mutedGroupIds";
const ARCHIVED_GROUP_IDS_STORAGE_KEY = "hermes-cn-ui.archivedGroupIds";
const GROUP_UI_STATE_CHANGED_EVENT = "hermes-cn-ui.groupUiState.changed";

function emitGroupUiStateChange(): void {
  try {
    window.dispatchEvent(new Event(GROUP_UI_STATE_CHANGED_EVENT));
  } catch {}
}

function normalizeRoomIds(value: unknown): string[] {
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

function readIdSet(key: string): Set<string> {
  return new Set(normalizeRoomIds(readUiValue<unknown>(key, [])));
}

function writeIdSet(key: string, ids: Iterable<string>): Set<string> {
  const clean = normalizeRoomIds(Array.from(ids));
  writeUiValue(key, clean);
  emitGroupUiStateChange();
  return new Set(clean);
}

function toggleId(key: string, roomId: string): Set<string> {
  const clean = roomId.trim();
  const ids = readIdSet(key);
  if (!clean) return ids;
  if (ids.has(clean)) ids.delete(clean);
  else ids.add(clean);
  return writeIdSet(key, ids);
}

function addId(key: string, roomId: string): Set<string> {
  const clean = roomId.trim();
  const ids = readIdSet(key);
  if (!clean || ids.has(clean)) return ids;
  ids.add(clean);
  return writeIdSet(key, ids);
}

function removeIds(key: string, roomIds: Iterable<string>): Set<string> {
  const ids = readIdSet(key);
  let changed = false;
  for (const roomId of roomIds) {
    const clean = roomId.trim();
    if (clean && ids.delete(clean)) changed = true;
  }
  return changed ? writeIdSet(key, ids) : ids;
}

// ── Pinned ────────────────────────────────────────────────────────────────────

export function readPinnedGroupIds(): Set<string> {
  return readIdSet(PINNED_GROUP_IDS_STORAGE_KEY);
}

export function isGroupPinned(roomId: string): boolean {
  const clean = roomId.trim();
  return clean ? readPinnedGroupIds().has(clean) : false;
}

export function togglePinnedGroup(roomId: string): Set<string> {
  return toggleId(PINNED_GROUP_IDS_STORAGE_KEY, roomId);
}

export function unpinGroups(roomIds: Iterable<string>): Set<string> {
  return removeIds(PINNED_GROUP_IDS_STORAGE_KEY, roomIds);
}

// ── Muted ─────────────────────────────────────────────────────────────────────

export function readMutedGroupIds(): Set<string> {
  return readIdSet(MUTED_GROUP_IDS_STORAGE_KEY);
}

export function isGroupMuted(roomId: string): boolean {
  const clean = roomId.trim();
  return clean ? readMutedGroupIds().has(clean) : false;
}

export function toggleMutedGroup(roomId: string): Set<string> {
  return toggleId(MUTED_GROUP_IDS_STORAGE_KEY, roomId);
}

export function setGroupMuted(roomId: string, muted: boolean): Set<string> {
  return muted
    ? addId(MUTED_GROUP_IDS_STORAGE_KEY, roomId)
    : removeIds(MUTED_GROUP_IDS_STORAGE_KEY, [roomId]);
}

// ── Soft Archived ─────────────────────────────────────────────────────────────

export function readArchivedGroupIds(): Set<string> {
  return readIdSet(ARCHIVED_GROUP_IDS_STORAGE_KEY);
}

export function isGroupArchived(roomId: string): boolean {
  const clean = roomId.trim();
  return clean ? readArchivedGroupIds().has(clean) : false;
}

export function archiveGroupRoomLocal(roomId: string): Set<string> {
  const clean = roomId.trim();
  if (!clean) return readArchivedGroupIds();
  // Unpin when archiving so restored rooms return to Recent cleanly unless re-pinned.
  removeIds(PINNED_GROUP_IDS_STORAGE_KEY, [clean]);
  return addId(ARCHIVED_GROUP_IDS_STORAGE_KEY, clean);
}

export function unarchiveGroupRoomLocal(roomId: string): Set<string> {
  return removeIds(ARCHIVED_GROUP_IDS_STORAGE_KEY, [roomId]);
}

/** Drop local UI flags for rooms that have been permanently disbanded. */
export function pruneDisbandedGroupUiState(liveRoomIds: ReadonlySet<string>): void {
  const pinned = readPinnedGroupIds();
  const stalePinned = Array.from(pinned).filter((id) => !liveRoomIds.has(id));
  if (stalePinned.length > 0) removeIds(PINNED_GROUP_IDS_STORAGE_KEY, stalePinned);

  const muted = readMutedGroupIds();
  const staleMuted = Array.from(muted).filter((id) => !liveRoomIds.has(id));
  if (staleMuted.length > 0) removeIds(MUTED_GROUP_IDS_STORAGE_KEY, staleMuted);

  const archived = readArchivedGroupIds();
  const staleArchived = Array.from(archived).filter((id) => !liveRoomIds.has(id));
  if (staleArchived.length > 0) removeIds(ARCHIVED_GROUP_IDS_STORAGE_KEY, staleArchived);
}

export interface GroupUiStateSnapshot {
  pinnedIds: Set<string>;
  mutedIds: Set<string>;
  archivedIds: Set<string>;
}

export function readGroupUiStateSnapshot(): GroupUiStateSnapshot {
  return {
    pinnedIds: readPinnedGroupIds(),
    mutedIds: readMutedGroupIds(),
    archivedIds: readArchivedGroupIds(),
  };
}

export function subscribeGroupUiStateChanges(listener: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const onEvent = () => listener();
  window.addEventListener(GROUP_UI_STATE_CHANGED_EVENT, onEvent);
  const unsubPinned = subscribeUiKey(PINNED_GROUP_IDS_STORAGE_KEY, listener);
  const unsubMuted = subscribeUiKey(MUTED_GROUP_IDS_STORAGE_KEY, listener);
  const unsubArchived = subscribeUiKey(ARCHIVED_GROUP_IDS_STORAGE_KEY, listener);
  return () => {
    window.removeEventListener(GROUP_UI_STATE_CHANGED_EVENT, onEvent);
    unsubPinned();
    unsubMuted();
    unsubArchived();
  };
}
