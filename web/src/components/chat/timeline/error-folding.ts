import { isSkillInvocationText } from "@/lib/skill-invocation";
import type { ChatMessage } from "../chat-types";
import { foldConsecutiveErrorNotices, type FoldableErrorNoticeItem } from "./message-system-notices";
import type { TimelineRenderSegment } from "./notice-group";

export interface FoldedTimelineMessageSegment {
  kind: "message";
  message: ChatMessage;
  /** Index of the representative (latest) message in `visibleMessages`. */
  index: number;
  /** Index of the first message in a folded error run (used for dateSeparator / UnreadDivider). */
  firstIndex: number;
  /** Number of consecutive identical errors folded into this entry (>= 1). */
  repeatCount: number;
  /** Message IDs represented by this entry (length > 1 when folded). */
  foldedIds?: readonly string[];
}

export type FoldedTimelineSegment =
  | FoldedTimelineMessageSegment
  | Extract<TimelineRenderSegment, { kind: "notice-group" }>;

interface BufferedErrorItem extends FoldableErrorNoticeItem {
  message: ChatMessage;
  index: number;
}

/** True when a timeline message renders as a standalone `ErrorNotice` eligible for `×N` folding. */
export function isFoldableTimelineError(message: ChatMessage): boolean {
  if (message.role !== "system" || !message.error) return false;
  if (message.compressedSummary) return false;
  if (isSkillInvocationText(message.text)) return false;
  return true;
}

/**
 * Fold consecutive identical error system messages into a single `ErrorNotice` (`×N`),
 * while preserving H250 `NoticeGroup`, `dateSeparator`, `UnreadDivider`, and `PromptActions` boundaries.
 */
export function foldTimelineErrorSegments(
  segments: readonly TimelineRenderSegment[],
  options: {
    getDayKey: (timestamp: number) => string;
    unreadDividerMessageId?: string | null;
    deliveryNoticeMessageIds?: ReadonlySet<string>;
  },
): FoldedTimelineSegment[] {
  const out: FoldedTimelineSegment[] = [];
  let errorRun: BufferedErrorItem[] = [];
  let runDayKey: string | null = null;

  const flushErrors = () => {
    if (errorRun.length === 0) return;
    const indexById = new Map<string, number>();
    for (const item of errorRun) {
      indexById.set(item.id, item.index);
    }
    const folded = foldConsecutiveErrorNotices(errorRun);
    for (const entry of folded) {
      const firstId = entry.foldedIds[0];
      const firstIndex = (firstId !== undefined ? indexById.get(firstId) : undefined) ?? entry.item.index;
      out.push({
        kind: "message",
        message: entry.item.message,
        index: entry.item.index,
        firstIndex,
        repeatCount: entry.repeatCount,
        ...(entry.foldedIds.length > 1 ? { foldedIds: entry.foldedIds } : {}),
      });
    }
    errorRun = [];
    runDayKey = null;
  };

  for (const segment of segments) {
    if (segment.kind !== "message" || !isFoldableTimelineError(segment.message)) {
      flushErrors();
      if (segment.kind === "message") {
        out.push({
          kind: "message",
          message: segment.message,
          index: segment.index,
          firstIndex: segment.index,
          repeatCount: 1,
        });
      } else {
        out.push(segment);
      }
      continue;
    }

    const { message, index } = segment;
    const dayKey = options.getDayKey(message.createdAt);
    const startsUnread = Boolean(
      options.unreadDividerMessageId && message.id === options.unreadDividerMessageId,
    );
    const hasOwnDeliveryNotice = Boolean(options.deliveryNoticeMessageIds?.has(message.id));
    const prevHadDeliveryNotice = Boolean(
      errorRun.length > 0 &&
        options.deliveryNoticeMessageIds?.has(errorRun[errorRun.length - 1]!.id),
    );

    if (
      errorRun.length > 0 &&
      (startsUnread || runDayKey !== dayKey || hasOwnDeliveryNotice || prevHadDeliveryNotice)
    ) {
      flushErrors();
    }

    errorRun.push({
      id: message.id,
      text: message.text || message.reasoning || "",
      error: true,
      createdAt: message.createdAt,
      message,
      index,
    });
    runDayKey = dayKey;
  }

  flushErrors();
  return out;
}
