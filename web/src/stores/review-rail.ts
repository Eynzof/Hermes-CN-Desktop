import { atom } from "jotai";
import type { ReviewScope } from "@/lib/runtime";

export interface ReviewRailFocusRequest {
  sessionId: string;
  scope: ReviewScope;
  filePath?: string | null;
  nonce: number;
}

/**
 * Imperative navigation request from the chat timeline (e.g. TurnChangesCard)
 * into the right-rail Git review tab so it opens on the requested scope/file.
 */
export const reviewRailFocusRequestAtom = atom<ReviewRailFocusRequest | null>(null);

/**
 * Monotonic revision bumped after any Git mutation (commit / revert / push) so
 * turn-end summary cards stay synchronized with the working tree.
 */
export const reviewRefreshRevisionAtom = atom(0);
