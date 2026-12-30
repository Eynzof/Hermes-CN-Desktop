// Schema v3 stability & update outcome local aggregation (`stability_daily` & `update_outcome`).
//
// Strict parity with `hermes-hub-infra/internal/telemetry/report.go` & `docs/PROTOCOL.md`.
// Persists device-wide inside global `v3` storage, freezes pending batches durably
// before POST (R2 P1-4), records UTC receipt day on 200 (R2 P1-3), prioritizes
// explicit update check requests over stale targets (P2-6), and tracks window/document
// lifecycle listeners independently (P2-8).
import type { SoftwareUpdateComponent, SoftwareUpdateState } from "@hermes/protocol";
import {
  STABILITY_ERROR_CODES,
  UPDATE_ERROR_CODES,
  VALID_STABILITY_CATEGORIES,
  type StabilityCategory,
} from "./telemetry-catalog";
import {
  canRecordTelemetry,
  getTelemetryToggleEpoch,
  safeAddDocumentListener,
  safeAddWindowListener,
  safeSubscribeUiStore,
  safeUiStoreGeneration,
  subscribeTelemetryGateChange,
} from "./telemetry-gate";
import {
  clearPendingBatchUnpersisted,
  isPlausibleTimestamp,
  LEGACY_STABILITY_BUCKET_KEY,
  LEGACY_STABILITY_LAST_REPORTED_KEY,
  markPendingBatchUnpersisted,
  randomBatchId,
  readGlobalV3State,
  telemetryUtcDay,
  updateGlobalV3State,
  updateGlobalV3StateDurable,
  type StoredPendingStabilityBatch,
  type StoredStabilityBucket,
} from "./telemetry-store";

export { STABILITY_ERROR_CODES, UPDATE_ERROR_CODES, type StabilityCategory };

/** Legacy per-profile keys retained only as exported references / cleanup targets. */
export const TELEMETRY_STABILITY_BUCKET_KEY = LEGACY_STABILITY_BUCKET_KEY;
export const TELEMETRY_STABILITY_LAST_REPORTED_KEY = LEGACY_STABILITY_LAST_REPORTED_KEY;
export const TELEMETRY_STABILITY_FLUSH_INTERVAL_MS = 60_000;
export const MAX_STABILITY_BUCKETS = 16;
export const MAX_STABILITY_COUNT = 9_999;

export type UpdateOutcomeComponent = "shell" | "runtime" | "ui";
export type UpdateOutcomeStage = "check" | "download" | "verify" | "install";
export type UpdateOutcomeResult = "success" | "failed" | "fallback" | "cancelled";
export type UpdateMirrorSource = "cnb" | "r2" | "github" | "hub" | "unknown";

const CODE_PATTERN = /^[a-z0-9_]{1,48}$/;

export interface StabilityErrorBucket {
  category: StabilityCategory;
  error_code: string;
  count: number;
}

export interface UpdateOutcomeInput {
  component: UpdateOutcomeComponent;
  stage: UpdateOutcomeStage;
  outcome: UpdateOutcomeResult;
  mirrorSource?: string | null;
  durationMs: number;
  bytes: number;
  errorCode?: string | null;
}

function safeHostname(raw: string | undefined): string {
  if (!raw) return "";
  try {
    return new URL(raw).hostname.toLowerCase();
  } catch {
    return "";
  }
}

const OFFICIAL_HUB_HOST = __DESKTOP_IDENTITY__.communityFeaturesEnabled
  ? safeHostname(__DESKTOP_IDENTITY__.telemetryUrl)
  : "";
const OFFICIAL_R2_HOST = __DESKTOP_IDENTITY__.communityFeaturesEnabled
  ? safeHostname(__DESKTOP_IDENTITY__.downloadUrl || __DESKTOP_IDENTITY__.aboutUrl)
  : "";

export function sanitizeStabilityErrorCode(code: unknown): string {
  const normalized = typeof code === "string" ? code.trim().toLowerCase() : "";
  if (STABILITY_ERROR_CODES.has(normalized) && CODE_PATTERN.test(normalized)) {
    return normalized;
  }
  return "unknown_error";
}

export function sanitizeUpdateErrorCode(code: unknown): string | undefined {
  const normalized = typeof code === "string" ? code.trim().toLowerCase() : "";
  if (!normalized) return undefined;
  return UPDATE_ERROR_CODES.has(normalized) ? normalized : "update_unknown_error";
}

export function classifyFrontendBoundaryError(error: unknown): string {
  if (error instanceof Error) {
    const name = error.name || "";
    const msg = error.message || "";
    if (/chunk|loading css|dynamically imported module|failed to fetch/i.test(msg)) {
      return "chunk_load_error";
    }
    if (name === "TypeError") return "type_error";
    if (name === "RangeError") return "range_error";
    if (name === "ReferenceError") return "reference_error";
    if (name === "SyntaxError") return "syntax_error";
  }
  return "render_error";
}

export function classifyTurnError(message: unknown): string {
  const text = typeof message === "string" ? message.toLowerCase() : "";
  if (!text) return "turn_unknown_error";
  if (/429|rate.?limit|quota|too many requests/.test(text)) return "turn_rate_limit";
  if (/timeout|timed out|deadline/.test(text)) return "turn_timeout";
  if (/401|403|unauthor|api.?key|invalid.?token|auth/.test(text)) return "turn_auth_error";
  if (/context|token.?limit|maximum context|too long/.test(text)) return "turn_context_overflow";
  if (/network|econn|enotfound|fetch failed|disconnected|socket/.test(text)) return "turn_network_error";
  if (/500|502|503|504|overloaded|upstream|provider/.test(text)) return "turn_provider_error";
  return "turn_stream_error";
}

export function classifyMirrorSource(raw: unknown): UpdateMirrorSource {
  const value = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (!value) return "unknown";
  if (value.includes("cnb")) return "cnb";
  if (value.includes("r2") || value.includes("cloudflare") || (OFFICIAL_R2_HOST && value.includes(OFFICIAL_R2_HOST))) {
    return "r2";
  }
  if (value.includes("github")) return "github";
  if (value.includes("hub") || (OFFICIAL_HUB_HOST && value.includes(OFFICIAL_HUB_HOST))) {
    return "hub";
  }
  return "unknown";
}

export function classifyUpdateErrorCode(code: unknown, stage: UpdateOutcomeStage): string | undefined {
  const raw = typeof code === "string" ? code.trim().toLowerCase() : "";
  if (!raw) return undefined;
  if (raw === "bridge_error") return "update_bridge_error";
  if (raw === "draft_save_failed") return "update_draft_save_failed";
  if (raw.includes("verify") || raw.includes("sig") || raw.includes("hash") || raw.includes("sha256")) {
    return "update_verify_failed";
  }
  if (raw.includes("download") || raw.includes("network") || raw.includes("timeout")) {
    return "update_download_failed";
  }
  if (stage === "check") return "update_check_failed";
  if (stage === "download") return "update_download_failed";
  if (stage === "verify") return "update_verify_failed";
  if (stage === "install") return "update_install_failed";
  return "update_unknown_error";
}

function clampCount(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return 0;
  return Math.min(MAX_STABILITY_COUNT, Math.trunc(value));
}

function bucketKey(category: StabilityCategory, errorCode: string): string {
  return `${category}:${errorCode}`;
}

let dirtyDeltas = new Map<string, StabilityErrorBucket>();
let dirtyEpoch = -1;
let dirtyGeneration = -1;
let persistTimer: ReturnType<typeof setTimeout> | null = null;
let windowLifecycleInstalled = false;
let documentLifecycleInstalled = false;
let hydrationRecoveryInstalled = false;
/** Retryable copy of an uncommitted frozen delta so failed freezes survive profile reload (R3 P1-5). */
let uncommittedFrozen: {
  epoch: number;
  batch: StoredPendingStabilityBatch;
  dirtySnapshot: Map<string, StabilityErrorBucket>;
} | null = null;

function cancelPersistTimer(): void {
  if (persistTimer !== null) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
}

function ensureHydrationRecovery(): void {
  if (hydrationRecoveryInstalled) return;
  hydrationRecoveryInstalled = true;
  safeSubscribeUiStore(() => {
    if (uncommittedFrozen) syncDirtyState();
  });
}

function syncDirtyState(): void {
  const epoch = getTelemetryToggleEpoch();
  const gen = safeUiStoreGeneration();
  if (dirtyEpoch !== epoch) {
    cancelPersistTimer();
    dirtyDeltas.clear();
    uncommittedFrozen = null;
    dirtyEpoch = epoch;
    dirtyGeneration = gen;
    return;
  }
  if (dirtyGeneration !== gen) {
    cancelPersistTimer();
    dirtyDeltas.clear();
    dirtyGeneration = gen;
    if (uncommittedFrozen && uncommittedFrozen.epoch === epoch && canRecordTelemetry()) {
      const v3 = readGlobalV3State();
      const alreadyPersisted =
        v3.stabilityPending?.batchId === uncommittedFrozen.batch.batchId ||
        (typeof v3.stabilityLastSentAt === "number" && v3.stabilityLastSentAt >= uncommittedFrozen.batch.periodEndMs);
      if (!alreadyPersisted) {
        for (const [k, delta] of uncommittedFrozen.dirtySnapshot) {
          const cur = dirtyDeltas.get(k);
          dirtyDeltas.set(k, {
            category: delta.category,
            error_code: delta.error_code,
            count: clampCount((cur?.count ?? 0) + delta.count),
          });
        }
        if (dirtyDeltas.size > 0) schedulePersist();
      }
      uncommittedFrozen = null;
    }
  }
}

function parseStoredBuckets(raw: readonly StoredStabilityBucket[] | undefined): Map<string, StabilityErrorBucket> {
  const out = new Map<string, StabilityErrorBucket>();
  if (!Array.isArray(raw)) return out;
  for (const item of raw) {
    if (out.size >= MAX_STABILITY_BUCKETS) break;
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    if (typeof item.category !== "string" || !VALID_STABILITY_CATEGORIES.has(item.category)) continue;
    const category = item.category as StabilityCategory;
    const errorCode = sanitizeStabilityErrorCode(item.error_code);
    const count = clampCount(item.count);
    if (count < 1) continue;
    const key = bucketKey(category, errorCode);
    const prev = out.get(key);
    out.set(key, {
      category,
      error_code: errorCode,
      count: clampCount((prev?.count ?? 0) + count),
    });
  }
  return out;
}

function mergeWithDirtyDeltas(base: Map<string, StabilityErrorBucket>): Map<string, StabilityErrorBucket> {
  syncDirtyState();
  const merged = new Map<string, StabilityErrorBucket>();
  for (const [k, v] of base) merged.set(k, { ...v });
  for (const [k, delta] of dirtyDeltas) {
    const existing = merged.get(k);
    if (!existing && merged.size >= MAX_STABILITY_BUCKETS) continue;
    merged.set(k, {
      category: delta.category,
      error_code: delta.error_code,
      count: clampCount((existing?.count ?? 0) + delta.count),
    });
  }
  return merged;
}

function serializeBucketMap(map: ReadonlyMap<string, StabilityErrorBucket>): StabilityErrorBucket[] {
  return [...map.values()]
    .filter((entry) => entry.count >= 1)
    .sort((a, b) => b.count - a.count || a.category.localeCompare(b.category) || a.error_code.localeCompare(b.error_code))
    .slice(0, MAX_STABILITY_BUCKETS);
}

export function flushStabilityTelemetryBucket(now = Date.now()): void {
  cancelPersistTimer();
  try {
    syncDirtyState();
    if (!canRecordTelemetry()) return;
    if (dirtyDeltas.size === 0) {
      if (
        uncommittedFrozen &&
        uncommittedFrozen.epoch === getTelemetryToggleEpoch() &&
        readGlobalV3State(now).stabilityPending?.batchId === uncommittedFrozen.batch.batchId
      ) {
        updateGlobalV3State((current) => current, now);
      }
      return;
    }
    const snapshot = new Map(dirtyDeltas);
    const wrote = updateGlobalV3State((current) => {
      const base = parseStoredBuckets(current.stability);
      for (const [k, delta] of snapshot) {
        const existing = base.get(k);
        if (!existing && base.size >= MAX_STABILITY_BUCKETS) continue;
        base.set(k, {
          category: delta.category,
          error_code: delta.error_code,
          count: clampCount((existing?.count ?? 0) + delta.count),
        });
      }
      return { ...current, stability: serializeBucketMap(base) };
    }, now);
    if (wrote) dirtyDeltas.clear();
  } catch {}
}

const onWindowStabilityFlush = () => flushStabilityTelemetryBucket();
const onDocumentStabilityVisibilityFlush = () => {
  try {
    if (typeof document !== "undefined" && document.visibilityState === "hidden") {
      flushStabilityTelemetryBucket();
    }
  } catch {}
};

function ensureLifecycleFlush(): void {
  if (!windowLifecycleInstalled) {
    if (
      safeAddWindowListener("pagehide", onWindowStabilityFlush) &&
      safeAddWindowListener("beforeunload", onWindowStabilityFlush)
    ) {
      windowLifecycleInstalled = true;
    }
  }
  if (!documentLifecycleInstalled) {
    if (safeAddDocumentListener("visibilitychange", onDocumentStabilityVisibilityFlush)) {
      documentLifecycleInstalled = true;
    }
  }
}

function schedulePersist(): void {
  ensureLifecycleFlush();
  if (persistTimer !== null) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    flushStabilityTelemetryBucket();
  }, TELEMETRY_STABILITY_FLUSH_INTERVAL_MS);
}

export function recordStabilityError(category: StabilityCategory, errorCode: string): void {
  try {
    if (!VALID_STABILITY_CATEGORIES.has(category) || !canRecordTelemetry()) return;
    syncDirtyState();
    const safeCode = sanitizeStabilityErrorCode(errorCode);
    const key = bucketKey(category, safeCode);
    const combined = mergeWithDirtyDeltas(parseStoredBuckets(readGlobalV3State().stability));
    if (!combined.has(key) && combined.size >= MAX_STABILITY_BUCKETS) return;
    const prev = dirtyDeltas.get(key);
    dirtyDeltas.set(key, {
      category,
      error_code: safeCode,
      count: clampCount((prev?.count ?? 0) + 1),
    });
    schedulePersist();
  } catch {}
}

export function clearStabilityTelemetryState(): void {
  cancelPersistTimer();
  dirtyDeltas.clear();
  uncommittedFrozen = null;
  dirtyEpoch = getTelemetryToggleEpoch();
  dirtyGeneration = safeUiStoreGeneration();
  invalidateActiveUpdateStage();
}

export function snapshotStabilityErrorsForReport(): {
  errors: StabilityErrorBucket[];
  counts: Record<string, number>;
} {
  if (!canRecordTelemetry()) return { errors: [], counts: {} };
  const merged = mergeWithDirtyDeltas(parseStoredBuckets(readGlobalV3State().stability));
  const errors = serializeBucketMap(merged);
  const counts: Record<string, number> = {};
  for (const item of errors) {
    counts[bucketKey(item.category, item.error_code)] = item.count;
  }
  return { errors, counts };
}

/**
 * Durably freeze a bounded pending stability batch before POST (R2 P1-4, R3 P1-4/P1-5).
 * Always returns the ORIGINAL immutable candidate batch.
 */
export async function freezeStabilityPendingBatchDurable(input: {
  periodStartMs: number;
  periodEndMs: number;
  now: number;
}): Promise<{ batch: StoredPendingStabilityBatch; durable: boolean } | null> {
  if (!canRecordTelemetry()) return null;
  if (readGlobalV3State(input.now).stabilityPending) return null;

  syncDirtyState();
  const startEpoch = getTelemetryToggleEpoch();
  const { errors } = snapshotStabilityErrorsForReport();
  if (errors.length === 0) return null;
  const pendingDirty = new Map(dirtyDeltas);
  cancelPersistTimer();
  dirtyDeltas.clear();

  const batch: StoredPendingStabilityBatch = {
    batchId: randomBatchId(),
    periodStartMs: input.periodStartMs,
    periodEndMs: input.periodEndMs,
    errors: errors.map((e) => ({ ...e })),
  };

  markPendingBatchUnpersisted(batch.batchId);
  uncommittedFrozen = { epoch: startEpoch, batch, dirtySnapshot: pendingDirty };
  ensureHydrationRecovery();

  let wroteCandidate = false;
  const durable = await updateGlobalV3StateDurable((current) => {
    if (current.stabilityPending) return current;
    wroteCandidate = true;
    const live = parseStoredBuckets(current.stability);
    for (const [k, delta] of pendingDirty) {
      const existing = live.get(k);
      if (!existing && live.size >= MAX_STABILITY_BUCKETS) continue;
      live.set(k, {
        category: delta.category,
        error_code: delta.error_code,
        count: clampCount((existing?.count ?? 0) + delta.count),
      });
    }
    for (const item of batch.errors) {
      if (!VALID_STABILITY_CATEGORIES.has(item.category)) continue;
      const key = bucketKey(item.category as StabilityCategory, sanitizeStabilityErrorCode(item.error_code));
      const existing = live.get(key);
      if (!existing) continue;
      const remaining = existing.count - clampCount(item.count);
      if (remaining <= 0) live.delete(key);
      else live.set(key, { ...existing, count: remaining });
    }
    return { ...current, stability: serializeBucketMap(live), stabilityPending: batch };
  }, input.now);

  if (!wroteCandidate) {
    clearPendingBatchUnpersisted(batch.batchId);
    if (uncommittedFrozen?.batch.batchId === batch.batchId) uncommittedFrozen = null;
    if (startEpoch === getTelemetryToggleEpoch()) {
      for (const [k, delta] of pendingDirty) {
        const cur = dirtyDeltas.get(k);
        dirtyDeltas.set(k, {
          category: delta.category,
          error_code: delta.error_code,
          count: clampCount((cur?.count ?? 0) + delta.count),
        });
      }
      if (dirtyDeltas.size > 0) schedulePersist();
    }
    return null;
  }

  if (durable) {
    if (readGlobalV3State(input.now).stabilityPending?.batchId === batch.batchId) {
      clearPendingBatchUnpersisted(batch.batchId);
    }
    if (uncommittedFrozen?.batch.batchId === batch.batchId) uncommittedFrozen = null;
  } else if (startEpoch !== getTelemetryToggleEpoch()) {
    if (uncommittedFrozen?.batch.batchId === batch.batchId) uncommittedFrozen = null;
  }
  return { batch, durable };
}

export async function persistExistingStabilityPendingDurable(
  batch: StoredPendingStabilityBatch,
  now: number,
  clearRetry = false,
): Promise<boolean> {
  markPendingBatchUnpersisted(batch.batchId);
  let wrote = false;
  const durable = await updateGlobalV3StateDurable((current) => {
    if (current.stabilityPending && current.stabilityPending.batchId !== batch.batchId) return current;
    wrote = true;
    const { stabilityRetry: _r, ...rest } = current;
    return {
      ...(clearRetry ? rest : current),
      stabilityPending: batch,
    };
  }, now);
  if (durable && wrote) {
    if (readGlobalV3State(now).stabilityPending?.batchId === batch.batchId) {
      clearPendingBatchUnpersisted(batch.batchId);
    }
    if (uncommittedFrozen?.batch.batchId === batch.batchId) uncommittedFrozen = null;
  }
  return durable && wrote;
}

/**
 * Atomically replace or clear a 413-rejected stability pending batch while requeuing
 * omitted counts back into live storage (R3 P1-4, P2-3).
 */
export async function compactAndPersistStabilityPendingDurable(
  prevBatchId: string,
  compacted: StoredPendingStabilityBatch | null,
  omitted: readonly StoredStabilityBucket[],
  now: number,
): Promise<boolean> {
  if (compacted) markPendingBatchUnpersisted(compacted.batchId);
  let wrote = false;
  const durable = await updateGlobalV3StateDurable((current) => {
    if (!current.stabilityPending || current.stabilityPending.batchId !== prevBatchId) return current;
    wrote = true;
    const live = parseStoredBuckets(current.stability);
    for (const item of omitted) {
      if (!VALID_STABILITY_CATEGORIES.has(item.category)) continue;
      const category = item.category as StabilityCategory;
      const errorCode = sanitizeStabilityErrorCode(item.error_code);
      const count = clampCount(item.count);
      if (count < 1) continue;
      const key = bucketKey(category, errorCode);
      const existing = live.get(key);
      if (!existing && live.size >= MAX_STABILITY_BUCKETS) continue;
      live.set(key, { category, error_code: errorCode, count: clampCount((existing?.count ?? 0) + count) });
    }
    const { stabilityPending: _p, stabilityRetry: _r, ...rest } = current;
    return {
      ...rest,
      stability: serializeBucketMap(live),
      ...(compacted ? { stabilityPending: compacted } : {}),
    };
  }, now);
  if (durable && wrote) {
    clearPendingBatchUnpersisted(prevBatchId);
    if (uncommittedFrozen?.batch.batchId === prevBatchId) uncommittedFrozen = null;
    if (compacted && readGlobalV3State(now).stabilityPending?.batchId === compacted.batchId) {
      clearPendingBatchUnpersisted(compacted.batchId);
    }
  }
  return durable && wrote;
}

/** Discard a corrupt, empty, pre-consent, or unshrinkable stability batch WITHOUT advancing cursor. */
export function discardStabilityPendingBatch(now = Date.now()): void {
  updateGlobalV3State((current) => {
    const { stabilityPending: _p, stabilityRetry: _r, ...rest } = current;
    return rest;
  }, now);
}

export function acknowledgeStabilityPendingBatch(batchId: string, now = Date.now()): boolean {
  if (!canRecordTelemetry()) return false;
  let acked = false;
  updateGlobalV3State((current) => {
    const pending = current.stabilityPending;
    if (!pending || pending.batchId !== batchId) return current;
    acked = true;
    const prevCursor = isPlausibleTimestamp(current.stabilityLastSentAt, now) ?? 0;
    const nextCursor = Math.max(prevCursor, pending.periodEndMs);
    const { stabilityPending: _p, stabilityRetry: _r, ...rest } = current;
    return {
      ...rest,
      stabilityLastSentAt: nextCursor,
      stabilityLastReceiptUtcDay: telemetryUtcDay(now),
    };
  }, now);
  if (acked) {
    clearPendingBatchUnpersisted(batchId);
    if (uncommittedFrozen?.batch.batchId === batchId) uncommittedFrozen = null;
  }
  return acked;
}

// ── Software Update State Machine Observer ──────────────────────────────────

let activeUpdateStage: {
  stage: UpdateOutcomeStage;
  startedAt: number;
  component: UpdateOutcomeComponent;
  explicitComponent: boolean;
  fromExplicitRequest: boolean;
} | null = null;
let pendingCheckComponent: UpdateOutcomeComponent | null = null;
let gateSubscribed = false;

export function invalidateActiveUpdateStage(): void {
  activeUpdateStage = null;
  pendingCheckComponent = null;
}

function ensureUpdateGateSubscription(): void {
  if (gateSubscribed) return;
  gateSubscribed = true;
  subscribeTelemetryGateChange(() => {
    invalidateActiveUpdateStage();
  });
}

function explicitComponentOf(raw: unknown): UpdateOutcomeComponent | null {
  const value = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (value === "runtime") return "runtime";
  if (value === "ui") return "ui";
  if (value === "app" || value === "shell") return "shell";
  return null;
}

function resolveStateComponent(state: SoftwareUpdateState): { component: UpdateOutcomeComponent; explicit: boolean } {
  const fromCurrent = explicitComponentOf(state.currentComponent);
  if (fromCurrent) return { component: fromCurrent, explicit: true };
  const fromTarget = explicitComponentOf(state.targets[0]?.kind);
  if (fromTarget) return { component: fromTarget, explicit: true };
  return { component: "shell", explicit: false };
}

function phaseToStage(phase: SoftwareUpdateState["phase"]): UpdateOutcomeStage | null {
  if (phase === "checking") return "check";
  if (phase === "downloading") return "download";
  if (phase === "applying") return "install";
  return null;
}

/** Remember which component was explicitly requested in `checkSoftwareUpdate(component)`. */
export function markSoftwareUpdateCheckRequested(component: SoftwareUpdateComponent = "all"): void {
  ensureUpdateGateSubscription();
  if (!canRecordTelemetry()) {
    pendingCheckComponent = null;
    return;
  }
  pendingCheckComponent = explicitComponentOf(component);
}

/**
 * Transition observer called from `acceptSoftwareUpdateState(next)`.
 * - Enforces eligible start & gate continuity (P1-2).
 * - Prioritizes an explicit check request (e.g. `ui`) over stale targets carried
 *   into `checking` from a previous check, and resets the explicit request on
 *   completion or cancellation (P2-6).
 */
export function observeSoftwareUpdateTransition(
  prev: SoftwareUpdateState,
  next: SoftwareUpdateState,
  now = Date.now(),
): UpdateOutcomeInput | null {
  ensureUpdateGateSubscription();
  if (!canRecordTelemetry()) {
    invalidateActiveUpdateStage();
    return null;
  }

  const prevStage = phaseToStage(prev.phase);
  const nextStage = phaseToStage(next.phase);

  if (prev.phase === next.phase) {
    // R3 P2-4: Same-phase component handoffs apply ONLY to multi-component stages
    // (`download`/`install`), never to an explicit `check` (so repeated `checking`
    // snapshots carrying stale `runtime` never split one failed UI check into two events).
    if (
      (nextStage === "download" || nextStage === "install") &&
      activeUpdateStage &&
      activeUpdateStage.stage === nextStage &&
      !activeUpdateStage.fromExplicitRequest
    ) {
      const nextExplicit = explicitComponentOf(next.currentComponent);
      if (nextExplicit && nextExplicit !== activeUpdateStage.component) {
        const finished = activeUpdateStage;
        activeUpdateStage = {
          stage: nextStage,
          startedAt: now,
          component: nextExplicit,
          explicitComponent: true,
          fromExplicitRequest: false,
        };
        return {
          component: finished.component,
          stage: finished.stage,
          outcome: "success",
          mirrorSource: prev.downloadSource ?? next.downloadSource,
          durationMs: Math.max(0, Math.min(3_600_000, Math.trunc(now - finished.startedAt))),
          bytes: Math.max(0, Math.min(2_147_483_648, Math.trunc(prev.downloadedBytes || 0))),
        };
      }
    }
    return null;
  }

  if (nextStage) {
    if (nextStage === "check" && pendingCheckComponent) {
      // P2-6: Explicit request (e.g. `checkSoftwareUpdate("ui")`) overrides stale targets.
      activeUpdateStage = {
        stage: "check",
        startedAt: now,
        component: pendingCheckComponent,
        explicitComponent: true,
        fromExplicitRequest: true,
      };
      pendingCheckComponent = null;
      return null;
    }
    pendingCheckComponent = null;
    const resolved = resolveStateComponent(next);
    activeUpdateStage = {
      stage: nextStage,
      startedAt: now,
      component: resolved.component,
      explicitComponent: resolved.explicit,
      fromExplicitRequest: false,
    };
    return null;
  }

  if (!prevStage || !activeUpdateStage || activeUpdateStage.stage !== prevStage) {
    invalidateActiveUpdateStage();
    return null;
  }

  const startedAt = activeUpdateStage.startedAt;
  const nextExplicit = explicitComponentOf(next.currentComponent);
  const nextResolved = resolveStateComponent(next);
  const component: UpdateOutcomeComponent = activeUpdateStage.fromExplicitRequest
    ? activeUpdateStage.component
    : nextExplicit
      ? nextExplicit
      : activeUpdateStage.explicitComponent
        ? activeUpdateStage.component
        : nextResolved.explicit
          ? nextResolved.component
          : activeUpdateStage.component;
  invalidateActiveUpdateStage();

  const durationMs = Math.max(0, Math.min(3_600_000, Math.trunc(now - startedAt)));
  const bytes = Math.max(0, Math.min(2_147_483_648, Math.trunc(next.downloadedBytes || prev.downloadedBytes || 0)));
  const mirrorSource = next.downloadSource ?? prev.downloadSource;

  if (next.phase === "error") {
    return {
      component,
      stage: prevStage,
      outcome: "failed",
      mirrorSource,
      durationMs,
      bytes,
      errorCode: classifyUpdateErrorCode(next.error?.code, prevStage) ?? "update_unknown_error",
    };
  }

  if (prevStage === "download" && (next.phase === "available" || next.phase === "idle")) {
    return {
      component,
      stage: "download",
      outcome: "cancelled",
      mirrorSource,
      durationMs,
      bytes,
    };
  }

  if (
    (prevStage === "check" && (next.phase === "idle" || next.phase === "available" || next.phase === "ready" || next.phase === "completed")) ||
    (prevStage === "download" && (next.phase === "ready" || next.phase === "waiting" || next.phase === "completed")) ||
    (prevStage === "install" && (next.phase === "completed" || next.phase === "idle"))
  ) {
    return {
      component,
      stage: prevStage,
      outcome: "success",
      mirrorSource,
      durationMs,
      bytes,
    };
  }

  return null;
}

export function __resetStabilityTelemetryForTests(): void {
  cancelPersistTimer();
  dirtyDeltas.clear();
  uncommittedFrozen = null;
  dirtyEpoch = -1;
  dirtyGeneration = -1;
  windowLifecycleInstalled = false;
  documentLifecycleInstalled = false;
  invalidateActiveUpdateStage();
}
