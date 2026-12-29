/**
 * Local-timezone timestamp formatters for rate-limit resets, wait anchors,
 * and settled decision rows (`H247` / 0.5, modeled after Monoid `0a1bd37a`).
 */

function pad2(value: number): string {
  return String(Math.max(0, Math.floor(value))).padStart(2, "0");
}

/**
 * Parse an epoch timestamp (seconds or milliseconds), ISO-8601 string, or `Date`
 * into Unix epoch milliseconds. Returns `null` for missing or invalid inputs.
 */
export function parseTimestampMs(
  input: number | string | Date | null | undefined,
): number | null {
  if (input === null || input === undefined) return null;
  if (input instanceof Date) {
    const ms = input.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof input === "number") {
    if (!Number.isFinite(input) || input <= 0) return null;
    // Unix seconds (< 1e11, roughly year 5138 in seconds) -> convert to ms.
    return input < 1e11 ? Math.round(input * 1000) : Math.round(input);
  }
  if (typeof input === "string") {
    const trimmed = input.trim();
    if (!trimmed) return null;
    if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
      const numeric = Number(trimmed);
      if (!Number.isFinite(numeric) || numeric <= 0) return null;
      return numeric < 1e11 ? Math.round(numeric * 1000) : Math.round(numeric);
    }
    const parsed = Date.parse(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/**
 * Check whether two timestamps fall on the same local calendar day.
 */
export function isSameLocalCalendarDay(aMs: number, bMs: number): boolean {
  const a = new Date(aMs);
  const b = new Date(bMs);
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

/**
 * Format an absolute reset timestamp in the viewer's local timezone:
 * - Same local calendar day: `HH:MM` (e.g. `14:30`)
 * - Different local calendar day: `MM-DD HH:MM` (e.g. `12-30 09:05`)
 */
export function formatLocalResetTime(
  target: number | string | Date | null | undefined,
  nowMs = Date.now(),
): string | null {
  const targetMs = parseTimestampMs(target);
  if (targetMs === null) return null;
  const d = new Date(targetMs);
  const hhmm = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  if (isSameLocalCalendarDay(targetMs, nowMs)) {
    return hhmm;
  }
  const mmdd = `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  return `${mmdd} ${hhmm}`;
}

/**
 * Format a compact cumulative wait clock (`M:SS`, or `H:MM:SS` once >= 1 hour).
 */
export function formatCumulativeWaitClock(elapsedMs: number): string {
  const totalSeconds = Math.max(0, Math.floor(elapsedMs / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) {
    return `${hours}:${pad2(minutes)}:${pad2(seconds)}`;
  }
  return `${minutes}:${pad2(seconds)}`;
}

/**
 * Format a long remaining countdown in natural Chinese (`15 分钟` / `2 小时 10 分钟` / `1 天 3 小时`).
 */
export function formatRemainingDurationZh(remainingSeconds: number): string {
  const clamped = Math.max(1, Math.ceil(remainingSeconds));
  if (clamped < 60) return `${clamped} 秒`;
  const totalMinutes = Math.ceil(clamped / 60);
  if (totalMinutes < 60) return `${totalMinutes} 分钟`;
  const totalHours = Math.floor(totalMinutes / 60);
  const remMinutes = totalMinutes % 60;
  if (totalHours < 24) {
    return remMinutes > 0 ? `${totalHours} 小时 ${remMinutes} 分钟` : `${totalHours} 小时`;
  }
  const days = Math.floor(totalHours / 24);
  const remHours = totalHours % 24;
  return remHours > 0 ? `${days} 天 ${remHours} 小时` : `${days} 天`;
}
