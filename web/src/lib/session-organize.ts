import type { SessionSummary } from "@hermes/protocol";
import {
  assertConnectionFence,
  captureConnectionFence,
  isConnectionSwitchedError,
  type BackendConnectionFence,
} from "@/lib/connection-fence";
import { fetchJSON } from "@/lib/transport";
import type { SessionFolder } from "@/lib/session-folders";
import { groupByProfile, scopedSessionKey } from "@/lib/session-key";
import { sessionDisplayTitle } from "@/lib/session-title";

export const MAX_ORGANIZE_REQUEST_SESSIONS = 60;
export const MAX_ORGANIZE_REQUEST_FOLDERS = 100;
export const MAX_ORGANIZE_NEW_FOLDERS = 12;
export const MAX_ORGANIZE_FOLDER_NAME_LEN = 40;
export const MODEL_UNAVAILABLE_FALLBACK_NOTICE =
  "当前模型暂时不可用（连不上或未配置可用模型），已改用本地目录与关键词生成整理建议；也可切到可用模型后重试。";

export interface OrganizeProposedFolder {
  /** Stable key inside the preview dialog (matches original AI-suggested name). */
  key: string;
  name: string;
  description: string;
}

export interface OrganizeProposedMove {
  sessionId: string;
  profile: string;
  /** P0-6 composite key `(connection, profile, session_id)` preventing cross-profile collisions. */
  sessionKey: string;
  title: string;
  /** Existing folder ID when moving into an already-present folder. */
  folderId: string | null;
  /** References `OrganizeProposedFolder.key` when moving into a newly proposed folder. */
  newFolderKey: string | null;
}

export type OrganizePlanSource = "ai" | "local_fallback";

export interface OrganizePlan {
  newFolders: OrganizeProposedFolder[];
  moves: OrganizeProposedMove[];
  model: string | null;
  source: OrganizePlanSource;
  fallbackNotice?: string;
}

export interface OrganizeSelectionDraft {
  /** key (original proposed name) -> edited folder name */
  renamedFolders: Record<string, string>;
  /** keys of excluded proposed new folders */
  excludedFolderKeys: ReadonlySet<string>;
  /** sessionIds unchecked by the user */
  uncheckedSessionIds: ReadonlySet<string>;
}

export interface EffectiveOrganizeSelection {
  newFolders: Array<{ key: string; name: string; description: string }>;
  moves: Array<{
    sessionId: string;
    profile: string;
    folderId: string | null;
    newFolderName: string | null;
  }>;
  moveCount: number;
  newFolderCount: number;
}

interface RawOrganizeApiResponse {
  new_folders?: Array<{ name?: unknown; description?: unknown; note?: unknown }>;
  newFolders?: Array<{ name?: unknown; description?: unknown; note?: unknown }>;
  moves?: Array<{
    session_id?: unknown;
    sessionId?: unknown;
    folder_id?: unknown;
    folderId?: unknown;
    new_folder_name?: unknown;
    newFolderName?: unknown;
  }>;
  model?: unknown;
}

export interface RequestOrganizeInput {
  folders: readonly SessionFolder[];
  sessions: readonly SessionSummary[];
  ownerOf: (sess: SessionSummary) => string;
  locale?: string;
  profile?: string;
  signal?: AbortSignal;
  /** Originating connection fence checked before every profile POST and after each reply. */
  fence?: BackendConnectionFence;
}

const GENERIC_DIR_NAMES = new Set([
  "",
  "home",
  "users",
  "user",
  "desktop",
  "documents",
  "downloads",
  "tmp",
  "temp",
  "var",
  "workspace",
  "projects",
  "code",
  "dev",
  "src",
]);

const STOP_KEYWORDS = new Set([
  "对话",
  "新对话",
  "问题",
  "一下",
  "帮我",
  "帮忙",
  "如何",
  "怎么",
  "关于",
  "这个",
  "那个",
  "进行",
  "使用",
  "检查",
  "测试",
  "修复",
  "优化",
  "the",
  "and",
  "for",
  "with",
  "from",
  "that",
  "this",
  "fix",
  "add",
  "update",
  "test",
  "check",
  "chat",
  "new",
]);

function cleanFolderName(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return raw
    .replace(/[,，]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_ORGANIZE_FOLDER_NAME_LEN);
}

function clipText(raw: string | null | undefined, maxLen: number): string | undefined {
  const clean = (raw ?? "").trim();
  if (!clean) return undefined;
  return clean.length <= maxLen ? clean : clean.slice(0, maxLen).trim();
}

function cwdBasename(cwd: string | null | undefined): string {
  const clean = (cwd ?? "").trim().replace(/[\\/]+$/, "");
  if (!clean) return "";
  const idx = Math.max(clean.lastIndexOf("/"), clean.lastIndexOf("\\"));
  return idx >= 0 ? clean.slice(idx + 1).trim() : clean;
}

function normalizePathPrefix(path: string | null | undefined): string {
  return (path ?? "").trim().replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

function isAbortError(error: unknown): boolean {
  if (error instanceof DOMException && error.name === "AbortError") return true;
  if (error instanceof Error && error.name === "AbortError") return true;
  return false;
}

function extractHttpStatus(error: unknown): number | null {
  const message = error instanceof Error ? error.message : String(error ?? "");
  const match = message.match(/^HTTP\s+(\d{3})\b/i);
  return match ? Number(match[1]) : null;
}

function isModelUnavailableOrNetworkError(error: unknown): boolean {
  if (isAbortError(error) || isConnectionSwitchedError(error)) return false;
  const status = extractHttpStatus(error);
  if (status === 401 || status === 403) return false;
  if (status === 502 || status === 503 || status === 504) return true;
  if (status !== null) return false;
  const msg = error instanceof Error ? error.message : String(error ?? "");
  return /timeout|timed out|failed to fetch|fetch failed|load failed|network|econnrefused|econnreset|enotfound|unreachable|connection|socket/i.test(msg);
}

export function formatOrganizeErrorMessage(error: unknown): string {
  const status = extractHttpStatus(error);
  if (status === 503) {
    return "当前没有可用于整理的文本模型，且本地未能自动归类，请先在设置中配置模型后重试。";
  }
  if (status === 502) {
    return "整理方案生成失败：当前模型服务不可达或返回异常，且本地未能自动归类，请检查模型配置后重试。";
  }
  if (status === 504) {
    return "整理方案生成失败：模型响应超时，且本地未能自动归类，请检查模型连接后重试。";
  }
  if (status === 401 || status === 403) {
    return "当前会话鉴权已失效，请刷新或重连后端后重试。";
  }
  if (status !== null && status >= 400) {
    return "暂时没能生成整理方案，请稍后重试。";
  }
  const msg = error instanceof Error ? error.message : String(error ?? "");
  if (/timeout|timed out/i.test(msg)) {
    return "分析超时且本地未能自动归类，请检查模型连接后重试。";
  }
  return "当前模型或后端连接不可达，且本地未能自动归类，请检查网络与模型配置后重试。";
}

function sanitizeApiPlan(
  raw: RawOrganizeApiResponse,
  folders: readonly SessionFolder[],
  sessions: readonly SessionSummary[],
  ownerOf: (sess: SessionSummary) => string,
): OrganizePlan {
  const existingById = new Map(folders.map((f) => [f.id, f]));
  const existingByLower = new Map(folders.map((f) => [f.name.trim().toLowerCase(), f]));
  const sessionById = new Map(sessions.map((s) => [s.id, s]));

  const rawNew = Array.isArray(raw.new_folders)
    ? raw.new_folders
    : Array.isArray(raw.newFolders)
      ? raw.newFolders
      : [];

  const proposedNew: OrganizeProposedFolder[] = [];
  const newByLower = new Map<string, string>();
  for (const item of rawNew) {
    if (proposedNew.length >= MAX_ORGANIZE_NEW_FOLDERS) break;
    if (!item || typeof item !== "object") continue;
    const name = cleanFolderName(item.name);
    const lowered = name.toLowerCase();
    if (!name || existingByLower.has(lowered) || newByLower.has(lowered)) continue;
    const descRaw = typeof item.description === "string"
      ? item.description
      : typeof item.note === "string"
        ? item.note
        : "";
    newByLower.set(lowered, name);
    proposedNew.push({
      key: name,
      name,
      description: descRaw.trim().slice(0, 300),
    });
  }

  const rawMoves = Array.isArray(raw.moves) ? raw.moves : [];
  const moves: OrganizeProposedMove[] = [];
  const seenSessionIds = new Set<string>();
  const usedNewKeys = new Set<string>();

  for (const item of rawMoves) {
    if (!item || typeof item !== "object") continue;
    const sid = typeof item.session_id === "string"
      ? item.session_id.trim()
      : typeof item.sessionId === "string"
        ? item.sessionId.trim()
        : "";
    if (!sid || seenSessionIds.has(sid)) continue;
    const sess = sessionById.get(sid);
    if (!sess) continue;

    const rawFid = typeof item.folder_id === "string"
      ? item.folder_id.trim()
      : typeof item.folderId === "string"
        ? item.folderId.trim()
        : "";
    const rawNewName = cleanFolderName(
      item.new_folder_name !== undefined ? item.new_folder_name : item.newFolderName,
    );

    let folderId: string | null = null;
    let newFolderKey: string | null = null;
    if (rawFid && existingById.has(rawFid)) {
      folderId = rawFid;
    } else if (rawNewName) {
      const lowered = rawNewName.toLowerCase();
      const matchedExisting = existingByLower.get(lowered);
      if (matchedExisting) {
        folderId = matchedExisting.id;
      } else {
        const canonicalNew = newByLower.get(lowered);
        if (canonicalNew) {
          newFolderKey = canonicalNew;
        }
      }
    }

    if (!folderId && !newFolderKey) continue;
    seenSessionIds.add(sid);
    if (newFolderKey) usedNewKeys.add(newFolderKey);
    const owner = ownerOf(sess);
    moves.push({
      sessionId: sid,
      profile: owner,
      sessionKey: scopedSessionKey({ id: sid, profile: owner }),
      title: sessionDisplayTitle(sess),
      folderId,
      newFolderKey,
    });
  }

  return {
    newFolders: proposedNew.filter((f) => usedNewKeys.has(f.key)),
    moves,
    model: typeof raw.model === "string" && raw.model.trim() ? raw.model.trim() : null,
    source: "ai",
  };
}

function extractTopicToken(title: string): string | null {
  const asciiMatches = title.match(/[A-Za-z][A-Za-z0-9._-]{2,24}/g) ?? [];
  for (const token of asciiMatches) {
    const lowered = token.toLowerCase();
    if (!STOP_KEYWORDS.has(lowered)) {
      return token;
    }
  }
  const cjkMatch = title.match(/[\u4e00-\u9fff]{2,6}/g) ?? [];
  for (const token of cjkMatch) {
    if (!STOP_KEYWORDS.has(token)) {
      return token;
    }
  }
  return null;
}

/**
 * Local directory + keyword heuristic organizer used automatically when connected to
 * an older Core that returns 404/405/501 for `POST /api/sessions/organize`.
 */
export function buildLocalHeuristicOrganizePlan(
  folders: readonly SessionFolder[],
  sessions: readonly SessionSummary[],
  ownerOf: (sess: SessionSummary) => string,
  fallbackNotice = "当前内核版本暂不支持 AI 智能整理接口，已使用本地目录与关键词启发式生成建议。",
): OrganizePlan {
  const limited = sessions.slice(0, MAX_ORGANIZE_REQUEST_SESSIONS);
  const existingByLower = new Map(folders.map((f) => [f.name.trim().toLowerCase(), f]));
  const moves: OrganizeProposedMove[] = [];
  const remaining: SessionSummary[] = [];

  for (const sess of limited) {
    const title = sessionDisplayTitle(sess);
    const titleLower = title.toLowerCase();
    const sessCwdNorm = normalizePathPrefix(sess.cwd);

    let matchedFolder: SessionFolder | null = null;
    for (const folder of folders) {
      const folderCwdNorm = normalizePathPrefix(folder.defaultCwd);
      if (
        folderCwdNorm &&
        sessCwdNorm &&
        (sessCwdNorm === folderCwdNorm || sessCwdNorm.startsWith(`${folderCwdNorm}/`))
      ) {
        matchedFolder = folder;
        break;
      }
    }

    if (!matchedFolder) {
      for (const folder of folders) {
        const fname = folder.name.trim().toLowerCase();
        if (fname.length >= 2 && titleLower.includes(fname)) {
          matchedFolder = folder;
          break;
        }
      }
    }

    if (matchedFolder) {
      const owner = ownerOf(sess);
      moves.push({
        sessionId: sess.id,
        profile: owner,
        sessionKey: scopedSessionKey({ id: sess.id, profile: owner }),
        title,
        folderId: matchedFolder.id,
        newFolderKey: null,
      });
    } else {
      remaining.push(sess);
    }
  }

  const newFolders: OrganizeProposedFolder[] = [];
  const newByLower = new Map<string, string>();
  const stillLeft: SessionSummary[] = [];

  // Group remaining sessions sharing the same workspace directory basename (>= 2).
  const byDir = new Map<string, SessionSummary[]>();
  for (const sess of remaining) {
    const base = cleanFolderName(cwdBasename(sess.cwd));
    if (base && !GENERIC_DIR_NAMES.has(base.toLowerCase())) {
      const list = byDir.get(base.toLowerCase()) ?? [];
      list.push(sess);
      byDir.set(base.toLowerCase(), list);
    } else {
      stillLeft.push(sess);
    }
  }

  for (const [lowerKey, group] of byDir.entries()) {
    if (group.length < 2 || newFolders.length >= MAX_ORGANIZE_NEW_FOLDERS) {
      stillLeft.push(...group);
      continue;
    }
    const label = cleanFolderName(cwdBasename(group[0].cwd));
    if (!label) {
      stillLeft.push(...group);
      continue;
    }
    const existing = existingByLower.get(lowerKey);
    if (existing) {
      for (const sess of group) {
        const owner = ownerOf(sess);
        moves.push({
          sessionId: sess.id,
          profile: owner,
          sessionKey: scopedSessionKey({ id: sess.id, profile: owner }),
          title: sessionDisplayTitle(sess),
          folderId: existing.id,
          newFolderKey: null,
        });
      }
      continue;
    }
    newByLower.set(lowerKey, label);
    newFolders.push({
      key: label,
      name: label,
      description: `按工作目录「${label}」自动聚合`,
    });
    for (const sess of group) {
      const owner = ownerOf(sess);
      moves.push({
        sessionId: sess.id,
        profile: owner,
        sessionKey: scopedSessionKey({ id: sess.id, profile: owner }),
        title: sessionDisplayTitle(sess),
        folderId: null,
        newFolderKey: label,
      });
    }
  }

  // Group remaining sessions sharing a prominent topic token (>= 2).
  const byTopic = new Map<string, { label: string; sessions: SessionSummary[] }>();
  for (const sess of stillLeft) {
    const token = extractTopicToken(sessionDisplayTitle(sess));
    if (!token) continue;
    const lowerKey = token.toLowerCase();
    const bucket = byTopic.get(lowerKey);
    if (bucket) {
      bucket.sessions.push(sess);
    } else {
      byTopic.set(lowerKey, { label: token, sessions: [sess] });
    }
  }

  for (const [lowerKey, bucket] of byTopic.entries()) {
    if (bucket.sessions.length < 2 || newFolders.length >= MAX_ORGANIZE_NEW_FOLDERS) continue;
    const label = cleanFolderName(bucket.label);
    if (!label || existingByLower.has(lowerKey) || newByLower.has(lowerKey)) continue;
    newByLower.set(lowerKey, label);
    newFolders.push({
      key: label,
      name: label,
      description: `按关键词「${label}」自动聚合`,
    });
    for (const sess of bucket.sessions) {
      const owner = ownerOf(sess);
      moves.push({
        sessionId: sess.id,
        profile: owner,
        sessionKey: scopedSessionKey({ id: sess.id, profile: owner }),
        title: sessionDisplayTitle(sess),
        folderId: null,
        newFolderKey: label,
      });
    }
  }

  return {
    newFolders,
    moves,
    model: null,
    source: "local_fallback",
    fallbackNotice,
  };
}

async function requestSingleProfileOrganizePlan(
  folders: readonly SessionFolder[],
  sessions: readonly SessionSummary[],
  ownerOf: (sess: SessionSummary) => string,
  locale: string,
  requestProfile: string | undefined,
  signal: AbortSignal | undefined,
  fence: BackendConnectionFence,
): Promise<OrganizePlan> {
  assertConnectionFence(fence, { checkAttachmentGen: true });
  const bounded = sessions.slice(0, MAX_ORGANIZE_REQUEST_SESSIONS);
  if (bounded.length === 0) {
    return { newFolders: [], moves: [], model: null, source: "ai" };
  }
  const payload = {
    folders: folders.map((folder) => ({
      id: folder.id,
      name: folder.name,
      ...(folder.defaultCwd ? { description: clipText(folder.defaultCwd, 160) } : {}),
    })),
    sessions: bounded.map((sess) => {
      const preview = clipText(sess.preview, 200);
      const cwd = clipText(sess.cwd, 200);
      return {
        id: sess.id,
        title: sessionDisplayTitle(sess).slice(0, 200),
        ...(preview ? { preview } : {}),
        ...(cwd ? { cwd } : {}),
      };
    }),
    locale,
    ...(requestProfile ? { profile: requestProfile } : {}),
  };

  try {
    assertConnectionFence(fence, { checkAttachmentGen: true });
    const raw = await fetchJSON<RawOrganizeApiResponse>("/api/sessions/organize", {
      method: "POST",
      body: JSON.stringify(payload),
      signal,
    });
    assertConnectionFence(fence, { checkAttachmentGen: true });
    return sanitizeApiPlan(raw ?? {}, folders, bounded, ownerOf);
  } catch (error) {
    if (isAbortError(error) || isConnectionSwitchedError(error)) {
      throw error;
    }
    assertConnectionFence(fence, { checkAttachmentGen: true });
    const status = extractHttpStatus(error);
    if (status === 404 || status === 405 || status === 501) {
      return buildLocalHeuristicOrganizePlan(folders, bounded, ownerOf);
    }
    if (isModelUnavailableOrNetworkError(error)) {
      const localPlan = buildLocalHeuristicOrganizePlan(
        folders,
        bounded,
        ownerOf,
        MODEL_UNAVAILABLE_FALLBACK_NOTICE,
      );
      if (localPlan.moves.length > 0) return localPlan;
    }
    throw error;
  }
}

function mergePerProfileOrganizePlans(plans: readonly OrganizePlan[]): OrganizePlan {
  if (plans.length === 0) {
    return { newFolders: [], moves: [], model: null, source: "ai" };
  }
  if (plans.length === 1) return plans[0]!;

  const newFolders: OrganizeProposedFolder[] = [];
  const keyByLowerName = new Map<string, string>();
  const moves: OrganizeProposedMove[] = [];
  const seenMoveKeys = new Set<string>();
  let model: string | null = null;
  let allLocalFallback = true;
  let fallbackNotice: string | undefined;

  for (const plan of plans) {
    if (!model && plan.model) model = plan.model;
    if (plan.source === "ai") allLocalFallback = false;
    if (!fallbackNotice && plan.fallbackNotice) fallbackNotice = plan.fallbackNotice;

    const remapKey = new Map<string, string>();
    for (const folder of plan.newFolders) {
      const lowered = folder.name.trim().toLowerCase();
      const canonical = keyByLowerName.get(lowered);
      if (canonical) {
        remapKey.set(folder.key, canonical);
      } else if (newFolders.length < MAX_ORGANIZE_NEW_FOLDERS) {
        keyByLowerName.set(lowered, folder.key);
        remapKey.set(folder.key, folder.key);
        newFolders.push(folder);
      }
    }

    for (const move of plan.moves) {
      if (seenMoveKeys.has(move.sessionKey)) continue;
      const mappedNewKey = move.newFolderKey ? (remapKey.get(move.newFolderKey) ?? null) : null;
      if (!move.folderId && !mappedNewKey) continue;
      seenMoveKeys.add(move.sessionKey);
      moves.push({
        ...move,
        newFolderKey: mappedNewKey,
      });
    }
  }

  const usedNewKeys = new Set(
    moves.map((m) => m.newFolderKey).filter((k): k is string => Boolean(k)),
  );
  return {
    newFolders: newFolders.filter((f) => usedNewKeys.has(f.key)),
    moves,
    model,
    source: allLocalFallback ? "local_fallback" : "ai",
    ...(fallbackNotice ? { fallbackNotice } : {}),
  };
}

/**
 * P0-6 profile-isolated organize planner: partitions sessions strictly by their
 * owning profile before calling `POST /api/sessions/organize` so two profiles'
 * sessions are never mixed in a single request or LLM context.
 */
export async function requestSessionOrganizePlan(
  input: RequestOrganizeInput,
): Promise<OrganizePlan> {
  const fence = input.fence ?? captureConnectionFence();
  assertConnectionFence(fence, { checkAttachmentGen: true });
  const folders = input.folders.slice(0, MAX_ORGANIZE_REQUEST_FOLDERS);
  if (input.sessions.length === 0) {
    return { newFolders: [], moves: [], model: null, source: "ai" };
  }

  const locale = input.locale ?? "zh-CN";
  const buckets = groupByProfile(input.sessions, input.ownerOf);
  const entries = Array.from(buckets.entries());
  if (entries.length === 1) {
    const [onlyProfile, onlySessions] = entries[0]!;
    return requestSingleProfileOrganizePlan(
      folders,
      onlySessions,
      () => onlyProfile,
      locale,
      onlyProfile,
      input.signal,
      fence,
    );
  }

  const plans: OrganizePlan[] = [];
  let firstFallbackError: unknown = null;
  for (const [bucketProfile, bucketSessions] of entries) {
    assertConnectionFence(fence, { checkAttachmentGen: true });
    try {
      plans.push(
        await requestSingleProfileOrganizePlan(
          folders,
          bucketSessions,
          () => bucketProfile,
          locale,
          bucketProfile,
          input.signal,
          fence,
        ),
      );
    } catch (error) {
      if (!isModelUnavailableOrNetworkError(error)) throw error;
      if (firstFallbackError === null) firstFallbackError = error;
    }
  }
  assertConnectionFence(fence, { checkAttachmentGen: true });
  const merged = mergePerProfileOrganizePlans(plans);
  if (merged.moves.length === 0 && firstFallbackError !== null) {
    throw firstFallbackError;
  }
  return merged;
}

/**
 * Resolve the user's live edits in the "整理建议" dialog into the exact folders & moves
 * to apply (1:1 Monoid `organize_chosen()` semantics).
 */
export function computeEffectiveOrganizeSelection(
  plan: OrganizePlan,
  existingFolders: readonly SessionFolder[],
  draft: OrganizeSelectionDraft,
): EffectiveOrganizeSelection {
  const existingByLower = new Map(
    existingFolders.map((f) => [f.name.trim().toLowerCase(), f]),
  );

  const resolvedNameByKey = new Map<string, string>();
  for (const folder of plan.newFolders) {
    const edited = cleanFolderName(draft.renamedFolders[folder.key]);
    resolvedNameByKey.set(folder.key, edited || folder.name);
  }

  const idCounts = new Map<string, number>();
  for (const move of plan.moves) {
    idCounts.set(move.sessionId, (idCounts.get(move.sessionId) ?? 0) + 1);
  }

  const moves: EffectiveOrganizeSelection["moves"] = [];
  const activeNewFolderNames = new Set<string>();

  for (const move of plan.moves) {
    const moveKey = move.sessionKey || scopedSessionKey({ id: move.sessionId, profile: move.profile });
    const isUnchecked =
      draft.uncheckedSessionIds.has(moveKey) ||
      ((idCounts.get(move.sessionId) ?? 0) === 1 && draft.uncheckedSessionIds.has(move.sessionId));
    if (isUnchecked) continue;
    if (move.newFolderKey) {
      if (draft.excludedFolderKeys.has(move.newFolderKey)) continue;
      const targetName = resolvedNameByKey.get(move.newFolderKey) ?? move.newFolderKey;
      const matchedExisting = existingByLower.get(targetName.toLowerCase());
      if (matchedExisting) {
        moves.push({
          sessionId: move.sessionId,
          profile: move.profile,
          folderId: matchedExisting.id,
          newFolderName: null,
        });
      } else {
        activeNewFolderNames.add(targetName.toLowerCase());
        moves.push({
          sessionId: move.sessionId,
          profile: move.profile,
          folderId: null,
          newFolderName: targetName,
        });
      }
      continue;
    }

    if (move.folderId) {
      moves.push({
        sessionId: move.sessionId,
        profile: move.profile,
        folderId: move.folderId,
        newFolderName: null,
      });
    }
  }

  const newFolders: EffectiveOrganizeSelection["newFolders"] = [];
  const seenNewLower = new Set<string>();
  for (const folder of plan.newFolders) {
    if (draft.excludedFolderKeys.has(folder.key)) continue;
    const name = resolvedNameByKey.get(folder.key) ?? folder.name;
    const lowered = name.toLowerCase();
    if (
      !name ||
      existingByLower.has(lowered) ||
      seenNewLower.has(lowered) ||
      !activeNewFolderNames.has(lowered)
    ) {
      continue;
    }
    seenNewLower.add(lowered);
    newFolders.push({
      key: folder.key,
      name,
      description: folder.description,
    });
  }

  return {
    newFolders,
    moves,
    moveCount: moves.length,
    newFolderCount: newFolders.length,
  };
}
