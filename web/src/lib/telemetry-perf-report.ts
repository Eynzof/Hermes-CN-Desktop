import { getTelemetryToggleEpoch, safeReadUiValue, safeUiStoreGeneration } from "./telemetry-gate";
import { canRecordPerf, flushPerfTelemetryBucket } from "./telemetry-perf";
import {
  mergePerf, validatePendingPerfBatch, type PerfMetric, type StoredPendingPerfBatch,
} from "./telemetry-perf-contract";
import {
  buildPerfTelemetryPayload, type PerfDailyTelemetryPayload,
} from "./telemetry-payloads";
import {
  canonicalJsonStringify, computeNextRetryState, hasRawPendingField, isRetryBlocked,
  randomBatchId, readGlobalV3State, scrubDisabledOrLegacyTelemetryStorage,
  telemetryMonthlyId, telemetryUtcDay, updateGlobalV3State, updateGlobalV3StateDurable,
  USAGE_MIN_ALLOWED_KEY,
} from "./telemetry-store";

interface Pipeline {
  interval: number;
  floor: (now: number) => number;
  measure: (payload: PerfDailyTelemetryPayload) => { hash: string };
  post: (payload: PerfDailyTelemetryPayload) => Promise<void>;
}

let inFlight: Promise<boolean> | undefined;

export function sendPerfDaily(now: number, pipeline: Pipeline): Promise<boolean> {
  return inFlight ??= send(now, pipeline).catch(() => false).finally(() => { inFlight = undefined; });
}

async function send(now: number, pipeline: Pipeline): Promise<boolean> {
  const entered = Date.now();
  scrubDisabledOrLegacyTelemetryStorage();
  if (!canRecordPerf()) return false;
  const epoch = getTelemetryToggleEpoch();
  const gen = safeUiStoreGeneration();
  const floor = pipeline.floor(now);
  const current = () => canRecordPerf() && epoch === getTelemetryToggleEpoch() &&
    gen === safeUiStoreGeneration() && safeReadUiValue<unknown>(USAGE_MIN_ALLOWED_KEY, null) === floor;

  flushPerfTelemetryBucket(now);
  const state = readGlobalV3State(now);
  const since = Math.max(floor, state.perfLastSentAt ?? 0);
  const bounds = { minAllowedMs: since, maxEndMs: now + pipeline.interval };
  let pending = validatePendingPerfBatch(state.perfPending, bounds);
  if (!pending && hasRawPendingField("perfPending")) {
    updateGlobalV3State(({ perfPending, perfRetry, ...rest }) => rest, now);
    return false;
  }
  if (state.perfLastReceiptUtcDay === telemetryUtcDay(now) || isRetryBlocked(state.perfRetry, now)) return false;
  if (!pending && (now - since < pipeline.interval || !state.perf?.length)) return false;

  // On a 413, keep the high-frequency half after the shared cooldown. Fold
  // omitted rows back into the next window. A rejected singleton cannot shrink.
  const previousId = pending?.batchId;
  const compact = pending && state.perfRetry?.oversizeHash;
  const omitted: PerfMetric[] = [];
  if (compact && pending) {
    const sorted = [...pending.metrics].sort((a, b) => b.n - a.n);
    if (sorted.length === 1) {
      await updateGlobalV3StateDurable(({ perfPending, perfRetry, ...rest }) => rest, now);
      return false;
    }
    omitted.push(...sorted.splice(Math.ceil(sorted.length / 2)));
    pending = { ...pending, metrics: sorted, batchId: randomBatchId() };
  }

  // Re-commit even an existing candidate before retrying. The UI cache can
  // contain a failed native write. Hold no storage lock across the network.
  const candidate: StoredPendingPerfBatch = pending ?? {
    periodStartMs: since, periodEndMs: now, batchId: randomBatchId(), metrics: state.perf!,
  };
  const durable = await updateGlobalV3StateDurable(next => {
    if (next.perfPending?.batchId !== previousId) return next;
    const { perfRetry, perf, ...rest } = next;
    return {
      ...rest, perfPending: candidate,
      ...(previousId ? { perf: mergePerf(perf, omitted) } : {}),
    };
  }, now);
  if (!durable || !current()) return false;
  const saved = validatePendingPerfBatch(readGlobalV3State(now).perfPending, bounds);
  if (!saved || canonicalJsonStringify(saved) !== canonicalJsonStringify(candidate)) return false;

  const payload = buildPerfTelemetryPayload(telemetryMonthlyId(now), saved);
  if (!payload || !current()) return false;
  const { hash } = pipeline.measure(payload);
  try {
    await pipeline.post(payload);
  } catch (error) {
    if (current()) {
      updateGlobalV3State(next => next.perfPending?.batchId !== saved.batchId ? next : {
        ...next, perfRetry: computeNextRetryState(state.perfRetry, error, now, hash),
      }, now);
    }
    return false;
  }
  if (!current()) return false;
  const receipt = now + Math.max(0, Date.now() - entered);
  let matched = false;
  const acknowledged = await updateGlobalV3StateDurable(next => {
    if (next.perfPending?.batchId !== saved.batchId) return next;
    matched = true;
    const { perfPending, perfRetry, ...rest } = next;
    return {
      ...rest, perfLastSentAt: saved.periodEndMs,
      perfLastReceiptUtcDay: telemetryUtcDay(receipt),
    };
  }, receipt);
  return acknowledged && matched && current();
}
