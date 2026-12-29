import { useCallback, useRef, useState } from "react";
import { isSkillInvocationText } from "@/lib/skill-invocation";
import type { ChatMessage } from "./chat-types";

export interface RecallDraftSnapshot {
  text: string;
  selectionStart: number;
  selectionEnd: number;
}

export interface RecallNavigationResult {
  text: string;
  selectionStart: number;
  selectionEnd: number;
  active: boolean;
}

export interface ComposerRecallKeyEvent {
  key: string;
  value: string;
  selectionStart: number;
  selectionEnd: number;
  isComposing: boolean;
  popupOpen: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
}

export function isOnFirstLine(text: string, selectionStart: number): boolean {
  const clamped = Math.max(0, Math.min(selectionStart, text.length));
  return !text.slice(0, clamped).includes("\n");
}

export function isOnLastLine(text: string, selectionEnd: number): boolean {
  const clamped = Math.max(0, Math.min(selectionEnd, text.length));
  return !text.slice(clamped).includes("\n");
}

/** Extract chronological (oldest -> newest) user prompts eligible for ArrowUp/ArrowDown recall. */
export function extractRecallHistory(messages: readonly ChatMessage[]): string[] {
  const result: string[] = [];
  for (const message of messages) {
    if (message.role !== "user") continue;
    const text = (message.text ?? "").trim();
    if (!text || isSkillInvocationText(text)) continue;
    result.push(text);
  }
  return result;
}

export interface UseComposerRecallOptions {
  /** Chronological (oldest -> newest) user prompts in this session. */
  history?: readonly string[];
  /** Draft scope key; changing it resets active recall state & per-entry edits. */
  draftScopeKey?: string;
}

export function useComposerRecall({
  history = [],
  draftScopeKey,
}: UseComposerRecallOptions) {
  const [recallIndex, setRecallIndex] = useState<number | null>(null);
  const recallIndexRef = useRef<number | null>(null);
  const snapshotRef = useRef<RecallDraftSnapshot | null>(null);
  const editsByIndexRef = useRef<Map<number, string>>(new Map());
  const scopeRef = useRef(draftScopeKey);
  const historyRef = useRef(history);
  historyRef.current = history;

  if (scopeRef.current !== draftScopeKey) {
    scopeRef.current = draftScopeKey;
    recallIndexRef.current = null;
    snapshotRef.current = null;
    editsByIndexRef.current = new Map();
    if (recallIndex !== null) setRecallIndex(null);
  }

  const updateIndex = useCallback((next: number | null) => {
    recallIndexRef.current = next;
    setRecallIndex(next);
  }, []);

  const recordEdit = useCallback((nextText: string) => {
    const idx = recallIndexRef.current;
    if (idx === null) return;
    editsByIndexRef.current.set(idx, nextText);
  }, []);

  const restoreSnapshot = useCallback((): RecallNavigationResult => {
    const snap = snapshotRef.current ?? { text: "", selectionStart: 0, selectionEnd: 0 };
    snapshotRef.current = null;
    updateIndex(null);
    return {
      text: snap.text,
      selectionStart: snap.selectionStart,
      selectionEnd: snap.selectionEnd,
      active: false,
    };
  }, [updateIndex]);

  const handleKeyDown = useCallback(
    (event: ComposerRecallKeyEvent): RecallNavigationResult | null => {
      if (event.isComposing || event.popupOpen || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return null;
      const currentIdx = recallIndexRef.current;
      const entries = historyRef.current;

      if (event.key === "Escape") {
        if (currentIdx === null) return null;
        editsByIndexRef.current.set(currentIdx, event.value);
        return restoreSnapshot();
      }

      if (event.selectionStart !== event.selectionEnd) return null;

      if (event.key === "ArrowUp") {
        if (!entries.length || !isOnFirstLine(event.value, event.selectionStart)) return null;
        if (currentIdx === null) {
          snapshotRef.current = {
            text: event.value,
            selectionStart: event.selectionStart,
            selectionEnd: event.selectionEnd,
          };
          const nextIdx = entries.length - 1;
          const text = editsByIndexRef.current.get(nextIdx) ?? entries[nextIdx]!;
          updateIndex(nextIdx);
          return { text, selectionStart: 0, selectionEnd: 0, active: true };
        }
        editsByIndexRef.current.set(currentIdx, event.value);
        const nextIdx = Math.max(0, currentIdx - 1);
        const text = editsByIndexRef.current.get(nextIdx) ?? entries[nextIdx]!;
        updateIndex(nextIdx);
        return { text, selectionStart: 0, selectionEnd: 0, active: true };
      }

      if (event.key === "ArrowDown" && currentIdx !== null) {
        if (!isOnLastLine(event.value, event.selectionEnd)) return null;
        editsByIndexRef.current.set(currentIdx, event.value);
        if (currentIdx >= entries.length - 1) {
          return restoreSnapshot();
        }
        const nextIdx = currentIdx + 1;
        const text = editsByIndexRef.current.get(nextIdx) ?? entries[nextIdx]!;
        updateIndex(nextIdx);
        return { text, selectionStart: text.length, selectionEnd: text.length, active: true };
      }

      return null;
    },
    [restoreSnapshot, updateIndex],
  );

  /**
   * Call after successfully submitting a recalled message: exits recall mode,
   * clears that entry's temporary edit, and returns the snapshotted original draft
   * so the composer can restore it seamlessly.
   */
  const consumeRestoredDraftAfterSend = useCallback((): RecallDraftSnapshot | null => {
    const idx = recallIndexRef.current;
    if (idx === null) return null;
    editsByIndexRef.current.delete(idx);
    const snap = snapshotRef.current ?? { text: "", selectionStart: 0, selectionEnd: 0 };
    snapshotRef.current = null;
    updateIndex(null);
    return snap;
  }, [updateIndex]);

  const cancelRecall = useCallback((): RecallNavigationResult | null => {
    if (recallIndexRef.current === null) return null;
    return restoreSnapshot();
  }, [restoreSnapshot]);

  const resetRecall = useCallback(() => {
    snapshotRef.current = null;
    editsByIndexRef.current.clear();
    updateIndex(null);
  }, [updateIndex]);

  return {
    isRecalling: recallIndex !== null,
    recallIndex,
    recordEdit,
    handleKeyDown,
    consumeRestoredDraftAfterSend,
    cancelRecall,
    resetRecall,
  };
}
