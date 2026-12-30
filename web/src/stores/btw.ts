import { atom, getDefaultStore } from "jotai";
import type { GatewayEvent } from "@hermes/protocol";
import { resolvePersistentSessionId } from "@/lib/session-map";
import { launchProfile } from "@/lib/session-profile";
import { recordFeatureUsed } from "@/lib/telemetry-features";

export type BtwItemStatus = "loading" | "complete" | "error";

export interface BtwItem {
  id: string;
  taskId?: string;
  question: string;
  answer: string;
  status: BtwItemStatus;
  error?: string;
  createdAt: number;
  completedAt?: number;
}

export interface BtwSessionState {
  items: BtwItem[];
  open: boolean;
}

const MAX_BTW_ITEMS_PER_SESSION = 20;
const EMPTY_BTW_SESSION: BtwSessionState = { items: [], open: false };

interface EarlyBtwCompletion {
  text: string;
  question?: string | null;
  receivedAt: number;
}

// Handles race where `btw.complete` arrives over WS before the `prompt.btw` RPC promise resolves.
// Keyed by `[owner, taskId]` so distinct profiles never collide.
const earlyCompletionsByKey = new Map<string, EarlyBtwCompletion>();
const MAX_EARLY_COMPLETIONS = 32;

function earlyCompletionKey(profile: string | null | undefined, taskId: string): string {
  const owner = (profile ?? "").trim() || launchProfile();
  return JSON.stringify([owner, taskId]);
}

function keyBelongsToProfile(storageKey: string, profile: string | null | undefined): boolean {
  const owner = (profile ?? "").trim();
  if (!owner) return true;
  try {
    const parsed = JSON.parse(storageKey) as unknown;
    return Array.isArray(parsed) && parsed[0] === owner;
  } catch {
    return false;
  }
}

export function btwSessionKey(
  profile: string | null | undefined,
  sessionId: string | null | undefined,
): string | null {
  const id = (sessionId ?? "").trim();
  if (!id) return null;
  const owner = (profile ?? "").trim() || launchProfile();
  return JSON.stringify([owner, id]);
}

export function parseBtwCompletionPayload(rawText: string): {
  status: "complete" | "error";
  answer: string;
  error?: string;
} {
  const trimmed = rawText.trim();
  const errorMatch = /^error:\s*(.+)$/is.exec(trimmed);
  if (errorMatch) {
    return {
      status: "error",
      answer: "",
      error: errorMatch[1]!.trim() || "侧边提问失败",
    };
  }
  return {
    status: "complete",
    answer: trimmed || "（无回复内容）",
  };
}

export const btwBySessionKeyAtom = atom<Record<string, BtwSessionState>>({});

export function readBtwSessionState(
  map: Record<string, BtwSessionState>,
  profile: string | null | undefined,
  sessionIds: ReadonlyArray<string | null | undefined>,
): BtwSessionState {
  for (const id of sessionIds) {
    const key = btwSessionKey(profile, id);
    if (key && map[key]) return map[key]!;
  }
  return EMPTY_BTW_SESSION;
}

export const startBtwQuestionAtom = atom(
  null,
  (
    _get,
    set,
    input: {
      profile?: string | null;
      sessionId: string;
      id: string;
      question: string;
      replaceItemId?: string;
      createdAt?: number;
    },
  ) => {
    const key = btwSessionKey(input.profile, input.sessionId);
    if (!key) return;
    recordFeatureUsed("chat_btw");
    const item: BtwItem = {
      id: input.id,
      question: input.question.trim(),
      answer: "",
      status: "loading",
      createdAt: input.createdAt ?? Date.now(),
    };
    set(btwBySessionKeyAtom, (prev) => {
      const existing = prev[key] ?? EMPTY_BTW_SESSION;
      const base = input.replaceItemId
        ? existing.items.filter((entry) => entry.id !== input.replaceItemId)
        : existing.items;
      const items = [item, ...base].slice(0, MAX_BTW_ITEMS_PER_SESSION);
      return { ...prev, [key]: { items, open: true } };
    });
  },
);

export const bindBtwTaskIdAtom = atom(
  null,
  (
    _get,
    set,
    input: {
      profile?: string | null;
      sessionId: string;
      id: string;
      taskId: string;
    },
  ) => {
    const key = btwSessionKey(input.profile, input.sessionId);
    const taskId = input.taskId.trim();
    if (!key || !taskId) return;
    const eKey = earlyCompletionKey(input.profile, taskId);
    const early = earlyCompletionsByKey.get(eKey);
    if (early) earlyCompletionsByKey.delete(eKey);

    set(btwBySessionKeyAtom, (prev) => {
      const existing = prev[key];
      if (!existing) return prev;
      let changed = false;
      const items = existing.items.map((item) => {
        if (item.id !== input.id) return item;
        changed = true;
        if (early) {
          const parsed = parseBtwCompletionPayload(early.text);
          return {
            ...item,
            taskId,
            status: parsed.status,
            answer: parsed.answer,
            error: parsed.error,
            completedAt: early.receivedAt,
          };
        }
        return { ...item, taskId };
      });
      return changed ? { ...prev, [key]: { ...existing, items } } : prev;
    });
  },
);

export const completeBtwQuestionAtom = atom(
  null,
  (
    _get,
    set,
    input: {
      taskId: string;
      text: string;
      question?: string | null;
      profile?: string | null;
      sessionIds?: ReadonlyArray<string | null | undefined>;
      completedAt?: number;
    },
  ) => {
    const taskId = input.taskId.trim();
    if (!taskId) return;
    const completedAt = input.completedAt ?? Date.now();
    const parsed = parseBtwCompletionPayload(input.text);
    let matched = false;
    let deferredForUnboundLoading = false;

    set(btwBySessionKeyAtom, (prev) => {
      const next: Record<string, BtwSessionState> = { ...prev };
      for (const [key, session] of Object.entries(prev)) {
        if (!keyBelongsToProfile(key, input.profile)) continue;
        const idx = session.items.findIndex((item) => item.taskId === taskId);
        if (idx < 0) continue;
        matched = true;
        const updatedItems = session.items.map((item, i) =>
          i === idx
            ? {
                ...item,
                status: parsed.status,
                answer: parsed.answer,
                error: parsed.error,
                completedAt,
              }
            : item,
        );
        next[key] = { items: updatedItems, open: session.open };
      }

      if (!matched && input.sessionIds?.length) {
        const candidateKeys = input.sessionIds
          .map((sid) => btwSessionKey(input.profile, sid))
          .filter((k): k is string => Boolean(k));
        const normalizedQuestion = input.question?.trim() ?? "";
        // Early-arrival race: if this session (or a matching unbound loading entry under the same
        // profile when an ephemeral gateway session id arrives before persistent-id mapping) is
        // awaiting `prompt.btw`'s task_id response, buffer the completion for `bindBtwTaskIdAtom`
        // instead of creating a duplicate fallback card and stranding the original in `loading`.
        const hasUnboundLoading = Object.entries(prev).some(
          ([k, session]) =>
            keyBelongsToProfile(k, input.profile) &&
            session.items.some(
              (item) =>
                item.status === "loading" &&
                !item.taskId &&
                (candidateKeys.includes(k) ||
                  (Boolean(normalizedQuestion) && item.question === normalizedQuestion)),
            ),
        );
        if (hasUnboundLoading) {
          deferredForUnboundLoading = true;
          return prev;
        }
        const fallbackKey = candidateKeys[0];
        if (fallbackKey && input.question?.trim()) {
          matched = true;
          const existing = prev[fallbackKey] ?? EMPTY_BTW_SESSION;
          const item: BtwItem = {
            id: `btw-${taskId}`,
            taskId,
            question: input.question.trim(),
            answer: parsed.answer,
            status: parsed.status,
            error: parsed.error,
            createdAt: completedAt,
            completedAt,
          };
          next[fallbackKey] = {
            items: [item, ...existing.items].slice(0, MAX_BTW_ITEMS_PER_SESSION),
            open: true,
          };
        }
      }

      return matched ? next : prev;
    });

    if (!matched || deferredForUnboundLoading) {
      const eKey = earlyCompletionKey(input.profile, taskId);
      earlyCompletionsByKey.set(eKey, {
        text: input.text,
        question: input.question,
        receivedAt: completedAt,
      });
      while (earlyCompletionsByKey.size > MAX_EARLY_COMPLETIONS) {
        const oldest = earlyCompletionsByKey.keys().next().value;
        if (oldest === undefined) break;
        earlyCompletionsByKey.delete(oldest);
      }
    }
  },
);

type JotaiStore = ReturnType<typeof getDefaultStore>;

/** Global Gateway event bridge invoked by `gateway-runtime.ts` with verified profile ownership. */
export function dispatchBtwCompleteEvent(
  store: JotaiStore,
  owner: string,
  event: GatewayEvent,
): void {
  const payload =
    event.payload && typeof event.payload === "object"
      ? (event.payload as Record<string, unknown>)
      : {};
  const taskId = typeof payload.task_id === "string" ? payload.task_id : "";
  if (!taskId) return;
  const eventSid = event.session_id?.trim();
  const persistent = eventSid ? resolvePersistentSessionId(eventSid) : undefined;
  store.set(completeBtwQuestionAtom, {
    taskId,
    text: typeof payload.text === "string" ? payload.text : "",
    question: typeof payload.question === "string" ? payload.question : null,
    profile: owner,
    sessionIds: [persistent, eventSid],
  });
}

export const failBtwQuestionAtom = atom(
  null,
  (
    _get,
    set,
    input: {
      profile?: string | null;
      sessionId: string;
      id: string;
      error: string;
    },
  ) => {
    const key = btwSessionKey(input.profile, input.sessionId);
    if (!key) return;
    set(btwBySessionKeyAtom, (prev) => {
      const existing = prev[key];
      if (!existing) return prev;
      let changed = false;
      const items = existing.items.map((item) => {
        if (item.id !== input.id) return item;
        changed = true;
        return {
          ...item,
          status: "error" as const,
          error: input.error,
          completedAt: Date.now(),
        };
      });
      return changed ? { ...prev, [key]: { ...existing, items } } : prev;
    });
  },
);

export const dismissBtwItemAtom = atom(
  null,
  (
    _get,
    set,
    input: {
      profile?: string | null;
      sessionIds: ReadonlyArray<string | null | undefined>;
      id: string;
    },
  ) => {
    const keys = input.sessionIds
      .map((sid) => btwSessionKey(input.profile, sid))
      .filter((k): k is string => Boolean(k));
    if (!keys.length) return;
    set(btwBySessionKeyAtom, (prev) => {
      let changed = false;
      const next = { ...prev };
      for (const key of keys) {
        const existing = next[key];
        if (!existing) continue;
        const remaining = existing.items.filter((item) => item.id !== input.id);
        if (remaining.length === existing.items.length) continue;
        changed = true;
        if (remaining.length === 0) {
          delete next[key];
        } else {
          next[key] = { ...existing, items: remaining };
        }
      }
      return changed ? next : prev;
    });
  },
);

export const clearBtwSessionAtom = atom(
  null,
  (
    _get,
    set,
    input: {
      profile?: string | null;
      sessionIds: ReadonlyArray<string | null | undefined>;
    },
  ) => {
    const keys = input.sessionIds
      .map((sid) => btwSessionKey(input.profile, sid))
      .filter((k): k is string => Boolean(k));
    if (!keys.length) return;
    set(btwBySessionKeyAtom, (prev) => {
      let changed = false;
      const next = { ...prev };
      for (const key of keys) {
        if (key in next) {
          delete next[key];
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  },
);

export const setBtwPanelOpenAtom = atom(
  null,
  (
    _get,
    set,
    input: {
      profile?: string | null;
      sessionIds: ReadonlyArray<string | null | undefined>;
      open: boolean;
    },
  ) => {
    const keys = input.sessionIds
      .map((sid) => btwSessionKey(input.profile, sid))
      .filter((k): k is string => Boolean(k));
    if (!keys.length) return;
    set(btwBySessionKeyAtom, (prev) => {
      let changed = false;
      const next = { ...prev };
      for (const key of keys) {
        const existing = next[key];
        if (!existing || existing.open === input.open) continue;
        next[key] = { ...existing, open: input.open };
        changed = true;
      }
      return changed ? next : prev;
    });
  },
);

export function __resetBtwStoreForTests(store: JotaiStore = getDefaultStore()): void {
  earlyCompletionsByKey.clear();
  store.set(btwBySessionKeyAtom, {});
}
