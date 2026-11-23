import { atom } from "jotai";
import type { MessagesResponse } from "@hermes/protocol";
import type { FirstPromptNotice } from "@/lib/first-prompt-delivery";

// Keep the original payload and its actions only while a failed first turn needs a decision.
export const firstPromptNoticesAtom = atom<Record<string, FirstPromptNotice & {
  messageId: string;
  text: string;
  refreshAfterTurn(): Promise<void>;
  observeHistory(id: string, history: MessagesResponse): void;
}>>({});

export function firstPromptNoticeKey(profile: string, sessionId: string): string {
  return JSON.stringify([profile, sessionId]);
}
