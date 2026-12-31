import type { ChatMessage } from "../chat-types";

/**
 * Default number of trailing visible messages mounted initially for long sessions.
 * Keeps initial WebKit/WKWebView switch mount strictly O(viewport) even when an
 * older backend returns full history.
 */
export const TIMELINE_WINDOW_INITIAL_SIZE = 24;

/** Number of older messages prepended each time the user scrolls near top or clicks load-earlier. */
export const TIMELINE_WINDOW_EXPAND_STEP = 16;

/**
 * When jumping back to the bottom of a long session (with Find closed), re-trim
 * the mounted window back to the trailing slice once total messages exceed this threshold.
 */
export const TIMELINE_WINDOW_RETRIM_THRESHOLD = 48;

/** Trailing messages kept mounted inside a hidden pooled Keep-Alive timeline pane.
 * Matches TIMELINE_WINDOW_INITIAL_SIZE so hot switches between pooled chats perform
 * zero bubble unmount/remount or markdown re-parsing, while deeply expanded histories
 * still trim cleanly back to the tail window on leave. */
export const TIMELINE_POOL_HIDDEN_TRIM_SIZE = TIMELINE_WINDOW_INITIAL_SIZE;

/** Distance in px from the top of the scroll container that triggers automatic prepend (~1.2 viewports ahead so upward flicks never hit a wall). */
export const TIMELINE_WINDOW_TOP_TRIGGER_PX = 960;

/**
 * Compute a stable key identifying the conversation currently displayed in the timeline.
 * Changing sessions resets the window back to the trailing slice; appending new messages
 * to the same session preserves the user's current history scroll window.
 */
export function computeSessionWindowKey(messages: readonly ChatMessage[]): string {
  return messages[0]?.id ?? "";
}

export function computeInitialWindowStart(
  total: number,
  initialSize = TIMELINE_WINDOW_INITIAL_SIZE,
): number {
  const safeTotal = Math.max(0, total);
  const safeSize = Math.max(1, initialSize);
  return Math.max(0, safeTotal - safeSize);
}

export function clampWindowStart(
  windowStart: number,
  total: number,
  initialSize = TIMELINE_WINDOW_INITIAL_SIZE,
): number {
  const safeTotal = Math.max(0, total);
  const safeSize = Math.max(1, initialSize);
  if (safeTotal <= safeSize) return 0;
  if (!Number.isFinite(windowStart) || windowStart < 0) return 0;
  if (windowStart >= safeTotal) return Math.max(0, safeTotal - safeSize);
  return Math.floor(windowStart);
}

export function expandWindowByStep(
  windowStart: number,
  step = TIMELINE_WINDOW_EXPAND_STEP,
): number {
  const safeStep = Math.max(1, step);
  return Math.max(0, Math.floor(windowStart) - safeStep);
}

export function expandWindowToIncludeIndex(
  windowStart: number,
  targetIndex: number,
  buffer = 8,
): number {
  if (targetIndex < 0 || targetIndex >= windowStart) {
    return Math.max(0, Math.floor(windowStart));
  }
  return Math.max(0, Math.floor(targetIndex) - Math.max(0, buffer));
}

export function shouldRetrimOnReturnToLatest(
  total: number,
  windowStart: number,
  findOpen: boolean,
  initialSize = TIMELINE_WINDOW_INITIAL_SIZE,
  retrimThreshold = TIMELINE_WINDOW_RETRIM_THRESHOLD,
): boolean {
  if (findOpen) return false;
  const effectiveThreshold = Math.max(retrimThreshold, initialSize + 1);
  if (total < effectiveThreshold) return false;
  return windowStart < computeInitialWindowStart(total, initialSize);
}

export function messageMatchesFindQuery(
  message: ChatMessage,
  normalizedQueryLower: string,
): boolean {
  if (!normalizedQueryLower) return false;
  if (message.text && message.text.toLowerCase().includes(normalizedQueryLower)) {
    return true;
  }
  if (message.reasoning && message.reasoning.toLowerCase().includes(normalizedQueryLower)) {
    return true;
  }
  if (message.blocks?.length) {
    for (const block of message.blocks) {
      if (
        (block.type === "text" ||
          block.type === "reasoning" ||
          block.type === "steer" ||
          block.type === "moa_reference") &&
        block.text.toLowerCase().includes(normalizedQueryLower)
      ) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Scan unmounted earlier messages (`0 .. windowStart - 1`) in JS so in-chat Find (⌘F)
 * automatically expands the window down to the earliest hidden match and never misses
 * matches outside the currently mounted DOM slice.
 */
export function findEarliestHiddenMatchIndex(
  messages: readonly ChatMessage[],
  windowStart: number,
  query: string,
): number {
  const normalized = query.trim().toLowerCase();
  if (!normalized || windowStart <= 0) return -1;
  const upper = Math.min(windowStart, messages.length);
  for (let i = 0; i < upper; i += 1) {
    if (messageMatchesFindQuery(messages[i]!, normalized)) {
      return i;
    }
  }
  return -1;
}

export interface PrependScrollAnchor {
  scrollHeight: number;
  scrollTop: number;
  liveScrollTop: number;
  anchorId: string | null;
  anchorViewportTop: number;
  detach: boolean;
}

function escapeMessageIdAttr(value: string): string {
  return typeof CSS !== "undefined" && typeof CSS.escape === "function"
    ? CSS.escape(value)
    : value.replace(/["\\]/g, "\\$&");
}

/**
 * Snapshot the first visible message node and its viewport-relative offset before
 * prepending older messages. Uses O(log N) binary search over mounted timeline items.
 */
export function capturePrependAnchor(
  container: HTMLElement,
  content: HTMLElement | null,
  detach: boolean,
): PrependScrollAnchor {
  const scrollHeight = container.scrollHeight;
  const scrollTop = container.scrollTop;
  let anchorId: string | null = null;
  let anchorViewportTop = 0;

  if (content) {
    const containerRect = container.getBoundingClientRect();
    if (containerRect.height > 0) {
      const items = content.querySelectorAll<HTMLElement>('[data-part="timeline-item"][data-message-id]');
      if (items.length > 0) {
        let lo = 0;
        let hi = items.length;
        while (lo < hi) {
          const mid = (lo + hi) >>> 1;
          if (items[mid]!.getBoundingClientRect().bottom <= containerRect.top) {
            lo = mid + 1;
          } else {
            hi = mid;
          }
        }
        const candidate = items[lo] ?? items[0];
        if (candidate?.dataset.messageId) {
          anchorId = candidate.dataset.messageId;
          anchorViewportTop = candidate.getBoundingClientRect().top - containerRect.top;
        }
      }
    }
  }

  return { scrollHeight, scrollTop, liveScrollTop: scrollTop, anchorId, anchorViewportTop, detach };
}

/**
 * Compute the compensated scrollTop after prepending older messages so the user's
 * live in-flight scroll position is preserved (no snap-back, immune to double-shift).
 * Returns `null` when the container has not grown or drift is already <= 0.5px.
 */
export function computePrependScrollTarget(
  container: HTMLElement,
  content: HTMLElement | null,
  restore: PrependScrollAnchor,
): { nextScrollTop: number; resolved: boolean } | null {
  const deltaHeight = container.scrollHeight - restore.scrollHeight;
  if (restore.anchorId && content) {
    const containerRect = container.getBoundingClientRect();
    if (containerRect.height > 0) {
      const anchorEl = content.querySelector<HTMLElement>(
        `[data-part="timeline-item"][data-message-id="${escapeMessageIdAttr(restore.anchorId)}"]`,
      );
      if (anchorEl) {
        const expectedViewportTop = restore.anchorViewportTop - (restore.liveScrollTop - restore.scrollTop);
        const actualViewportTop = anchorEl.getBoundingClientRect().top - containerRect.top;
        const drift = actualViewportTop - expectedViewportTop;
        if (Math.abs(drift) > 0.5) {
          return { nextScrollTop: Math.max(0, container.scrollTop + drift), resolved: true };
        }
        if (deltaHeight > 0) {
          return { nextScrollTop: container.scrollTop, resolved: true };
        }
      }
    }
  }
  if (deltaHeight > 0) {
    return { nextScrollTop: Math.max(0, restore.liveScrollTop + deltaHeight), resolved: true };
  }
  return null;
}
