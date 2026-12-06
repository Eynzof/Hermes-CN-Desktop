import { atom } from "jotai";
import type { MessagesResponse } from "@hermes/protocol";
import type { ComposerModelSelection } from "@/components/chat/composer-types";
import type { PromptNotice } from "@/lib/prompt-delivery";

export interface SessionPromptNotice extends PromptNotice {
  messageId: string;
  text: string;
  sessionId: string;
  profile: string;
  refreshAfterTurn(): Promise<void>;
  observeHistory(id: string, history: MessagesResponse): void;
}

export const promptNoticesAtom = atom<Record<string, SessionPromptNotice>>({});

// A replay or queued message can temporarily use a different model from the current composer.
export const replayModelBySessionAtom = atom<Record<string, ComposerModelSelection>>({});

export function promptNoticeKey(profile: string, sessionId: string, messageId: string): string {
  return JSON.stringify([profile, sessionId, messageId]);
}
