import { useCallback, useEffect, useRef, type RefObject } from "react";
import { useAtomValue } from "jotai";
import {
  isEditableTarget,
  registerEscapeHandler,
} from "@/lib/shortcut-registry";
import { classicModeAtom } from "@/stores/ui";

const ESC_STOP_BLOCKER_SELECTOR = [
  '[aria-modal="true"]',
  '[role="dialog"]',
  '[role="alertdialog"]',
  '[role="menu"]',
  '[role="listbox"]',
  '[role="search"]',
  "dialog[open]",
  "[data-radix-popper-content-wrapper]",
  '[data-testid="chat-find-bar"]',
  '[data-testid="preview-rail-find-tab"]',
  '[data-testid="artifact-slides-renderer"][data-fullscreen="true"]',
].join(", ");

const DEFAULT_MAX_TEXTAREA_HEIGHT_PX = 196;
const BIG_MAX_TEXTAREA_HEIGHT_PX = 360;
const DEFAULT_SINGLE_LINE_THRESHOLD_PX = 48;
const BIG_SINGLE_LINE_THRESHOLD_PX = 100;

const DOCKED_NON_POPUP_LISTBOX_SELECTOR =
  '[data-testid="trace-list-pane"], [data-testid="checkpoint-drawer"]';

/**
 * True when any visible modal, dialog, menu, popup listbox, search bar, or fullscreen overlay
 * currently owns Escape (ignoring hidden Keep-Alive or closed aria-hidden/inert shells, as well
 * as docked non-popup side-panel listboxes like TraceList and CheckpointDrawer).
 */
export function hasVisibleEscStopBlocker(): boolean {
  if (typeof document === "undefined") return false;
  const matches = document.querySelectorAll<HTMLElement>(ESC_STOP_BLOCKER_SELECTOR);
  for (const el of matches) {
    if (el.hidden) continue;
    if (el.closest('[aria-hidden="true"], [inert]')) continue;
    if (
      el.getAttribute("role") === "listbox" &&
      el.closest(DOCKED_NON_POPUP_LISTBOX_SELECTOR)
    ) {
      continue;
    }
    return true;
  }
  return false;
}

/** True when the page or an active text control has a non-empty text selection. */
export function hasNonEmptyTextSelection(textarea?: HTMLTextAreaElement | null): boolean {
  if (typeof window !== "undefined") {
    const selection = window.getSelection?.();
    if (selection && !selection.isCollapsed && selection.toString().length > 0) {
      return true;
    }
  }
  if (typeof document !== "undefined") {
    const active = document.activeElement;
    if (active instanceof HTMLTextAreaElement || active instanceof HTMLInputElement) {
      if ((active.selectionStart ?? 0) !== (active.selectionEnd ?? 0)) {
        return true;
      }
    }
  }
  if (textarea && (textarea.selectionStart ?? 0) !== (textarea.selectionEnd ?? 0)) {
    return true;
  }
  return false;
}

/** Extract an explicit error message if an async `onSelect` resolves to a failure string or `{ error }` payload. */
export function extractModelSelectError(result: unknown): string | null {
  if (typeof result === "string") {
    const trimmed = result.trim();
    return trimmed || null;
  }
  if (result && typeof result === "object") {
    const record = result as Record<string, unknown>;
    if (typeof record.error === "string" && record.error.trim()) {
      return record.error.trim();
    }
    if (record.ok === false && typeof record.message === "string" && record.message.trim()) {
      return record.message.trim();
    }
  }
  return null;
}

export interface UseComposerClassicModeArgs {
  loading: boolean;
  disabled: boolean;
  onStop?: () => void | Promise<void>;
  hasActiveComposerOverlay: boolean;
  imeComposingRef: RefObject<boolean>;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  value: string;
  isBig: boolean;
  draftScopeKey?: string;
}

export function useComposerClassicMode({
  loading,
  disabled,
  onStop,
  hasActiveComposerOverlay,
  imeComposingRef,
  textareaRef,
  value,
  isBig,
  draftScopeKey,
}: UseComposerClassicModeArgs) {
  const classicMode = useAtomValue(classicModeAtom);
  const { escStopsGeneration, alwaysShowStopButton, keepMultilineOnBlur, instantModelPicker } = classicMode;

  const overlayOpenRef = useRef(hasActiveComposerOverlay);
  overlayOpenRef.current = hasActiveComposerOverlay;
  const onStopRef = useRef(onStop);
  onStopRef.current = onStop;

  // Lowest-priority layered Escape handler to stop active generation (H247 1.11 / H252).
  const hasOnStop = Boolean(onStop);
  useEffect(() => {
    if (!escStopsGeneration || !loading || disabled || !hasOnStop) return;
    return registerEscapeHandler({
      id: "composer.classic-esc-stop",
      priority: -100,
      allowInEditable: true,
      handler: (event) => {
        if (imeComposingRef.current) return false;
        if (overlayOpenRef.current) return false;
        if (hasVisibleEscStopBlocker()) return false;
        if (hasNonEmptyTextSelection(textareaRef.current)) return false;

        const target = event.target;
        const activeEl = typeof document !== "undefined" ? document.activeElement : null;
        const composerTa = textareaRef.current;
        if (isEditableTarget(target) && target !== composerTa) return false;
        if (activeEl && isEditableTarget(activeEl) && activeEl !== composerTa) return false;

        event.preventDefault();
        void onStopRef.current?.();
        return true;
      },
    });
  }, [disabled, escStopsGeneration, hasOnStop, imeComposingRef, loading, textareaRef]);

  // Keep expanded multiline height across empty/blur when `keepMultilineOnBlur` is enabled.
  const maxHeight = isBig ? BIG_MAX_TEXTAREA_HEIGHT_PX : DEFAULT_MAX_TEXTAREA_HEIGHT_PX;
  const singleLineThreshold = isBig ? BIG_SINGLE_LINE_THRESHOLD_PX : DEFAULT_SINGLE_LINE_THRESHOLD_PX;
  const expandedHeightRef = useRef(0);
  const prevScopeRef = useRef(draftScopeKey);
  if (prevScopeRef.current !== draftScopeKey) {
    prevScopeRef.current = draftScopeKey;
    expandedHeightRef.current = 0;
  }

  const syncTextareaHeight = useCallback(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    if (!value && (!keepMultilineOnBlur || expandedHeightRef.current === 0)) {
      expandedHeightRef.current = 0;
      textarea.style.height = "";
      return;
    }
    textarea.style.height = "auto";
    const natural = Math.min(textarea.scrollHeight, maxHeight);
    if (natural > singleLineThreshold) {
      expandedHeightRef.current = Math.max(expandedHeightRef.current, natural);
    } else if (!keepMultilineOnBlur) {
      expandedHeightRef.current = 0;
    }
    const targetHeight =
      keepMultilineOnBlur && expandedHeightRef.current > 0
        ? Math.max(natural, expandedHeightRef.current)
        : natural;
    textarea.style.height = `${targetHeight}px`;
  }, [keepMultilineOnBlur, maxHeight, singleLineThreshold, textareaRef, value]);

  const prevEffectScopeRef = useRef(draftScopeKey);
  useEffect(() => {
    const scopeChanged = prevEffectScopeRef.current !== draftScopeKey;
    prevEffectScopeRef.current = draftScopeKey;
    if (scopeChanged) {
      expandedHeightRef.current = 0;
      if (textareaRef.current && !value) {
        textareaRef.current.style.height = "";
        return;
      }
    }
    if (!keepMultilineOnBlur) {
      expandedHeightRef.current = 0;
    }
    syncTextareaHeight();
  }, [draftScopeKey, keepMultilineOnBlur, syncTextareaHeight, textareaRef, value]);

  const handleTextareaBlur = useCallback(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    if (keepMultilineOnBlur) {
      if (expandedHeightRef.current > 0) {
        textarea.style.height = `${expandedHeightRef.current}px`;
      }
      return;
    }
    if (!value.trim()) {
      expandedHeightRef.current = 0;
      textarea.style.height = "";
    }
  }, [keepMultilineOnBlur, textareaRef, value]);

  const resetHeightAfterSend = useCallback(() => {
    expandedHeightRef.current = 0;
    if (textareaRef.current) textareaRef.current.style.height = "";
  }, [textareaRef]);

  return {
    alwaysShowStopButton,
    keepMultilineOnBlur,
    instantModelPicker,
    handleTextareaBlur,
    resetHeightAfterSend,
  };
}
