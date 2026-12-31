import { formatChord } from "@/lib/shortcut-keys";
import { useEffect, useRef, useState } from "react";
import {
  CtrlArrowDownIcon,
  CtrlArrowUpIcon,
  CtrlCloseIcon,
} from "@hermes/icons";
import { isImeKeyEvent } from "./terminal-ime";
import type { TerminalSearchQuery } from "./terminal-engine";
import s from "./terminal-search-bar.module.css";

export interface TerminalSearchBarProps {
  open: boolean;
  resultIndex: number;
  resultCount: number;
  onSearchNext: (query: TerminalSearchQuery) => void;
  onSearchPrevious: (query: TerminalSearchQuery) => void;
  onClear: () => void;
  onClose: () => void;
}

export function TerminalSearchBar({
  open,
  resultIndex,
  resultCount,
  onSearchNext,
  onSearchPrevious,
  onClear,
  onClose,
}: TerminalSearchBarProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [term, setTerm] = useState("");
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [regex, setRegex] = useState(false);

  useEffect(() => {
    if (!open) return;
    const frame = window.requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    if (!term) {
      onClear();
      return;
    }
    onSearchNext({ term, caseSensitive, regex });
    // Intentionally re-run whenever query or flags change while bar is open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, term, caseSensitive, regex]);

  if (!open) return null;

  const counterText = !term
    ? ""
    : resultCount > 0
      ? `${Math.max(1, resultIndex + 1)} / ${resultCount}`
      : "无匹配";

  return (
    <div
      className={s.bar}
      role="search"
      aria-label="终端内查找"
      data-testid="terminal-search-bar"
      onMouseDown={(e) => e.stopPropagation()}
    >
      <input
        ref={inputRef}
        type="text"
        className={s.input}
        data-testid="terminal-search-input"
        value={term}
        onChange={(e) => setTerm(e.target.value)}
        placeholder="查找终端输出…"
        aria-label="查找终端输出"
        spellCheck={false}
        onKeyDown={(e) => {
          if (isImeKeyEvent(e.nativeEvent)) return;
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            onClear();
            onClose();
            return;
          }
          if (e.key === "Enter") {
            e.preventDefault();
            e.stopPropagation();
            if (!term) return;
            if (e.shiftKey) {
              onSearchPrevious({ term, caseSensitive, regex });
            } else {
              onSearchNext({ term, caseSensitive, regex });
            }
          }
        }}
      />

      {counterText ? (
        <span
          className={s.counter}
          data-testid="terminal-search-count"
          data-empty={resultCount === 0 ? "true" : undefined}
        >
          {counterText}
        </span>
      ) : null}

      <button
        type="button"
        className={s.toggleBtn}
        data-testid="terminal-search-case"
        data-active={caseSensitive ? "true" : undefined}
        aria-pressed={caseSensitive}
        title="区分大小写"
        onClick={() => setCaseSensitive((v) => !v)}
      >
        Aa
      </button>

      <button
        type="button"
        className={s.toggleBtn}
        data-testid="terminal-search-regex"
        data-active={regex ? "true" : undefined}
        aria-pressed={regex}
        title="使用正则表达式"
        onClick={() => setRegex((v) => !v)}
      >
        .*
      </button>

      <span className={s.sep} aria-hidden="true" />

      <button
        type="button"
        className={s.iconBtn}
        data-testid="terminal-search-prev"
        title={"上一个匹配（" + formatChord("Shift+Enter") + "）"}
        aria-label="上一个匹配"
        disabled={!term}
        onClick={() => onSearchPrevious({ term, caseSensitive, regex })}
      >
        <CtrlArrowUpIcon size={12} aria-hidden="true" />
      </button>

      <button
        type="button"
        className={s.iconBtn}
        data-testid="terminal-search-next"
        title="下一个匹配 (Enter)"
        aria-label="下一个匹配"
        disabled={!term}
        onClick={() => onSearchNext({ term, caseSensitive, regex })}
      >
        <CtrlArrowDownIcon size={12} aria-hidden="true" />
      </button>

      <button
        type="button"
        className={s.iconBtn}
        data-testid="terminal-search-close"
        title="关闭查找 (Esc)"
        aria-label="关闭查找"
        onClick={() => {
          onClear();
          onClose();
        }}
      >
        <CtrlCloseIcon size={12} aria-hidden="true" />
      </button>
    </div>
  );
}
