import { atom, type getDefaultStore } from "jotai";
import type { MessagesResponse } from "@hermes/protocol";
import type { ComposerModelSelection } from "@/components/chat/composer-types";
import type { PromptNotice } from "@/lib/prompt-delivery";

export interface SessionPromptNotice extends PromptNotice {
  messageId: string;
  text: string;
  sessionId: string;
  profile: string;
  /** Associated composer queue entry ID so settled queue items clear stale busy retry notices (P1-5). */
  queuedEntryId?: string;
  refreshAfterTurn(): Promise<void>;
  observeHistory(id: string, history: MessagesResponse): void;
}

export const promptNoticesAtom = atom<Record<string, SessionPromptNotice>>({});

// Profile-scoped key for replay model metadata (kept ownerProfile-isolated).
export const replayModelBySessionAtom = atom<Record<string, ComposerModelSelection>>({});

export function replayModelKey(profile: string, sessionId: string): string {
  return JSON.stringify([profile, sessionId]);
}

export function promptNoticeKey(profile: string, sessionId: string, messageId: string): string {
  return JSON.stringify([profile, sessionId, messageId]);
}

type JotaiStore = ReturnType<typeof getDefaultStore>;

/** Remove any stale retry/busy prompt notices bound to a settled/deleted queue entry (H192 P1-5). */
export function clearPromptNoticesForQueueEntry(
  store: JotaiStore,
  profile: string | null | undefined,
  sessionId: string | null | undefined,
  queuedEntryId: string | null | undefined,
): void {
  if (!queuedEntryId) return;
  store.set(promptNoticesAtom, (state) => {
    let changed = false;
    const next = { ...state };
    for (const [key, notice] of Object.entries(state)) {
      if (
        notice.queuedEntryId === queuedEntryId &&
        (!profile || notice.profile === profile) &&
        (!sessionId || notice.sessionId === sessionId)
      ) {
        delete next[key];
        changed = true;
      }
    }
    return changed ? next : state;
  });
}
