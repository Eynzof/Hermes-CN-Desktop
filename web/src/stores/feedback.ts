import { atom, getDefaultStore } from "jotai";
import type { FeedbackSeed } from "@/lib/feedback";

type Panel = { view: "submit"; seed: FeedbackSeed } | { view: "receipts" };
export const feedbackPanelAtom = atom<Panel | null>(null);

export function openFeedback(seed: FeedbackSeed = {}) {
  getDefaultStore().set(feedbackPanelAtom, { view: "submit", seed });
}

export function openMyFeedback() {
  getDefaultStore().set(feedbackPanelAtom, { view: "receipts" });
}
