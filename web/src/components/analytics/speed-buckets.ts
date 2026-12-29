import type { UiTurnStats } from "@/lib/ui-store";

export function extractTurnStatTimestampMs(stat: UiTurnStats): number | null {
  const candidates = [stat.completedAt, stat.createdAt, stat.startedAt];
  for (const raw of candidates) {
    if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
      return raw;
    }
  }
  return null;
}

export function extractTurnStatTokPerSec(stat: UiTurnStats): number | null {
  const directOutput =
    typeof stat.tokensOutput === "number" && Number.isFinite(stat.tokensOutput) && stat.tokensOutput > 0
      ? stat.tokensOutput
      : 0;
  const fallbackOutput =
    directOutput > 0
      ? directOutput
      : typeof stat.tokensTotal === "number" &&
          Number.isFinite(stat.tokensTotal) &&
          typeof stat.tokensInput === "number" &&
          Number.isFinite(stat.tokensInput)
        ? Math.max(0, stat.tokensTotal - stat.tokensInput)
        : 0;
  if (fallbackOutput <= 0) return null;

  let durationMs =
    typeof stat.durationMs === "number" && Number.isFinite(stat.durationMs) && stat.durationMs > 0
      ? stat.durationMs
      : null;
  if (
    durationMs === null &&
    typeof stat.completedAt === "number" &&
    typeof stat.startedAt === "number" &&
    Number.isFinite(stat.completedAt) &&
    Number.isFinite(stat.startedAt) &&
    stat.completedAt > stat.startedAt
  ) {
    durationMs = stat.completedAt - stat.startedAt;
  }
  if (!durationMs || durationMs <= 0) return null;

  const tps = fallbackOutput / (durationMs / 1000);
  return Number.isFinite(tps) && tps > 0 ? tps : null;
}

export function computeMedian(values: readonly number[]): number | null {
  const sorted = values
    .filter((value) => Number.isFinite(value))
    .sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return sorted[mid] ?? null;
  }
  return ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
}

/**
 * Compact speed label (`H247` / 0.4):
 * `< 10` shows one decimal (`6.4 tok/s`), `>= 10` shows integer (`58 tok/s`).
 */
export function formatCompactTokPerSec(tokPerSec: number): string {
  if (!Number.isFinite(tokPerSec) || tokPerSec <= 0) return "";
  return tokPerSec < 10 ? `${tokPerSec.toFixed(1)} tok/s` : `${Math.round(tokPerSec)} tok/s`;
}

export type SpeedTrendWindow = "6h" | "24h" | "7d";

export interface SpeedTrendWindowSpec {
  id: SpeedTrendWindow;
  label: string;
  totalMs: number;
  bucketCount: number;
  stepMs: number;
}

export const SPEED_TREND_WINDOWS: readonly SpeedTrendWindowSpec[] = [
  {
    id: "6h",
    label: "6h",
    totalMs: 6 * 3_600_000,
    bucketCount: 24,
    stepMs: 15 * 60_000,
  },
  {
    id: "24h",
    label: "24h",
    totalMs: 24 * 3_600_000,
    bucketCount: 24,
    stepMs: 60 * 60_000,
  },
  {
    id: "7d",
    label: "7d",
    totalMs: 7 * 24 * 3_600_000,
    bucketCount: 28,
    stepMs: 6 * 3_600_000,
  },
];

export interface SpeedBucketPoint {
  index: number;
  startMs: number;
  endMs: number;
  axisLabel: string;
  rangeLabel: string;
  /** Median tok/s in this bucket, or `null` when no samples exist (NEVER 0). */
  medianTokPerSec: number | null;
  sampleCount: number;
}

export interface SpeedModelOption {
  key: string;
  provider: string;
  model: string;
  label: string;
  sampleCount: number;
}

export interface SpeedTrendSeries {
  window: SpeedTrendWindow;
  buckets: SpeedBucketPoint[];
  /** Contiguous non-null runs of buckets; empty buckets break the line instead of bridging or plotting 0. */
  segments: SpeedBucketPoint[][];
  sampleCount: number;
  overallMedianTokPerSec: number | null;
  maxTokPerSec: number;
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function formatAxisTick(ms: number, window: SpeedTrendWindow): string {
  const d = new Date(ms);
  const hh = pad2(d.getHours());
  const mm = pad2(d.getMinutes());
  if (window === "6h" || window === "24h") {
    return `${hh}:${mm}`;
  }
  const month = pad2(d.getMonth() + 1);
  const day = pad2(d.getDate());
  return `${month}-${day}`;
}

function formatBucketRange(startMs: number, endMs: number): string {
  const s = new Date(startMs);
  const e = new Date(endMs);
  const sTime = `${pad2(s.getHours())}:${pad2(s.getMinutes())}`;
  const eTime = `${pad2(e.getHours())}:${pad2(e.getMinutes())}`;
  const sDate = `${pad2(s.getMonth() + 1)}-${pad2(s.getDate())}`;
  const eDate = `${pad2(e.getMonth() + 1)}-${pad2(e.getDate())}`;
  if (sDate !== eDate) {
    return `${sDate} ${sTime}–${eDate} ${eTime}`;
  }
  return `${sDate} ${sTime}–${eTime}`;
}

export function extractSpeedModelOptions(
  rows: readonly UiTurnStats[],
  nowMs = Date.now(),
): SpeedModelOption[] {
  const cutoff7d = nowMs - 7 * 24 * 3_600_000;
  const counts = new Map<string, { provider: string; model: string; count: number }>();

  for (const row of rows) {
    const model = row.model?.trim();
    if (!model) continue;
    const tps = extractTurnStatTokPerSec(row);
    if (tps === null) continue;
    const ts = extractTurnStatTimestampMs(row);
    if (ts !== null && ts < cutoff7d) continue;
    const provider = row.provider?.trim() || "unknown";
    const key = `${provider.toLowerCase()}:${model}`;
    const existing = counts.get(key);
    if (existing) existing.count += 1;
    else counts.set(key, { provider, model, count: 1 });
  }

  return Array.from(counts.entries())
    .map(([key, info]) => ({
      key,
      provider: info.provider,
      model: info.model,
      label: `${info.model} (${info.provider})`,
      sampleCount: info.count,
    }))
    .sort((a, b) => b.sampleCount - a.sampleCount || a.label.localeCompare(b.label));
}

/**
 * Split buckets into contiguous non-null runs so SVG polylines leave natural visual
 * gaps wherever buckets have zero samples (never drawing fake `0` or bridging gaps).
 */
export function buildGapPreservingSegments(buckets: readonly SpeedBucketPoint[]): SpeedBucketPoint[][] {
  const segments: SpeedBucketPoint[][] = [];
  let current: SpeedBucketPoint[] = [];
  for (const bucket of buckets) {
    if (bucket.medianTokPerSec === null) {
      if (current.length > 0) {
        segments.push(current);
        current = [];
      }
      continue;
    }
    current.push(bucket);
  }
  if (current.length > 0) {
    segments.push(current);
  }
  return segments;
}

export function buildSpeedTrendSeries(
  rows: readonly UiTurnStats[],
  window: SpeedTrendWindow,
  modelKey: string = "all",
  nowMs = Date.now(),
): SpeedTrendSeries {
  const spec = SPEED_TREND_WINDOWS.find((item) => item.id === window) ?? SPEED_TREND_WINDOWS[1]!;
  const endMs = nowMs;
  const startMs = endMs - spec.totalMs;

  const perBucket: number[][] = Array.from({ length: spec.bucketCount }, () => []);
  const allSamples: number[] = [];

  for (const row of rows) {
    const model = row.model?.trim();
    if (!model) continue;
    if (modelKey !== "all") {
      const provider = (row.provider?.trim() || "unknown").toLowerCase();
      if (`${provider}:${model}` !== modelKey) continue;
    }
    const tps = extractTurnStatTokPerSec(row);
    if (tps === null) continue;
    const ts = extractTurnStatTimestampMs(row);
    if (ts === null || ts < startMs || ts > endMs) continue;

    const rawIdx = Math.floor((ts - startMs) / spec.stepMs);
    const idx = Math.min(spec.bucketCount - 1, Math.max(0, rawIdx));
    perBucket[idx]!.push(tps);
    allSamples.push(tps);
  }

  const buckets: SpeedBucketPoint[] = perBucket.map((values, index) => {
    const bucketStart = startMs + index * spec.stepMs;
    const bucketEnd = bucketStart + spec.stepMs;
    return {
      index,
      startMs: bucketStart,
      endMs: bucketEnd,
      axisLabel: formatAxisTick(bucketStart, window),
      rangeLabel: formatBucketRange(bucketStart, bucketEnd),
      medianTokPerSec: values.length > 0 ? computeMedian(values) : null,
      sampleCount: values.length,
    };
  });

  const segments = buildGapPreservingSegments(buckets);
  const maxVal = buckets.reduce(
    (best, point) => (point.medianTokPerSec !== null && point.medianTokPerSec > best ? point.medianTokPerSec : best),
    0,
  );

  return {
    window,
    buckets,
    segments,
    sampleCount: allSamples.length,
    overallMedianTokPerSec: computeMedian(allSamples),
    maxTokPerSec: maxVal,
  };
}
