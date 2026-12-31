import { useImeComposition } from "@/hooks/use-ime-composition";
import { formatChord } from "@/lib/shortcut-keys";
import { hasBlockingOverlay } from "@/lib/shortcut-registry";
import { useFindShortcuts } from "./use-find-shortcuts";
import { useEffect, useRef, type KeyboardEvent } from "react";
import {
  ChatSearchIcon,
  CtrlChevronDownIcon,
  CtrlChevronUpIcon,
  CtrlCloseIcon,
} from "@hermes/icons";
import { findBarKeyAction, formatFindCounter } from "@/lib/chat-find";
import s from "./find-bar.module.css";

export interface FindBarProps {
  open: boolean;
  query: string;
  activeIndex: number;
  totalMatches: number;
  /** Increment to re-focus & select the input (e.g. pressing ⌘F while already open). */
  focusNonce?: number;
  onQueryChange: (query: string) => void;
  onNext: () => void;
  onPrevious: () => void;
  onClose: () => void;
}

export function FindBar({
  open,
  query,
  activeIndex,
  totalMatches,
  focusNonce = 0,
  onQueryChange,
  onNext,
  onPrevious,
  onClose,
}: FindBarProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const { imeComposingRef, handleCompositionStart, handleCompositionEnd } = useImeComposition();


  useEffect(() => {
    if (!open) return;
    const frame = window.requestAnimationFrame(() => {
      const input = inputRef.current;
      if (!input) return;
      input.focus();
      input.select();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [open, focusNonce]);

  useFindShortcuts(open, inputRef, onClose, onNext, onPrevious);

  if (!open) return null;

  const counterText = formatFindCounter(query, activeIndex, totalMatches);
  const hasQuery = query.trim().length > 0;
  const noMatches = hasQuery && totalMatches === 0;

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (hasBlockingOverlay()) return;
    const action = findBarKeyAction(event, {
      inInput: true,
      trackedComposing: imeComposingRef.current,
    });
    if (!action) return;
    event.preventDefault();
    event.stopPropagation();
    if (action === "close") onClose();
    else if (action === "next") onNext();
    else onPrevious();
  };

  return (
    <div
      className={s.bar}
      role="search"
      aria-label="在对话中查找"
      data-testid="chat-find-bar"
    >
      <ChatSearchIcon className={s.icon} size={16} aria-hidden="true" />
      <input
        ref={inputRef}
        type="text"
        className={s.input}
        value={query}
        onChange={(event) => onQueryChange(event.target.value)}
        onKeyDown={handleKeyDown}
        onCompositionStart={handleCompositionStart}
        onCompositionEnd={handleCompositionEnd}
        placeholder="查找当前对话内容…"
        aria-label="查找当前对话内容"
        spellCheck={false}
        autoComplete="off"
      />
      {counterText ? (
        <span
          className={s.counter}
          data-empty={noMatches ? "true" : undefined}
          role="status"
          aria-live="polite"
        >
          {counterText}
        </span>
      ) : null}
      <div className={s.divider} aria-hidden="true" />
      <button
        type="button"
        className={s.navButton}
        onClick={onPrevious}
        disabled={totalMatches === 0}
        aria-label="上一处匹配"
        title={"上一处（" + formatChord("Shift+Enter") + "）"}
      >
        <CtrlChevronUpIcon size={16} aria-hidden="true" />
      </button>
      <button
        type="button"
        className={s.navButton}
        onClick={onNext}
        disabled={totalMatches === 0}
        aria-label="下一处匹配"
        title="下一处（Enter）"
      >
        <CtrlChevronDownIcon size={16} aria-hidden="true" />
      </button>
      <button
        type="button"
        className={s.navButton}
        onClick={onClose}
        aria-label="关闭查找栏"
        title="关闭（Esc）"
      >
        <CtrlCloseIcon size={16} aria-hidden="true" />
      </button>
    </div>
  );
}
