import { memo, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { CSSProperties, FocusEvent as ReactFocusEvent, MouseEvent as ReactMouseEvent } from "react";
import { CtrlCloseIcon, DocListIcon } from "@hermes/icons";
import type { ChatMessage } from "./chat-types";
import s from "./turn-navigator.module.css";

export interface TurnNavigatorItem {
  id: string;
  index: number;
  createdAt: number;
  summary: string;
  searchText: string;
}

export interface ActiveTurnStore {
  getSnapshot: () => string | null;
  subscribe: (listener: () => void) => () => void;
  set: (next: string | null) => void;
}

export function createActiveTurnStore(initial: string | null = null): ActiveTurnStore {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => value,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    set(next) {
      if (next === value) return;
      value = next;
      for (const listener of listeners) listener();
    },
  };
}

const noopSubscribe = () => () => {};
const getNullSnapshot = () => null;

interface TurnNavigatorProps {
  turns: TurnNavigatorItem[];
  activeTurnId?: string | null;
  activeTurnStore?: ActiveTurnStore;
  onSelectTurn: (turnId: string) => void;
}

const MAX_SUMMARY_LENGTH = 240;
const MAX_REPLY_EXCERPT_LENGTH = 300;

function normalizeSummaryText(raw: string | undefined, maxLength: number): string {
  if (!raw) return "";
  const compact = raw.replace(/\s+/g, " ").trim();
  if (!compact) return "";
  return compact.length > maxLength ? `${compact.slice(0, maxLength)}…` : compact;
}

function extractMessageText(message: ChatMessage): string {
  if (message.blocks?.length) {
    const joined = message.blocks
      .filter((block) => block.type === "text")
      .map((block) => block.text)
      .join(" ");
    if (joined.trim()) return joined;
  }
  return message.text ?? "";
}

function extractUserTurnSummary(message: ChatMessage): string {
  const cleaned = normalizeSummaryText(extractMessageText(message), MAX_SUMMARY_LENGTH);
  if (cleaned) return cleaned;
  if (message.images?.length) {
    const hasNonImageFile = message.images.some(
      (image) => image.mimeType && !image.mimeType.startsWith("image/"),
    );
    return hasNonImageFile ? "（文件）" : "（图片）";
  }
  return "（文件）";
}

export function buildTurnNavigatorItems(
  messages: ChatMessage[],
  isExcludedUserMessage?: (message: ChatMessage) => boolean,
): TurnNavigatorItem[] {
  const turns: TurnNavigatorItem[] = [];
  let currentTurn: TurnNavigatorItem | null = null;
  const replyChunksByTurn = new Map<string, string[]>();

  for (const message of messages) {
    if (message.role === "user") {
      if (isExcludedUserMessage?.(message)) continue;
      const summary = extractUserTurnSummary(message);
      const item: TurnNavigatorItem = {
        id: message.id,
        index: turns.length,
        createdAt: message.createdAt,
        summary,
        searchText: summary,
      };
      turns.push(item);
      currentTurn = item;
      replyChunksByTurn.set(item.id, []);
      continue;
    }

    if (currentTurn && message.role === "assistant") {
      const replyText = normalizeSummaryText(extractMessageText(message), MAX_REPLY_EXCERPT_LENGTH);
      if (replyText) {
        replyChunksByTurn.get(currentTurn.id)?.push(replyText);
      }
    }
  }

  for (const turn of turns) {
    const replies = replyChunksByTurn.get(turn.id);
    if (replies?.length) {
      turn.searchText = `${turn.summary}\n${replies.join(" ")}`;
    }
  }

  return turns;
}

const TURN_TIME_FORMATTER = new Intl.DateTimeFormat("zh-CN", {
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

export function formatTurnTime(timestamp: number): string {
  if (!Number.isFinite(timestamp)) return "";
  return TURN_TIME_FORMATTER.format(new Date(timestamp));
}

export function filterTurnNavigatorItems(
  turns: TurnNavigatorItem[],
  query: string,
): TurnNavigatorItem[] {
  const trimmed = query
    .trim()
    .toLowerCase()
    .replace(/第\s*(\d+)\s*轮/g, "第$1轮");
  if (!trimmed) return turns;
  const tokens = trimmed.split(/\s+/).filter(Boolean);
  return turns.filter((turn) => {
    const timeLabel = formatTurnTime(turn.createdAt);
    const haystack = `${turn.searchText}\n第${turn.index + 1}轮 ${timeLabel}`.toLowerCase();
    return tokens.every((token) => haystack.includes(token));
  });
}

function rulerDensity(count: number): "comfortable" | "compact" | "dense" {
  if (count > 48) return "dense";
  if (count > 20) return "compact";
  return "comfortable";
}

function tickProximity(
  index: number,
  activeIndex: number,
  hoveredIndex: number,
  total: number,
): "near" | "mid" | undefined {
  const anchor = hoveredIndex >= 0 ? hoveredIndex : activeIndex;
  const distToAnchor = anchor >= 0 ? Math.abs(index - anchor) : Infinity;
  const distToActive = activeIndex >= 0 ? Math.abs(index - activeIndex) : Infinity;
  const distance = Math.min(distToAnchor, distToActive);
  if (distance === 1) return "near";
  if (distance === 2 || total <= 3) return "mid";
  return undefined;
}

export const TurnNavigator = memo(function TurnNavigator({
  turns,
  activeTurnId = null,
  activeTurnStore,
  onSelectTurn,
}: TurnNavigatorProps) {
  const subscribedTurnId = useSyncExternalStore(
    activeTurnStore ? activeTurnStore.subscribe : noopSubscribe,
    activeTurnStore ? activeTurnStore.getSnapshot : getNullSnapshot,
    activeTurnStore ? activeTurnStore.getSnapshot : getNullSnapshot,
  );
  const resolvedActiveTurnId = activeTurnStore ? subscribedTurnId : activeTurnId;

  const rootRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLElement>(null);
  const directoryListRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const tickRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const directoryItemRefs = useRef<Map<string, HTMLButtonElement>>(new Map());

  const [hoveredTurnId, setHoveredTurnId] = useState<string | null>(null);
  const [previewY, setPreviewY] = useState<string>("50%");
  const [directoryOpen, setDirectoryOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");

  const activeIndex = useMemo(
    () => turns.findIndex((turn) => turn.id === resolvedActiveTurnId),
    [resolvedActiveTurnId, turns],
  );
  const hoveredIndex = useMemo(
    () => (hoveredTurnId ? turns.findIndex((turn) => turn.id === hoveredTurnId) : -1),
    [hoveredTurnId, turns],
  );
  const hoveredTurn = hoveredIndex >= 0 ? turns[hoveredIndex] ?? null : null;
  const filteredTurns = useMemo(
    () => filterTurnNavigatorItems(turns, searchQuery),
    [searchQuery, turns],
  );

  const closeDirectory = useCallback((restoreFocus: boolean) => {
    setDirectoryOpen(false);
    setSearchQuery("");
    if (restoreFocus) {
      triggerRef.current?.focus();
    }
  }, []);

  // Keep hoveredTurnId valid when turns change (e.g., session switch or rewind).
  useEffect(() => {
    if (hoveredTurnId && !turns.some((turn) => turn.id === hoveredTurnId)) {
      setHoveredTurnId(null);
    }
  }, [hoveredTurnId, turns]);

  // Keep active tick centered inside the ruler track when the conversation is very long.
  useEffect(() => {
    if (!resolvedActiveTurnId) return;
    const track = trackRef.current;
    const activeButton = tickRefs.current.get(resolvedActiveTurnId);
    if (!track || !activeButton) return;
    if (track.scrollHeight <= track.clientHeight) return;

    const buttonTop = activeButton.offsetTop;
    const buttonBottom = buttonTop + activeButton.offsetHeight;
    if (buttonTop < track.scrollTop) {
      track.scrollTop = Math.max(0, buttonTop - 16);
    } else if (buttonBottom > track.scrollTop + track.clientHeight) {
      track.scrollTop = buttonBottom - track.clientHeight + 16;
    }
  }, [resolvedActiveTurnId, turns.length]);

  // Focus search input, reveal the active turn row, and bind outside-click / Escape dismissal.
  useEffect(() => {
    if (!directoryOpen) return;
    searchInputRef.current?.focus();

    const list = directoryListRef.current;
    const activeRow = resolvedActiveTurnId ? directoryItemRefs.current.get(resolvedActiveTurnId) : undefined;
    if (list && activeRow && list.scrollHeight > list.clientHeight) {
      const targetTop = activeRow.offsetTop - Math.max(0, (list.clientHeight - activeRow.offsetHeight) / 2);
      list.scrollTop = Math.max(0, targetTop);
    }

    const handlePointerDown = (event: MouseEvent) => {
      const root = rootRef.current;
      if (!root) return;
      if (root.contains(event.target as Node)) return;
      closeDirectory(false);
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      closeDirectory(true);
    };

    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [resolvedActiveTurnId, closeDirectory, directoryOpen]);

  const updatePreviewAnchor = useCallback((button: HTMLButtonElement | null) => {
    const root = rootRef.current;
    if (!root || !button) {
      setPreviewY("50%");
      return;
    }
    const rootRect = root.getBoundingClientRect();
    const buttonRect = button.getBoundingClientRect();
    if (rootRect.height <= 0 || buttonRect.height <= 0) {
      setPreviewY("50%");
      return;
    }
    const center = buttonRect.top + buttonRect.height / 2 - rootRect.top;
    const clamped = Math.min(Math.max(center, 24), Math.max(24, rootRect.height - 24));
    setPreviewY(`${Math.round(clamped)}px`);
  }, []);

  const handleTickEnter = useCallback(
    (turnId: string, event: ReactMouseEvent<HTMLButtonElement> | ReactFocusEvent<HTMLButtonElement>) => {
      if (directoryOpen) return;
      setHoveredTurnId(turnId);
      updatePreviewAnchor(event.currentTarget);
    },
    [directoryOpen, updatePreviewAnchor],
  );

  const handleRulerBlur = useCallback((event: ReactFocusEvent<HTMLElement>) => {
    const nextFocused = event.relatedTarget as Node | null;
    if (nextFocused && trackRef.current?.contains(nextFocused)) return;
    setHoveredTurnId(null);
  }, []);

  if (turns.length < 2) return null;

  const density = rulerDensity(turns.length);
  const showPreview = Boolean(hoveredTurn && !directoryOpen);
  const hoveredTime = hoveredTurn ? formatTurnTime(hoveredTurn.createdAt) : "";
  const hasQuery = searchQuery.trim().length > 0;

  return (
    <div ref={rootRef} className={s.navigator}>
      <button
        ref={triggerRef}
        type="button"
        className={s.directoryTrigger}
        aria-label="打开对话目录"
        title="对话目录"
        aria-expanded={directoryOpen}
        aria-haspopup="dialog"
        data-open={directoryOpen ? "true" : undefined}
        onClick={() => {
          setDirectoryOpen((open) => {
            const next = !open;
            if (next) {
              setHoveredTurnId(null);
              setSearchQuery("");
            }
            return next;
          });
        }}
      >
        <DocListIcon size={16} aria-hidden="true" />
      </button>

      <nav
        ref={trackRef}
        className={s.tickTrack}
        aria-label="对话轮次定位"
        data-density={density}
        onMouseLeave={() => setHoveredTurnId(null)}
        onBlur={handleRulerBlur}
      >
        {turns.map((turn, index) => {
          const active = turn.id === resolvedActiveTurnId;
          const hovered = !directoryOpen && turn.id === hoveredTurnId;
          const proximity = active || hovered
            ? undefined
            : tickProximity(index, activeIndex, hoveredIndex, turns.length);
          return (
            <button
              key={turn.id}
              ref={(node) => {
                if (node) tickRefs.current.set(turn.id, node);
                else tickRefs.current.delete(turn.id);
              }}
              type="button"
              className={s.tickButton}
              data-active={active ? "true" : undefined}
              data-hovered={hovered ? "true" : undefined}
              data-proximity={proximity}
              aria-current={active ? "step" : undefined}
              aria-label={`定位到第 ${turn.index + 1} 轮对话`}
              onMouseEnter={(event) => handleTickEnter(turn.id, event)}
              onFocus={(event) => handleTickEnter(turn.id, event)}
              onClick={() => onSelectTurn(turn.id)}
            >
              <span className={s.tickLine} aria-hidden="true" />
            </button>
          );
        })}
      </nav>

      {showPreview && hoveredTurn ? (
        <div
          className={s.previewCard}
          role="tooltip"
          data-turn-preview="true"
          style={{ "--turn-preview-y": previewY } as CSSProperties}
        >
          <div className={s.previewHeader}>
            <span className={s.previewTitle}>{`第 ${hoveredTurn.index + 1} 轮`}</span>
            {hoveredTime ? <span className={s.previewTime}>{hoveredTime}</span> : null}
          </div>
          <div className={s.previewBody}>{hoveredTurn.summary}</div>
        </div>
      ) : null}

      {directoryOpen ? (
        <div
          className={s.directoryPopover}
          role="dialog"
          aria-label="对话目录"
          data-turn-directory="true"
        >
          <div className={s.directoryHeader}>
            <span className={s.directoryTitle}>对话目录</span>
            <span className={s.directoryCount}>
              {hasQuery ? `${filteredTurns.length} / ${turns.length} 轮` : `${turns.length} 轮`}
            </span>
          </div>
          <div className={s.directorySearchWrap}>
            <input
              ref={searchInputRef}
              type="search"
              className={s.directorySearch}
              placeholder="查找消息"
              aria-label="查找消息"
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape" && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  event.stopPropagation();
                  closeDirectory(true);
                }
              }}
            />
            {searchQuery ? (
              <button
                type="button"
                className={s.directorySearchClear}
                aria-label="清空搜索"
                onClick={() => {
                  setSearchQuery("");
                  searchInputRef.current?.focus();
                }}
              >
                <CtrlCloseIcon size={12} aria-hidden="true" />
              </button>
            ) : null}
          </div>
          <div ref={directoryListRef} className={s.directoryList}>
            {filteredTurns.length === 0 ? (
              <div className={s.directoryEmpty}>没有找到匹配的消息</div>
            ) : (
              filteredTurns.map((turn) => {
                const active = turn.id === resolvedActiveTurnId;
                const timeLabel = formatTurnTime(turn.createdAt);
                return (
                  <button
                    key={turn.id}
                    ref={(node) => {
                      if (node) directoryItemRefs.current.set(turn.id, node);
                      else directoryItemRefs.current.delete(turn.id);
                    }}
                    type="button"
                    className={s.directoryItem}
                    data-active={active ? "true" : undefined}
                    aria-current={active ? "true" : undefined}
                    onClick={() => {
                      onSelectTurn(turn.id);
                      closeDirectory(false);
                    }}
                  >
                    <span className={s.directoryItemText}>{turn.summary}</span>
                    {timeLabel ? <span className={s.directoryItemTime}>{timeLabel}</span> : null}
                  </button>
                );
              })
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
});
