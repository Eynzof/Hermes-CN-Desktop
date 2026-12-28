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
  /** Recovery flow group ID so successful banner recovery clears earlier busy notices (P1-6). */
  recoveryGroupId?: string;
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

/** Remove and dismiss any stale retry/busy prompt notices bound to a settled/deleted queue entry (H192 P1-5). */
export function clearPromptNoticesForQueueEntry(
  store: JotaiStore,
  profile: string | null | undefined,
  sessionId: string | null | undefined,
  queuedEntryId: string | null | undefined,
): void {
  if (!queuedEntryId) return;
  const dismissed: SessionPromptNotice[] = [];
  store.set(promptNoticesAtom, (state) => {
    let changed = false;
    const next = { ...state };
    for (const [key, notice] of Object.entries(state)) {
      if (
        notice.queuedEntryId === queuedEntryId &&
        (!profile || notice.profile === profile) &&
        (!sessionId || notice.sessionId === sessionId)
      ) {
        dismissed.push(notice);
        delete next[key];
        changed = true;
      }
    }
    return changed ? next : state;
  });
  for (const notice of dismissed) notice.dismiss?.();
}

/**
 * Remove and dismiss any stale busy/unsent notices left behind by earlier attempts of the
 * same banner recovery flow or queue entry once a subsequent attempt succeeds (H192 P1-6).
 */
export function clearPromptNoticesForRecovery(
  store: JotaiStore,
  profile: string | null | undefined,
  sessionIds: ReadonlyArray<string | null | undefined>,
  match: { recoveryGroupId?: string | null; queuedEntryId?: string | null },
): void {
  const groupId = match.recoveryGroupId?.trim() || "";
  const queueId = match.queuedEntryId?.trim() || "";
  if (!groupId && !queueId) return;
  const cleanSessionIds = new Set(sessionIds.map((id) => (id ?? "").trim()).filter(Boolean));
  const dismissed: SessionPromptNotice[] = [];
  store.set(promptNoticesAtom, (state) => {
    let changed = false;
    const next = { ...state };
    for (const [key, notice] of Object.entries(state)) {
      if (profile && notice.profile !== profile) continue;
      if (cleanSessionIds.size > 0 && !cleanSessionIds.has(notice.sessionId)) continue;
      const matchesGroup = Boolean(groupId && notice.recoveryGroupId === groupId);
      const matchesQueue = Boolean(queueId && notice.queuedEntryId === queueId);
      if (matchesGroup || matchesQueue) {
        dismissed.push(notice);
        delete next[key];
        changed = true;
      }
    }
    return changed ? next : state;
  });
  for (const notice of dismissed) notice.dismiss?.();
}
