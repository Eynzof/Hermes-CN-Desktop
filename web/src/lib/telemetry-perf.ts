// Device-wide, bounded deltas. The hot path never reads or writes the
// serialized histograms. Only the consent gate is consulted on every sample.
import {
  canRecordTelemetry, getTelemetryToggleEpoch, isTelemetryEnvironmentSuppressed,
  safeAddDocumentListener, safeAddWindowListener, safeUiStoreGeneration,
} from "./telemetry-gate";
import {
  addPerfSample, mergePerf, normalizePerfApiScope, type PerfId, type PerfMetric,
} from "./telemetry-perf-contract";
import { updateGlobalV3State } from "./telemetry-store";

export { B_STARTUP, B_UI, B_MEM, bucketIndex, normalizePerfApiScope, PERF_METRICS } from "./telemetry-perf-contract";

// Even a developer endpoint must not opt a QA or dev build into perf sampling.
export function canRecordPerf(): boolean {
  return canRecordTelemetry() && (!import.meta.env.VITE_HERMES_TELEMETRY_URL ||
    !isTelemetryEnvironmentSuppressed({ telemetryUrlOverride: "" }));
}

let dirty: PerfMetric[] = [];
let epoch = -1;
let generation = -1;
let timer: ReturnType<typeof setTimeout> | undefined;
let windowFlush = false;
let visibilityFlush = false;

export function clearPerfTelemetryState(): void {
  clearTimeout(timer);
  timer = undefined;
  dirty = [];
  epoch = getTelemetryToggleEpoch();
  generation = safeUiStoreGeneration();
}

function checkGeneration(): void {
  if (epoch !== getTelemetryToggleEpoch() || generation !== safeUiStoreGeneration()) {
    clearPerfTelemetryState();
  }
}

export function flushPerfTelemetryBucket(now = Date.now()): void {
  clearTimeout(timer);
  timer = undefined;
  try {
    checkGeneration();
    if (!dirty.length || !canRecordPerf()) return;
    const deltas = dirty;
    dirty = [];
    const wrote = updateGlobalV3State(current => ({
      ...current, perf: mergePerf(current.perf, deltas),
    }), now);
    if (!wrote) dirty = mergePerf(dirty, deltas);
  } catch { /* optional telemetry */ }
}

const flush = () => flushPerfTelemetryBucket();
const flushOnHide = () => { if (document.visibilityState === "hidden") flush(); };

export function recordPerf(m: PerfId, s: string, value: number): void {
  try {
    if (!canRecordPerf()) return;
    checkGeneration();
    addPerfSample(dirty, m, s, value);
    if (!dirty.length || timer !== undefined) return;
    if (!windowFlush) windowFlush = safeAddWindowListener("pagehide", flush);
    if (!visibilityFlush) visibilityFlush = safeAddDocumentListener("visibilitychange", flushOnHide);
    timer = setTimeout(flush, 60_000);
  } catch { /* optional telemetry */ }
}

// In-flight requests must not carry timings across a consent change.
export function startPerfTimer(m: PerfId, s: string): (() => void) | undefined {
  if (!canRecordPerf()) return;
  const start = performance.now();
  const startEpoch = getTelemetryToggleEpoch();
  const gen = safeUiStoreGeneration();
  return () => {
    if (startEpoch === getTelemetryToggleEpoch() && gen === safeUiStoreGeneration()) {
      recordPerf(m, s, performance.now() - start);
    }
  };
}

export async function measurePerfRequest<T>(
  path: string, signal: AbortSignal | null | undefined, request: () => Promise<T>,
): Promise<T> {
  const finish = startPerfTimer("api_latency_ms", normalizePerfApiScope(path));
  if (!finish) return request();
  try {
    const result = await request();
    if (!signal?.aborted) finish();
    return result;
  } catch (error) {
    if (!signal?.aborted && (error as { name?: string } | null)?.name !== "AbortError") finish();
    throw error;
  }
}
