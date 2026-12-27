import type { SessionSummary } from "@hermes/protocol";
import { lastActivitySec } from "@/lib/sidebar-session-lists";

const DAY_MS = 86_400_000;

const ZH_WEEKDAYS = [
  "星期日",
  "星期一",
  "星期二",
  "星期三",
  "星期四",
  "星期五",
  "星期六",
] as const;

export interface RecentDayBreak {
  /** Zero-based index inside the `recent` session array where this time bucket begins. */
  index: number;
  /** Localized day bucket label aligned 1:1 with Monoid (`昨天`, `星期四`, `12月18日`, ...). */
  label: string;
  /** Calendar day distance from `now` (`0` = today, `1` = yesterday, ...). */
  daysAgo: number;
}

/**
 * Local calendar day ordinal using UTC midnight of the local (Y, M, D) tuple
 * so DST transitions never shift calendar day differences.
 */
export function localCalendarDayOrdinal(date: Date): number {
  return Math.floor(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY_MS);
}

/**
 * Format a calendar day bucket label matching Monoid's `format_day_label`
 * (`pion/client-core/packages/views/src/format_view.pion`):
 * - `diff <= 0` -> `今天`
 * - `diff === 1` -> `昨天`
 * - `2 <= diff < 7` -> `星期日` .. `星期六`
 * - `diff >= 7` -> `{M}月{D}日`
 */
export function formatRecentDayBucketLabel(timestampMs: number, now: Date): {
  label: string;
  daysAgo: number;
} {
  if (!Number.isFinite(timestampMs) || timestampMs <= 0) {
    return { label: "今天", daysAgo: 0 };
  }
  const target = new Date(timestampMs);
  const diff = localCalendarDayOrdinal(now) - localCalendarDayOrdinal(target);
  if (diff <= 0) {
    return { label: "今天", daysAgo: 0 };
  }
  if (diff === 1) {
    return { label: "昨天", daysAgo: 1 };
  }
  if (diff < 7) {
    return { label: ZH_WEEKDAYS[target.getDay()] ?? "星期日", daysAgo: diff };
  }
  return {
    label: `${target.getMonth() + 1}月${target.getDate()}日`,
    daysAgo: diff,
  };
}

/**
 * Compute lightweight day sub-headings for ungrouped "最近对话" sessions, aligned 1:1
 * with Monoid's `chats_groups.pion` (`day_breaks`):
 * - Emits a heading at each index where the local calendar day changes;
 * - Omits the `今天` heading when today starts at index 0 (newest sessions sit cleanly
 *   directly under "最近对话");
 * - Preserves `昨天` / weekday / `M月D日` even at index 0 so older sessions are clearly
 *   signposted for easy archiving.
 */
export function computeRecentDayBreaks(
  sessions: readonly SessionSummary[],
  now: Date,
): Map<number, RecentDayBreak> {
  const breaks = new Map<number, RecentDayBreak>();
  let lastBucketKey: string | null = null;

  for (let i = 0; i < sessions.length; i += 1) {
    const sess = sessions[i];
    const tsMs = lastActivitySec(sess) * 1000;
    const { label, daysAgo } = formatRecentDayBucketLabel(tsMs, now);
    const bucketKey = `${daysAgo}:${label}`;
    if (bucketKey === lastBucketKey) continue;
    lastBucketKey = bucketKey;

    if (i === 0 && daysAgo <= 0) {
      continue;
    }
    breaks.set(i, { index: i, label, daysAgo });
  }

  return breaks;
}
