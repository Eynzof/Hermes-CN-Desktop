import { useQuery } from "@tanstack/react-query";
import { getUiTurnStatsWindow, type UiTurnStats } from "@/lib/ui-store";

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

export function normalizeModelSpeedKey(provider: string | undefined, model: string | undefined): string {
  const cleanProvider = (provider ?? "").trim().toLowerCase() || "unknown";
  const cleanModel = (model ?? "").trim();
  return `${cleanProvider}:${cleanModel}`;
}

/**
 * Compact speed label for model picker rows (`H247` / 0.4):
 * `< 10` shows one decimal (`6.4 tok/s`), `>= 10` shows integer (`58 tok/s`).
 */
export function formatCompactTokPerSec(tokPerSec: number): string {
  if (!Number.isFinite(tokPerSec) || tokPerSec <= 0) return "";
  return tokPerSec < 10 ? `${tokPerSec.toFixed(1)} tok/s` : `${Math.round(tokPerSec)} tok/s`;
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
    if (ts !== null && ts < cutoff7d) continue;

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

    if (ts === null || ts >= cutoff24h) {
      acc.tps24h.push(tps);
      if (ttft !== null) acc.ttft24h.push(ttft);
    }
  }

  const out = new Map<string, ModelSpeedSummary>();
  for (const [key, acc] of byKey) {
    if (acc.tps7d.length < MODEL_SPEED_MIN_SAMPLES_7D) continue;
    const use24h = acc.tps24h.length >= 1;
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

export function useRecentModelSpeeds(enabled = true) {
  return useQuery<Map<string, ModelSpeedSummary>>({
    queryKey: ["ui-turn-stats", "recent-model-speeds", "7d"],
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
