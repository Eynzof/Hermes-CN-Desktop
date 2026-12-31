/**
 * Brand-neutral block-graph wiki DTOs, identifiers, daily page utilities,
 * and shared formatting helpers. Zero DOM or runtime dependencies.
 */

export type NoteGraphRole = "owner" | "editor" | "viewer";
export type NoteChildView = "numbered" | "document" | "bullets" | "outline";
export type NoteTextAlign = "left" | "center" | "right" | "justify";
export type NotePageKind = "topic" | "hub" | "daily" | "rule" | "entity" | string;

export interface NoteGraphMetaDto {
  readonly id: string;
  readonly name: string;
  readonly agentsOnly: boolean;
  readonly createdAt: number;
  readonly kind: "shared" | "personal";
  readonly ownerId?: string;
  readonly orgRole?: NoteGraphRole;
  readonly adminOnly?: boolean;
  readonly role?: NoteGraphRole;
}

export interface NotePageDto {
  readonly uid: string;
  readonly title: string;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly shortcut: number | null;
  readonly viewType?: NoteChildView;
  readonly createdBy?: string;
  readonly kind?: NotePageKind;
  readonly parentUid?: string | null;
  readonly summary?: string;
  readonly pinned?: boolean;
  readonly aliases?: readonly string[];
}

export interface NoteBlockDto {
  readonly uid: string;
  readonly pageUid: string;
  readonly parentUid: string;
  readonly order: number;
  readonly string: string;
  readonly open: boolean;
  readonly heading: number;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly props?: Readonly<Record<string, unknown>>;
  readonly viewType?: NoteChildView;
  readonly textAlign?: NoteTextAlign;
  readonly createdBy?: string;
  readonly editedBy?: string;
  readonly textVersion?: number;
}

export interface NotesGraphDto {
  readonly epoch?: string;
  readonly seq?: number;
  readonly pages: readonly NotePageDto[];
  readonly blocks: readonly NoteBlockDto[];
}

export type NotesGraphChangesDto =
  | { readonly reset: true; readonly epoch: string; readonly seq: number }
  | {
      readonly reset: false;
      readonly epoch: string;
      readonly seq: number;
      readonly pages: readonly NotePageDto[];
      readonly deletedPages: readonly string[];
      readonly blocks: readonly NoteBlockDto[];
      readonly deletedBlocks: readonly string[];
    };

export interface NotePagePatchOpDto {
  readonly op: "page.upsert";
  readonly uid: string;
  readonly pinned?: boolean;
  readonly title?: string;
  readonly summary?: string;
  readonly kind?: NotePageKind;
  readonly parentUid?: string | null;
  readonly aliases?: readonly string[];
}

export type NoteOpDto =
  | { readonly op: "page.upsert"; readonly page: NotePageDto }
  | NotePagePatchOpDto
  | { readonly op: "page.delete"; readonly uid: string }
  | { readonly op: "block.upsert"; readonly block: NoteBlockDto }
  | { readonly op: "block.delete"; readonly uid: string };

export interface CommitConflictDto {
  readonly uid: string;
  readonly mine: string;
  readonly theirs: string;
  readonly by?: string;
  readonly block: NoteBlockDto;
}

export interface CommitNotesResultDto {
  readonly applied: number;
  readonly versions: Readonly<Record<string, number>>;
  readonly conflicts: readonly CommitConflictDto[];
  readonly todos?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  readonly epoch?: string;
  readonly seq?: number;
}

export interface WikiCountsDto {
  readonly pages: number;
  readonly blocks: number;
  readonly aliases: number;
  readonly openClarify: number;
  readonly pendingIntake: number;
}

export interface WikiMaintenanceStatusDto {
  readonly taskKey: string;
  readonly autonomyMode: string;
  readonly lastRunAt: number | null;
  readonly lastProvider: string | null;
  readonly lastModel: string | null;
  readonly lastStatus: string | null;
}

export interface WikiStatusDto {
  readonly ok: boolean;
  readonly version: string;
  readonly epoch: string;
  readonly seq: number;
  readonly providerActive: boolean;
  readonly builtinMemoryDisabled: boolean;
  readonly counts: WikiCountsDto;
  readonly maintenance: WikiMaintenanceStatusDto;
}

export interface WikiSearchHitDto {
  readonly pageUid: string;
  readonly pageTitle: string;
  readonly blockUid: string;
  readonly snippet: string;
  readonly score: number;
  readonly status: string;
}

export interface ClarifyItemDto {
  readonly uid: string;
  readonly pageUid: string | null;
  readonly blockUid: string | null;
  readonly question: string;
  readonly options: readonly string[];
  readonly evidence: readonly string[];
  readonly answer: string | null;
  readonly answeredBy: string | null;
  readonly status: string;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface MaintainResultDto {
  readonly ok: boolean;
  readonly processed?: number;
  readonly appliedOps?: number;
  readonly clarifyCreated?: number;
  readonly skippedEntries?: number;
  readonly skippedReasons?: Readonly<Record<string, number>>;
  readonly skippedOps?: number;
  readonly invalidProposals?: number;
  readonly clarifySkipped?: number;
  readonly batchId?: string;
  readonly provider?: string;
  readonly model?: string;
  readonly seq?: number;
  readonly error?: string;
  readonly code?: string;
}

export interface WikiUndoResultDto {
  readonly ok: boolean;
  readonly undoneBatchId?: string;
  readonly seq?: number;
  readonly error?: string;
}

export type WikiLinkKind = "page" | "block" | "mention" | string;

export interface WikiLinkDto {
  readonly src: string;
  readonly dst: string;
  readonly kind: WikiLinkKind;
  readonly count: number;
}

export interface WikiLinksDto {
  readonly epoch: string;
  readonly seq: number;
  readonly links: readonly WikiLinkDto[];
}

export interface WikiJournalCountsDto {
  readonly created: number;
  readonly updated: number;
  readonly superseded: number;
  readonly pages: number;
}

export interface WikiJournalItemDto {
  readonly seq: number;
  readonly batchId: string;
  readonly createdAt: number;
  readonly actor: string;
  readonly provider: string | null;
  readonly model: string | null;
  readonly summary: string;
  readonly counts: WikiJournalCountsDto;
}

export interface WikiJournalDto {
  readonly epoch: string;
  readonly seq: number;
  readonly items: readonly WikiJournalItemDto[];
}

export interface WikiActivityBucketDto {
  readonly day: string;
  readonly ops: number;
  readonly created: number;
  readonly superseded: number;
  readonly human: number;
  readonly migration: number;
}

export interface WikiActivityDto {
  readonly epoch: string;
  readonly seq: number;
  readonly days: number;
  readonly buckets: readonly WikiActivityBucketDto[];
}

export type WikiMilestoneId =
  | "first_light"
  | "north_star"
  | "first_web"
  | "first_mention"
  | "first_evolution"
  | "first_sovereignty"
  | "hundred_facts"
  | "ninety_days";

export interface WikiMilestoneDto {
  readonly id: WikiMilestoneId | string;
  readonly unlockedAt: number | null;
  readonly targetPageUid: string | null;
}

export interface WikiJourneyDto {
  readonly epoch: string;
  readonly seq: number;
  readonly firstAt: number | null;
  readonly firstAtExclMigration: number | null;
  readonly companionDays: number;
  readonly pages: number;
  readonly activeBlocks: number;
  readonly supersededBlocks: number;
  readonly humanDecisions: number;
  readonly humanOps: number;
  readonly openClarify: number;
  readonly atlasSessions: number;
  readonly links: number;
  readonly mentions: number;
  readonly migrationAwakened: boolean;
  readonly optedOut: boolean;
  readonly milestones: readonly WikiMilestoneDto[];
}

export interface WikiMigrateResultDto {
  readonly ok: boolean;
  readonly imported?: number;
  readonly pending?: number;
  readonly importedPages?: number;
  readonly importedBlocks?: number;
  readonly skipped?: number;
  readonly error?: string;
}

export interface WikiBootstrapResultDto {
  readonly ok: boolean;
  readonly action?: "skipped" | "already_active" | "activated" | string;
  readonly reason?: string;
  readonly migratedPages?: number;
  readonly migratedBlocks?: number;
  readonly pending?: number;
}

export interface WikiRollbackResultDto {
  readonly ok: boolean;
  readonly written?: number;
  readonly writtenBack?: boolean;
  readonly provider?: string;
  readonly error?: string;
}

export interface WikiLiveRecallEvent {
  readonly id: string;
  readonly sessionId: string;
  readonly toolName: "wiki_search" | "wiki_read" | "wiki_write";
  readonly pageUids: readonly string[];
  readonly blockUids: readonly string[];
  readonly at: number;
}

export interface WikiChatContext {
  readonly pageUid: string;
  readonly title: string;
  readonly subtitle?: string;
}

export interface NoteUserDto {
  readonly id: string;
  readonly name: string;
  readonly avatarUrl?: string | null;
  readonly isAdmin?: boolean;
}

/* ── Identifier validation ────────────────────────────────────────────── */

export const NOTES_GRAPH_ID_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
export const NOTE_UID_RE = /^[A-Za-z0-9_.:-]{1,128}$/;
export const MAX_COMMIT_OPS = 100;
export const MAX_MAINTAIN_ITEMS = 10;

export function isValidGraphId(graphId: string): boolean {
  return NOTES_GRAPH_ID_RE.test(graphId);
}

export function isValidNoteUid(uid: string): boolean {
  if (!NOTE_UID_RE.test(uid)) return false;
  if (uid === "." || uid === ".." || uid.includes("..")) return false;
  return true;
}

export function isSafeNotePageContextId(id: string): boolean {
  if (id === "" || id.includes("/") || id.includes("\\")) return false;
  const colonIdx = id.indexOf(":");
  if (colonIdx !== -1) {
    const graphId = id.slice(0, colonIdx);
    const pageUid = id.slice(colonIdx + 1);
    return isValidGraphId(graphId) && isValidNoteUid(pageUid);
  }
  return isValidNoteUid(id);
}

export function isNoteGraphReadOnly(meta: NoteGraphMetaDto | undefined | null): boolean {
  return Boolean(meta?.agentsOnly || meta?.role === "viewer");
}

/* ── Actor & mention formatting ───────────────────────────────────────── */

export type UserNameMap = Readonly<Record<string, string>>;

const AGENT_LABELS: readonly (readonly [RegExp, string])[] = [
  [/^claude-code/i, "Claude Code"],
  [/^claude-ai|^claude-desktop|^claude$|^local-agent-mode/i, "Claude"],
  [/^codex/i, "Codex"],
  [/^cursor/i, "Cursor"],
  [/^grok/i, "Grok"],
  [/^gemini|^antigravity/i, "Gemini"],
  [/^hermes/i, "Hermes"],
];

function resolveAgentName(name: string): string {
  if (name.startsWith("crew/") && name.length > 5) {
    return `专员「${name.slice(5)}」`;
  }
  const hit = AGENT_LABELS.find(([re]) => re.test(name));
  return hit ? hit[1] : name;
}

export function buildUserNameMap(users: readonly NoteUserDto[]): UserNameMap {
  const map: Record<string, string> = {};
  for (const user of users) {
    if (user.id.trim() !== "" && user.name.trim() !== "") {
      map[user.id] = user.name;
    }
  }
  return map;
}

export function actorLabel(actor: string | undefined | null, names: UserNameMap = {}): string {
  if (!actor) return "未知";
  if (actor === "human") return "用户";
  if (actor === "agent") return "智能体";
  const person = (id: string) => names[id] ?? `成员 ${id.slice(1, 5)}`;
  if (actor.startsWith("user:")) return person(actor.slice(5));
  if (actor.startsWith("agent:")) {
    const rest = actor.slice(6);
    const at = rest.lastIndexOf("@");
    if (at > 0 && rest.startsWith("crew/")) {
      return `${resolveAgentName(rest.slice(0, at))}（替 ${person(rest.slice(at + 1))}）`;
    }
    if (at > 0) {
      return `${person(rest.slice(at + 1))}的 ${resolveAgentName(rest.slice(0, at))}`;
    }
    return resolveAgentName(rest);
  }
  if (actor.startsWith("import:")) return `${resolveAgentName(actor.slice(7))}（导入）`;
  return actor;
}

export function noteBlockImageWidth(
  block: Pick<NoteBlockDto, "props"> | undefined,
  src: string,
): number | null {
  const sizes = block?.props?.["image-size"] as Record<string, { width?: unknown }> | undefined;
  const width = sizes?.[src]?.width;
  return typeof width === "number" && Number.isFinite(width) && width > 0 ? width : null;
}

export function isBlockSuperseded(block: Pick<NoteBlockDto, "props">): boolean {
  return block.props?.status === "superseded";
}

/* ── UID & daily page helpers ─────────────────────────────────────────── */

const UID_CHARS = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_";

export function newNoteUid(): string {
  const bytes = new Uint8Array(9);
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  let out = "";
  for (const b of bytes) {
    out += UID_CHARS[b & 63] ?? "a";
  }
  return out;
}

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

function ordinalDay(n: number): string {
  const v = n % 100;
  if (v >= 11 && v <= 13) return `${n}th`;
  return `${n}${["th", "st", "nd", "rd"][n % 10] ?? "th"}`;
}

export function dailyTitle(d: Date): string {
  return `${MONTHS[d.getMonth()]} ${ordinalDay(d.getDate())}, ${d.getFullYear()}`;
}

export function parseDailyTitle(title: string): Date | null {
  const m = /^([A-Z][a-z]+) (\d{1,2})(?:st|nd|rd|th), (\d{4})$/.exec(title);
  if (!m) return null;
  const monthIdx = MONTHS.indexOf(m[1] as (typeof MONTHS)[number]);
  if (monthIdx < 0) return null;
  const d = new Date(Number(m[3]), monthIdx, Number(m[2]));
  return dailyTitle(d) === title ? d : null;
}

export function dailyUid(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${d.getFullYear()}`;
}

export function parseDailyUid(uid: string): Date | null {
  const m = /^(\d{2})-(\d{2})-(\d{4})$/.exec(uid);
  if (!m) return null;
  const d = new Date(Number(m[3]), Number(m[1]) - 1, Number(m[2]));
  return Number.isNaN(d.getTime()) ? null : d;
}

export function isDailyPage(page: Pick<NotePageDto, "uid" | "title" | "kind">): boolean {
  if (page.kind === "daily") return true;
  return Boolean(parseDailyUid(page.uid) ?? parseDailyTitle(page.title));
}

export function isEmptyDailyPage(
  page: Pick<NotePageDto, "uid" | "title" | "kind">,
  childCount: number,
): boolean {
  return childCount === 0 && isDailyPage(page);
}

export const NOTE_MENTION_RE = /@\[([^\]\n]*)\]\(user:(u[a-z0-9]{10})\)/g;

export function plainMentions(text: string, names: UserNameMap = {}): string {
  return text.replace(NOTE_MENTION_RE, (_m, fallbackName: string, userId: string) => {
    const resolved = names[userId] ?? fallbackName;
    return `@${resolved}`;
  });
}

/* ── Clarify display helpers ──────────────────────────────────────────── */

export type ClarifyStatus = "open" | "answered" | "applied" | "skipped" | "muted" | "resolved";

export const CLARIFY_STATUS_LABELS: Readonly<Record<string, string>> = {
  open: "等你决定",
  answered: "待落实",
  resolved: "已决定",
  applied: "已落实",
  skipped: "已跳过",
  muted: "不再问",
};

export interface ClarifyOptionDto {
  readonly label: string;
  readonly description?: string;
}

export interface ClarifyAnswerDto {
  readonly options: readonly string[];
  readonly note: string;
  readonly by: string;
  readonly at: number;
}

export function formatClarifyAnswerText(answer: ClarifyAnswerDto | null | undefined): string {
  if (!answer) return "";
  const picked = answer.options.join("、");
  if (picked && answer.note) return `${picked}（${answer.note}）`;
  return picked || answer.note;
}
