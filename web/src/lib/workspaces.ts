import { readUiValue, removeUiValue, subscribeUiStore, writeUiValue } from "@/lib/ui-store";
import { resolveSessionIdAliases } from "@/lib/session-map";
import { currentConnectionScope, parseScopedSessionKey, scopedSessionKey } from "@/lib/session-key";
import { launchProfile } from "@/lib/session-profile";
import { isLegacyBareKeyOwner } from "@/lib/session-ui-state";
import { collectScopedWorkspaceIds, isAmbiguousBareWorkspaceKey } from "@/lib/workspace-session-guard";
import { runtime } from "@/lib/runtime";
import { recordFeatureUsed } from "@/lib/telemetry-features";
/**
 * 一个项目：名字 + 零到多个文件夹，其中一个是主文件夹（`path`）。
 *
 * 项目存在 Desktop 自己的 ui-store 里，不是内核的 `projects.*`。老版本一个项目就是
 * 一个路径，读回来时 `id` 取原路径、`folders` 只有它，所以老数据和按路径存的置顶
 * 都不用迁移。对话按它的工作目录（会话 cwd）落在某个文件夹上，就算这个项目的对话。
 */
export interface WorkspaceProject {
  id: string;
  /** 主文件夹；没有文件夹的项目是 ""。 */
  path: string;
  name: string;
  /** 全部文件夹，按添加顺序；主文件夹也在里面。 */
  folders: string[];
  createdAt: number;
  updatedAt: number;
}

export const WORKSPACE_STORAGE_KEY = "hermes-cn-ui.workspacePath";

const UNNAMED_PROJECT = "未命名项目";

const WORKSPACE_PROJECTS_STORAGE_KEY = "hermes-cn-ui.workspaceProjects";
const SESSION_WORKSPACE_STORAGE_KEY = "hermes-cn-ui.sessionWorkspaces";
const ANNOUNCED_WORKSPACE_STORAGE_KEY = "hermes-cn-ui.announcedSessionWorkspaces";
const ANNOUNCED_WORKSPACE_LIMIT = 500;
const PINNED_WORKSPACE_PROJECTS_STORAGE_KEY = "hermes-cn-ui.pinnedWorkspaceProjects";
const RECENT_WORKSPACES_STORAGE_KEY = "hermes-cn-ui.recentWorkspaces";
const RECENT_WORKSPACES_LIMIT = 20;
const WORKSPACE_CHANGED_EVENT = "hermes-cn-ui.workspaces.changed";
// 用户从项目里移除（或删掉项目）的文件夹：之后打开其中的对话，不再自动给它建项目。
const DETACHED_WORKSPACE_FOLDERS_STORAGE_KEY = "hermes-cn-ui.detachedWorkspaceFolders";

export function workspaceStorageScope(): string {
  if (typeof window === "undefined") return "managed";
  const mode = runtime.getConnectionMode();
  if (mode === "managed") return "managed";
  const target = window.__HERMES_RUNTIME__?.dashboardApiBaseUrl
    ?? window.__HERMES_RUNTIME__?.apiBaseUrl
    ?? "unknown";
  return `${mode}:${encodeURIComponent(target)}`;
}

function scopedKey(key: string): string {
  const scope = workspaceStorageScope();
  return scope === "managed" ? key : `${key}::${scope}`;
}

const WINDOWS_DRIVE = /^[A-Za-z]:/;
const WINDOWS_UNC = /^\\\\/;

/**
 * 路径的统一写法，项目文件夹、对话记录和内核返回的 cwd 都按它比较：
 * - Windows（盘符开头或 `\\server\share`）：分隔符统一成 `\`、盘符大写、去掉重复和结尾的 `\`（`C:\` 保留）；
 * - 其余按 POSIX：去掉重复和结尾的 `/`（根目录 `/` 保留）。
 * `~` 不在这里展开（不知道是哪台机器的主目录），由内核返回的写法接替，见 use-workspace-actions。
 */
export function normalizeWorkspacePath(path: unknown): string {
  if (typeof path !== "string") return "";
  const value = path.trim();
  if (!value) return "";
  if (WINDOWS_DRIVE.test(value) || WINDOWS_UNC.test(value)) {
    const unc = WINDOWS_UNC.test(value);
    let windows = value.replace(/\//g, "\\").replace(/\\{2,}/g, "\\");
    if (unc) windows = `\\${windows}`;
    windows = windows.replace(/^([a-z]):/, (_match, drive: string) => `${drive.toUpperCase()}:`);
    windows = windows.replace(/\\+$/, "");
    return /^[A-Z]:$/.test(windows) ? `${windows}\\` : windows;
  }
  const posix = value.replace(/\/{2,}/g, "/");
  return posix === "/" ? "/" : posix.replace(/\/+$/, "");
}

/**
 * 文件夹被挪走后，内核续聊时会把对话的 cwd 换成最近一级还在的上级目录（或它的 git 根）并写回库里
 * （内核 session_workdir._display_session_cwd → _heal_dead_cwd）。内核的 cwd 是本地记录路径的上级目录时，
 * 返回本地记录的原文件夹（调用方再确认它确实不存在）；否则返回 ""，以内核为准。
 */
export function healedWorkspaceOrigin(recorded: unknown, backend: unknown): string {
  const original = normalizeWorkspacePath(recorded);
  return original && isWorkspaceAncestor(backend, original) ? original : "";
}

/** `parent` 是不是 `child` 的上级目录（不含相同）。 */
export function isWorkspaceAncestor(parent: unknown, child: unknown): boolean {
  const up = normalizeWorkspacePath(parent);
  const down = normalizeWorkspacePath(child);
  if (!up || !down || up === down) return false;
  const separator = WINDOWS_DRIVE.test(up) || WINDOWS_UNC.test(up) ? "\\" : "/";
  return down.startsWith(up.endsWith(separator) ? up : `${up}${separator}`);
}

export function workspaceNameFromPath(path: string): string {
  const normalized = normalizeWorkspacePath(path).replace(/\\/g, "/");
  return normalized.split("/").pop() || normalized || "NewProject";
}

function emitWorkspaceChange(): void {
  try {
    window.dispatchEvent(new Event(WORKSPACE_CHANGED_EVENT));
  } catch {}
}

function readJSON<T>(key: string, fallback: T): T {
  return readUiValue<T>(scopedKey(key), fallback);
}

function writeJSON(key: string, value: unknown): void {
  writeUiValue(scopedKey(key), value);
  emitWorkspaceChange();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function normalizeWorkspacePathList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  return value.flatMap((item) => {
    const path = normalizeWorkspacePath(item);
    if (!path || seen.has(path)) return [];
    seen.add(path);
    return [path];
  });
}

export function readWorkspacePath(): string {
  return normalizeWorkspacePath(readUiValue(scopedKey(WORKSPACE_STORAGE_KEY), ""));
}

export function writeWorkspacePath(path: string): void {
  const normalized = normalizeWorkspacePath(path);
  if (normalized) {
    writeUiValue(scopedKey(WORKSPACE_STORAGE_KEY), normalized);
  } else {
    removeUiValue(scopedKey(WORKSPACE_STORAGE_KEY));
  }
  emitWorkspaceChange();
}

export function readWorkspaceProjects(): WorkspaceProject[] {
  const rawValue = readJSON<unknown>(WORKSPACE_PROJECTS_STORAGE_KEY, []);
  const raw = Array.isArray(rawValue) ? rawValue : [];
  const seenIds = new Set<string>();
  // 一个文件夹只归一个项目，重复的留给先出现的那个。
  const seenFolders = new Set<string>();
  return raw.flatMap((item) => {
    if (!isRecord(item)) return [];
    const storedPath = normalizeWorkspacePath(item.path);
    const storedId = typeof item.id === "string" ? item.id.trim() : "";
    const id = storedId || storedPath;
    if (!id || seenIds.has(id)) return [];
    // 老数据只有 path；新数据 folders 按添加顺序，path 是其中的主文件夹。
    const allFolders = normalizeWorkspacePathList([
      ...(Array.isArray(item.folders) ? item.folders : []),
      ...(storedPath ? [storedPath] : []),
    ]).filter((folder) => !seenFolders.has(folder));
    if (!storedId && allFolders.length === 0) return [];
    seenIds.add(id);
    for (const folder of allFolders) seenFolders.add(folder);
    const path = storedPath && allFolders.includes(storedPath) ? storedPath : allFolders[0] ?? "";
    const name = typeof item.name === "string" ? item.name.trim() : "";
    const createdAt = typeof item.createdAt === "number" && Number.isFinite(item.createdAt) ? item.createdAt : Date.now();
    const updatedAt = typeof item.updatedAt === "number" && Number.isFinite(item.updatedAt) ? item.updatedAt : Date.now();
    return [{
      id,
      path,
      name: name || (path ? workspaceNameFromPath(path) : UNNAMED_PROJECT),
      folders: allFolders,
      createdAt,
      updatedAt,
    }];
  });
}

function writeWorkspaceProjects(projects: WorkspaceProject[]): void {
  writeJSON(
    WORKSPACE_PROJECTS_STORAGE_KEY,
    projects.map(({ id, path, name, folders, createdAt, updatedAt }) => ({
      id, path, name, folders, createdAt, updatedAt,
    })),
  );
}

function newProjectId(): string {
  const random = typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID().replace(/-/g, "").slice(0, 12)
    : Math.random().toString(36).slice(2, 14);
  return `prj_${random}`;
}

/** 按 id 找项目；老链接（`/projects/<路径>`）按文件夹路径也能找到。 */
export function findWorkspaceProject(
  projects: readonly WorkspaceProject[],
  key: string | null | undefined,
): WorkspaceProject | null {
  const raw = typeof key === "string" ? key.trim() : "";
  if (!raw) return null;
  const byId = projects.find((project) => project.id === raw);
  if (byId) return byId;
  const path = normalizeWorkspacePath(raw);
  return projects.find((project) => project.folders.includes(path)) ?? null;
}

/** 这个工作目录属于哪个项目（文件夹完全相同才算）。 */
export function projectForWorkspace(
  projects: readonly WorkspaceProject[],
  workspacePath: string | null | undefined,
): WorkspaceProject | null {
  const path = normalizeWorkspacePath(workspacePath);
  if (!path) return null;
  return projects.find((project) => project.folders.includes(path)) ?? null;
}

/** 项目详情页的地址。 */
export function workspaceProjectRoute(project: Pick<WorkspaceProject, "id">): string {
  return `/projects/${encodeURIComponent(project.id)}`;
}

/**
 * 记住一个文件夹对应的项目：已经属于某个项目就只刷新时间（给了名字顺带改名），
 * 否则新建一个只有这个文件夹的项目。
 */
export function rememberWorkspaceProject(
  path: string,
  name?: string,
  options: { implicit?: boolean } = {},
): WorkspaceProject | null {
  const normalized = normalizeWorkspacePath(path);
  if (!normalized) return null;

  const now = Date.now();
  const projects = readWorkspaceProjects();
  const existing = projectForWorkspace(projects, normalized);
  // 顺带记录（打开对话、发消息）时，用户移除过的文件夹不再自动建项目；用户亲手选的才算。
  if (!existing) {
    if (options.implicit && readDetachedWorkspaceFolders().has(normalized)) return null;
    attachWorkspaceFolders([normalized]);
  }
  const displayName = typeof name === "string" ? name.trim() : "";
  const nextProject: WorkspaceProject = existing
    ? {
        ...existing,
        name: displayName || existing.name || workspaceNameFromPath(normalized),
        updatedAt: now,
      }
    : {
        id: newProjectId(),
        path: normalized,
        name: displayName || workspaceNameFromPath(normalized),
        folders: [normalized],
        createdAt: now,
        updatedAt: now,
      };

  writeWorkspaceProjects([
    nextProject,
    ...projects.filter((item) => item.id !== nextProject.id),
  ]);
  return nextProject;
}

function readDetachedWorkspaceFolders(): Set<string> {
  return new Set(normalizeWorkspacePathList(readJSON<unknown>(DETACHED_WORKSPACE_FOLDERS_STORAGE_KEY, [])));
}

function detachWorkspaceFolders(paths: Iterable<string>): void {
  const detached = readDetachedWorkspaceFolders();
  const before = detached.size;
  for (const path of paths) {
    const folder = normalizeWorkspacePath(path);
    if (folder) detached.add(folder);
  }
  if (detached.size !== before) writeJSON(DETACHED_WORKSPACE_FOLDERS_STORAGE_KEY, Array.from(detached).slice(-500));
}

function attachWorkspaceFolders(paths: Iterable<string>): void {
  const detached = readDetachedWorkspaceFolders();
  let changed = false;
  for (const path of paths) {
    if (detached.delete(normalizeWorkspacePath(path))) changed = true;
  }
  if (changed) writeJSON(DETACHED_WORKSPACE_FOLDERS_STORAGE_KEY, Array.from(detached));
}

/** 新建项目，可以先不给文件夹。 */
export function createWorkspaceProject(name: string, folders: string[] = []): WorkspaceProject {
  const now = Date.now();
  const projects = readWorkspaceProjects();
  const clean = normalizeWorkspacePathList(folders);
  const taken = new Set(projects.flatMap((project) => project.folders));
  const owned = clean.filter((folder) => !taken.has(folder));
  attachWorkspaceFolders(owned);
  const project: WorkspaceProject = {
    id: newProjectId(),
    path: owned[0] ?? "",
    name: name.trim() || (owned[0] ? workspaceNameFromPath(owned[0]) : UNNAMED_PROJECT),
    folders: owned,
    createdAt: now,
    updatedAt: now,
  };
  writeWorkspaceProjects([project, ...projects]); recordFeatureUsed("projects");
  return project;
}

function updateWorkspaceProject(
  key: string,
  change: (project: WorkspaceProject, others: WorkspaceProject[]) => WorkspaceProject,
): WorkspaceProject | null {
  const projects = readWorkspaceProjects();
  const current = findWorkspaceProject(projects, key);
  if (!current) return null;
  const others = projects.filter((item) => item.id !== current.id);
  const changed = change(current, others);
  const folders = normalizeWorkspacePathList(changed.folders);
  const next: WorkspaceProject = {
    ...changed,
    folders,
    path: folders.includes(changed.path) ? changed.path : folders[0] ?? "",
    updatedAt: Date.now(),
  };
  // 一个文件夹只属于一个项目：挪进来的文件夹从别的项目里拿掉，别的项目因此一个
  // 文件夹都不剩、又是自动建的（名字就是文件夹名）时整个去掉。
  const claimed = new Set(next.folders);
  const removedIds: string[] = [];
  const rest = others.flatMap((item) => {
    if (!item.folders.some((folder) => claimed.has(folder))) return [item];
    const remaining = item.folders.filter((folder) => !claimed.has(folder));
    const autoNamed = item.folders.some((folder) => workspaceNameFromPath(folder) === item.name);
    if (remaining.length === 0 && autoNamed) {
      removedIds.push(item.id);
      return [];
    }
    return [{
      ...item,
      folders: remaining,
      path: remaining.includes(item.path) ? item.path : remaining[0] ?? "",
    }];
  });
  attachWorkspaceFolders(next.folders);
  writeWorkspaceProjects(projects.flatMap((item) => {
    if (item.id === current.id) return [next];
    return rest.filter((other) => other.id === item.id);
  }));
  if (removedIds.length > 0) unpinWorkspaceProjects(removedIds);
  return next;
}

/** 这个文件夹现在归哪个项目（不含 exceptId 自己）。 */
export function workspaceFolderOwner(path: string, exceptId?: string): WorkspaceProject | null {
  const normalized = normalizeWorkspacePath(path);
  if (!normalized) return null;
  return readWorkspaceProjects().find(
    (project) => project.id !== exceptId && project.folders.includes(normalized),
  ) ?? null;
}

export function renameWorkspaceProject(key: string, name: string): WorkspaceProject | null {
  const nextName = name.trim();
  if (!nextName) return null;
  return updateWorkspaceProject(key, (project) => ({ ...project, name: nextName }));
}

/** 追加一个文件夹；primary 为 true 时设成主文件夹。没有文件夹的项目加的第一个就是主文件夹。 */
export function addWorkspaceProjectFolder(
  key: string,
  path: string,
  options: { primary?: boolean } = {},
): WorkspaceProject | null {
  const folder = normalizeWorkspacePath(path);
  if (!folder) return null;
  return updateWorkspaceProject(key, (project) => ({
    ...project,
    folders: project.folders.includes(folder) ? project.folders : [...project.folders, folder],
    path: options.primary || !project.path ? folder : project.path,
  }));
}

/** 移除一个文件夹；移除的是主文件夹时，剩下的第一个接替。 */
export function removeWorkspaceProjectFolder(key: string, path: string): WorkspaceProject | null {
  const folder = normalizeWorkspacePath(path);
  const project = updateWorkspaceProject(key, (current) => {
    const folders = current.folders.filter((item) => item !== folder);
    return { ...current, folders, path: current.path === folder ? folders[0] ?? "" : current.path };
  });
  if (project) detachWorkspaceFolders([folder]);
  return project;
}

export function setWorkspaceProjectPrimary(key: string, path: string): WorkspaceProject | null {
  const folder = normalizeWorkspacePath(path);
  return updateWorkspaceProject(key, (project) => (
    project.folders.includes(folder) ? { ...project, path: folder } : project
  ));
}

/**
 * 把项目里的一个文件夹换成新路径（文件夹挪了位置），位置和主文件夹身份不变。
 * 只改项目本身；对话的工作目录由调用方经内核迁移后再用 {@link moveSessionWorkspaces} 记下。
 */
export function replaceWorkspaceProjectFolder(
  key: string,
  fromPath: string,
  toPath: string,
): WorkspaceProject | null {
  const from = normalizeWorkspacePath(fromPath);
  const to = normalizeWorkspacePath(toPath);
  if (!to) return null;
  const project = updateWorkspaceProject(key, (current) => {
    const folders = current.folders.includes(from)
      ? current.folders.map((item) => (item === from ? to : item))
      : [...current.folders, to];
    const path = current.path === from || !current.path ? to : current.path;
    return { ...current, folders, path };
  });
  if (project && from && readWorkspacePath() === from) writeWorkspacePath(to);
  return project;
}

export function readPinnedWorkspaceProjectPaths(): Set<string> {
  return new Set(
    normalizeWorkspacePathList(readJSON<unknown>(PINNED_WORKSPACE_PROJECTS_STORAGE_KEY, [])),
  );
}

export function writePinnedWorkspaceProjectPaths(paths: Iterable<string>): Set<string> {
  const cleanPaths = normalizeWorkspacePathList(Array.from(paths));
  writeJSON(PINNED_WORKSPACE_PROJECTS_STORAGE_KEY, cleanPaths);
  return new Set(cleanPaths);
}

export function isWorkspaceProjectPinned(path: string): boolean {
  const normalized = normalizeWorkspacePath(path);
  return normalized ? readPinnedWorkspaceProjectPaths().has(normalized) : false;
}

export function togglePinnedWorkspaceProject(path: string): Set<string> {
  const normalized = normalizeWorkspacePath(path);
  const paths = readPinnedWorkspaceProjectPaths();
  if (!normalized) return paths;
  if (paths.has(normalized)) paths.delete(normalized);
  else paths.add(normalized);
  return writePinnedWorkspaceProjectPaths(paths);
}

export function unpinWorkspaceProjects(pathsToUnpin: Iterable<string>): Set<string> {
  const paths = readPinnedWorkspaceProjectPaths();
  let changed = false;
  for (const path of pathsToUnpin) {
    const normalized = normalizeWorkspacePath(path);
    if (normalized && paths.delete(normalized)) changed = true;
  }
  return changed ? writePinnedWorkspaceProjectPaths(paths) : paths;
}

function readRawSessionWorkspaceMap(): Record<string, string> {
  const raw = readJSON<unknown>(SESSION_WORKSPACE_STORAGE_KEY, {});
  if (!isRecord(raw)) return {};
  return Object.fromEntries(
    Object.entries(raw).flatMap(([sessionId, path]) => {
      const normalizedSessionId = sessionId.trim();
      const normalized = normalizeWorkspacePath(path);
      return normalizedSessionId && normalized ? [[normalizedSessionId, normalized]] : [];
    }),
  );
}

function withSessionIdAliases(map: Record<string, string>): Record<string, string> {
  const expanded = { ...map };
  const launchOwner = launchProfile();
  const scopedIds = collectScopedWorkspaceIds(map, currentConnectionScope());
  for (const [sessionId, workspacePath] of Object.entries(map)) {
    if (sessionId.startsWith("[") || isAmbiguousBareWorkspaceKey(sessionId, launchOwner, scopedIds)) continue;
    for (const alias of resolveSessionIdAliases(sessionId, { includeExpired: true })) {
      if (!expanded[alias]) expanded[alias] = workspacePath;
    }
  }
  return expanded;
}

export function removeWorkspaceProject(key: string): void {
  const projects = readWorkspaceProjects();
  const project = findWorkspaceProject(projects, key);
  if (!project) return;

  const folders = new Set(project.folders);
  const sessionMap = readRawSessionWorkspaceMap();
  const nextSessionMap = Object.fromEntries(
    Object.entries(sessionMap).filter(([, workspacePath]) => !folders.has(workspacePath)),
  );

  writeWorkspaceProjects(projects.filter((item) => item.id !== project.id));
  writeJSON(SESSION_WORKSPACE_STORAGE_KEY, nextSessionMap);
  detachWorkspaceFolders(project.folders);

  if (folders.has(readWorkspacePath())) {
    writeWorkspacePath("");
  }

  unpinWorkspaceProjects([project.id, ...project.folders]);
}

export function readRecentWorkspacePaths(): string[] {
  return normalizeWorkspacePathList(readJSON<unknown>(RECENT_WORKSPACES_STORAGE_KEY, [])).slice(
    0,
    RECENT_WORKSPACES_LIMIT,
  );
}

export function rememberRecentWorkspacePath(path: string): string[] {
  const normalized = normalizeWorkspacePath(path);
  if (!normalized) return readRecentWorkspacePaths();
  const next = normalizeWorkspacePathList([normalized, ...readRecentWorkspacePaths()]).slice(
    0,
    RECENT_WORKSPACES_LIMIT,
  );
  writeJSON(RECENT_WORKSPACES_STORAGE_KEY, next);
  return next;
}

export function readSessionWorkspaceMap(): Record<string, string> {
  return withSessionIdAliases(readRawSessionWorkspaceMap());
}

export function rememberSessionWorkspace(
  sessionId: string | null | undefined,
  path: string,
  profile?: string | null,
): void {
  const normalizedSessionId = sessionId?.trim();
  const normalizedPath = normalizeWorkspacePath(path);
  if (!normalizedSessionId || !normalizedPath) return;

  const map = readRawSessionWorkspaceMap();
  const cleanProfile = profile?.trim();
  const clearObsoleteBare = Boolean(cleanProfile && isLegacyBareKeyOwner(cleanProfile));
  const aliases = resolveSessionIdAliases(normalizedSessionId, { includeExpired: true });
  for (const alias of aliases.length > 0 ? aliases : [normalizedSessionId]) {
    if (cleanProfile) {
      map[scopedSessionKey({ id: alias, profile: cleanProfile })] = normalizedPath;
      if (clearObsoleteBare) delete map[alias];
    } else {
      map[alias] = normalizedPath;
    }
  }
  writeJSON(SESSION_WORKSPACE_STORAGE_KEY, map);
  rememberRecentWorkspacePath(normalizedPath);
}

/** P0-6 profile-safe workspace lookup: exact composite key → backendCwd → unambiguous legacy bare key. */
export function resolveSessionWorkspaceForOwner(
  workspaceMap: Readonly<Record<string, string>>,
  sessionId: string | null | undefined,
  backendCwd: string | null | undefined,
  profile?: string | null,
): string {
  const cleanId = sessionId?.trim();
  if (cleanId) {
    const scoped = normalizeWorkspacePath(workspaceMap[scopedSessionKey({ id: cleanId, profile })]);
    if (scoped) return scoped;
  }
  const fromBackend = normalizeWorkspacePath(backendCwd);
  if (fromBackend) return fromBackend;
  if (cleanId && isLegacyBareKeyOwner(profile)) {
    const scopedIds = collectScopedWorkspaceIds(workspaceMap, currentConnectionScope());
    if (!isAmbiguousBareWorkspaceKey(cleanId, launchProfile(), scopedIds)) {
      return normalizeWorkspacePath(workspaceMap[cleanId]);
    }
  }
  return "";
}

/**
 * 对话的工作目录在内核里已经改好（`session.cwd.set` / `session.workspace.move`）后，
 * 把本地的对话 → 文件夹记录跟着改：携带 `profile` 时只写 `(connection, profile, id)` 复合键，
 * 不再写裸 `session_id -> cwd` 别名，避免跨档案同名会话串入工作区筛选。
 */
export function moveSessionWorkspaces(
  sessionIds: Array<string | null | undefined>,
  path: string,
  profile?: string | null,
): void {
  const normalizedPath = normalizeWorkspacePath(path);
  if (!normalizedPath) return;
  const map = readRawSessionWorkspaceMap();
  const cleanProfile = profile?.trim();
  const clearObsoleteBare = Boolean(cleanProfile && isLegacyBareKeyOwner(cleanProfile));
  let changed = false;
  for (const sessionId of sessionIds) {
    const key = sessionId?.trim();
    if (!key) continue;
    const aliases = resolveSessionIdAliases(key, { includeExpired: true });
    for (const alias of [key, ...aliases]) {
      const storageKey = cleanProfile
        ? scopedSessionKey({ id: alias, profile: cleanProfile })
        : alias;
      if (map[storageKey] !== normalizedPath) {
        map[storageKey] = normalizedPath;
        changed = true;
      }
      if (clearObsoleteBare && alias in map) {
        delete map[alias];
        changed = true;
      }
    }
  }
  if (changed) writeJSON(SESSION_WORKSPACE_STORAGE_KEY, map);
  rememberWorkspaceProject(normalizedPath);
}

export interface WorkspaceSessionEntry {
  sessionId: string;
  profile?: string;
  /** True when decoded from a composite `(connection, profile, sessionId)` storage key. */
  scoped: boolean;
}

/**
 * Decode stored workspace mappings for `path` scoped to the current connection,
 * returning bare `sessionId` + optional owner `profile` (never serialized storage keys).
 */
export function sessionRefsInWorkspace(path: string): WorkspaceSessionEntry[] {
  const normalized = normalizeWorkspacePath(path);
  if (!normalized) return [];
  const rawMap = readRawSessionWorkspaceMap();
  const conn = currentConnectionScope();
  const allowBare = isLegacyBareKeyOwner(undefined);
  const launchOwner = launchProfile();
  const scopedIds = collectScopedWorkspaceIds(rawMap, conn);
  const seen = new Set<string>();
  const out: WorkspaceSessionEntry[] = [];
  for (const [rawKey, workspacePath] of Object.entries(rawMap)) {
    if (workspacePath !== normalized) continue;
    const parsed = parseScopedSessionKey(rawKey);
    if (parsed) {
      if (parsed.connection !== conn) continue;
      const dedupe = `${parsed.profile}\0${parsed.sessionId}`;
      if (seen.has(dedupe)) continue;
      seen.add(dedupe);
      out.push({ sessionId: parsed.sessionId, profile: parsed.profile, scoped: true });
      continue;
    }
    if (!allowBare || isAmbiguousBareWorkspaceKey(rawKey, launchOwner, scopedIds)) continue;
    const dedupe = `\0${rawKey}`;
    if (seen.has(dedupe)) continue;
    seen.add(dedupe);
    out.push({ sessionId: rawKey, scoped: false });
  }
  return out;
}

/** 记录在这个文件夹下的对话 id（已解码复合键，不再返回序列化存储键）。 */
export function sessionIdsInWorkspace(path: string): string[] {
  return Array.from(new Set(sessionRefsInWorkspace(path).map((entry) => entry.sessionId)));
}

/**
 * Resolve the workspace that should be shown for a session.
 *
 * Precedence:
 *   1. The backend's stored `cwd` for the session (source of truth — survives
 *      across devices, storage clears, and sessions created before this build).
 *   2. The client-side session→workspace map, keyed by any of the session's ids
 *      (gateway / persistent), for sessions the backend has no explicit cwd for
 *      (legacy sessions, or ones where the user never picked a folder).
 *
 * Returns "" when no workspace is known for the session, so the caller can fall
 * back to its own default (e.g. the last-used global workspace).
 */
export function resolveSessionWorkspace(
  backendCwd: string | null | undefined,
  sessionIds: Array<string | null | undefined>,
  profile?: string | null,
): string {
  const fromBackend = normalizeWorkspacePath(backendCwd);
  if (fromBackend) return fromBackend;

  const map = readSessionWorkspaceMap();
  const allowBare = isLegacyBareKeyOwner(profile);
  const scopedIds = allowBare ? collectScopedWorkspaceIds(map, currentConnectionScope()) : undefined;
  for (const sessionId of sessionIds) {
    const key = sessionId?.trim();
    if (!key) continue;
    const fromScoped = normalizeWorkspacePath(map[scopedSessionKey({ id: key, profile })]);
    if (fromScoped) return fromScoped;
    if (allowBare && !isAmbiguousBareWorkspaceKey(key, launchProfile(), scopedIds)) {
      const fromMap = normalizeWorkspacePath(map[key]);
      if (fromMap) return fromMap;
    }
  }
  return "";
}

export function mirrorSessionWorkspaceMapping(
  gatewaySessionId: string | null | undefined,
  persistentSessionId: string | null | undefined,
  profile?: string | null,
): void {
  const gatewayId = gatewaySessionId?.trim();
  const persistentId = persistentSessionId?.trim();
  if (!gatewayId || !persistentId || gatewayId === persistentId) return;
  const map = readRawSessionWorkspaceMap();
  const cleanProfile = profile?.trim();
  const keyA = cleanProfile ? scopedSessionKey({ id: gatewayId, profile: cleanProfile }) : gatewayId;
  const keyB = cleanProfile ? scopedSessionKey({ id: persistentId, profile: cleanProfile }) : persistentId;
  if (!cleanProfile) {
    const scopedIds = collectScopedWorkspaceIds(map, currentConnectionScope());
    const launchOwner = launchProfile();
    if (
      isAmbiguousBareWorkspaceKey(gatewayId, launchOwner, scopedIds) ||
      isAmbiguousBareWorkspaceKey(persistentId, launchOwner, scopedIds)
    ) return;
  }
  const workspacePath = normalizeWorkspacePath(map[keyA] ?? map[keyB]);
  if (!workspacePath || (map[keyA] === workspacePath && map[keyB] === workspacePath)) return;
  map[keyA] = workspacePath;
  map[keyB] = workspacePath;
  writeJSON(SESSION_WORKSPACE_STORAGE_KEY, map);
  rememberRecentWorkspacePath(workspacePath);
}

export function subscribeWorkspaceChanges(listener: () => void): () => void {
  window.addEventListener(WORKSPACE_CHANGED_EVENT, listener);
  const unsubscribe = subscribeUiStore(listener);
  return () => {
    window.removeEventListener(WORKSPACE_CHANGED_EVENT, listener);
    unsubscribe();
  };
}

function readAnnouncedWorkspaceMap(): Record<string, string> {
  const value = readJSON<unknown>(ANNOUNCED_WORKSPACE_STORAGE_KEY, {});
  if (!isRecord(value)) return {};
  return Object.fromEntries(
    Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
  );
}

function announcementKeys(sessionIds: Array<string | null | undefined>): string[] {
  const keys = new Set<string>();
  for (const sessionId of sessionIds) {
    const key = sessionId?.trim();
    if (!key) continue;
    keys.add(key);
    for (const alias of resolveSessionIdAliases(key, { includeExpired: true })) keys.add(alias);
  }
  return [...keys];
}

// The workspace block tells the model which folder the user picked. Core
// already puts the session cwd in the system prompt, so the block only needs
// to reach the model once per session and again when the user switches
// folders. Re-sending it with every message repeats tokens and keeps
// overriding a cwd the agent has since moved to on purpose.
export function workspaceNeedsAnnouncement(
  sessionIds: Array<string | null | undefined>,
  path: string | null | undefined,
): boolean {
  const normalized = normalizeWorkspacePath(path);
  if (!normalized) return false;
  const keys = announcementKeys(sessionIds);
  if (keys.length === 0) return true;
  const map = readAnnouncedWorkspaceMap();
  return !keys.some((key) => map[key] === normalized);
}

export function rememberAnnouncedWorkspace(
  sessionIds: Array<string | null | undefined>,
  path: string | null | undefined,
): void {
  const normalized = normalizeWorkspacePath(path);
  const keys = announcementKeys(sessionIds);
  if (!normalized || keys.length === 0) return;
  const map = readAnnouncedWorkspaceMap();
  for (const key of keys) {
    delete map[key];
    map[key] = normalized;
  }
  const entries = Object.entries(map);
  const kept = entries.length > ANNOUNCED_WORKSPACE_LIMIT
    ? entries.slice(entries.length - ANNOUNCED_WORKSPACE_LIMIT)
    : entries;
  writeUiValue(scopedKey(ANNOUNCED_WORKSPACE_STORAGE_KEY), Object.fromEntries(kept));
}
