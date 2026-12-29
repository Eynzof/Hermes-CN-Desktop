import { useEffect, useRef, type KeyboardEvent } from "react";
import {
  ChatSearchIcon,
  CtrlChevronDownIcon,
  CtrlChevronUpIcon,
  CtrlCloseIcon,
} from "@hermes/icons";
import {
  findBarKeyAction,
  formatFindCounter,
  type FindMatchItem,
} from "@/lib/chat-find";
import s from "./find-tab.module.css";

export interface FindTabProps {
  query: string;
  activeIndex: number;
  matches: readonly FindMatchItem[];
  assistantName?: string;
  /** Increment to re-focus & select the input (e.g. pressing ⌘F while already open). */
  focusNonce?: number;
  onQueryChange: (query: string) => void;
  onSelectMatch: (index: number) => void;
  onNext: () => void;
  onPrevious: () => void;
  onEscape?: () => void;
}

function roleDisplayName(role: FindMatchItem["role"], assistantName: string): string {
  if (role === "user") return "你";
  if (role === "system") return "系统";
  if (role === "teammate") return "智能体";
  return assistantName;
}

export function FindTab({
  query,
  activeIndex,
  matches,
  assistantName = "Hermes",
  focusNonce = 0,
  onQueryChange,
  onSelectMatch,
  onNext,
  onPrevious,
  onEscape,
}: FindTabProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const activeItemRef = useRef<HTMLButtonElement>(null);
  const imeComposingRef = useRef(false);
  const imeEndTimerRef = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(imeEndTimerRef.current), []);

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      const input = inputRef.current;
      if (!input) return;
      input.focus();
      input.select();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [focusNonce]);

  useEffect(() => {
    const el = activeItemRef.current;
    if (el && typeof el.scrollIntoView === "function") {
      el.scrollIntoView({ block: "nearest" });
    }
  }, [activeIndex, matches.length]);

  // Global ⌘G / ⌘⇧G / Esc while the Find tab is open, even when focus moves to timeline.
  useEffect(() => {
    const isEditableElement = (node: EventTarget | null): boolean => {
      if (!(node instanceof Element)) return false;
      const tag = node.tagName;
      return (
        tag === "TEXTAREA" ||
        tag === "INPUT" ||
        tag === "SELECT" ||
        (node as HTMLElement).isContentEditable ||
        Boolean(node.closest('[data-inline-editor="true"]'))
      );
    };
    const onWindowKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.target === inputRef.current) return;
      const action = findBarKeyAction(event, { inInput: false });
      if (!action) return;
      // 内联编辑器（如消息编辑框）或输入框聚焦时避让 Escape，交给编辑框自身的二次 Esc 防误丢逻辑处理。
      if (
        action === "close" &&
        (isEditableElement(event.target) || isEditableElement(document.activeElement))
      ) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      if (action === "close") onEscape?.();
      else if (action === "next") onNext();
      else onPrevious();
    };
    window.addEventListener("keydown", onWindowKeyDown, true);
    return () => window.removeEventListener("keydown", onWindowKeyDown, true);
  }, [onEscape, onNext, onPrevious]);

  const totalMatches = matches.length;
  const hasQuery = query.trim().length > 0;
  const noMatches = hasQuery && totalMatches === 0;
  const counterText = formatFindCounter(query, activeIndex, totalMatches);

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    const action = findBarKeyAction(event, {
      inInput: true,
      trackedComposing: imeComposingRef.current,
    });
    if (!action) return;
    event.preventDefault();
    event.stopPropagation();
    if (action === "close") onEscape?.();
    else if (action === "next") onNext();
    else onPrevious();
  };

  return (
    <div className={s.root} role="search" aria-label="在对话中查找" data-testid="preview-rail-find-tab">
      <div className={s.searchHeader}>
        <div className={s.inputWrap}>
          <ChatSearchIcon className={s.searchIcon} size={16} aria-hidden="true" />
          <input
            ref={inputRef}
            type="text"
            className={s.input}
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
            onKeyDown={handleKeyDown}
            onCompositionStart={() => {
              window.clearTimeout(imeEndTimerRef.current);
              imeComposingRef.current = true;
            }}
            onCompositionEnd={() => {
              window.clearTimeout(imeEndTimerRef.current);
              imeEndTimerRef.current = window.setTimeout(() => {
                imeComposingRef.current = false;
              }, 0);
            }}
            placeholder="查找当前对话内容…"
            aria-label="查找当前对话内容"
            spellCheck={false}
            autoComplete="off"
          />
          {query ? (
            <button
              type="button"
              className={s.clearBtn}
              onClick={() => {
                onQueryChange("");
                inputRef.current?.focus();
              }}
              aria-label="清空查找"
              title="清空"
            >
              <CtrlCloseIcon size={12} aria-hidden="true" />
            </button>
          ) : null}
        </div>
        <div className={s.navRow}>
          <span
            className={s.counter}
            data-empty={noMatches ? "true" : undefined}
            role="status"
            aria-live="polite"
          >
            {counterText || "输入关键词开始查找"}
          </span>
          <div className={s.navActions}>
            <button
              type="button"
              className={s.navButton}
              onClick={onPrevious}
              disabled={totalMatches === 0}
              aria-label="上一处匹配"
              title="上一处（Shift+Enter）"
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
          </div>
        </div>
      </div>

      {!hasQuery ? (
        <div className={s.empty}>
          <ChatSearchIcon size={28} className={s.emptyIcon} aria-hidden="true" />
          <p className={s.emptyTitle}>查找当前会话内容</p>
          <p className={s.emptyDesc}>
            支持实时高亮并定位消息流中的匹配处；按 Enter 跳到下一处，Shift+Enter 跳到上一处。
          </p>
        </div>
      ) : noMatches ? (
        <div className={s.empty}>
          <ChatSearchIcon size={28} className={s.emptyIcon} aria-hidden="true" />
          <p className={s.emptyTitle}>没有找到匹配内容</p>
          <p className={s.emptyDesc}>换个关键词试试，当前搜索会覆盖本会话已加载及历史消息。</p>
        </div>
      ) : (
        <div className={s.results} role="listbox" aria-label="查找结果">
          {matches.map((item) => {
            const isActive = item.index === activeIndex;
            return (
              <button
                key={`${item.messageId}-${item.index}`}
                ref={isActive ? activeItemRef : undefined}
                type="button"
                role="option"
                aria-selected={isActive}
                className={s.resultItem}
                data-active={isActive ? "true" : undefined}
                onClick={() => onSelectMatch(item.index)}
              >
                <span className={s.resultMeta}>
                  <span className={s.resultRole}>{roleDisplayName(item.role, assistantName)}</span>
                  <span className={s.resultIndex}>#{item.index + 1}</span>
                </span>
                <span className={s.resultSnippet}>
                  {item.before}
                  <mark className={s.snippetMark}>{item.match}</mark>
                  {item.after}
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
