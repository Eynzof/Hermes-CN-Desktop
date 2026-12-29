import { useQuery } from "@tanstack/react-query";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { getUiTurnStatsWindow, type UiTurnStats } from "@/lib/ui-store";
import {
  computeMedian,
  extractTurnStatTimestampMs,
  extractTurnStatTokPerSec,
  formatCompactTokPerSec,
} from "@/components/analytics/speed-buckets";

export {
  computeMedian,
  extractTurnStatTimestampMs,
  extractTurnStatTokPerSec,
  formatCompactTokPerSec,
};

export const MODEL_SPEED_STALE_TIME_MS = 120_000;
export const MODEL_SPEED_24H_WINDOW_MS = 24 * 60 * 60 * 1000;
export const MODEL_SPEED_7D_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
export const MODEL_SPEED_MIN_SAMPLES_7D = 2;

export interface ModelSpeedSummary {
  key: string;
  provider: string;
  model: string;
  medianTokPerSec: number;
  medianTtftMs: number | null;
  /** Number of valid speed samples used for the reported median. */
  sampleCount: number;
  /** Total valid speed samples recorded within the last 7 days. */
  samples7d: number;
  /** Whether the median was computed strictly from the last 24h or fell back to 7d. */
  window: "24h" | "7d";
}

export function normalizeModelSpeedKey(provider: string | undefined, model: string | undefined): string {
  const cleanProvider = (provider ?? "").trim().toLowerCase() || "unknown";
  const cleanModel = (model ?? "").trim();
  return `${cleanProvider}:${cleanModel}`;
}

/**
 * Compute per-(provider, model) median `tok/s` and `TTFT` from persisted `UiTurnStats`.
 * Only returns entries with at least 2 valid samples within the last 7 days to avoid
 * single-turn noise; uses the last 24h median whenever 24h has >= 1 valid sample
 * (and 7d total >= 2), otherwise falls back to the 7d median.
 */
export function aggregateRecentModelSpeeds(
  rows: readonly UiTurnStats[],
  nowMs = Date.now(),
): Map<string, ModelSpeedSummary> {
  const cutoff7d = nowMs - MODEL_SPEED_7D_WINDOW_MS;
  const cutoff24h = nowMs - MODEL_SPEED_24H_WINDOW_MS;

  interface BucketAcc {
    provider: string;
    model: string;
    tps7d: number[];
    ttft7d: number[];
    tps24h: number[];
    ttft24h: number[];
  }

  const byKey = new Map<string, BucketAcc>();

  for (const row of rows) {
    const model = row.model?.trim();
    if (!model) continue;
    const tps = extractTurnStatTokPerSec(row);
    if (tps === null) continue;
    const ts = extractTurnStatTimestampMs(row);
    if (ts === null || ts < cutoff7d) continue;

    const provider = row.provider?.trim().toLowerCase() || "unknown";
    const key = `${provider}:${model}`;
    let acc = byKey.get(key);
    if (!acc) {
      acc = { provider, model, tps7d: [], ttft7d: [], tps24h: [], ttft24h: [] };
      byKey.set(key, acc);
    }

    const ttft =
      typeof row.ttftMs === "number" && Number.isFinite(row.ttftMs) && row.ttftMs >= 0
        ? row.ttftMs
        : null;

    acc.tps7d.push(tps);
    if (ttft !== null) acc.ttft7d.push(ttft);

    if (ts >= cutoff24h) {
      acc.tps24h.push(tps);
      if (ttft !== null) acc.ttft24h.push(ttft);
    }
  }

  const out = new Map<string, ModelSpeedSummary>();
  for (const [key, acc] of byKey) {
    if (acc.tps7d.length < MODEL_SPEED_MIN_SAMPLES_7D) continue;
    const use24h = acc.tps24h.length >= MODEL_SPEED_MIN_SAMPLES_7D;
    const tpsPool = use24h ? acc.tps24h : acc.tps7d;
    const ttftPool = use24h && acc.ttft24h.length > 0 ? acc.ttft24h : acc.ttft7d;
    const medianTokPerSec = computeMedian(tpsPool);
    if (medianTokPerSec === null) continue;
    out.set(key, {
      key,
      provider: acc.provider,
      model: acc.model,
      medianTokPerSec,
      medianTtftMs: computeMedian(ttftPool),
      sampleCount: tpsPool.length,
      samples7d: acc.tps7d.length,
      window: use24h ? "24h" : "7d",
    });
  }

  return out;
}

export function lookupModelSpeed(
  speeds: ReadonlyMap<string, ModelSpeedSummary> | undefined,
  provider: string | undefined,
  model: string | undefined,
): ModelSpeedSummary | undefined {
  if (!speeds || speeds.size === 0 || !model?.trim()) return undefined;
  const exact = speeds.get(normalizeModelSpeedKey(provider, model));
  if (exact) return exact;
  return undefined;
}

export function recentModelSpeedsQueryKey(profile: string | null | undefined) {
  return ["ui-turn-stats", "recent-model-speeds", profile?.trim() || "default", "7d"] as const;
}

export function useRecentModelSpeeds(enabled = true) {
  const profile = useActiveProfileName();
  return useQuery<Map<string, ModelSpeedSummary>>({
    queryKey: recentModelSpeedsQueryKey(profile),
    queryFn: async () => {
      const nowMs = Date.now();
      const rows = await getUiTurnStatsWindow({
        sinceMs: nowMs - MODEL_SPEED_7D_WINDOW_MS,
        limit: 5_000,
      });
      return aggregateRecentModelSpeeds(rows, nowMs);
    },
    enabled,
    staleTime: MODEL_SPEED_STALE_TIME_MS,
    refetchOnWindowFocus: false,
  });
}
