import {
  readUiValue,
  subscribeUiKey,
  subscribeUiStore,
  writeUiValue,
} from "@/lib/ui-store";
import {
  extractBareSessionId,
  folderTopItemId,
  newSessionFolderId,
  normalizeSessionFolderName,
  PIN_TOP_PREFIX,
  readSessionGroupingState,
  resolveSessionFolderId,
  sessionFolderKey,
  writeSessionGroupingState,
  type SessionFolder,
} from "@/lib/session-folders";
import { parseScopedSessionKey, scopedSessionKey } from "@/lib/session-key";
import { canUseBareSessionKey, explicitProfile } from "@/lib/session-profile";
import { isLegacyBareKeyOwner } from "@/lib/session-ui-state";

export const UNCATEGORIZED_COLLAPSED_STORAGE_KEY = "hermes-cn-ui.uncategorizedCollapsed.v1";
const UNCATEGORIZED_COLLAPSED_CHANGED_EVENT = "hermes-cn-ui.uncategorizedCollapsed.changed";

export function readUncategorizedCollapsed(): boolean {
  return Boolean(readUiValue(UNCATEGORIZED_COLLAPSED_STORAGE_KEY, false));
}

export function writeUncategorizedCollapsed(collapsed: boolean): boolean {
  const next = Boolean(collapsed);
  writeUiValue(UNCATEGORIZED_COLLAPSED_STORAGE_KEY, next);
  if (typeof window !== "undefined") {
    try {
      window.dispatchEvent(new Event(UNCATEGORIZED_COLLAPSED_CHANGED_EVENT));
    } catch {
      // Ignore non-browser environments.
    }
  }
  return next;
}

export function subscribeUncategorizedCollapsed(listener: () => void): () => void {
  const unsubKey = subscribeUiKey(UNCATEGORIZED_COLLAPSED_STORAGE_KEY, listener);
  const unsubAll = subscribeUiStore(listener);
  if (typeof window === "undefined") {
    return () => {
      unsubKey();
      unsubAll();
    };
  }
  window.addEventListener(UNCATEGORIZED_COLLAPSED_CHANGED_EVENT, listener);
  return () => {
    window.removeEventListener(UNCATEGORIZED_COLLAPSED_CHANGED_EVENT, listener);
    unsubKey();
    unsubAll();
  };
}

export interface SessionOrganizeNewFolderSpec {
  name: string;
}

export interface SessionOrganizeMoveSpec {
  sessionId: string;
  profile?: string | null;
  folderId?: string | null;
  newFolderName?: string | null;
}

export interface SessionOrganizeUndoEntry {
  sessionId: string;
  profile: string;
  previousFolderId: string | null;
  appliedFolderId: string;
}

export interface ApplySessionOrganizeResult {
  appliedCount: number;
  createdFolders: SessionFolder[];
  undoEntries: SessionOrganizeUndoEntry[];
}

/**
 * Atomically create requested new virtual folders and assign sessions into folders.
 * Renaming a new folder to an existing folder's name merges cleanly without duplicating.
 */
export function applySessionOrganizePlan(input: {
  newFolders: readonly SessionOrganizeNewFolderSpec[];
  moves: readonly SessionOrganizeMoveSpec[];
}): ApplySessionOrganizeResult {
  const current = readSessionGroupingState();
  const nextFolders = [...current.folders];
  const nextPinnedTopOrder = [...current.pinnedTopOrder];
  const nextAssignments = { ...current.assignments };

  const folderIdByLowerName = new Map<string, string>();
  const validFolderIds = new Set<string>();
  for (const folder of nextFolders) {
    validFolderIds.add(folder.id);
    const key = folder.name.trim().toLowerCase();
    if (key && !folderIdByLowerName.has(key)) {
      folderIdByLowerName.set(key, folder.id);
    }
  }

  const createdFolders: SessionFolder[] = [];
  const now = Date.now();
  for (const spec of input.newFolders) {
    const cleanName = normalizeSessionFolderName(spec.name);
    if (!cleanName) continue;
    const lowered = cleanName.toLowerCase();
    if (folderIdByLowerName.has(lowered)) continue;
    const created: SessionFolder = {
      id: newSessionFolderId(),
      name: cleanName,
      icon: "folder",
      color: "neutral",
      defaultCwd: null,
      createdAt: now,
      updatedAt: now,
    };
    nextFolders.push(created);
    nextPinnedTopOrder.push(folderTopItemId(created.id));
    validFolderIds.add(created.id);
    folderIdByLowerName.set(lowered, created.id);
    createdFolders.push(created);
  }

  const undoEntries: SessionOrganizeUndoEntry[] = [];
  const movedKeys = new Set<string>();
  for (const move of input.moves) {
    const cleanId = move.sessionId.trim();
    if (!cleanId) continue;
    const owner = move.profile?.trim() || "default";
    const composite = sessionFolderKey(cleanId, owner);
    if (movedKeys.has(composite)) continue;

    let targetFolderId: string | null = null;
    if (move.folderId && validFolderIds.has(move.folderId)) {
      targetFolderId = move.folderId;
    } else if (move.newFolderName) {
      const cleanName = normalizeSessionFolderName(move.newFolderName);
      targetFolderId = folderIdByLowerName.get(cleanName.toLowerCase()) ?? null;
    }
    if (!targetFolderId) continue;

    const previousFolderId = resolveSessionFolderId(current, cleanId, owner);
    if (previousFolderId === targetFolderId) continue;

    if (isLegacyBareKeyOwner(owner)) {
      delete nextAssignments[cleanId];
    }
    nextAssignments[composite] = targetFolderId;
    movedKeys.add(composite);
    undoEntries.push({
      sessionId: cleanId,
      profile: owner,
      previousFolderId,
      appliedFolderId: targetFolderId,
    });
  }

  if (createdFolders.length > 0 || undoEntries.length > 0) {
    writeSessionGroupingState({
      ...current,
      folders: nextFolders,
      assignments: nextAssignments,
      pinnedTopOrder: nextPinnedTopOrder,
    });
  }

  return {
    appliedCount: undoEntries.length,
    createdFolders,
    undoEntries,
  };
}

/**
 * Monoid-aligned undo: restores only sessions whose current assignment still matches
 * `appliedFolderId` (preserving later user edits) and keeps newly created folders.
 */
export function undoSessionOrganizePlan(
  undoEntries: readonly SessionOrganizeUndoEntry[],
): number {
  if (undoEntries.length === 0) return 0;
  const current = readSessionGroupingState();
  const validFolderIds = new Set(current.folders.map((folder) => folder.id));
  const nextAssignments = { ...current.assignments };
  let restored = 0;

  for (const entry of undoEntries) {
    const currentFolderId = resolveSessionFolderId(current, entry.sessionId, entry.profile);
    if (currentFolderId !== entry.appliedFolderId) continue;
    const composite = sessionFolderKey(entry.sessionId, entry.profile);
    if (isLegacyBareKeyOwner(entry.profile)) {
      delete nextAssignments[entry.sessionId];
    }
    if (entry.previousFolderId && validFolderIds.has(entry.previousFolderId)) {
      nextAssignments[composite] = entry.previousFolderId;
    } else {
      delete nextAssignments[composite];
    }
    restored += 1;
  }

  if (restored > 0) {
    writeSessionGroupingState({
      ...current,
      assignments: nextAssignments,
    });
  }
  return restored;
}

/**
 * P0-6 profile-safe folder pruning: deletes only the exact `(profile, sessionId)`
 * grouping entries for deleted targets, preserving same-ID entries owned by other profiles.
 */
export function pruneDeletedScopedSessionsFromFolders(
  targets: Iterable<{ id: string; profile?: string | null }>,
): void {
  const compositeKeys = new Set<string>();
  const safeBareIds = new Set<string>();
  for (const target of targets) {
    const cleanId = target.id.trim();
    if (!cleanId) continue;
    const rawProfile = target.profile?.trim();
    if (!rawProfile) {
      safeBareIds.add(cleanId);
      const defProfile = explicitProfile(undefined);
      compositeKeys.add(sessionFolderKey(cleanId, defProfile));
      compositeKeys.add(scopedSessionKey({ id: cleanId, profile: defProfile }));
      continue;
    }
    compositeKeys.add(sessionFolderKey(cleanId, rawProfile));
    compositeKeys.add(scopedSessionKey({ id: cleanId, profile: rawProfile }));
    if (canUseBareSessionKey(cleanId, rawProfile) || isLegacyBareKeyOwner(rawProfile)) {
      safeBareIds.add(cleanId);
    }
  }
  if (compositeKeys.size === 0 && safeBareIds.size === 0) return;

  const isBareEntry = (entry: string): boolean =>
    !entry.includes("::") && !parseScopedSessionKey(entry);

  const shouldRemove = (entry: string): boolean => {
    if (compositeKeys.has(entry)) return true;
    // Bare legacy keys have neither "::" nor composite JSON array format.
    if (isBareEntry(entry) && safeBareIds.has(entry)) return true;
    return false;
  };

  const current = readSessionGroupingState();
  let changed = false;

  const nextAssignments: Record<string, string> = {};
  for (const [key, folderId] of Object.entries(current.assignments)) {
    if (shouldRemove(key)) {
      changed = true;
    } else {
      nextAssignments[key] = folderId;
    }
  }

  const nextPinnedTopOrder = current.pinnedTopOrder.filter((entry) => {
    if (!entry.startsWith(PIN_TOP_PREFIX)) return true;
    const raw = entry.slice(PIN_TOP_PREFIX.length);
    if (shouldRemove(raw)) {
      changed = true;
      return false;
    }
    return true;
  });

  const nextGroupOrder: Record<string, string[]> = {};
  for (const [groupKey, ids] of Object.entries(current.groupSessionOrder)) {
    const kept = ids.filter((entry) => {
      if (shouldRemove(entry)) return false;
      // Preserve entries referencing other profiles even if their bare ID matches.
      if (!entry.includes("::") && safeBareIds.has(extractBareSessionId(entry))) return false;
      return true;
    });
    if (kept.length !== ids.length) changed = true;
    if (kept.length > 0) nextGroupOrder[groupKey] = kept;
  }

  if (!changed) return;
  writeSessionGroupingState({
    ...current,
    assignments: nextAssignments,
    pinnedTopOrder: nextPinnedTopOrder,
    groupSessionOrder: nextGroupOrder,
  });
}
