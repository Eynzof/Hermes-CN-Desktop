import { peekUiValue, readUiValue, subscribeUiKey, subscribeUiStore, writeUiValue } from "@/lib/ui-store";
import { recordFeatureUsed } from "@/lib/telemetry-features";
import { sessionStorageKey } from "@/lib/connection-scope";
import { scopedSessionKey } from "@/lib/session-key";
import { isSharedSessionId, sessionProfileOf } from "@/lib/session-profile";
import { isLegacyBareKeyOwner, readPinnedSessionIds } from "@/lib/session-ui-state";
import { readWorkbenchSessionOrderMap } from "@/lib/workbench-session-order";
import {
  normalizeWorkspacePath,
  projectForWorkspace,
  readPinnedWorkspaceProjectPaths,
  readSessionWorkspaceMap,
  readWorkspaceProjects,
  workspaceNameFromPath,
} from "@/lib/workspaces";

export const SESSION_FOLDERS_STORAGE_KEY = "hermes-cn-ui.sessionFolders.v1";
const SESSION_FOLDERS_CHANGED_EVENT = "hermes-cn-ui.sessionFolders.changed";

export const SESSION_FOLDER_COLORS = [
  "neutral",
  "blue",
  "green",
  "amber",
  "violet",
  "rose",
] as const;

export type SessionFolderColor = (typeof SESSION_FOLDER_COLORS)[number];

export const SESSION_FOLDER_ICONS = [
  "folder",
  "spark",
  "code",
  "book",
  "briefcase",
  "inbox",
  "star",
  "bolt",
] as const;

export type SessionFolderIcon = (typeof SESSION_FOLDER_ICONS)[number];

export interface SessionFolder {
  id: string;
  name: string;
  icon: SessionFolderIcon;
  color: SessionFolderColor;
  /** Optional default working directory; affects new chat prefill only, never mutates existing session cwd. */
  defaultCwd?: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface SessionGroupingStateV1 {
  version: 1;
  folders: SessionFolder[];
  /** sessionKey (`${profile}::${sessionId}` or bare `sessionId`) -> folderId */
  assignments: Record<string, string>;
  /** Unified top-level ordering inside "已固定": `pin:<sessionKey>` | `folder:<folderId>` */
  pinnedTopOrder: string[];
  /** Per-group manual session ordering: `folder:<id>` | `recent` -> sessionId/sessionKey[] */
  groupSessionOrder: Record<string, string[]>;
  /** Collapsed virtual folder IDs */
  collapsedFolderIds: string[];
  /** Bookmarked workspace paths for Composer quick selection (decoupled from folders) */
  bookmarkedWorkspaces: string[];
  migratedFromWorkspaceProjectsAt?: number;
}

const VALID_COLORS = new Set<string>(SESSION_FOLDER_COLORS);
const VALID_ICONS = new Set<string>(SESSION_FOLDER_ICONS);
const MAX_FOLDER_NAME_LEN = 40;
const MAX_BOOKMARKED_WORKSPACES = 30;

export const PIN_TOP_PREFIX = "pin:";
export const FOLDER_TOP_PREFIX = "folder:";
export const FOLDER_ORDER_PREFIX = "folder:";
export const RECENT_ORDER_KEY = "recent";

export function pinTopItemId(sessionKeyOrId: string): string {
  return `${PIN_TOP_PREFIX}${sessionKeyOrId}`;
}

export function folderTopItemId(folderId: string): string {
  return `${FOLDER_TOP_PREFIX}${folderId}`;
}

export function folderGroupOrderKey(folderId: string): string {
  return `${FOLDER_ORDER_PREFIX}${folderId}`;
}

export function sessionFolderKey(sessionId: string, profile?: string | null): string {
  const cleanId = sessionId.trim();
  if (!cleanId) return "";
  const cleanProfile = profile?.trim() || "default";
  return `${cleanProfile}::${cleanId}`;
}

export function extractBareSessionId(sessionKeyOrId: string): string {
  const trimmed = sessionKeyOrId.trim();
  const sep = trimmed.indexOf("::");
  return sep >= 0 ? trimmed.slice(sep + 2) : trimmed;
}

export function folderNewChatRoute(folder: Pick<SessionFolder, "id" | "defaultCwd">): string {
  const params = new URLSearchParams();
  params.set("folder", folder.id);
  const cwd = normalizeWorkspacePath(folder.defaultCwd);
  if (cwd) params.set("workspace", cwd);
  return `/?${params.toString()}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function emitChange(): void {
  if (typeof window === "undefined") return;
  try {
    window.dispatchEvent(new Event(SESSION_FOLDERS_CHANGED_EVENT));
  } catch {
    // Ignore non-browser environments.
  }
}

export function newSessionFolderId(): string {
  const random =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID().replace(/-/g, "").slice(0, 12)
      : Math.random().toString(36).slice(2, 14).padEnd(12, "0");
  return `fld_${random}`;
}

function newFolderId(): string {
  return newSessionFolderId();
}

export function normalizeSessionFolderName(value: unknown): string {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, MAX_FOLDER_NAME_LEN);
}

function normalizeFolderName(value: unknown): string {
  return normalizeSessionFolderName(value);
}

function normalizeColor(value: unknown): SessionFolderColor {
  return typeof value === "string" && VALID_COLORS.has(value)
    ? (value as SessionFolderColor)
    : "neutral";
}

function normalizeIcon(value: unknown): SessionFolderIcon {
  return typeof value === "string" && VALID_ICONS.has(value)
    ? (value as SessionFolderIcon)
    : "folder";
}

function normalizeStringList(value: unknown, maxLen?: number): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
    if (maxLen && out.length >= maxLen) break;
  }
  return out;
}

function normalizePathList(value: unknown, maxLen = MAX_BOOKMARKED_WORKSPACES): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    const clean = normalizeWorkspacePath(item);
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= maxLen) break;
  }
  return out;
}

export function createEmptySessionGroupingState(): SessionGroupingStateV1 {
  return {
    version: 1,
    folders: [],
    assignments: {},
    pinnedTopOrder: [],
    groupSessionOrder: {},
    collapsedFolderIds: [],
    bookmarkedWorkspaces: [],
  };
}

export function normalizeSessionGroupingState(raw: unknown): SessionGroupingStateV1 {
  if (!isRecord(raw)) return createEmptySessionGroupingState();

  const folders: SessionFolder[] = [];
  const folderIds = new Set<string>();
  if (Array.isArray(raw.folders)) {
    for (const item of raw.folders) {
      if (!isRecord(item)) continue;
      const id = typeof item.id === "string" ? item.id.trim() : "";
      const name = normalizeFolderName(item.name);
      if (!id || !name || folderIds.has(id)) continue;
      folderIds.add(id);
      const defaultCwd = normalizeWorkspacePath(item.defaultCwd) || null;
      const createdAt =
        typeof item.createdAt === "number" && Number.isFinite(item.createdAt)
          ? item.createdAt
          : Date.now();
      const updatedAt =
        typeof item.updatedAt === "number" && Number.isFinite(item.updatedAt)
          ? item.updatedAt
          : createdAt;
      folders.push({
        id,
        name,
        icon: normalizeIcon(item.icon),
        color: normalizeColor(item.color),
        defaultCwd,
        createdAt,
        updatedAt,
      });
    }
  }

  const assignments: Record<string, string> = {};
  if (isRecord(raw.assignments)) {
    for (const [key, folderId] of Object.entries(raw.assignments)) {
      const cleanKey = key.trim();
      const cleanFolderId = typeof folderId === "string" ? folderId.trim() : "";
      if (cleanKey && cleanFolderId && folderIds.has(cleanFolderId)) {
        assignments[cleanKey] = cleanFolderId;
      }
    }
  }

  const pinnedTopOrder = normalizeStringList(raw.pinnedTopOrder).filter((entry) => {
    if (entry.startsWith(FOLDER_TOP_PREFIX)) {
      return folderIds.has(entry.slice(FOLDER_TOP_PREFIX.length));
    }
    return entry.startsWith(PIN_TOP_PREFIX) && entry.length > PIN_TOP_PREFIX.length;
  });

  const groupSessionOrder: Record<string, string[]> = {};
  if (isRecord(raw.groupSessionOrder)) {
    for (const [groupKey, ids] of Object.entries(raw.groupSessionOrder)) {
      const cleanKey = groupKey.trim();
      if (!cleanKey) continue;
      const cleanIds = normalizeStringList(ids);
      if (cleanIds.length > 0) groupSessionOrder[cleanKey] = cleanIds;
    }
  }

  const collapsedFolderIds = normalizeStringList(raw.collapsedFolderIds).filter((id) =>
    folderIds.has(id),
  );
  const bookmarkedWorkspaces = normalizePathList(raw.bookmarkedWorkspaces);
  const migratedFromWorkspaceProjectsAt =
    typeof raw.migratedFromWorkspaceProjectsAt === "number" &&
    Number.isFinite(raw.migratedFromWorkspaceProjectsAt)
      ? raw.migratedFromWorkspaceProjectsAt
      : undefined;

  return {
    version: 1,
    folders,
    assignments,
    pinnedTopOrder,
    groupSessionOrder,
    collapsedFolderIds,
    bookmarkedWorkspaces,
    ...(migratedFromWorkspaceProjectsAt !== undefined ? { migratedFromWorkspaceProjectsAt } : {}),
  };
}

/**
 * One-time idempotent migration from legacy `workspaceProjects` + `pinnedSessionIds`
 * + `workbench-session-order` into `hermes-cn-ui.sessionFolders.v1`.
 * Legacy keys are left untouched (read-only) so rollback remains lossless.
 */
function buildMigratedStateFromLegacy(): { state: SessionGroupingStateV1; hadLegacy: boolean } {
  const legacyProjects = readWorkspaceProjects();
  const legacyPinnedProjects = readPinnedWorkspaceProjectPaths();
  const legacySessionWorkspaces = readSessionWorkspaceMap();
  const legacyPinnedSessions = readPinnedSessionIds();
  const legacyOrders = readWorkbenchSessionOrderMap();

  const hadLegacy =
    legacyProjects.length > 0 ||
    legacyPinnedSessions.size > 0 ||
    Object.keys(legacyOrders).length > 0;

  if (!hadLegacy) {
    return { state: createEmptySessionGroupingState(), hadLegacy: false };
  }

  // Map legacy project id -> sessions currently mapped to any of its folders
  const sessionsByProjectId = new Map<string, string[]>();
  for (const [sessionId, workspacePath] of Object.entries(legacySessionWorkspaces)) {
    const matched = projectForWorkspace(legacyProjects, workspacePath);
    if (!matched) continue;
    const list = sessionsByProjectId.get(matched.id) ?? [];
    list.push(sessionId);
    sessionsByProjectId.set(matched.id, list);
  }

  const folders: SessionFolder[] = [];
  const assignments: Record<string, string> = {};
  const oldProjectIdToFolderId = new Map<string, string>();
  const bookmarkedSet = new Set<string>();
  const pinnedFolderIds: string[] = [];
  const unpinnedFolderIds: string[] = [];

  for (const project of legacyProjects) {
    for (const folderPath of project.folders) {
      const clean = normalizeWorkspacePath(folderPath);
      if (clean) bookmarkedSet.add(clean);
    }
    if (project.path) {
      const cleanPrimary = normalizeWorkspacePath(project.path);
      if (cleanPrimary) bookmarkedSet.add(cleanPrimary);
    }

    const mappedSessions = sessionsByProjectId.get(project.id) ?? [];
    const hasSessions = mappedSessions.length > 0;
    const wasPinned =
      legacyPinnedProjects.has(project.id) ||
      Boolean(project.path && legacyPinnedProjects.has(project.path));
    const isAutoNamedShell =
      project.folders.length > 0 &&
      project.folders.some((folderPath) => workspaceNameFromPath(folderPath) === project.name);
    const isManuallyNamed = project.folders.length === 0 || !isAutoNamedShell;

    // Implicit auto-generated empty shell directory projects are NOT migrated into
    // sidebar folders; their paths stay available in Composer bookmarkedWorkspaces.
    if (!hasSessions && !wasPinned && !isManuallyNamed) {
      continue;
    }

    const folderId = newFolderId();
    const folder: SessionFolder = {
      id: folderId,
      name: normalizeFolderName(project.name) || "未命名文件夹",
      icon: "folder",
      color: "neutral",
      defaultCwd: normalizeWorkspacePath(project.path) || null,
      createdAt: project.createdAt,
      updatedAt: project.updatedAt,
    };
    folders.push(folder);
    oldProjectIdToFolderId.set(project.id, folderId);

    for (const sessionId of mappedSessions) {
      assignments[sessionId] = folderId;
    }

    if (wasPinned) {
      pinnedFolderIds.push(folderId);
    } else {
      unpinnedFolderIds.push(folderId);
    }
  }

  const pinnedTopOrder: string[] = [
    ...Array.from(legacyPinnedSessions).map((id) => pinTopItemId(id)),
    ...pinnedFolderIds.map((id) => folderTopItemId(id)),
    ...unpinnedFolderIds.map((id) => folderTopItemId(id)),
  ];

  const groupSessionOrder: Record<string, string[]> = {};
  for (const [groupKey, ids] of Object.entries(legacyOrders)) {
    if (groupKey === RECENT_ORDER_KEY) {
      groupSessionOrder[RECENT_ORDER_KEY] = ids;
    } else if (groupKey.startsWith("project:")) {
      const oldKey = groupKey.slice("project:".length);
      const newFolderId = oldProjectIdToFolderId.get(oldKey);
      if (newFolderId) {
        groupSessionOrder[folderGroupOrderKey(newFolderId)] = ids;
      }
    }
  }

  const state: SessionGroupingStateV1 = {
    version: 1,
    folders,
    assignments,
    pinnedTopOrder,
    groupSessionOrder,
    collapsedFolderIds: [],
    bookmarkedWorkspaces: Array.from(bookmarkedSet).slice(0, MAX_BOOKMARKED_WORKSPACES),
    ...(legacyProjects.length > 0 ? { migratedFromWorkspaceProjectsAt: Date.now() } : {}),
  };

  return { state: normalizeSessionGroupingState(state), hadLegacy: true };
}

const foldersStorageKey = () => sessionStorageKey(SESSION_FOLDERS_STORAGE_KEY);

function writeState(state: SessionGroupingStateV1): SessionGroupingStateV1 {
  const normalized = normalizeSessionGroupingState(state);
  writeUiValue(foldersStorageKey(), normalized);
  emitChange();
  return normalized;
}

export function readSessionGroupingState(): SessionGroupingStateV1 {
  const key = foldersStorageKey();
  const raw = peekUiValue(key);
  if (raw !== undefined) return normalizeSessionGroupingState(readUiValue(key, null));
  const { state, hadLegacy } = buildMigratedStateFromLegacy();
  if (hadLegacy) writeUiValue(key, state);
  return state;
}

/** Pure read-only snapshot getter: never migrates legacy workspaces or writes to ui-store. */
export function peekSessionGroupingStateReadOnly(): SessionGroupingStateV1 {
  const raw = peekUiValue(foldersStorageKey());
  return raw === undefined ? createEmptySessionGroupingState() : normalizeSessionGroupingState(raw);
}

export function subscribeSessionFoldersChanges(listener: () => void): () => void {
  const unsubKey = subscribeUiKey(foldersStorageKey(), listener);
  const unsubAll = subscribeUiStore(listener);
  if (typeof window === "undefined") return () => { unsubKey(); unsubAll(); };
  window.addEventListener(SESSION_FOLDERS_CHANGED_EVENT, listener);
  return () => { window.removeEventListener(SESSION_FOLDERS_CHANGED_EVENT, listener); unsubKey(); unsubAll(); };
}

/** Resolve which virtual folder a session belongs to (composite key first, legacy bare fallback for active owner only). */
export function resolveSessionFolderId(
  state: SessionGroupingStateV1,
  sessionId: string,
  profile?: string | null,
  { includeBareFallback = true } = {},
): string | null {
  const cleanId = sessionId.trim();
  if (!cleanId) return null;
  const composite = sessionFolderKey(cleanId, profile);
  const allowBare =
    includeBareFallback &&
    (profile === undefined ||
      profile === null ||
      isLegacyBareKeyOwner(profile) ||
      (!isSharedSessionId(cleanId) && !sessionProfileOf(cleanId)));
  const rawFolderId = state.assignments[composite] ?? (allowBare ? state.assignments[cleanId] : undefined);
  if (!rawFolderId) return null;
  return state.folders.some((folder) => folder.id === rawFolderId) ? rawFolderId : null;
}

export function getSessionFolderId(
  sessionId: string,
  profile?: string | null,
  options?: { includeBareFallback?: boolean },
): string | null {
  return resolveSessionFolderId(readSessionGroupingState(), sessionId, profile, options);
}

export interface CreateSessionFolderInput {
  name: string;
  icon?: SessionFolderIcon;
  color?: SessionFolderColor;
  defaultCwd?: string | null;
}

export function createSessionFolder(input: CreateSessionFolderInput): SessionFolder | null {
  const name = normalizeFolderName(input.name);
  if (!name) return null;
  const now = Date.now();
  const folder: SessionFolder = {
    id: newFolderId(),
    name,
    icon: normalizeIcon(input.icon),
    color: normalizeColor(input.color),
    defaultCwd: normalizeWorkspacePath(input.defaultCwd) || null,
    createdAt: now,
    updatedAt: now,
  };
  const current = readSessionGroupingState();
  const nextBookmarked = folder.defaultCwd
    ? normalizePathList([folder.defaultCwd, ...current.bookmarkedWorkspaces])
    : current.bookmarkedWorkspaces;
  writeState({
    ...current,
    folders: [...current.folders, folder],
    pinnedTopOrder: [...current.pinnedTopOrder, folderTopItemId(folder.id)],
    bookmarkedWorkspaces: nextBookmarked,
  });
  recordFeatureUsed("chat_folders");
  return folder;
}

export interface UpdateSessionFolderInput {
  name?: string;
  icon?: SessionFolderIcon;
  color?: SessionFolderColor;
  defaultCwd?: string | null;
}

export function updateSessionFolder(
  folderId: string,
  patch: UpdateSessionFolderInput,
): SessionFolder | null {
  const current = readSessionGroupingState();
  const existing = current.folders.find((item) => item.id === folderId);
  if (!existing) return null;
  const nextName = patch.name !== undefined ? normalizeFolderName(patch.name) : existing.name;
  if (!nextName) return null;
  const nextDefaultCwd =
    patch.defaultCwd !== undefined
      ? normalizeWorkspacePath(patch.defaultCwd) || null
      : existing.defaultCwd ?? null;

  const updated: SessionFolder = {
    ...existing,
    name: nextName,
    icon: patch.icon !== undefined ? normalizeIcon(patch.icon) : existing.icon,
    color: patch.color !== undefined ? normalizeColor(patch.color) : existing.color,
    defaultCwd: nextDefaultCwd,
    updatedAt: Date.now(),
  };

  const nextBookmarked =
    nextDefaultCwd && nextDefaultCwd !== existing.defaultCwd
      ? normalizePathList([nextDefaultCwd, ...current.bookmarkedWorkspaces])
      : current.bookmarkedWorkspaces;

  writeState({
    ...current,
    folders: current.folders.map((item) => (item.id === folderId ? updated : item)),
    bookmarkedWorkspaces: nextBookmarked,
  });
  return updated;
}

/** Delete a virtual folder without losing any sessions (sessions return to "最近对话"). */
export function deleteSessionFolder(folderId: string): boolean {
  const current = readSessionGroupingState();
  if (!current.folders.some((item) => item.id === folderId)) return false;

  const nextAssignments: Record<string, string> = {};
  for (const [key, assignedId] of Object.entries(current.assignments)) {
    if (assignedId !== folderId) nextAssignments[key] = assignedId;
  }

  const nextGroupOrder = { ...current.groupSessionOrder };
  delete nextGroupOrder[folderGroupOrderKey(folderId)];

  writeState({
    ...current,
    folders: current.folders.filter((item) => item.id !== folderId),
    assignments: nextAssignments,
    pinnedTopOrder: current.pinnedTopOrder.filter((id) => id !== folderTopItemId(folderId)),
    groupSessionOrder: nextGroupOrder,
    collapsedFolderIds: current.collapsedFolderIds.filter((id) => id !== folderId),
  });
  return true;
}

/** Assign a session to a virtual folder (0ms local write, zero RPC, never touches cwd). */
export function assignSessionToFolder(
  sessionId: string,
  folderId: string | null,
  profile?: string | null,
  { preserveBareKey = false } = {},
): SessionGroupingStateV1 {
  const cleanId = sessionId.trim();
  const current = readSessionGroupingState();
  if (!cleanId) return current;

  const composite = sessionFolderKey(cleanId, profile);
  const nextAssignments = { ...current.assignments };
  // Never consume another profile's legacy bare assignment when moving a sibling copy.
  if (!preserveBareKey && (profile === undefined || profile === null || isLegacyBareKeyOwner(profile))) delete nextAssignments[cleanId];

  if (folderId === null) {
    delete nextAssignments[composite];
  } else {
    if (!current.folders.some((item) => item.id === folderId)) return current;
    nextAssignments[composite] = folderId;
  }

  if (folderId !== null) recordFeatureUsed("chat_folders");
  return writeState({
    ...current,
    assignments: nextAssignments,
  });
}

export function unassignSessionFromFolder(
  sessionId: string,
  profile?: string | null,
): SessionGroupingStateV1 {
  return assignSessionToFolder(sessionId, null, profile);
}

/** Remove a session from folder assignments, top pins, and custom group orders (used on archive/delete). */
export function removeSessionFromGrouping(
  sessionId: string,
  profile?: string | null,
  { preserveBareKey = false } = {},
): { state: SessionGroupingStateV1; previousFolderId: string | null } {
  const cleanId = sessionId.trim();
  const current = readSessionGroupingState();
  if (!cleanId) return { state: current, previousFolderId: null };

  const allowBareDelete = !preserveBareKey && (profile === undefined || profile === null || isLegacyBareKeyOwner(profile));
  const previousFolderId = resolveSessionFolderId(current, cleanId, profile, { includeBareFallback: allowBareDelete });
  const composite = sessionFolderKey(cleanId, profile);
  const scopedOrderKey = scopedSessionKey({ id: cleanId, profile });
  const keep = (key: string) =>
    key !== composite && key !== scopedOrderKey && (!allowBareDelete || key !== cleanId);

  const nextAssignments = { ...current.assignments };
  let changed = false;
  if (composite in nextAssignments) { delete nextAssignments[composite]; changed = true; }
  if (allowBareDelete && cleanId in nextAssignments) { delete nextAssignments[cleanId]; changed = true; }

  const nextPinnedTopOrder = current.pinnedTopOrder.filter((entry) => {
    if (!entry.startsWith(PIN_TOP_PREFIX)) return true;
    return keep(entry.slice(PIN_TOP_PREFIX.length));
  });
  if (nextPinnedTopOrder.length !== current.pinnedTopOrder.length) changed = true;

  const nextGroupOrder: Record<string, string[]> = {};
  for (const [groupKey, ids] of Object.entries(current.groupSessionOrder)) {
    const kept = ids.filter(keep);
    if (kept.length !== ids.length) changed = true;
    if (kept.length > 0) nextGroupOrder[groupKey] = kept;
  }

  if (!changed) return { state: current, previousFolderId };

  const state = writeState({
    ...current,
    assignments: nextAssignments,
    pinnedTopOrder: nextPinnedTopOrder,
    groupSessionOrder: nextGroupOrder,
  });
  return { state, previousFolderId };
}

export function pruneDeletedSessionsFromFolders(sessionIds: Iterable<string>): void {
  const removeSet = new Set(Array.from(sessionIds).map((id) => id.trim()).filter(Boolean));
  if (removeSet.size === 0) return;
  const current = readSessionGroupingState();
  let changed = false;

  const nextAssignments: Record<string, string> = {};
  for (const [key, folderId] of Object.entries(current.assignments)) {
    const bare = extractBareSessionId(key);
    if (removeSet.has(key) || removeSet.has(bare)) {
      changed = true;
    } else {
      nextAssignments[key] = folderId;
    }
  }

  const nextPinnedTopOrder = current.pinnedTopOrder.filter((entry) => {
    if (!entry.startsWith(PIN_TOP_PREFIX)) return true;
    const raw = entry.slice(PIN_TOP_PREFIX.length);
    return !removeSet.has(raw) && !removeSet.has(extractBareSessionId(raw));
  });
  if (nextPinnedTopOrder.length !== current.pinnedTopOrder.length) changed = true;

  const nextGroupOrder: Record<string, string[]> = {};
  for (const [groupKey, ids] of Object.entries(current.groupSessionOrder)) {
    const kept = ids.filter(
      (entry) => !removeSet.has(entry) && !removeSet.has(extractBareSessionId(entry)),
    );
    if (kept.length !== ids.length) changed = true;
    if (kept.length > 0) nextGroupOrder[groupKey] = kept;
  }

  if (!changed) return;
  writeState({
    ...current,
    assignments: nextAssignments,
    pinnedTopOrder: nextPinnedTopOrder,
    groupSessionOrder: nextGroupOrder,
  });
}

export function toggleFolderCollapsed(folderId: string): SessionGroupingStateV1 {
  const current = readSessionGroupingState();
  if (!current.folders.some((item) => item.id === folderId)) return current;
  const set = new Set(current.collapsedFolderIds);
  if (set.has(folderId)) set.delete(folderId);
  else set.add(folderId);
  return writeState({
    ...current,
    collapsedFolderIds: Array.from(set),
  });
}

export function expandSessionFolder(folderId: string): SessionGroupingStateV1 {
  const current = readSessionGroupingState();
  if (!current.collapsedFolderIds.includes(folderId)) return current;
  return writeState({
    ...current,
    collapsedFolderIds: current.collapsedFolderIds.filter((id) => id !== folderId),
  });
}

export function savePinnedTopOrder(nextOrder: readonly string[]): SessionGroupingStateV1 {
  const current = readSessionGroupingState();
  recordFeatureUsed("chat_folders");
  return writeState({
    ...current,
    pinnedTopOrder: normalizeStringList(nextOrder),
  });
}

export function saveFolderGroupSessionOrder(
  groupKey: string,
  orderedIds: readonly string[],
): SessionGroupingStateV1 {
  const current = readSessionGroupingState();
  const clean = normalizeStringList(orderedIds);
  const nextGroupOrder = { ...current.groupSessionOrder };
  if (clean.length === 0) {
    delete nextGroupOrder[groupKey];
  } else {
    nextGroupOrder[groupKey] = clean;
  }
  return writeState({
    ...current,
    groupSessionOrder: nextGroupOrder,
  });
}

export function resetFolderGroupSessionOrder(groupKey: string): SessionGroupingStateV1 {
  const current = readSessionGroupingState();
  if (!(groupKey in current.groupSessionOrder)) return current;
  const nextGroupOrder = { ...current.groupSessionOrder };
  delete nextGroupOrder[groupKey];
  return writeState({
    ...current,
    groupSessionOrder: nextGroupOrder,
  });
}

export function readBookmarkedWorkspaces(): string[] {
  return readSessionGroupingState().bookmarkedWorkspaces;
}

export function addBookmarkedWorkspace(path: string): string[] {
  const clean = normalizeWorkspacePath(path);
  const current = readSessionGroupingState();
  if (!clean) return current.bookmarkedWorkspaces;
  const next = normalizePathList([clean, ...current.bookmarkedWorkspaces]);
  return writeState({
    ...current,
    bookmarkedWorkspaces: next,
  }).bookmarkedWorkspaces;
}

export function removeBookmarkedWorkspace(path: string): string[] {
  const clean = normalizeWorkspacePath(path);
  const current = readSessionGroupingState();
  if (!clean) return current.bookmarkedWorkspaces;
  const next = current.bookmarkedWorkspaces.filter((item) => item !== clean);
  if (next.length === current.bookmarkedWorkspaces.length) return current.bookmarkedWorkspaces;
  return writeState({
    ...current,
    bookmarkedWorkspaces: next,
  }).bookmarkedWorkspaces;
}

export function toggleBookmarkedWorkspace(path: string): string[] {
  const clean = normalizeWorkspacePath(path);
  const current = readSessionGroupingState();
  if (!clean) return current.bookmarkedWorkspaces;
  if (current.bookmarkedWorkspaces.includes(clean)) {
    return removeBookmarkedWorkspace(clean);
  }
  return addBookmarkedWorkspace(clean);
}

export function writeSessionGroupingState(state: SessionGroupingStateV1): SessionGroupingStateV1 {
  return writeState(state);
}

export { pruneDeletedScopedSessionsFromFolders } from "@/lib/session-folders-organize";
