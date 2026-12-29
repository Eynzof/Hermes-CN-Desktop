import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { CtrlChevronRightIcon } from "@hermes/icons";
import { parseTeammateReply } from "@/lib/bots/teammate-messages";
import type { ChatMessage } from "../chat-types";
import { SmoothCollapse } from "../tool-trace";
import { messageMatchesFindQuery } from "./timeline-window";
import s from "./notice-group.module.css";

/** Minimum consecutive routine system notices before folding earlier ones. */
export const NOTICE_GROUP_MIN_COUNT = 4;

/** Number of latest notices kept visible by default in a folded notice group. */
export const NOTICE_GROUP_VISIBLE_TAIL = 3;

export interface IndexedTimelineMessage {
  message: ChatMessage;
  index: number;
}

export type TimelineRenderSegment =
  | { kind: "message"; message: ChatMessage; index: number }
  | {
      kind: "notice-group";
      key: string;
      older: IndexedTimelineMessage[];
      recent: IndexedTimelineMessage[];
      firstIndex: number;
    };

/**
 * Routine system notices eligible for consecutive folding.
 * Errors, compression summaries, teammate cards, and interactive CTA notices
 * stay standalone so critical context is never hidden.
 */
export function isFoldableRoutineNotice(message: ChatMessage): boolean {
  if (message.role !== "system") return false;
  if (message.error || message.compressedSummary || message.noticeAction) return false;
  if (parseTeammateReply(message.text) !== null) return false;
  return true;
}

export function partitionTimelineNotices(
  mountedMessages: readonly ChatMessage[],
  mountedWindowStart: number,
  options: {
    getDayKey: (timestamp: number) => string;
    unreadDividerMessageId?: string | null;
  },
): TimelineRenderSegment[] {
  const segments: TimelineRenderSegment[] = [];
  let run: IndexedTimelineMessage[] = [];
  let runDayKey: string | null = null;

  const flushRun = () => {
    if (run.length === 0) return;
    if (run.length >= NOTICE_GROUP_MIN_COUNT) {
      const splitAt = run.length - NOTICE_GROUP_VISIBLE_TAIL;
      segments.push({
        kind: "notice-group",
        key: `notice-group:${run[0]!.message.id}`,
        older: run.slice(0, splitAt),
        recent: run.slice(splitAt),
        firstIndex: run[0]!.index,
      });
    } else {
      for (const entry of run) {
        segments.push({ kind: "message", message: entry.message, index: entry.index });
      }
    }
    run = [];
    runDayKey = null;
  };

  for (let localIndex = 0; localIndex < mountedMessages.length; localIndex += 1) {
    const message = mountedMessages[localIndex]!;
    const index = mountedWindowStart + localIndex;
    const startsUnreadSection = Boolean(
      options.unreadDividerMessageId && message.id === options.unreadDividerMessageId,
    );

    if (!isFoldableRoutineNotice(message)) {
      flushRun();
      segments.push({ kind: "message", message, index });
      continue;
    }

    const dayKey = options.getDayKey(message.createdAt);
    if (run.length > 0 && (startsUnreadSection || runDayKey !== dayKey)) {
      flushRun();
    }
    run.push({ message, index });
    runDayKey = dayKey;
  }

  flushRun();
  return segments;
}

export function UnreadDivider() {
  return (
    <div
      className={s.unreadDivider}
      data-part="unread-divider"
      data-testid="unread-divider"
      data-find-ignore="true"
      role="separator"
      aria-label="以下为新消息"
    >
      <span className={s.unreadDividerLine} aria-hidden="true" />
      <span className={s.unreadDividerLabel}>以下为新消息</span>
      <span className={s.unreadDividerLine} aria-hidden="true" />
    </div>
  );
}

export function StreamingCappedPill({ onJumpToLatest }: { onJumpToLatest: () => void }) {
  return (
    <div className={s.streamingCappedWrap} data-find-ignore="true">
      <button
        type="button"
        className={s.streamingCappedButton}
        data-testid="streaming-capped-indicator"
        onClick={onJumpToLatest}
      >
        <span className={s.streamingCappedDot} aria-hidden="true" />
        <span>新内容持续生成中 ↓</span>
      </button>
    </div>
  );
}

export interface NoticeGroupProps {
  older: readonly IndexedTimelineMessage[];
  recent: readonly IndexedTimelineMessage[];
  /** Active in-chat find query; automatically expands folded notices if any older notice matches. */
  findQuery?: string;
  renderNotice: (entry: IndexedTimelineMessage, isGroupFirst: boolean) => ReactNode;
}

export function NoticeGroup({
  older,
  recent,
  findQuery,
  renderNotice,
}: NoticeGroupProps) {
  const [open, setOpen] = useState(false);
  const [suppressedQuery, setSuppressedQuery] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);

  const normalizedQuery = findQuery?.trim().toLowerCase() ?? "";
  const matchedInOlder = useMemo(() => {
    if (!normalizedQuery) return false;
    return older.some((entry) => messageMatchesFindQuery(entry.message, normalizedQuery));
  }, [normalizedQuery, older]);

  const autoOpen = matchedInOlder && suppressedQuery !== normalizedQuery;

  // Persist expansion once find-in-page lands on a match inside folded older notices,
  // while still allowing the user to manually collapse it back for the current query.
  useEffect(() => {
    if (autoOpen) setOpen(true);
  }, [autoOpen]);

  const effectiveOpen = open || autoOpen;

  const handleToggle = () => {
    if (effectiveOpen) {
      setOpen(false);
      if (matchedInOlder) setSuppressedQuery(normalizedQuery);
    } else {
      setOpen(true);
      setSuppressedQuery(null);
    }
  };

  return (
    <div
      ref={rootRef}
      className={s.noticeGroup}
      data-part="notice-group"
      data-testid="notice-group"
      data-expanded={effectiveOpen ? "true" : "false"}
      data-older-count={older.length}
    >
      <button
        ref={toggleRef}
        type="button"
        className={s.noticeGroupToggle}
        data-testid="notice-group-toggle"
        data-find-ignore="true"
        aria-expanded={effectiveOpen}
        onClick={handleToggle}
      >
        <CtrlChevronRightIcon className={s.noticeGroupChevron} size={12} aria-hidden="true" />
        <span>
          {effectiveOpen
            ? `收起更早的 ${older.length} 条系统提示`
            : `展开更早的 ${older.length} 条系统提示`}
        </span>
      </button>

      <SmoothCollapse
        open={effectiveOpen}
        progressTargetRef={rootRef}
        anchorRef={toggleRef}
        className={s.noticeGroupCollapse}
      >
        <div
          className={s.noticeGroupOlder}
          data-testid="notice-group-older"
          data-find-searchable="true"
        >
          {older.map((entry, idx) => renderNotice(entry, idx === 0))}
        </div>
      </SmoothCollapse>

      <div
        className={s.noticeGroupRecent}
        data-testid="notice-group-recent"
        data-find-searchable="true"
      >
        {recent.map((entry, idx) => renderNotice(entry, !effectiveOpen && idx === 0))}
      </div>
    </div>
  );
}
