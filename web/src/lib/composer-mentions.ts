import type { SessionSummary, SlashCompletionItem } from "@hermes/protocol";

// `@` inline references. The composer inserts plain-text `@kind:value` tokens;
// the backend (`preprocess_context_references` in the gateway) expands them into
// attached context at submit time, so the frontend only needs detection +
// completion + token insertion — no special send path.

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

/**
 * Detect an active `@…` reference token at the caret. Unlike the leading slash
 * command, `@` may appear mid-text — but only when preceded by start-of-input or
 * whitespace (so it never fires inside an email address). The query stops at a
 * `/`, matching the backend's basename-fuzzy completion (users type basenames,
 * not full paths).
 */
export function getActiveMentionToken(text: string, caret: number): MentionToken | null {
  if (caret < 0 || caret > text.length) return null;
  const before = text.slice(0, caret);
  const match = before.match(/(?:^|\s)@([^\s@/]*)$/);
  if (!match) return null;
  const query = match[1] ?? "";
  const start = caret - query.length - 1;
  let end = caret;
  while (end < text.length && !/\s/.test(text[end] ?? "")) end += 1;
  return { start, end, query };
}

// Bare `@` starters. Mirrors the backend `complete.path` starter set, plus a
// client-side `@session:` opener (session refs are filtered locally).
export const MENTION_STARTERS: readonly MentionCandidate[] = [
  { insertText: "@file:", display: "@file:", meta: "引用文件内容", kind: "file", keepOpen: true },
  { insertText: "@folder:", display: "@folder:", meta: "引用文件夹列表", kind: "folder", keepOpen: true },
  { insertText: "@url:", display: "@url:", meta: "抓取网页内容", kind: "url", keepOpen: true },
  { insertText: "@session:", display: "@session:", meta: "引用历史对话", kind: "session", keepOpen: true },
  { insertText: "@diff", display: "@diff", meta: "当前 git diff", kind: "simple", keepOpen: false },
  { insertText: "@staged", display: "@staged", meta: "已暂存 git diff", kind: "simple", keepOpen: false },
  { insertText: "@git:", display: "@git:", meta: "最近 N 条 git 提交", kind: "git", keepOpen: true },
];

const KIND_RE = /^@(file|folder|url|image|git):/i;
const REF_STARTERS = new Set(["file", "folder", "url", "git", "image"]);

/** Build the `word` param for the backend `complete.path` RPC. */
export function buildCompletePathWord(query: string): string {
  return REF_STARTERS.has(query.toLowerCase()) ? `@${query}:` : `@${query}`;
}

/** Map a backend `complete.path` item into a composer mention candidate. */
export function classifyMention(item: SlashCompletionItem): MentionCandidate {
  const text = item.text;
  const kindMatch = KIND_RE.exec(text);
  const rawKind = kindMatch?.[1]?.toLowerCase();
  const kind: MentionKind = rawKind === "image" ? "file" : ((rawKind as MentionKind) ?? "simple");
  return {
    insertText: text,
    display: item.display?.trim() || text,
    meta: item.meta?.trim() || undefined,
    kind,
    keepOpen: text.endsWith(":"),
  };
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
    const title = (session.title ?? "").trim();
    const preview = (session.preview ?? "").trim();
    if (q && !`${title} ${preview} ${session.id}`.toLowerCase().includes(q)) continue;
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

export interface MentionFetchSource {
  completePath: (word: string) => Promise<{ items: SlashCompletionItem[] }>;
  sessions?: readonly SessionSummary[] | null;
  profile?: string;
  /** 常驻对话里可以 @ 的别的智能体；有就排在最前面。 */
  agents?: readonly MentionAgent[] | null;
}

/**
 * Resolve the candidate list for the current `@…` query: starters for a bare
 * `@`, local session matches for `@session:…`, otherwise the backend file/folder
 * completion. Falls back to the starters on error or empty results.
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

async function getReferenceCandidates(
  query: string,
  source: MentionFetchSource,
): Promise<MentionCandidate[]> {
  if (!query) return [...MENTION_STARTERS];
  if (/^session:?/i.test(query)) {
    return filterSessionMentions(source.sessions, query, source.profile);
  }
  try {
    const result = await source.completePath(buildCompletePathWord(query));
    const mapped = (result.items ?? []).map(classifyMention);
    return mapped.length ? mapped : [...MENTION_STARTERS];
  } catch {
    return [...MENTION_STARTERS];
  }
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
