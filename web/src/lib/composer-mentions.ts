import type { SessionSummary, SlashCompletionItem } from "@hermes/protocol";
import { stripMarkdownPreview } from "./strip-markdown-preview";

// `@` inline references. The composer inserts plain-text `@kind:value` (or `@diff` / `@staged`)
// tokens; Core's `agent/context_references.py` expands them into attached context at submit time.

export type MentionKind = "file" | "folder" | "url" | "git" | "session" | "simple" | "agent";

export interface MentionToken {
  /** Index of the leading `@`. */
  start: number;
  /** End of the `@…` word (exclusive) — the region replaced on selection. */
  end: number;
  /** Text typed between `@` and the caret (drives completion). */
  query: string;
}

export interface MentionCandidate {
  /** Text inserted in place of the `@…` token (without any trailing space). */
  insertText: string;
  display: string;
  meta?: string;
  kind: MentionKind;
  /** Starters like `@file:` keep the popover open so the user keeps typing. */
  keepOpen: boolean;
}

export interface MentionReplacement {
  text: string;
  cursor: number;
}

export interface WorkspaceFsEntry {
  name: string;
  path: string;
  isDir: boolean;
}

/** Noise directories automatically filtered out of `@file` / `@folder` suggestions. */
export const IGNORED_MENTION_DIRS: ReadonlySet<string> = new Set([
  ".git",
  "node_modules",
  "target",
  ".next",
  ".nuxt",
  "dist",
  "build",
  "__pycache__",
  ".venv",
  "venv",
  ".pytest_cache",
  ".mypy_cache",
  ".ruff_cache",
  ".DS_Store",
]);

const GIT_STARTER_TEXTS = new Set(["@diff", "@staged", "@git:"]);
const PATH_PREFIX_RE = /^(?:file|folder|url|git|image):/i;

/**
 * True when any segment of a candidate's relative path belongs to a noisy build/VCS
 * directory (`.git`, `node_modules`, `target`, etc.).
 */
export function isIgnoredMentionPath(rawText: string): boolean {
  const withoutPrefix = rawText
    .replace(/^@(?:file|folder|image):/i, "")
    .replace(/^@/, "")
    .replace(/\\/g, "/");
  const segments = withoutPrefix.split("/").filter(Boolean);
  return segments.some((segment) => IGNORED_MENTION_DIRS.has(segment));
}

/**
 * Detect an active `@…` reference token at the caret. Unlike the leading slash
 * command, `@` may appear mid-text — but only when preceded by start-of-input or
 * whitespace (so it never fires inside an email address).
 *
 * Bare tokens stop at `/` so scoped package names like `@hermes/web` don't open
 * the popover, whereas explicit path directives (`@file:src/app`, `@folder:web/src`)
 * allow `/` so users can drill into nested workspace paths.
 */
export function getActiveMentionToken(text: string, caret: number): MentionToken | null {
  if (caret < 0 || caret > text.length) return null;
  const before = text.slice(0, caret);
  const match = before.match(/(?:^|\s)@([^\s@]*)$/);
  if (!match) return null;
  const query = match[1] ?? "";
  if (query.includes("/") && !PATH_PREFIX_RE.test(query)) return null;
  const start = caret - query.length - 1;
  let end = caret;
  while (end < text.length && !/\s/.test(text[end] ?? "")) end += 1;
  return { start, end, query };
}

// Bare `@` starters. Mirrors Core's `complete.path` starter set, plus a
// client-side `@session:` opener (session refs are filtered locally).
export const MENTION_STARTERS: readonly MentionCandidate[] = [
  { insertText: "@file:", display: "@file:", meta: "引用项目文件内容", kind: "file", keepOpen: true },
  { insertText: "@folder:", display: "@folder:", meta: "引用项目目录结构", kind: "folder", keepOpen: true },
  { insertText: "@diff", display: "@diff", meta: "工作区未暂存改动（git diff）", kind: "simple", keepOpen: false },
  { insertText: "@staged", display: "@staged", meta: "已暂存改动（git diff --staged）", kind: "simple", keepOpen: false },
  { insertText: "@git:", display: "@git:", meta: "最近 N 条 git 提交记录", kind: "git", keepOpen: true },
  { insertText: "@url:", display: "@url:", meta: "抓取网页内容", kind: "url", keepOpen: true },
  { insertText: "@session:", display: "@session:", meta: "引用历史对话", kind: "session", keepOpen: true },
];

const KIND_RE = /^@(file|folder|url|image|git):/i;
const REF_STARTERS = new Set(["file", "folder", "url", "git", "image"]);

/** Starters visible for the current workspace (hides git directives outside a git repo). */
export function startersForWorkspace(isGitRepo?: boolean): MentionCandidate[] {
  if (isGitRepo === false) {
    return MENTION_STARTERS.filter((item) => !GIT_STARTER_TEXTS.has(item.insertText));
  }
  return [...MENTION_STARTERS];
}

/** Build the `word` param for the backend `complete.path` RPC. */
export function buildCompletePathWord(query: string): string {
  return REF_STARTERS.has(query.toLowerCase()) ? `@${query}:` : `@${query}`;
}

const CORE_MENTION_META_ZH: Readonly<Record<string, string>> = {
  "attach file": "引用项目文件内容",
  "attach folder": "引用项目目录结构",
  "git diff": "工作区未暂存改动（git diff）",
  "staged diff": "已暂存改动（git diff --staged）",
  "git log": "最近提交记录（git log）",
  "fetch url": "抓取网页内容",
};

/** Map a backend `complete.path` item into a composer mention candidate. */
export function classifyMention(item: SlashCompletionItem): MentionCandidate {
  const text = item.text;
  const kindMatch = KIND_RE.exec(text);
  const rawKind = kindMatch?.[1]?.toLowerCase();
  const kind: MentionKind = rawKind === "image" ? "file" : ((rawKind as MentionKind) ?? "simple");
  const rawMeta = item.meta?.trim();
  const localizedMeta = rawMeta ? (CORE_MENTION_META_ZH[rawMeta.toLowerCase()] ?? rawMeta) : undefined;
  return {
    insertText: text,
    display: item.display?.trim() || text,
    meta: localizedMeta,
    kind,
    keepOpen: text.endsWith(":"),
  };
}

/** Match built-in directive starters (e.g. typing `@dif` → `@diff`, `@sta` → `@staged`). */
export function filterMatchingStarters(
  query: string,
  isGitRepo?: boolean,
): MentionCandidate[] {
  const q = query.trim().toLowerCase();
  const eligible = startersForWorkspace(isGitRepo);
  if (!q) return eligible;
  // Don't re-suggest starters once the user has typed past a directive colon (e.g. `@file:app`).
  if (q.includes(":")) return [];
  return eligible.filter((item) => {
    const bare = item.insertText.slice(1).replace(/:$/, "").toLowerCase();
    return bare.startsWith(q) || (item.meta?.toLowerCase().includes(q) ?? false);
  });
}

/**
 * Locally filter past sessions for `@session:<query>` references. The inserted
 * token is `@session:<profile>/<id>`, which the agent's session_search resolves.
 */
export function filterSessionMentions(
  sessions: readonly SessionSummary[] | null | undefined,
  query: string,
  profile = "default",
  limit = 8,
): MentionCandidate[] {
  const q = query.replace(/^session:?/i, "").trim().toLowerCase();
  const out: MentionCandidate[] = [];
  for (const session of sessions ?? []) {
    const rawTitle = (session.title ?? "").trim();
    const rawPreview = (session.preview ?? "").trim();
    if (q && !`${rawTitle} ${rawPreview} ${session.id}`.toLowerCase().includes(q)) continue;
    const title = stripMarkdownPreview(rawTitle) || rawTitle;
    const preview = stripMarkdownPreview(rawPreview) || rawPreview;
    const label = title || preview || `对话 ${session.id.slice(0, 8)}`;
    out.push({
      insertText: `@session:${profile}/${session.id}`,
      display: label,
      meta: preview && preview !== label ? preview.slice(0, 60) : `对话 ${session.id.slice(0, 8)}`,
      kind: "session",
      keepOpen: false,
    });
    if (out.length >= limit) break;
  }
  return out;
}

/** 能在常驻对话里 @ 的智能体。 */
export interface MentionAgent {
  handle: string;
  label: string;
  /** 头衔或简介，补全列表里的说明。 */
  role?: string;
}

/**
 * 按名字筛出能 @ 的智能体。插入的是纯文本 `@handle`：内核不把它当引用展开，
 * 原样交给模型，常驻对话里的协议说明会让它用 `message_agent` 去找对方。
 */
export function filterAgentMentions(
  agents: readonly MentionAgent[] | null | undefined,
  query: string,
  limit = 8,
): MentionCandidate[] {
  const q = query.trim().toLowerCase();
  if (q.includes(":")) return [];
  const out: MentionCandidate[] = [];
  for (const agent of agents ?? []) {
    const handle = agent.handle.toLowerCase();
    if (q && !handle.startsWith(q) && !agent.label.toLowerCase().includes(q)) continue;
    out.push({
      insertText: `@${agent.handle}`,
      display: agent.label === agent.handle ? `@${agent.handle}` : `${agent.label} @${agent.handle}`,
      meta: agent.role?.trim() || "智能体",
      kind: "agent",
      keepOpen: false,
    });
    if (out.length >= limit) break;
  }
  return out;
}

/** Subsequence fuzzy match score (lower is better; null means no match). */
export function fuzzyMatchScore(text: string, needle: string): number | null {
  const hay = text.toLowerCase();
  const q = needle.toLowerCase();
  if (!q) return 0;
  if (hay === q) return 0;
  if (hay.startsWith(q)) return 10;
  const idx = hay.indexOf(q);
  if (idx >= 0) return 20 + idx;
  let cursor = 0;
  let gaps = 0;
  for (let i = 0; i < q.length; i += 1) {
    const found = hay.indexOf(q[i]!, cursor);
    if (found < 0) return null;
    gaps += found - cursor;
    cursor = found + 1;
  }
  return 100 + gaps;
}

function normalizeSlashPath(value: string): string {
  return value.replace(/\\/g, "/").replace(/\/+$/, "");
}

function relativeToWorkspace(fullPath: string, workspaceRoot: string): string {
  const normFull = normalizeSlashPath(fullPath);
  const normRoot = normalizeSlashPath(workspaceRoot);
  if (normFull === normRoot) return "";
  if (normFull.startsWith(`${normRoot}/`)) return normFull.slice(normRoot.length + 1);
  return normFull;
}

/**
 * Fallback workspace file/folder search using `/api/fs/list` when gateway `complete.path`
 * returns empty or is unavailable. Automatically skips `IGNORED_MENTION_DIRS`.
 */
export async function searchWorkspaceMentionsFallback(
  query: string,
  workspacePath: string,
  listEntries: (dirPath: string) => Promise<WorkspaceFsEntry[]>,
  limit = 20,
): Promise<MentionCandidate[]> {
  const cleanRoot = normalizeSlashPath(workspacePath.trim());
  if (!cleanRoot) return [];

  let kindFilter: "file" | "folder" | null = null;
  let pathPart = query.trim();
  const directiveMatch = /^(file|folder):(.*)$/i.exec(pathPart);
  if (directiveMatch) {
    kindFilter = directiveMatch[1]!.toLowerCase() as "file" | "folder";
    pathPart = directiveMatch[2] ?? "";
  } else if (/^(?:url|git|session):/i.test(pathPart)) {
    return [];
  }

  const normalizedPart = pathPart.replace(/\\/g, "/").replace(/^\/+/, "");
  const lastSlash = normalizedPart.lastIndexOf("/");
  const subdir = lastSlash >= 0 ? normalizedPart.slice(0, lastSlash) : "";
  const needle = lastSlash >= 0 ? normalizedPart.slice(lastSlash + 1) : normalizedPart;
  const targetDir = subdir ? `${cleanRoot}/${subdir}` : cleanRoot;

  let entries: WorkspaceFsEntry[];
  try {
    entries = await listEntries(targetDir);
  } catch {
    return [];
  }

  const scored: Array<{ candidate: MentionCandidate; score: number }> = [];
  for (const entry of entries) {
    if (!entry.name || IGNORED_MENTION_DIRS.has(entry.name)) continue;
    if (entry.name.startsWith(".") && !needle.startsWith(".")) continue;
    if (kindFilter === "folder" && !entry.isDir) continue;

    const rel = relativeToWorkspace(entry.path, cleanRoot) || (subdir ? `${subdir}/${entry.name}` : entry.name);
    if (isIgnoredMentionPath(rel)) continue;

    const score = fuzzyMatchScore(entry.name, needle) ?? fuzzyMatchScore(rel, needle);
    if (score === null) continue;

    const dirName = rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "";
    const kind: MentionKind = entry.isDir ? "folder" : "file";
    const insertText = entry.isDir ? `@folder:${rel}/` : `@file:${rel}`;
    scored.push({
      score: score + (entry.isDir ? 0 : 1),
      candidate: {
        insertText,
        display: entry.isDir ? `${entry.name}/` : entry.name,
        meta: entry.isDir ? (dirName ? `${dirName} · 目录` : "目录") : (dirName || "工作区"),
        kind,
        keepOpen: false,
      },
    });
  }

  return scored
    .sort((a, b) => a.score - b.score || a.candidate.insertText.localeCompare(b.candidate.insertText))
    .slice(0, limit)
    .map((item) => item.candidate);
}

export interface MentionFetchSource {
  completePath: (word: string, workspacePath?: string) => Promise<{ items: SlashCompletionItem[] }>;
  sessions?: readonly SessionSummary[] | null;
  profile?: string;
  /** 常驻对话里可以 @ 的别的智能体；有就排在最前面。 */
  agents?: readonly MentionAgent[] | null;
  /** Bound workspace root for fallback search & live workspace routing. */
  workspacePath?: string;
  /** When explicitly false, hides git-only directives (@diff / @staged / @git:). */
  isGitRepo?: boolean;
  /** Optional `/api/fs/list` reader used when `complete.path` is empty or offline. */
  listWorkspaceEntries?: (dirPath: string) => Promise<WorkspaceFsEntry[]>;
}

/**
 * Resolve the candidate list for the current `@…` query:
 * - bare `@`: workspace-aware starters (hiding git starters outside git repos)
 * - `@session:…`: local session filtering
 * - partial starter (`@dif`, `@sta`, `@fi`, `@fo`): matching starters + backend file results
 * - `@file:…` / `@folder:…` / fuzzy basename: Core `complete.path` (noise-filtered),
 *   falling back to `/api/fs/list` workspace fuzzy search when bound, then starters.
 */
export async function getMentionCandidates(
  query: string,
  source: MentionFetchSource,
): Promise<MentionCandidate[]> {
  const agents = filterAgentMentions(source.agents, query);
  const rest = await getReferenceCandidates(query, source);
  if (!agents.length) return rest;
  // 内核的补全也会给出同名的 @档案，留我们这条（带显示名和说明）。
  const taken = new Set(agents.map((candidate) => candidate.insertText.toLowerCase()));
  return [
    ...agents,
    ...rest.filter((candidate) =>
      !taken.has(candidate.insertText.toLowerCase()) && (!query || !REF_STARTER_TEXTS.has(candidate.insertText))),
  ];
}

const REF_STARTER_TEXTS = new Set(MENTION_STARTERS.map((candidate) => candidate.insertText));

function dedupeCandidates(lists: ReadonlyArray<readonly MentionCandidate[]>): MentionCandidate[] {
  const seen = new Set<string>();
  const out: MentionCandidate[] = [];
  for (const list of lists) {
    for (const item of list) {
      const key = item.insertText.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(item);
    }
  }
  return out;
}

async function getReferenceCandidates(
  query: string,
  source: MentionFetchSource,
): Promise<MentionCandidate[]> {
  const eligibleStarters = startersForWorkspace(source.isGitRepo);
  if (!query) return eligibleStarters;
  if (/^session:?/i.test(query)) {
    return filterSessionMentions(source.sessions, query, source.profile);
  }

  const matchingStarters = filterMatchingStarters(query, source.isGitRepo);
  let backendItems: MentionCandidate[] = [];
  try {
    const word = buildCompletePathWord(query);
    const result = source.workspacePath !== undefined
      ? await source.completePath(word, source.workspacePath)
      : await source.completePath(word);
    backendItems = (result.items ?? [])
      .map(classifyMention)
      .filter((item) => !isIgnoredMentionPath(item.insertText))
      .filter((item) => source.isGitRepo !== false || !GIT_STARTER_TEXTS.has(item.insertText));
  } catch {
    backendItems = [];
  }

  if (backendItems.length === 0 && source.workspacePath && source.listWorkspaceEntries) {
    backendItems = await searchWorkspaceMentionsFallback(
      query,
      source.workspacePath,
      source.listWorkspaceEntries,
    );
  }

  const combined = dedupeCandidates([matchingStarters, backendItems]);
  return combined.length ? combined : eligibleStarters;
}

/** Replace the active `@…` token with the chosen candidate's text. */
export function buildMentionReplacement(
  text: string,
  token: MentionToken,
  candidate: MentionCandidate,
): MentionReplacement {
  const prefix = text.slice(0, token.start);
  const suffix = text.slice(token.end);
  const insertion = candidate.keepOpen ? candidate.insertText : `${candidate.insertText} `;
  // Avoid doubling whitespace when the existing suffix already starts with one.
  const trimmedSuffix = candidate.keepOpen ? suffix : suffix.replace(/^\s/, "");
  return {
    text: `${prefix}${insertion}${trimmedSuffix}`,
    cursor: prefix.length + insertion.length,
  };
}
