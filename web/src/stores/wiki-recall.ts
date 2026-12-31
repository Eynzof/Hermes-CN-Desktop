/**
 * Client-only live recall telemetry store fed by Desktop's canonical gateway
 * `tool.complete` events (`wiki_search`, `wiki_read`, `wiki_write`).
 * Strictly isolated by `(profile, sessionId, messageId)`, bounded in memory,
 * deduplicated by wire frame identity, and cleared across profile/session/backend resets.
 */

import { atom } from "jotai";
import type { WikiLiveRecallEvent } from "@hermes/wiki-ui";
import type { ChatMessage } from "@/components/chat/chat-types";

export type WikiToolName = "wiki_search" | "wiki_read" | "wiki_write";

const WIKI_TOOL_NAMES: ReadonlySet<string> = new Set([
  "wiki_search",
  "wiki_read",
  "wiki_write",
]);

export interface WikiRecalledPage {
  readonly pageUid: string;
  readonly pageTitle?: string;
  readonly toolName: WikiToolName;
  readonly actions?: readonly WikiToolName[];
}

export type WikiRecallMode = "recalled" | "recorded";

function getPageActions(page: WikiRecalledPage): readonly WikiToolName[] {
  if (page.actions && page.actions.length > 0) return page.actions;
  return [page.toolName];
}

export function mergeWikiRecalledPage(
  existing: WikiRecalledPage,
  incoming: WikiRecalledPage,
): WikiRecalledPage {
  const mergedActions = [...getPageActions(existing)];
  for (const action of getPageActions(incoming)) {
    if (!mergedActions.includes(action)) mergedActions.push(action);
  }
  const pageTitle = existing.pageTitle ?? incoming.pageTitle;
  const toolName = existing.toolName === "wiki_write" ? "wiki_write" : incoming.toolName;
  if (mergedActions.length > 1 || existing.actions || incoming.actions) {
    return { pageUid: existing.pageUid, pageTitle, toolName, actions: mergedActions };
  }
  return { pageUid: existing.pageUid, pageTitle, toolName };
}

export function mergeWikiRecalledPages(
  base: readonly WikiRecalledPage[],
  incoming: readonly WikiRecalledPage[],
): readonly WikiRecalledPage[] {
  const merged = new Map<string, WikiRecalledPage>();
  for (const page of [...base, ...incoming]) {
    const existing = merged.get(page.pageUid);
    merged.set(page.pageUid, existing ? mergeWikiRecalledPage(existing, page) : page);
  }
  return [...merged.values()];
}

export function resolveWikiRecallMode(pages: readonly WikiRecalledPage[]): WikiRecallMode {
  if (pages.length === 0) return "recalled";
  const hasSearch = pages.some((page) => getPageActions(page).includes("wiki_search"));
  if (hasSearch) return "recalled";
  return pages.every((page) => getPageActions(page).includes("wiki_write"))
    ? "recorded"
    : "recalled";
}

export interface ParsedWikiRecall {
  readonly toolName: WikiToolName;
  readonly toolCallId?: string;
  readonly pages: readonly WikiRecalledPage[];
  readonly blockUids: readonly string[];
}

export interface ProfiledWikiRecallEvent extends WikiLiveRecallEvent {
  readonly profile: string;
  readonly messageId?: string;
  readonly pages: readonly WikiRecalledPage[];
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function normalizeOwnerProfile(profile: string | null | undefined): string {
  const clean = typeof profile === "string" ? profile.trim() : "";
  return clean || "default";
}

function parseJsonOrObject(raw: unknown): Record<string, unknown> | null {
  if (!raw) return null;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return null;
    try {
      return asRecord(JSON.parse(trimmed));
    } catch {
      return null;
    }
  }
  return asRecord(raw);
}

/**
 * Extract recalled/written wiki `pageUid`s and `blockUid`s from a gateway
 * `tool.complete` payload (supports stringified JSON in canonical gateway
 * and object payloads in legacy gateway).
 */
export function parseWikiToolComplete(payload: unknown): ParsedWikiRecall | null {
  const rec = asRecord(payload);
  if (!rec) return null;
  const rawName = nonEmptyString(rec.name) ?? nonEmptyString(rec.tool_name);
  if (!rawName || !WIKI_TOOL_NAMES.has(rawName)) return null;
  const toolName = rawName as WikiToolName;
  const toolCallId =
    nonEmptyString(rec.tool_call_id) ??
    nonEmptyString(rec.tool_id) ??
    nonEmptyString(rec.call_id) ??
    nonEmptyString(rec.id) ??
    undefined;

  const parsed =
    parseJsonOrObject(rec.result) ??
    parseJsonOrObject(rec.output) ??
    parseJsonOrObject(rec.data);
  if (!parsed) return null;

  const pagesByUid = new Map<string, WikiRecalledPage>();
  const blockUids = new Set<string>();

  const addPage = (uid: unknown, title?: unknown) => {
    const cleanUid = nonEmptyString(uid);
    if (!cleanUid) return;
    const cleanTitle = nonEmptyString(title) ?? undefined;
    const existing = pagesByUid.get(cleanUid);
    if (!existing) {
      pagesByUid.set(cleanUid, { pageUid: cleanUid, pageTitle: cleanTitle, toolName });
    } else if (!existing.pageTitle && cleanTitle) {
      pagesByUid.set(cleanUid, { ...existing, pageTitle: cleanTitle });
    }
  };

  const addBlock = (uid: unknown) => {
    const clean = nonEmptyString(uid);
    if (clean) blockUids.add(clean);
  };

  addPage(parsed.pageUid ?? parsed.page_uid, parsed.pageTitle ?? parsed.title);
  addBlock(parsed.blockUid ?? parsed.block_uid);

  const pageObj = asRecord(parsed.page);
  if (pageObj) {
    addPage(pageObj.uid ?? pageObj.pageUid, pageObj.title);
  }

  if (Array.isArray(parsed.hits)) {
    for (const entry of parsed.hits) {
      const hit = asRecord(entry);
      if (!hit) continue;
      addPage(hit.pageUid ?? hit.page_uid, hit.pageTitle ?? hit.title);
      addBlock(hit.blockUid ?? hit.block_uid ?? hit.uid);
    }
  }

  if (Array.isArray(parsed.blocks)) {
    for (const entry of parsed.blocks) {
      const blk = asRecord(entry);
      if (!blk) continue;
      addPage(blk.pageUid ?? blk.page_uid, blk.pageTitle);
      addBlock(blk.uid ?? blk.blockUid ?? blk.block_uid);
    }
  }

  if (Array.isArray(parsed.createdPages)) {
    for (const entry of parsed.createdPages) {
      const pg = asRecord(entry);
      if (!pg) continue;
      addPage(pg.uid ?? pg.pageUid, pg.title);
    }
  }

  if (pagesByUid.size === 0 && blockUids.size === 0) return null;
  return {
    toolName,
    toolCallId,
    pages: [...pagesByUid.values()],
    blockUids: [...blockUids],
  };
}

/**
 * Extract real recalled wiki pages from tool items already present on a
 * ChatMessage (works for both live turns and reloaded history turns).
 */
export function extractWikiRecallsFromMessage(
  message: Pick<ChatMessage, "tools" | "blocks">,
): readonly WikiRecalledPage[] {
  const byUid = new Map<string, WikiRecalledPage>();
  const inspectTool = (tool: {
    name?: string;
    output?: string;
    preview?: string;
    summary?: string;
    result?: unknown;
    status?: string;
  }) => {
    if (!tool.name || !WIKI_TOOL_NAMES.has(tool.name)) return;
    if (tool.status === "error") return;
    const parsed = parseWikiToolComplete({
      name: tool.name,
      result: tool.result ?? tool.output ?? tool.preview ?? tool.summary,
    });
    if (!parsed) return;
    for (const page of parsed.pages) {
      const existing = byUid.get(page.pageUid);
      byUid.set(page.pageUid, existing ? mergeWikiRecalledPage(existing, page) : page);
    }
  };

  for (const tool of message.tools ?? []) {
    inspectTool(tool);
  }
  for (const block of message.blocks ?? []) {
    if (block.type === "tool") inspectTool(block.tool);
  }
  return [...byUid.values()].slice(0, MAX_RECALL_PAGES_PER_MESSAGE);
}

export const MAX_RECALL_EVENTS = 30;
export const MAX_RECALL_MESSAGE_KEYS = 100;
export const MAX_RECALL_PAGES_PER_MESSAGE = 50;
export const MAX_PAGES_PER_MESSAGE = MAX_RECALL_PAGES_PER_MESSAGE;
export const MAX_SEEN_WIRE_KEYS = 200;

let recallEventSeq = 0;

/** Ring buffer of recent live recall events (drives Observatory cobalt comets). */
export const wikiRecallEventsAtom = atom<readonly ProfiledWikiRecallEvent[]>([]);

/** Per-message recalled pages strictly scoped by `${profile}:${sessionId}:${messageId}`. */
export const wikiRecallByMessageAtom = atom<
  Readonly<Record<string, readonly WikiRecalledPage[]>>
>({});

/** Bounded ordered list of seen wire frame keys for duplicate frame suppression. */
const seenWireKeysAtom = atom<readonly string[]>([]);

export function wikiRecallMessageKey(
  profile: string | null | undefined,
  sessionId: string,
  messageId: string,
): string {
  return `${normalizeOwnerProfile(profile)}:${sessionId}:${messageId}`;
}

export const recordWikiToolCompleteAtom = atom(
  null,
  (
    get,
    set,
    input: {
      readonly profile: string;
      readonly sessionId: string;
      readonly messageId?: string | null;
      readonly payload: unknown;
      readonly wireId?: string | number | null;
      readonly at?: number;
    },
  ) => {
    const parsed = parseWikiToolComplete(input.payload);
    if (!parsed || parsed.pages.length === 0) return;

    const owner = normalizeOwnerProfile(input.profile);
    const wireIdentity =
      input.wireId !== undefined && input.wireId !== null && String(input.wireId).trim() !== ""
        ? `${owner}:${input.sessionId}:w:${String(input.wireId)}:${parsed.toolName}`
        : parsed.toolCallId
          ? `${owner}:${input.sessionId}:c:${parsed.toolCallId}:${parsed.toolName}`
          : null;

    if (wireIdentity) {
      const seen = get(seenWireKeysAtom);
      if (seen.includes(wireIdentity)) return;
      set(seenWireKeysAtom, [...seen, wireIdentity].slice(-MAX_SEEN_WIRE_KEYS));
    }

    recallEventSeq += 1;
    const event: ProfiledWikiRecallEvent = {
      id: `wk-rec-${recallEventSeq}`,
      profile: owner,
      sessionId: input.sessionId,
      messageId: input.messageId ?? undefined,
      toolName: parsed.toolName,
      pageUids: parsed.pages.map((p) => p.pageUid),
      blockUids: parsed.blockUids,
      pages: parsed.pages,
      at: input.at ?? Date.now(),
    };

    const prevEvents = get(wikiRecallEventsAtom);
    set(wikiRecallEventsAtom, [...prevEvents, event].slice(-MAX_RECALL_EVENTS));

    if (input.messageId) {
      const key = wikiRecallMessageKey(owner, input.sessionId, input.messageId);
      const prevMap = get(wikiRecallByMessageAtom);
      const existing = prevMap[key] ?? [];
      const merged = mergeWikiRecalledPages(existing, parsed.pages);

      const nextEntries = Object.entries(prevMap).filter(([k]) => k !== key);
      nextEntries.push([key, merged.slice(-MAX_PAGES_PER_MESSAGE)]);
      const bounded =
        nextEntries.length > MAX_RECALL_MESSAGE_KEYS
          ? nextEntries.slice(-MAX_RECALL_MESSAGE_KEYS)
          : nextEntries;
      set(wikiRecallByMessageAtom, Object.fromEntries(bounded));
    }
  },
);

export const clearWikiRecallForProfileAtom = atom(
  null,
  (get, set, profile: string | null | undefined) => {
    const owner = normalizeOwnerProfile(profile);
    const prefix = `${owner}:`;
    set(
      wikiRecallEventsAtom,
      get(wikiRecallEventsAtom).filter((ev) => ev.profile !== owner),
    );
    const prevMap = get(wikiRecallByMessageAtom);
    const kept = Object.entries(prevMap).filter(([k]) => !k.startsWith(prefix));
    if (kept.length !== Object.keys(prevMap).length) {
      set(wikiRecallByMessageAtom, Object.fromEntries(kept));
    }
    set(
      seenWireKeysAtom,
      get(seenWireKeysAtom).filter((k) => !k.startsWith(prefix)),
    );
  },
);

export const resetWikiRecallStateAtom = atom(null, (_get, set) => {
  set(wikiRecallEventsAtom, []);
  set(wikiRecallByMessageAtom, {});
  set(seenWireKeysAtom, []);
});

/** Single-line bridge for gateway-runtime.ts without bloating its line budget. */
export function dispatchWikiToolCompleteEvent(
  store: { set: (...args: any[]) => unknown },
  owner: string,
  sessionId: string,
  messageId: string | null | undefined,
  payload: unknown,
  wireId?: string | number | null,
): void {
  store.set(recordWikiToolCompleteAtom, {
    profile: owner,
    sessionId,
    messageId: messageId ?? null,
    payload,
    wireId: wireId ?? null,
  });
}
