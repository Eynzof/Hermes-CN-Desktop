/**
 * Pure helpers & bounded queues extracted from `WikiWorkspacePanel` to keep
 * the workspace orchestrator strictly under the architecture line ceiling.
 */

import type { WikiDataAdapter } from "../adapter";
import type { ClarifyItemDto, IndexedNotesGraph, NotesGraphDto, WikiJournalDto, WikiLiveRecallEvent, WikiStatusDto } from "../notes";
import {
  planArrivalReplay,
  readLastSeenState,
  writeLastSeenState,
  type ArrivalReplayPlan,
} from "../observatory-helpers";

export const MAX_PENDING_GRAPH_ACTIONS = 16;
export const MAX_SEEN_RECALL_IDS = 200;
export const RECALL_EVENT_TTL_MS = 120_000;

export async function evaluateArrivalReplay(input: {
  readonly adapter: Pick<WikiDataAdapter, "getChanges">;
  readonly profileKey: string;
  readonly nextStatus: WikiStatusDto;
  readonly nextGraph: NotesGraphDto;
  readonly nextClarify: readonly ClarifyItemDto[];
  readonly nextJournal: WikiJournalDto | null;
  readonly signal?: AbortSignal;
  readonly force?: boolean;
  readonly isStillCurrent: () => boolean;
}): Promise<ArrivalReplayPlan | null> {
  const { adapter, profileKey, nextStatus, nextGraph, nextClarify, nextJournal, signal, force, isStillCurrent } = input;
  const headEpoch = nextGraph.epoch ?? nextStatus.epoch;
  const headSeq = nextGraph.seq ?? nextStatus.seq;
  const lastSeen = readLastSeenState(profileKey);
  const nowMs = Date.now();

  let changes = null;
  if (
    adapter.getChanges &&
    headEpoch &&
    typeof headSeq === "number" &&
    lastSeen &&
    lastSeen.epoch === headEpoch &&
    headSeq > lastSeen.seq
  ) {
    try {
      changes = await adapter.getChanges(headEpoch, lastSeen.seq, signal);
    } catch {
      changes = null;
    }
  }
  if (!isStillCurrent()) return null;

  const recentFallback = [...nextGraph.pages]
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, 6)
    .map((p) => p.uid);

  const plan = planArrivalReplay({
    headEpoch,
    headSeq,
    lastSeen,
    nowMs,
    changes,
    journal: nextJournal,
    journalLimit: 40,
    openClarifyCount: nextClarify.filter((c) => c.status === "open").length,
    recentPageUidsFallback: recentFallback,
    force,
  });

  if (headEpoch && typeof headSeq === "number") {
    const latestStored = readLastSeenState(profileKey);
    if (!(latestStored && latestStored.epoch === headEpoch && headSeq < latestStored.seq)) {
      writeLastSeenState(profileKey, { epoch: headEpoch, seq: headSeq, seenAt: nowMs });
    }
  }
  return plan;
}

export function isConflictError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const rec = err as { status?: unknown; statusCode?: unknown; code?: unknown };
  return rec.status === 409 || rec.statusCode === 409 || rec.code === "CONFLICT";
}

export function isEditableShortcutTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== "object") return false;
  const el = target as { tagName?: unknown; isContentEditable?: unknown };
  if (el.isContentEditable === true) return true;
  const tag = typeof el.tagName === "string" ? el.tagName.toUpperCase() : "";
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

export function recordBoundedId(set: Set<string>, id: string, limit: number): void {
  set.add(id);
  while (set.size > limit) {
    const oldest = set.values().next().value;
    if (oldest === undefined) break;
    set.delete(oldest);
  }
}

/** Block-only recall events refer to the same page markers as page-level events. */
export function consumeRecallPages(
  events: readonly WikiLiveRecallEvent[],
  indexed: IndexedNotesGraph,
  seen: Set<string>,
  now: number,
): string[] {
  const pages = new Set<string>();
  for (const event of events) {
    if (seen.has(event.id)) continue;
    recordBoundedId(seen, event.id, MAX_SEEN_RECALL_IDS);
    if (!Number.isFinite(event.at) || event.at <= 0 || now - event.at > RECALL_EVENT_TTL_MS) continue;
    for (const uid of event.pageUids) pages.add(uid);
    for (const uid of event.blockUids ?? []) {
      const page = indexed.blocks.get(uid)?.pageUid;
      if (page) pages.add(page);
    }
  }
  return [...pages];
}

/**
 * Resolve the exact human `batchId` from a mutation receipt or matching journal
 * sequence (verifying `epoch` and `actor === "human"`). Returns `null` if the
 * exact batch cannot be proved, preventing unbounded undo from deleting later writes.
 */
export async function resolveExactHumanBatchId(
  adapter: Pick<WikiDataAdapter, "getJournal">,
  receipt: { readonly batchId?: string; readonly seq?: number } | null | undefined,
  expectedEpoch: string | undefined,
): Promise<string | null> {
  if (!receipt) return null;
  if (typeof receipt.batchId === "string" && receipt.batchId.trim()) {
    return receipt.batchId.trim();
  }
  if (typeof receipt.seq !== "number" || !adapter.getJournal) return null;
  try {
    const j = await adapter.getJournal({ limit: 15 });
    // Strictly require matching non-empty journal epoch whenever expectedEpoch is supplied (P0-2).
    if (!j || (expectedEpoch && j.epoch !== expectedEpoch)) return null;
    const match = j.items.find(
      (entry) => entry.seq === receipt.seq && entry.actor === "human" && Boolean(entry.batchId),
    );
    return match?.batchId ?? null;
  } catch {
    return null;
  }
}
