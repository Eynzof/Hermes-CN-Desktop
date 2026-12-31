/**
 * Page governance freshness, todo extraction/bucketing, in-memory graph indexing,
 * backlink collection, and incremental graph delta application.
 */

import { extractNoteRefs } from "./notes-parser";
import {
  parseDailyTitle,
  parseDailyUid,
  type NoteBlockDto,
  type NotePageDto,
  type NotesGraphChangesDto,
  type NotesGraphDto,
} from "./notes-types";

/* ── Page governance freshness ────────────────────────────────────────── */

export type PageGovernanceClass = "binding_policy" | "volatile_state";

export interface PageGovernanceInfo {
  readonly pageClass: PageGovernanceClass;
  readonly owner: string | null;
  readonly reviewIntervalDays: number;
  readonly lastReviewedDate: string | null;
  readonly lastReviewedMs: number | null;
  readonly overdueDays: number;
  readonly isOverdue: boolean;
  readonly isStale2x: boolean;
}

const DAY_MS = 86_400_000;
const BEIJING_OFFSET_MS = 8 * 3_600_000;

export function beijingReviewDate(ms: number): string {
  return new Date(ms + BEIJING_OFFSET_MS).toISOString().slice(0, 10);
}

export function parsePageGovernance(
  topBlocks: readonly { readonly string: string }[],
  nowMs = Date.now(),
): PageGovernanceInfo | null {
  const attrs = new Map<string, string>();
  for (const b of topBlocks) {
    if (/(?:^|[\s（(])#历史(?=$|[\s（(，。、；：])|#?\[\[历史\]\]/.test(b.string)) {
      return null;
    }
    const m = /^(类型|负责人|复核周期|上次复核)\s*::\s*(.*)$/.exec(b.string.trim());
    if (m && !attrs.has(m[1]!)) attrs.set(m[1]!, m[2]!.trim());
  }
  const type = attrs.get("类型");
  if (type !== "约束性规则" && type !== "动态状态") return null;
  const pageClass: PageGovernanceClass =
    type === "约束性规则" ? "binding_policy" : "volatile_state";
  const days = Number(/^(\d+)\s*d$/i.exec(attrs.get("复核周期") ?? "")?.[1]);
  const reviewIntervalDays =
    Number.isSafeInteger(days) && days > 0 ? days : pageClass === "binding_policy" ? 60 : 14;
  const raw = attrs.get("上次复核") ?? "";
  const ms = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? Date.parse(`${raw}T00:00:00+08:00`) : NaN;
  const valid = Number.isFinite(ms) && beijingReviewDate(ms) === raw;
  const overdueDays = valid
    ? Math.max(0, Math.floor((nowMs - ms) / DAY_MS) - reviewIntervalDays)
    : reviewIntervalDays;
  return {
    pageClass,
    owner: attrs.get("负责人") || null,
    reviewIntervalDays,
    lastReviewedDate: valid ? raw : null,
    lastReviewedMs: valid ? ms : null,
    overdueDays,
    isOverdue: overdueDays > 0,
    isStale2x: overdueDays >= reviewIntervalDays,
  };
}

export function formatFreshnessBanner(info: PageGovernanceInfo): string | null {
  if (!info.isOverdue) return null;
  return info.pageClass === "binding_policy"
    ? `[约束性规则 · 已超复核期 ${info.overdueDays} 天 · 现行仍有效，请提醒负责人复核]`
    : `[动态状态 · 截至 ${info.lastReviewedDate ?? "未知日期"} 最后已知，已超期 ${info.overdueDays} 天，使用前须核实]`;
}

/* ── Todo extraction & date bucketing ─────────────────────────────────── */

const TODO_MARK_RE = /\{\{(?:\[\[)?(TODO|DONE)(?:\]\])?\}\}\s*/;

export type TodoBucket = "overdue" | "today" | "upcoming" | "someday";

export const TODO_BUCKET_LABELS: Readonly<Record<TodoBucket, string>> = {
  overdue: "已过期",
  today: "今天",
  upcoming: "以后",
  someday: "未定日期",
};

export interface NoteTodoItem {
  readonly uid: string;
  readonly done: boolean;
  readonly text: string;
  readonly pageUid: string;
  readonly pageTitle: string;
  readonly due: Date | null;
  readonly noted: Date | null;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly key: string | null;
  readonly assignee: string | null;
  readonly block: NoteBlockDto;
}

export function isTodoString(s: string): boolean {
  return TODO_MARK_RE.test(s);
}

export function setTodoDone(s: string, done: boolean): string {
  return s.replace(
    /\{\{(?:\[\[)?(?:TODO|DONE)(?:\]\])?\}\}/,
    done ? "{{[[DONE]]}}" : "{{[[TODO]]}}",
  );
}

export function todoOfBlock(block: NoteBlockDto, pageTitle = ""): NoteTodoItem | null {
  const m = TODO_MARK_RE.exec(block.string);
  if (!m) return null;
  const done = m[1] === "DONE";
  const text = (block.string.slice(0, m.index) + block.string.slice(m.index + m[0].length)).trim();
  let due: Date | null = null;
  for (const refTitle of extractNoteRefs(text).pages) {
    due = parseDailyTitle(refTitle);
    if (due) break;
  }
  const rawTodo = block.props?.todo;
  const todoObj =
    rawTodo && typeof rawTodo === "object" && !Array.isArray(rawTodo)
      ? (rawTodo as Record<string, unknown>)
      : null;
  const key = typeof todoObj?.key === "string" && todoObj.key.trim() !== "" ? todoObj.key.trim() : null;
  const assignee =
    typeof todoObj?.assignee === "string" && todoObj.assignee.trim() !== ""
      ? todoObj.assignee.trim()
      : null;
  return {
    uid: block.uid,
    done,
    text,
    pageUid: block.pageUid,
    pageTitle,
    due,
    noted: parseDailyUid(block.pageUid) ?? parseDailyTitle(pageTitle),
    createdAt: block.createdAt,
    updatedAt: block.updatedAt,
    key,
    assignee,
    block,
  };
}

function startOfLocalDayMs(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

export function todoBucketOf(item: NoteTodoItem, today = new Date()): TodoBucket {
  const nowDay = startOfLocalDayMs(today);
  if (item.due) {
    const dueDay = startOfLocalDayMs(item.due);
    return dueDay < nowDay ? "overdue" : dueDay === nowDay ? "today" : "upcoming";
  }
  if (item.noted && startOfLocalDayMs(item.noted) === nowDay) {
    return "today";
  }
  return "someday";
}

export function compareNoteTodos(a: NoteTodoItem, b: NoteTodoItem): number {
  if (a.due && b.due) return a.due.getTime() - b.due.getTime() || b.createdAt - a.createdAt;
  if (a.due) return -1;
  if (b.due) return 1;
  return (b.noted?.getTime() ?? b.createdAt) - (a.noted?.getTime() ?? a.createdAt) || b.createdAt - a.createdAt;
}

export function formatDueLabel(d: Date, today = new Date()): string {
  const diff = Math.round((startOfLocalDayMs(d) - startOfLocalDayMs(today)) / DAY_MS);
  if (diff === 0) return "今天";
  if (diff === 1) return "明天";
  if (diff === -1) return "昨天";
  return d.getFullYear() === today.getFullYear()
    ? `${d.getMonth() + 1}月${d.getDate()}日`
    : `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
}

export function extractGraphTodos(graph: NotesGraphDto): NoteTodoItem[] {
  const titleByPageUid = new Map<string, string>();
  for (const page of graph.pages) {
    titleByPageUid.set(page.uid, page.title);
  }
  const items: NoteTodoItem[] = [];
  for (const block of graph.blocks) {
    const todo = todoOfBlock(block, titleByPageUid.get(block.pageUid) ?? "");
    if (todo) items.push(todo);
  }
  items.sort(compareNoteTodos);
  return items;
}

/* ── In-memory graph indexing & delta merge ───────────────────────────── */

export interface NoteBacklinkGroup {
  readonly sourcePage: NotePageDto;
  readonly blocks: readonly NoteBlockDto[];
}

export interface IndexedNotesGraph {
  readonly pages: ReadonlyMap<string, NotePageDto>;
  readonly titles: ReadonlyMap<string, string>;
  readonly aliases: ReadonlyMap<string, string>;
  readonly blocks: ReadonlyMap<string, NoteBlockDto>;
  readonly kids: ReadonlyMap<string, readonly NoteBlockDto[]>;
  readonly refsOut: ReadonlyMap<string, ReadonlySet<string>>;
  readonly blockRefsOut: ReadonlyMap<string, ReadonlySet<string>>;
  readonly refsIn: ReadonlyMap<string, ReadonlySet<string>>;
  readonly blockRefsIn: ReadonlyMap<string, ReadonlySet<string>>;
}

function normalizeRefKey(value: string): string {
  return value.trim().toLowerCase();
}

export function resolvePageUidByName(
  indexed: IndexedNotesGraph,
  titleOrAlias: string,
): string | undefined {
  return (
    indexed.titles.get(titleOrAlias) ??
    indexed.aliases.get(normalizeRefKey(titleOrAlias))
  );
}

export function indexNotesGraph(graph: NotesGraphDto): IndexedNotesGraph {
  const pages = new Map<string, NotePageDto>();
  const titles = new Map<string, string>();
  const aliases = new Map<string, string>();
  const blocks = new Map<string, NoteBlockDto>();
  const kidsMut = new Map<string, NoteBlockDto[]>();
  const refsOut = new Map<string, Set<string>>();
  const blockRefsOut = new Map<string, Set<string>>();
  const refsIn = new Map<string, Set<string>>();
  const blockRefsIn = new Map<string, Set<string>>();

  for (const page of graph.pages) {
    pages.set(page.uid, page);
    titles.set(page.title, page.uid);
    if (page.aliases) {
      for (const alias of page.aliases) {
        const norm = alias.trim().toLowerCase();
        if (norm && !aliases.has(norm)) {
          aliases.set(norm, page.uid);
        }
      }
    }
  }

  for (const block of graph.blocks) {
    blocks.set(block.uid, block);
    let siblings = kidsMut.get(block.parentUid);
    if (!siblings) {
      siblings = [];
      kidsMut.set(block.parentUid, siblings);
    }
    siblings.push(block);

    const refs = extractNoteRefs(block.string);
    if (refs.pages.size > 0) {
      refsOut.set(block.uid, refs.pages);
      for (const targetTitle of refs.pages) {
        const key = normalizeRefKey(targetTitle);
        if (!key) continue;
        let incoming = refsIn.get(key);
        if (!incoming) {
          incoming = new Set();
          refsIn.set(key, incoming);
        }
        incoming.add(block.uid);
      }
    }
    if (refs.blocks.size > 0) {
      blockRefsOut.set(block.uid, refs.blocks);
      for (const targetBlockUid of refs.blocks) {
        let incoming = blockRefsIn.get(targetBlockUid);
        if (!incoming) {
          incoming = new Set();
          blockRefsIn.set(targetBlockUid, incoming);
        }
        incoming.add(block.uid);
      }
    }
  }

  for (const siblings of kidsMut.values()) {
    siblings.sort((a, b) => a.order - b.order || a.createdAt - b.createdAt);
  }

  return {
    pages,
    titles,
    aliases,
    blocks,
    kids: kidsMut,
    refsOut,
    blockRefsOut,
    refsIn,
    blockRefsIn,
  };
}

export function getPageBacklinks(
  indexed: IndexedNotesGraph,
  pageUid: string,
): readonly NoteBacklinkGroup[] {
  const page = indexed.pages.get(pageUid);
  if (!page) return [];
  const referringBlockUids = new Set<string>();

  const titleIncoming = indexed.refsIn.get(normalizeRefKey(page.title));
  if (titleIncoming) {
    for (const uid of titleIncoming) referringBlockUids.add(uid);
  }
  if (page.aliases) {
    for (const alias of page.aliases) {
      const aliasIncoming = indexed.refsIn.get(normalizeRefKey(alias));
      if (aliasIncoming) {
        for (const uid of aliasIncoming) referringBlockUids.add(uid);
      }
    }
  }

  for (const block of indexed.blocks.values()) {
    if (block.pageUid !== pageUid) continue;
    const incoming = indexed.blockRefsIn.get(block.uid);
    if (incoming) {
      for (const refUid of incoming) referringBlockUids.add(refUid);
    }
  }

  const bySourcePage = new Map<string, NoteBlockDto[]>();
  for (const refUid of referringBlockUids) {
    const b = indexed.blocks.get(refUid);
    if (!b || b.pageUid === pageUid) continue;
    const srcPage = indexed.pages.get(b.pageUid);
    if (!srcPage) continue;
    let bucket = bySourcePage.get(srcPage.uid);
    if (!bucket) {
      bucket = [];
      bySourcePage.set(srcPage.uid, bucket);
    }
    bucket.push(b);
  }

  const groups: NoteBacklinkGroup[] = [];
  for (const [srcUid, refBlocks] of bySourcePage.entries()) {
    const sourcePage = indexed.pages.get(srcUid);
    if (!sourcePage) continue;
    refBlocks.sort((a, b) => a.order - b.order || a.createdAt - b.createdAt);
    groups.push({ sourcePage, blocks: refBlocks });
  }
  groups.sort((a, b) => b.sourcePage.updatedAt - a.sourcePage.updatedAt);
  return groups;
}

export function applyNotesGraphChanges(
  prev: NotesGraphDto,
  changes: NotesGraphChangesDto,
): NotesGraphDto | null {
  if (changes.reset) return null;
  const pageMap = new Map(prev.pages.map((p) => [p.uid, p]));
  for (const deletedUid of changes.deletedPages) {
    pageMap.delete(deletedUid);
  }
  for (const page of changes.pages) {
    pageMap.set(page.uid, page);
  }

  const blockMap = new Map(prev.blocks.map((b) => [b.uid, b]));
  for (const deletedUid of changes.deletedBlocks) {
    blockMap.delete(deletedUid);
  }
  for (const block of changes.blocks) {
    blockMap.set(block.uid, block);
  }

  return {
    epoch: changes.epoch,
    seq: changes.seq,
    pages: Array.from(pageMap.values()),
    blocks: Array.from(blockMap.values()),
  };
}
