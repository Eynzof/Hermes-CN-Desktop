/**
 * Pure domain helpers for Memory Observatory v2:
 * - Arrival Replay persistence & planning
 * - Before -> Now Evolution Thread grouping (`props.slot` & `superseded_by`)
 * - On-This-Day ("这一天") month-day memory matcher
 * - Archive Plaques milestone metadata
 * - Day-1 First Light starter prompts & safe Chinese copy helpers
 */

import {
  isBlockSuperseded,
  type NoteBlockDto,
  type NotePageDto,
  type NotesGraphChangesDto,
  type WikiJournalDto,
  type WikiMilestoneDto,
  type WikiMilestoneId,
} from "./notes";

export interface LastSeenMemoryState {
  readonly epoch: string;
  readonly seq: number;
  readonly seenAt: number;
}

const ARRIVAL_COOLDOWN_MS = 30 * 60 * 1000;
const ARRIVAL_MAX_GRANULAR_OPS = 50;

export function lastSeenStorageKey(scopeKey: string): string {
  return `hermes:wiki-observatory:last-seen:${scopeKey || "default"}`;
}

export function readLastSeenState(scopeKey: string): LastSeenMemoryState | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(lastSeenStorageKey(scopeKey));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<LastSeenMemoryState>;
    if (
      typeof parsed.epoch === "string" &&
      typeof parsed.seq === "number" &&
      Number.isFinite(parsed.seq) &&
      typeof parsed.seenAt === "number" &&
      Number.isFinite(parsed.seenAt)
    ) {
      return { epoch: parsed.epoch, seq: parsed.seq, seenAt: parsed.seenAt };
    }
    return null;
  } catch {
    return null;
  }
}

export function writeLastSeenState(scopeKey: string, state: LastSeenMemoryState): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(lastSeenStorageKey(scopeKey), JSON.stringify(state));
  } catch {
    // Ignore private-mode / quota errors.
  }
}

export interface ArrivalReplayPlan {
  readonly shouldTrigger: boolean;
  readonly mode: "none" | "crystallize" | "summary-only";
  readonly highlightPageUids: readonly string[];
  readonly newFactCount: number;
  readonly updatedFactCount: number;
  readonly openClarifyCount: number;
  readonly whisperText: string;
}

export function formatArrivalSummaryText(
  newFactCount: number,
  updatedFactCount: number,
  openClarifyCount: number,
  touchedCount = 0,
  truncated = false,
): string {
  const parts: string[] = [];
  const approx = truncated ? "至少" : "";
  if (newFactCount > 0) parts.push(`${approx}记下了 ${newFactCount} 件新事`);
  if (updatedFactCount > 0) parts.push(`${approx}改了 ${updatedFactCount} 个旧想法`);
  if (newFactCount === 0 && updatedFactCount === 0 && touchedCount > 0) {
    parts.push(`${approx}更新了 ${touchedCount} 项记忆状态`);
  }
  if (openClarifyCount > 0) parts.push(`有 ${openClarifyCount} 件事等你决定`);
  if (parts.length === 0) return "上次打开后，记忆星图已同步最新变化。";
  const prefix = truncated ? "上次打开后变更较多（最近记录中），" : "上次打开后，";
  return `${prefix}${parts.join("，")}。`;
}

export function planArrivalReplay(input: {
  readonly headEpoch: string | undefined;
  readonly headSeq: number | undefined;
  readonly lastSeen: LastSeenMemoryState | null;
  readonly nowMs: number;
  readonly changes?: NotesGraphChangesDto | null;
  readonly journal?: WikiJournalDto | null;
  readonly journalLimit?: number;
  readonly openClarifyCount: number;
  readonly recentPageUidsFallback?: readonly string[];
  readonly force?: boolean;
}): ArrivalReplayPlan {
  const empty: ArrivalReplayPlan = {
    shouldTrigger: false,
    mode: "none",
    highlightPageUids: [],
    newFactCount: 0,
    updatedFactCount: 0,
    openClarifyCount: input.openClarifyCount,
    whisperText: "",
  };
  const { headEpoch, headSeq, lastSeen, nowMs, changes, journal, openClarifyCount, force } = input;
  const journalLimit = input.journalLimit ?? 40;
  if (!headEpoch || typeof headSeq !== "number" || headSeq <= 0) return empty;

  const hasNewSeq = Boolean(
    lastSeen && lastSeen.epoch === headEpoch && headSeq > lastSeen.seq,
  );
  const elapsedOk = Boolean(lastSeen && nowMs - lastSeen.seenAt > ARRIVAL_COOLDOWN_MS);
  if (!force && (!hasNewSeq || !elapsedOk)) {
    return empty;
  }

  const deltaSeq = lastSeen && lastSeen.epoch === headEpoch ? Math.max(0, headSeq - lastSeen.seq) : 0;
  const allJournalItems = journal?.items ?? [];
  const relevantJournal = allJournalItems.filter((item) => {
    if (item.actor === "migration" || item.actor === "undo") return false;
    if (force && (!lastSeen || lastSeen.seq >= headSeq)) return true;
    return lastSeen ? item.seq > lastSeen.seq : true;
  });
  const scopedJournal = force && relevantJournal.length > 6 ? relevantJournal.slice(0, 6) : relevantJournal;

  let created = 0;
  let superseded = 0;
  let updated = 0;
  let journalWorkOps = 0;
  for (const item of scopedJournal) {
    created += item.counts.created;
    superseded += item.counts.superseded;
    updated += item.counts.updated + item.counts.pages;
    journalWorkOps += item.counts.created + item.counts.updated + item.counts.superseded + item.counts.pages;
  }

  const changesWorkOps =
    changes && !changes.reset
      ? changes.blocks.length + changes.deletedBlocks.length + changes.pages.length + changes.deletedPages.length
      : 0;
  const totalWorkOps = Math.max(journalWorkOps, changesWorkOps);

  const oldestFetchedSeq =
    allJournalItems.length > 0 ? allJournalItems[allJournalItems.length - 1]!.seq : null;
  const journalTruncated = Boolean(
    !force &&
      allJournalItems.length >= journalLimit &&
      lastSeen &&
      lastSeen.epoch === headEpoch &&
      ((oldestFetchedSeq !== null && oldestFetchedSeq > lastSeen.seq + 1) || deltaSeq > allJournalItems.length),
  );

  const summaryOnly =
    Boolean(changes?.reset) ||
    (!force &&
      (totalWorkOps >= ARRIVAL_MAX_GRANULAR_OPS ||
        deltaSeq >= ARRIVAL_MAX_GRANULAR_OPS ||
        journalTruncated));

  const pageSet = new Set<string>();
  if (changes && !changes.reset) {
    for (const p of changes.pages) pageSet.add(p.uid);
    for (const b of changes.blocks) pageSet.add(b.pageUid);
  }
  if (pageSet.size === 0 && input.recentPageUidsFallback) {
    for (const uid of input.recentPageUidsFallback.slice(0, 6)) pageSet.add(uid);
  }

  const highlightPageUids = [...pageSet].slice(0, 12);
  const touchedCount = updated > 0 ? updated : (scopedJournal.length === 0 ? highlightPageUids.length : 0);

  const whisperText = formatArrivalSummaryText(
    created,
    superseded,
    openClarifyCount,
    touchedCount,
    journalTruncated,
  );
  if (summaryOnly || highlightPageUids.length === 0) {
    return {
      shouldTrigger: true,
      mode: "summary-only",
      highlightPageUids: [],
      newFactCount: created,
      updatedFactCount: superseded,
      openClarifyCount,
      whisperText,
    };
  }

  return {
    shouldTrigger: true,
    mode: "crystallize",
    highlightPageUids,
    newFactCount: created,
    updatedFactCount: superseded,
    openClarifyCount,
    whisperText,
  };
}

/* ── Before -> Now Evolution Thread Builder ───────────────────────────── */

export interface EvolutionEntry {
  readonly id: string;
  readonly current: NoteBlockDto;
  readonly history: readonly NoteBlockDto[];
  readonly asOf: string | null;
  readonly sourceSessionId: string | null;
  readonly sourceMessageId: string | number | null;
}

function readSourceRef(
  props: Readonly<Record<string, unknown>> | undefined,
): { readonly sessionId: string | null; readonly messageId: string | number | null } {
  const ref = props?.source_ref;
  if (!ref || typeof ref !== "object" || Array.isArray(ref)) {
    return { sessionId: null, messageId: null };
  }
  const rec = ref as Record<string, unknown>;
  const sessionId = typeof rec.session_id === "string" && rec.session_id.trim() ? rec.session_id.trim() : null;
  const rawMsg = rec.message_id;
  const messageId =
    typeof rawMsg === "number" || (typeof rawMsg === "string" && rawMsg.trim())
      ? rawMsg
      : null;
  return { sessionId, messageId };
}

function readPropString(
  props: Readonly<Record<string, unknown>> | undefined,
  key: string,
): string | null {
  const value = props?.[key];
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/**
 * Group active facts with their superseded predecessors via `props.slot`
 * and `props.superseded_by` chains so users see clean Before -> Now history
 * without exposing raw internal slot keys.
 */
export function buildEvolutionEntries(pageBlocks: readonly NoteBlockDto[]): readonly EvolutionEntry[] {
  const byUid = new Map(pageBlocks.map((b) => [b.uid, b]));
  const activeBlocks = pageBlocks.filter((b) => !isBlockSuperseded(b));
  const supersededBlocks = pageBlocks.filter((b) => isBlockSuperseded(b));

  const activeBySlot = new Map<string, NoteBlockDto>();
  for (const b of activeBlocks) {
    const slot = readPropString(b.props, "slot");
    if (slot && !activeBySlot.has(slot)) activeBySlot.set(slot, b);
  }

  const historyByActiveUid = new Map<string, NoteBlockDto[]>();
  const attachHistory = (activeUid: string, oldBlock: NoteBlockDto) => {
    let list = historyByActiveUid.get(activeUid);
    if (!list) {
      list = [];
      historyByActiveUid.set(activeUid, list);
    }
    if (!list.some((item) => item.uid === oldBlock.uid)) {
      list.push(oldBlock);
    }
  };

  for (const old of supersededBlocks) {
    // 1. Follow superseded_by chain to an active ancestor.
    let cursor: NoteBlockDto | undefined = old;
    const seen = new Set<string>([old.uid]);
    let targetActiveUid: string | null = null;
    while (cursor) {
      const nextUid = readPropString(cursor.props, "superseded_by") ?? (cursor.parentUid !== cursor.pageUid ? cursor.parentUid : null);
      if (!nextUid || seen.has(nextUid)) break;
      seen.add(nextUid);
      const nextBlock = byUid.get(nextUid);
      if (!nextBlock) break;
      if (!isBlockSuperseded(nextBlock)) {
        targetActiveUid = nextBlock.uid;
        break;
      }
      cursor = nextBlock;
    }
    // 2. Fall back to matching props.slot.
    if (!targetActiveUid) {
      const slot = readPropString(old.props, "slot");
      if (slot && activeBySlot.has(slot)) {
        targetActiveUid = activeBySlot.get(slot)!.uid;
      }
    }
    if (targetActiveUid) attachHistory(targetActiveUid, old);
  }

  return activeBlocks.map((block) => {
    const history = (historyByActiveUid.get(block.uid) ?? []).sort((a, b) => a.createdAt - b.createdAt);
    const source = readSourceRef(block.props);
    return {
      id: block.uid,
      current: block,
      history,
      asOf: readPropString(block.props, "as_of"),
      sourceSessionId: source.sessionId,
      sourceMessageId: source.messageId,
    };
  });
}

/* ── On-This-Day ("这一天") Memory Matcher ────────────────────────────── */

export interface OnThisDayMatch {
  readonly blockUid: string;
  readonly pageUid: string;
  readonly pageTitle: string;
  readonly dateLabel: string;
  readonly snippet: string;
}

function parseIsoMonthDay(value: string): { year: number; month: number; day: number } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value.trim());
  if (!m) return null;
  return { year: Number(m[1]), month: Number(m[2]), day: Number(m[3]) };
}

export function findOnThisDayMemory(
  pagesByUid: ReadonlyMap<string, NotePageDto>,
  blocks: readonly NoteBlockDto[],
  now = new Date(),
  scopedPageUid?: string | null,
): OnThisDayMatch | null {
  const todayYear = now.getFullYear();
  const todayMonth = now.getMonth() + 1;
  const todayDay = now.getDate();

  for (const block of blocks) {
    if (isBlockSuperseded(block)) continue;
    if (scopedPageUid && block.pageUid !== scopedPageUid) continue;
    const text = block.string.trim();
    if (!text) continue;
    const asOf = readPropString(block.props, "as_of");
    let matchedYear: number | null = null;
    let dateLabel = "";

    if (asOf) {
      const parsed = parseIsoMonthDay(asOf);
      if (parsed && parsed.month === todayMonth && parsed.day === todayDay && parsed.year < todayYear) {
        matchedYear = parsed.year;
        dateLabel = asOf.slice(0, 10);
      }
    }
    if (matchedYear === null && block.createdAt > 0) {
      const dt = new Date(block.createdAt);
      if (
        !Number.isNaN(dt.getTime()) &&
        dt.getFullYear() < todayYear &&
        dt.getMonth() + 1 === todayMonth &&
        dt.getDate() === todayDay
      ) {
        matchedYear = dt.getFullYear();
        const pad = (n: number) => String(n).padStart(2, "0");
        dateLabel = `${matchedYear}-${pad(todayMonth)}-${pad(todayDay)}`;
      }
    }

    if (matchedYear !== null) {
      const page = pagesByUid.get(block.pageUid);
      return {
        blockUid: block.uid,
        pageUid: block.pageUid,
        pageTitle: page?.title ?? "个人记忆",
        dateLabel,
        snippet: text.length > 140 ? `${text.slice(0, 139)}…` : text,
      };
    }
  }
  return null;
}

export function onThisDayDismissKey(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `hermes:wiki-observatory:otd-dismissed:${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/* ── Archive Plaques Metadata (Monochrome Architectural Milestones) ──── */

export interface ArchivePlaqueDef {
  readonly id: WikiMilestoneId;
  readonly code: string;
  readonly name: string;
  readonly unlockedDesc: string;
  readonly lockedDesc: string;
}

export const ARCHIVE_PLAQUE_DEFS: readonly ArchivePlaqueDef[] = [
  {
    id: "first_light",
    code: "№ 01",
    name: "第一束光",
    unlockedDesc: "记下了关于你的第一条长期记忆。",
    lockedDesc: "完成首次对话并沉淀第一条记忆后点亮。",
  },
  {
    id: "north_star",
    code: "№ 02",
    name: "规则北极星",
    unlockedDesc: "置顶了首条常驻北极星原则，每次对话自动生效。",
    lockedDesc: "将任意一条核心原则设为北极星后点亮。",
  },
  {
    id: "first_web",
    code: "№ 03",
    name: "首次织网",
    unlockedDesc: "两条独立记忆之间首次建立关联，星图开始成型。",
    lockedDesc: "两条记忆之间首次建立双链或引用后点亮。",
  },
  {
    id: "first_mention",
    code: "№ 04",
    name: "隐性直觉",
    unlockedDesc: "无需手写双括号，自动识别出跨主题的实体关联。",
    lockedDesc: "首次通过实体提及自动织出关联脉络后点亮。",
  },
  {
    id: "first_evolution",
    code: "№ 05",
    name: "认知演进",
    unlockedDesc: "想法完成了首次迭代更新，旧记录完整留存于历史地层。",
    lockedDesc: "任意一条既有事实随新对话更新演进后点亮。",
  },
  {
    id: "first_sovereignty",
    code: "№ 06",
    name: "主权校准",
    unlockedDesc: "你在冲突中亲自拍板，系统按你的判断修正了记忆。",
    lockedDesc: "在「等你决定」中完成首次人工拍板后点亮。",
  },
  {
    id: "hundred_facts",
    code: "№ 07",
    name: "百事沉淀",
    unlockedDesc: "本地记忆库累计沉淀超过 100 条活跃记录。",
    lockedDesc: "活跃记忆累计达到 100 条后点亮。",
  },
  {
    id: "ninety_days",
    code: "№ 08",
    name: "跨季同行",
    unlockedDesc: "本地记忆持续陪伴满 90 天，沉淀出专属个人星图。",
    lockedDesc: "记忆持续陪伴满 90 天后点亮。",
  },
];

export interface ResolvedArchivePlaque extends ArchivePlaqueDef {
  readonly unlockedAt: number | null;
  readonly targetPageUid: string | null;
}

export function mergeArchivePlaques(
  milestones: readonly WikiMilestoneDto[] | undefined,
): readonly ResolvedArchivePlaque[] {
  const byId = new Map((milestones ?? []).map((m) => [m.id, m]));
  return ARCHIVE_PLAQUE_DEFS.map((def) => {
    const match = byId.get(def.id);
    return {
      ...def,
      unlockedAt: match?.unlockedAt ?? null,
      targetPageUid: match?.targetPageUid ?? null,
    };
  });
}

/* ── Day-1 First Light Starter Seeds ──────────────────────────────────── */

export interface Day1StarterSeed {
  readonly id: string;
  readonly label: string;
  readonly badge: string;
  readonly prompt: string;
}

export const DAY1_STARTER_SEEDS: readonly Day1StarterSeed[] = [
  {
    id: "seed-project",
    label: "介绍一下你最近在推进的核心项目",
    badge: "点亮第一颗星",
    prompt: "帮我记住我最近在推进的核心项目，先问我两个最关键的问题再记录下来。",
  },
  {
    id: "seed-rules",
    label: "告诉它你最看重的沟通与工作原则",
    badge: "设为北极星",
    prompt: "请把我偏好的沟通风格和工作原则整理成常驻北极星规则，以后每次对话都遵守：",
  },
  {
    id: "seed-preference",
    label: "随口说一个你的日常习惯或小偏好",
    badge: "建立关联",
    prompt: "顺便记住我的一个日常习惯偏好：",
  },
];

export function formatDateYmd(ts: number | null | undefined): string {
  if (!ts || !Number.isFinite(ts)) return "—";
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return "—";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function formatShortMonthDay(ts: number | null | undefined): string {
  if (!ts || !Number.isFinite(ts)) return "";
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function defaultPrivacyShortcutLabel(): string {
  const isMac =
    typeof navigator !== "undefined" &&
    (/mac/i.test(navigator.platform || "") || /macintosh|mac os/i.test(navigator.userAgent || ""));
  return isMac ? "Cmd+Shift+H" : "Ctrl+Shift+H";
}
