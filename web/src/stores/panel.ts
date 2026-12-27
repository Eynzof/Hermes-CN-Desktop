import { atom } from "jotai";

export interface ComposerDraftSignal {
  text: string;
  nonce: number;
}

/**
 * External prompt → PanelComposer prefill bridge.
 * External flows (e.g. config migration) write; PanelComposer listens (effect
 * on `nonce`) and pushes the text into GooseComposer via its `initial` prop.
 * `nonce` lets the same prompt re-trigger a prefill if the user edits and clicks again.
 */
export const composerPrefillAtom = atom<ComposerDraftSignal | null>(null);
