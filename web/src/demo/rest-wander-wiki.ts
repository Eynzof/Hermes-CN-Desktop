import type {
  CommitNotesResultDto,
  MaintainResultDto,
  NoteBlockDto,
  NoteOpDto,
  NotePageDto,
  NotesGraphChangesDto,
  WikiActivityDto,
  WikiBootstrapResultDto,
  WikiJournalDto,
  WikiJourneyDto,
  WikiLinksDto,
  WikiMigrateResultDto,
  WikiRollbackResultDto,
  WikiSearchHitDto,
  WikiStatusDto,
  WikiUndoResultDto,
} from "@hermes/wiki-ui";
import { GRAPH_MEMORY_PROTOCOL } from "@/lib/wiki-protocol-ids";
import type { DemoWanderWikiState } from "./fixtures/wander-wiki";
import type { DemoStore } from "./store";

const WIKI_API_PREFIX = GRAPH_MEMORY_PROTOCOL.apiBase;

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function countAliases(pages: readonly NotePageDto[]): number {
  return pages.reduce((sum, page) => sum + (page.aliases?.length ?? 0), 0);
}

function openClarifyCount(state: DemoWanderWikiState): number {
  return state.clarifyItems.filter((item) => item.status === "open").length;
}

function pushUndoSnapshot(state: DemoWanderWikiState, batchId: string): void {
  state.undoStack.push({
    batchId,
    pages: clone(state.pages),
    blocks: clone(state.blocks),
    links: clone(state.links),
    clarifyItems: clone(state.clarifyItems),
    humanDecisions: state.humanDecisions,
    humanOps: state.humanOps,
  });
  if (state.undoStack.length > 20) {
    state.undoStack.shift();
  }
}

function buildStatus(state: DemoWanderWikiState): WikiStatusDto {
  return {
    ok: true,
    version: "1.1.1",
    epoch: state.epoch,
    seq: state.seq,
    providerActive: state.providerActive,
    builtinMemoryDisabled: state.builtinMemoryDisabled,
    counts: {
      pages: state.pages.length,
      blocks: state.blocks.filter((b) => b.props?.status !== "superseded").length,
      aliases: countAliases(state.pages),
      openClarify: openClarifyCount(state),
      pendingIntake: 0,
    },
    maintenance: clone(state.maintenance),
  };
}

function buildJourney(state: DemoWanderWikiState): WikiJourneyDto {
  const activeBlocks = state.blocks.filter((b) => b.props?.status !== "superseded").length;
  const supersededBlocks = state.blocks.length - activeBlocks;
  const pageLinks = state.links.filter((l) => l.kind !== "mention").length;
  const mentions = state.links.filter((l) => l.kind === "mention").length;

  return {
    epoch: state.epoch,
    seq: state.seq,
    firstAt: state.firstAt,
    firstAtExclMigration: state.firstAt,
    companionDays: state.companionDays,
    pages: state.pages.length,
    activeBlocks,
    supersededBlocks,
    humanDecisions: state.humanDecisions,
    humanOps: state.humanOps,
    openClarify: openClarifyCount(state),
    atlasSessions: state.atlasSessions,
    links: pageLinks,
    mentions,
    migrationAwakened: state.migrationAwakened,
    optedOut: state.optedOut,
    milestones: clone(state.milestones),
  };
}

function searchWiki(
  state: DemoWanderWikiState,
  query: string,
  includeHistory: boolean,
  limit: number,
): WikiSearchHitDto[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  const pagesByUid = new Map(state.pages.map((p) => [p.uid, p]));
  const hits: WikiSearchHitDto[] = [];

  for (const block of state.blocks) {
    const isSuperseded = block.props?.status === "superseded";
    if (isSuperseded && !includeHistory) continue;
    const page = pagesByUid.get(block.pageUid);
    if (!page) continue;

    const titleHay = `${page.title} ${(page.aliases ?? []).join(" ")} ${page.summary ?? ""}`.toLowerCase();
    const blockHay = block.string.toLowerCase();
    const titleHit = titleHay.includes(needle);
    const blockHit = blockHay.includes(needle);
    if (!titleHit && !blockHit) continue;

    hits.push({
      pageUid: page.uid,
      pageTitle: page.title,
      blockUid: block.uid,
      snippet: block.string,
      score: (titleHit ? 0.6 : 0) + (blockHit ? 0.4 : 0) + (isSuperseded ? -0.15 : 0),
      status: isSuperseded ? "superseded" : "active",
    });
  }

  return hits
    .sort((a, b) => b.score - a.score)
    .slice(0, Math.max(1, Math.min(50, limit)));
}

function applyCommitOps(
  store: DemoStore,
  ops: readonly NoteOpDto[],
  actor: string,
): CommitNotesResultDto {
  const state = store.wanderWiki;
  const now = Date.now();
  const batchId = store.nextId("wm-batch");
  pushUndoSnapshot(state, batchId);

  const versions: Record<string, number> = {};
  let applied = 0;
  let created = 0;
  let updated = 0;
  const touchedPages = new Set<string>();

  for (const op of ops) {
    if (op.op === "page.upsert") {
      if ("page" in op && op.page) {
        const idx = state.pages.findIndex((p) => p.uid === op.page.uid);
        const nextPage: NotePageDto = { ...op.page, updatedAt: now };
        if (idx >= 0) {
          state.pages[idx] = nextPage;
          updated += 1;
        } else {
          state.pages.push(nextPage);
          created += 1;
        }
        touchedPages.add(nextPage.uid);
        applied += 1;
      } else if ("uid" in op && op.uid) {
        const idx = state.pages.findIndex((p) => p.uid === op.uid);
        if (idx >= 0) {
          const prev = state.pages[idx]!;
          state.pages[idx] = {
            ...prev,
            ...(op.pinned !== undefined ? { pinned: op.pinned } : {}),
            ...(op.title !== undefined ? { title: op.title } : {}),
            ...(op.summary !== undefined ? { summary: op.summary } : {}),
            ...(op.kind !== undefined ? { kind: op.kind } : {}),
            ...(op.parentUid !== undefined ? { parentUid: op.parentUid } : {}),
            ...(op.aliases !== undefined ? { aliases: op.aliases } : {}),
            updatedAt: now,
          };
          updated += 1;
          touchedPages.add(op.uid);
          applied += 1;
        }
      }
    } else if (op.op === "page.delete") {
      const before = state.pages.length;
      state.pages = state.pages.filter((p) => p.uid !== op.uid);
      state.blocks = state.blocks.filter((b) => b.pageUid !== op.uid);
      if (state.pages.length !== before) {
        applied += 1;
        touchedPages.add(op.uid);
      }
    } else if (op.op === "block.upsert") {
      const idx = state.blocks.findIndex((b) => b.uid === op.block.uid);
      const nextVer = (idx >= 0 ? (state.blocks[idx]!.textVersion ?? 1) : 0) + 1;
      const nextBlock: NoteBlockDto = {
        ...op.block,
        updatedAt: now,
        editedBy: actor,
        textVersion: nextVer,
      };
      if (idx >= 0) {
        state.blocks[idx] = nextBlock;
        updated += 1;
      } else {
        state.blocks.push(nextBlock);
        created += 1;
      }
      versions[nextBlock.uid] = nextVer;
      touchedPages.add(nextBlock.pageUid);
      applied += 1;
    } else if (op.op === "block.delete") {
      const before = state.blocks.length;
      state.blocks = state.blocks.filter((b) => b.uid !== op.uid);
      if (state.blocks.length !== before) applied += 1;
    }
  }

  state.seq += 1;
  if (actor === "human" || actor.startsWith("user:")) {
    state.humanOps += applied;
  }
  state.journal.unshift({
    seq: state.seq,
    batchId,
    createdAt: now,
    actor,
    provider: null,
    model: null,
    summary: `更新了 ${touchedPages.size || 1} 个记忆主题（${applied} 项改动）。`,
    counts: { created, updated, superseded: 0, pages: touchedPages.size || 1 },
  });

  return {
    applied,
    versions,
    conflicts: [],
    epoch: state.epoch,
    seq: state.seq,
  };
}

export function handleWanderWikiRoute(
  store: DemoStore,
  pathname: string,
  method: string,
  url: URL,
  body: Record<string, unknown>,
): { handled: true; data: unknown } | { handled: false } {
  if (!pathname.startsWith(WIKI_API_PREFIX)) {
    return { handled: false };
  }
  const subpath = pathname.slice(WIKI_API_PREFIX.length) || "/";
  const state = store.wanderWiki;

  if (subpath === "/status" && method === "GET") {
    return { handled: true, data: buildStatus(state) };
  }

  if (subpath === "/graph" && method === "GET") {
    return {
      handled: true,
      data: {
        epoch: state.epoch,
        seq: state.seq,
        pages: clone(state.pages),
        blocks: clone(state.blocks),
      },
    };
  }

  if (subpath === "/changes" && method === "GET") {
    const reqEpoch = url.searchParams.get("epoch") ?? "";
    const since = Number(url.searchParams.get("since") ?? "0");
    if (reqEpoch !== state.epoch || since < state.seq) {
      const resetResp: NotesGraphChangesDto = {
        reset: true,
        epoch: state.epoch,
        seq: state.seq,
      };
      return { handled: true, data: resetResp };
    }
    const emptyChanges: NotesGraphChangesDto = {
      reset: false,
      epoch: state.epoch,
      seq: state.seq,
      pages: [],
      deletedPages: [],
      blocks: [],
      deletedBlocks: [],
    };
    return { handled: true, data: emptyChanges };
  }

  if (subpath === "/links" && method === "GET") {
    const resp: WikiLinksDto = {
      epoch: state.epoch,
      seq: state.seq,
      links: clone(state.links),
    };
    return { handled: true, data: resp };
  }

  if (subpath === "/journal" && method === "GET") {
    const beforeSeqRaw = url.searchParams.get("before_seq");
    const beforeSeq = beforeSeqRaw ? Number(beforeSeqRaw) : Number.POSITIVE_INFINITY;
    const limit = Math.max(1, Math.min(100, Number(url.searchParams.get("limit") || 50)));
    const items = state.journal
      .filter((item) => item.seq < beforeSeq)
      .slice(0, limit);
    const resp: WikiJournalDto = {
      epoch: state.epoch,
      seq: state.seq,
      items: clone(items),
    };
    return { handled: true, data: resp };
  }

  if (subpath === "/activity" && method === "GET") {
    const days = Math.max(1, Math.min(365, Number(url.searchParams.get("days") || 92)));
    const resp: WikiActivityDto = {
      epoch: state.epoch,
      seq: state.seq,
      days,
      buckets: clone(state.activityBuckets.slice(-days)),
    };
    return { handled: true, data: resp };
  }

  if (subpath === "/journey" && method === "GET") {
    return { handled: true, data: buildJourney(state) };
  }

  if (subpath === "/search" && method === "GET") {
    const q = url.searchParams.get("q") ?? "";
    const includeHistory = url.searchParams.get("include_history") === "true";
    const limit = Number(url.searchParams.get("limit") || 20);
    return {
      handled: true,
      data: { hits: searchWiki(state, q, includeHistory, limit) },
    };
  }

  if (subpath === "/clarify" && method === "GET") {
    const statusFilter = (url.searchParams.get("status") ?? "open").trim().toLowerCase();
    const items =
      statusFilter === "all"
        ? state.clarifyItems
        : state.clarifyItems.filter((item) => item.status === statusFilter);
    return { handled: true, data: { items: clone(items) } };
  }

  const clarifyResolveMatch = subpath.match(/^\/clarify\/([^/]+)\/resolve$/);
  if (clarifyResolveMatch && method === "POST") {
    const uid = decodeURIComponent(clarifyResolveMatch[1]!);
    const idx = state.clarifyItems.findIndex((item) => item.uid === uid);
    if (idx < 0) {
      throw new Error(`HTTP 404: clarify item ${uid} not found`);
    }
    const answer = String(body.answer ?? "").trim();
    const answeredBy = String(body.answeredBy ?? "human").trim() || "human";
    const now = Date.now();
    const batchId = store.nextId("wm-clarify");
    pushUndoSnapshot(state, batchId);

    const prev = state.clarifyItems[idx]!;
    const resolved = {
      ...prev,
      answer,
      answeredBy,
      status: "resolved",
      updatedAt: now,
    };
    state.clarifyItems[idx] = resolved;
    state.humanDecisions += 1;
    state.seq += 1;

    // Reflect the user's decision directly on the target page as a new active record
    if (prev.pageUid) {
      const targetPage = state.pages.find((p) => p.uid === prev.pageUid);
      const newBlockUid = store.nextId("wb-decision");
      const pageBlocks = state.blocks.filter((b) => b.pageUid === prev.pageUid);
      if (prev.blockUid && !answer.includes("保留")) {
        const oldBlock = state.blocks.find((b) => b.uid === prev.blockUid);
        if (oldBlock) {
          const oldIdx = state.blocks.indexOf(oldBlock);
          state.blocks[oldIdx] = {
            ...oldBlock,
            updatedAt: now,
            props: {
              ...(oldBlock.props ?? {}),
              status: "superseded",
              slot: `clarify_${uid}`,
              superseded_by: newBlockUid,
            },
          };
        }
      }
      state.blocks.push({
        uid: newBlockUid,
        pageUid: prev.pageUid,
        parentUid: prev.pageUid,
        order: pageBlocks.length,
        string: `已拍板结论：${answer}`,
        open: true,
        heading: 0,
        createdAt: now,
        updatedAt: now,
        createdBy: answeredBy,
        editedBy: answeredBy,
        textVersion: 1,
        props: {
          status: "active",
          slot: `clarify_${uid}`,
        },
      });
      if (targetPage) {
        const pIdx = state.pages.indexOf(targetPage);
        state.pages[pIdx] = { ...targetPage, updatedAt: now };
      }
    }

    state.journal.unshift({
      seq: state.seq,
      batchId,
      createdAt: now,
      actor: answeredBy,
      provider: null,
      model: null,
      summary: `已解决待决定冲突：${answer}`,
      counts: { created: 1, updated: 0, superseded: answer.includes("保留") ? 0 : 1, pages: 1 },
    });

    return {
      handled: true,
      data: {
        ok: true,
        item: clone(resolved),
        seq: state.seq,
        batchId,
      },
    };
  }

  if (subpath === "/ops" && method === "POST") {
    const ops = Array.isArray(body.ops) ? (body.ops as NoteOpDto[]) : [];
    const actor = typeof body.actor === "string" && body.actor.trim() ? body.actor.trim() : "human";
    return { handled: true, data: applyCommitOps(store, ops, actor) };
  }

  if (subpath === "/undo" && method === "POST") {
    const batchId = String(body.batchId ?? "").trim();
    const snapIdx = state.undoStack.findIndex((snap) => snap.batchId === batchId);
    if (snapIdx >= 0) {
      const snap = state.undoStack.splice(snapIdx, 1)[0]!;
      state.pages = clone(snap.pages);
      state.blocks = clone(snap.blocks);
      state.links = clone(snap.links);
      state.clarifyItems = clone(snap.clarifyItems);
      state.humanDecisions = snap.humanDecisions;
      state.humanOps = snap.humanOps;
      state.seq += 1;
      const resp: WikiUndoResultDto = { ok: true, undoneBatchId: batchId, seq: state.seq };
      return { handled: true, data: resp };
    }
    const resp: WikiUndoResultDto = { ok: true, undoneBatchId: batchId, seq: state.seq };
    return { handled: true, data: resp };
  }

  if (subpath === "/maintain" && method === "POST") {
    state.maintenance = {
      ...state.maintenance,
      lastRunAt: Date.now(),
      lastStatus: "ok",
    };
    const resp: MaintainResultDto = {
      ok: true,
      processed: 2,
      appliedOps: 0,
      clarifyCreated: 0,
      skippedEntries: 0,
      provider: "deepseek",
      model: "deepseek-flash",
      seq: state.seq,
    };
    return { handled: true, data: resp };
  }

  if (subpath === "/migrate" && method === "POST") {
    const resp: WikiMigrateResultDto = {
      ok: true,
      imported: 0,
      pending: 0,
      importedPages: 0,
      importedBlocks: 0,
      skipped: 0,
    };
    return { handled: true, data: resp };
  }

  if (subpath === "/bootstrap" && method === "POST") {
    state.providerActive = true;
    state.builtinMemoryDisabled = true;
    state.optedOut = false;
    const resp: WikiBootstrapResultDto = {
      ok: true,
      action: "already_active",
      migratedPages: 0,
      migratedBlocks: 0,
      pending: 0,
    };
    return { handled: true, data: resp };
  }

  if (subpath === "/journey/ack-awakening" && method === "POST") {
    state.migrationAwakened = true;
    return { handled: true, data: { ok: true } };
  }

  if (subpath === "/rollback" && method === "POST") {
    state.providerActive = false;
    state.builtinMemoryDisabled = false;
    state.optedOut = true;
    const resp: WikiRollbackResultDto = {
      ok: true,
      written: 1,
      writtenBack: Boolean(body.writeBackSummary),
      provider: "",
    };
    return { handled: true, data: resp };
  }

  return { handled: false };
}
