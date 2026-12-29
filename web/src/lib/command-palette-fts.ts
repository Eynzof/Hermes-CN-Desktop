import type { SearchResult, SessionSummary } from "@hermes/protocol";
import { sessionRoute } from "@/lib/session-profile";
import { sessionDisplayTitle } from "@/lib/session-title";
import { stripMarkdownPreview } from "@/lib/strip-markdown-preview";
import { MOBILE_ORIGIN_LABEL, getSourceMeta, isImSession, isMobileSession } from "@/lib/source-meta";
import type {
  CommandPaletteGroup,
  CommandPaletteGroupId,
  CommandPaletteItem,
} from "./command-palette";

export type CommandPaletteCategoryTab =
  | "all"
  | "commands"
  | "sessions"
  | "artifacts"
  | "skills"
  | "files";

export interface CommandPaletteTabDef {
  id: CommandPaletteCategoryTab;
  label: string;
}

export const COMMAND_PALETTE_TABS: readonly CommandPaletteTabDef[] = [
  { id: "all", label: "全部" },
  { id: "commands", label: "命令" },
  { id: "sessions", label: "对话" },
  { id: "artifacts", label: "产物" },
  { id: "skills", label: "技能" },
  { id: "files", label: "文件" },
];

export const RECENT_QUERIES_STORAGE_KEY = "hermes.cmdk.recent-queries.v1";
export const MAX_RECENT_QUERIES = 8;

export interface HighlightSegment {
  text: string;
  hit: boolean;
}

/**
 * Safely splits an FTS5 snippet into highlighted and plain text spans without
 * using HTML injection. Supports Hermes-CN-Core's `>>>...<<<` delimiters as well
 * as `<mark>...</mark>` and `<b>...</b>` tags from SQLite FTS5, falling back to
 * case-insensitive substring highlighting of query tokens.
 */
export function tokenizeHighlightedSnippet(
  rawSnippet: string,
  query: string,
): HighlightSegment[] {
  const cleaned = rawSnippet.replace(/\s+/g, " ").trim();
  if (!cleaned) return [];

  const tagPattern = />>>([\s\S]*?)<<<|<(mark|b)>([\s\S]*?)<\/\2>/gi;
  const tagSegments: HighlightSegment[] = [];
  let cursor = 0;
  let sawTag = false;

  for (const match of cleaned.matchAll(tagPattern)) {
    sawTag = true;
    const index = match.index ?? 0;
    if (index > cursor) {
      const plain = cleaned.slice(cursor, index).replace(/>>>|<<<|<\/?(?:mark|b)>/gi, "");
      if (plain) tagSegments.push({ text: plain, hit: false });
    }
    const inner = (match[1] ?? match[3] ?? "").replace(/>>>|<<<|<\/?(?:mark|b)>/gi, "");
    if (inner) {
      tagSegments.push({ text: inner, hit: true });
    }
    cursor = index + match[0].length;
  }

  if (sawTag) {
    if (cursor < cleaned.length) {
      const tail = cleaned.slice(cursor).replace(/>>>|<<<|<\/?(?:mark|b)>/gi, "");
      if (tail) tagSegments.push({ text: tail, hit: false });
    }
    return tagSegments.filter((seg) => seg.text.length > 0);
  }

  const plainFallback = cleaned.replace(/>>>|<<<|<\/?(?:mark|b)>/gi, "");
  if (!plainFallback) return [];

  const terms = query
    .trim()
    .split(/\s+/)
    .map((term) => term.trim())
    .filter((term) => term.length > 0);
  if (terms.length === 0) return [{ text: plainFallback, hit: false }];

  const escaped = terms
    .map((term) => term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .sort((a, b) => b.length - a.length);
  const re = new RegExp(`(${escaped.join("|")})`, "gi");
  const segments: HighlightSegment[] = [];
  let offset = 0;
  for (const match of plainFallback.matchAll(re)) {
    const idx = match.index ?? 0;
    if (idx > offset) {
      segments.push({ text: plainFallback.slice(offset, idx), hit: false });
    }
    if (match[0]) {
      segments.push({ text: match[0], hit: true });
    }
    offset = idx + match[0].length;
  }
  if (offset < plainFallback.length) {
    segments.push({ text: plainFallback.slice(offset), hit: false });
  }
  return segments.length > 0 ? segments : [{ text: plainFallback, hit: false }];
}

export function stripHighlightTags(rawSnippet: string | null | undefined): string {
  if (!rawSnippet) return "";
  return rawSnippet
    .replace(/>>>|<<<|<\/?(?:mark|b)>/gi, "")
    .replace(/\s+/g, " ")
    .trim();
}

function sessionProfileKey(profile: string | null | undefined, sessionId: string): string {
  return `${(profile ?? "").trim()}::${sessionId}`;
}

export function buildSessionFindRoute(
  sessionId: string,
  profile: string | null | undefined,
  findQuery: string,
): string {
  const base = sessionRoute(sessionId, profile);
  const trimmed = findQuery.trim();
  if (!trimmed) return base;
  const separator = base.includes("?") ? "&" : "?";
  return `${base}${separator}find=${encodeURIComponent(trimmed)}`;
}

interface BuildFtsItemsInput {
  results: readonly SearchResult[];
  query: string;
  localSessions?: readonly SessionSummary[] | null;
  activeProfile?: string;
  resolveProfileLabel?: (slug: string) => string;
}

export function buildFtsSessionItems({
  results,
  query,
  localSessions,
  activeProfile,
  resolveProfileLabel,
}: BuildFtsItemsInput): CommandPaletteItem[] {
  const trimmedQuery = query.trim();
  if (!trimmedQuery || results.length === 0) return [];

  const normalizedActiveProfile = activeProfile?.trim() || "";
  const sessionMap = new Map<string, SessionSummary>();
  for (const session of localSessions ?? []) {
    const sessionProfile = session.profile?.trim() || normalizedActiveProfile;
    if (normalizedActiveProfile && sessionProfile !== normalizedActiveProfile) {
      continue;
    }
    if (!sessionMap.has(session.id)) {
      sessionMap.set(session.id, session);
    }
  }

  const grouped = new Map<string, { primary: SearchResult; count: number }>();
  for (const result of results) {
    const id = result.session_id.trim();
    if (!id) continue;
    const existing = grouped.get(id);
    if (existing) {
      existing.count += 1;
      if (!existing.primary.snippet && result.snippet) {
        existing.primary = result;
      }
    } else {
      grouped.set(id, { primary: result, count: 1 });
    }
  }

  const items: CommandPaletteItem[] = [];
  let index = 0;
  for (const [sessionId, entry] of grouped.entries()) {
    const local = sessionMap.get(sessionId);
    const owner = local?.profile?.trim() || normalizedActiveProfile;
    const crossProfile = Boolean(owner && normalizedActiveProfile && owner !== normalizedActiveProfile);
    const profileLabel = crossProfile
      ? (resolveProfileLabel ? resolveProfileLabel(owner) : owner)
      : "";
    const sourceMeta = getSourceMeta(local?.source ?? entry.primary.source);
    const channelLabel = isImSession({ source: local?.source ?? entry.primary.source ?? undefined })
      ? sourceMeta.label
      : "";
    const mobileLabel = local && isMobileSession(local) ? MOBILE_ORIGIN_LABEL : "";
    const rawSnippet = entry.primary.snippet?.trim() ?? "";
    const plainSnippet = stripHighlightTags(rawSnippet);
    const title = local
      ? sessionDisplayTitle(local)
      : stripMarkdownPreview(plainSnippet, 48) || `对话 ${sessionId.slice(0, 8)}`;
    const model = (local?.model ?? entry.primary.model ?? "").trim();
    const subtitleParts = [
      profileLabel,
      channelLabel,
      mobileLabel,
      entry.primary.archived ? "已归档" : "",
      model,
    ].filter(Boolean);

    items.push({
      id: owner ? `fts-session-${owner}:${sessionId}` : `fts-session-${sessionId}`,
      sessionId,
      sessionProfile: owner || undefined,
      ftsHitSessionId: sessionId,
      isFtsHit: true,
      ftsSnippet: rawSnippet || undefined,
      moreInChat: entry.count > 1 ? entry.count - 1 : 0,
      matchQuery: trimmedQuery,
      group: "sessions",
      label: title,
      subtitle: subtitleParts.join(" · ") || plainSnippet,
      keywords: [sessionId, title, plainSnippet, trimmedQuery].filter(Boolean),
      icon: "history",
      action: {
        type: "navigate",
        to: buildSessionFindRoute(sessionId, owner || undefined, trimmedQuery),
      },
      priority: 1000 + index,
    });
    index += 1;
  }
  return items;
}

/**
 * Merges backend FTS5 session hits into filtered local groups:
 * - Upgrades matching local session items in place with snippet + moreInChat + `?find=` link.
 * - Appends FTS5-only sessions (older or archived) into the `sessions` group.
 */
export function mergeGroupsWithFtsHits(
  localGroups: readonly CommandPaletteGroup[],
  ftsItems: readonly CommandPaletteItem[],
  maxSessionItems: number,
): CommandPaletteGroup[] {
  if (ftsItems.length === 0) return [...localGroups];

  const ftsByKey = new Map<string, CommandPaletteItem>();
  for (const item of ftsItems) {
    if (!item.sessionId) continue;
    const key = sessionProfileKey(item.sessionProfile, item.sessionId);
    if (!ftsByKey.has(key)) {
      ftsByKey.set(key, item);
    }
  }

  const consumed = new Set<string>();
  let sawSessionGroup = false;

  const merged = localGroups.map((group) => {
    if (group.id !== "sessions") return group;
    sawSessionGroup = true;
    const upgraded = group.items.map((item) => {
      if (!item.sessionId) return item;
      const key = sessionProfileKey(item.sessionProfile, item.sessionId);
      const fts = ftsByKey.get(key);
      if (!fts) return item;
      consumed.add(key);
      return {
        ...item,
        ftsHitSessionId: item.sessionId,
        isFtsHit: true,
        ftsSnippet: fts.ftsSnippet,
        moreInChat: fts.moreInChat,
        matchQuery: fts.matchQuery,
        action: fts.action,
      };
    });
    const extra = ftsItems.filter(
      (item) => item.sessionId && !consumed.has(sessionProfileKey(item.sessionProfile, item.sessionId)),
    );
    return {
      ...group,
      items: [...upgraded, ...extra].slice(0, maxSessionItems),
    };
  });

  if (!sawSessionGroup) {
    const ftsGroup: CommandPaletteGroup = {
      id: "sessions",
      label: "对话",
      items: ftsItems.slice(0, maxSessionItems),
    };
    const insertIdx = merged.findIndex((g) => g.id !== "commands" && g.id !== "artifacts");
    if (insertIdx === -1) merged.push(ftsGroup);
    else merged.splice(insertIdx, 0, ftsGroup);
  }

  return merged;
}

export function countNewFtsHits(
  currentGroups: readonly CommandPaletteGroup[],
  candidateFtsItems: readonly CommandPaletteItem[],
): number {
  const existingKeys = new Set<string>();
  for (const group of currentGroups) {
    if (group.id !== "sessions") continue;
    for (const item of group.items) {
      if (item.sessionId) {
        existingKeys.add(sessionProfileKey(item.sessionProfile, item.sessionId));
      }
    }
  }
  let added = 0;
  for (const item of candidateFtsItems) {
    if (item.sessionId && !existingKeys.has(sessionProfileKey(item.sessionProfile, item.sessionId))) {
      added += 1;
    }
  }
  return added;
}

export function filterGroupsByTab(
  groups: readonly CommandPaletteGroup[],
  tab: CommandPaletteCategoryTab,
): CommandPaletteGroup[] {
  if (tab === "all") return [...groups];
  return groups.filter((group) => group.id === (tab as CommandPaletteGroupId));
}

export function countMatchesByTab(
  groups: readonly CommandPaletteGroup[],
): Record<CommandPaletteCategoryTab, number> {
  const counts: Record<CommandPaletteCategoryTab, number> = {
    all: 0,
    commands: 0,
    sessions: 0,
    artifacts: 0,
    skills: 0,
    files: 0,
  };
  for (const group of groups) {
    const len = group.items.length;
    counts.all += len;
    if (group.id in counts) {
      counts[group.id as CommandPaletteCategoryTab] += len;
    }
  }
  return counts;
}

export function readRecentPaletteQueries(
  storage: Pick<Storage, "getItem"> | undefined = globalThis.localStorage,
): string[] {
  try {
    const raw = storage?.getItem(RECENT_QUERIES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((entry): entry is string => typeof entry === "string" && entry.trim().length >= 2)
      .slice(0, MAX_RECENT_QUERIES);
  } catch {
    return [];
  }
}

export function recordRecentPaletteQuery(
  query: string,
  storage: Pick<Storage, "getItem" | "setItem"> | undefined = globalThis.localStorage,
): string[] {
  const trimmed = query.trim();
  const current = readRecentPaletteQueries(storage);
  if (trimmed.length < 2) return current;
  const next = [trimmed, ...current.filter((item) => item.toLowerCase() !== trimmed.toLowerCase())]
    .slice(0, MAX_RECENT_QUERIES);
  try {
    storage?.setItem(RECENT_QUERIES_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota errors.
  }
  return next;
}

export function clearRecentPaletteQueries(
  storage: Pick<Storage, "removeItem"> | undefined = globalThis.localStorage,
): void {
  try {
    storage?.removeItem(RECENT_QUERIES_STORAGE_KEY);
  } catch {
    // Ignore storage errors.
  }
}
