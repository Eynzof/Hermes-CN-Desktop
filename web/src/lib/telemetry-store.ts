// Device-wide global persistence for Schema v3 telemetry (Layer 1).
//
// Zero Rust edits: native `src/ui_store.rs:21-34` routes ONLY the fixed
// `GLOBAL_TELEMETRY_KEYS` allowlist to `desktop-telemetry-prefs.json`. All v3
// state lives inside `hermes.telemetry-monthly-id` under a strictly validated,
// bounded `v3` record alongside top-level `{ month, id }`.
import {
  validatePerfMetrics, validatePendingPerfBatch, type PerfMetric, type StoredPendingPerfBatch,
} from "./telemetry-perf-contract";
import {
  isValidGeneratedDeviceId,
  safeIsDemoMode,
  safeIsUiStoreReady,
  safePeekUiValue,
  safeReadUiValue,
  safeRemoveUiValue,
  safeSubscribeUiStore,
  safeWriteUiValue,
  safeWriteUiValueDurable,
  TELEMETRY_ENABLED_KEY,
} from "./telemetry-gate";
import {
  canonicalJsonStringify,
  compactPendingFeatureBatch,
  compactPendingStabilityBatch,
  compactPendingTokenBatch,
  computeNextRetryState,
  extractHttpStatusFromError,
  hashTelemetryBody,
  isPlainObj,
  isPlausibleTimestamp,
  isRetryBlocked,
  MAX_FUTURE_CLOCK_SKEW_MS,
  MAX_STORED_PENDING_BYTES,
  MAX_VALID_TELEMETRY_TS_MS,
  randomBatchId,
  randomTelemetryId,
  TELEMETRY_OVERSIZE_COOLDOWN_MS,
  TELEMETRY_RATE_LIMIT_BASE_MS,
  TELEMETRY_RETRY_BASE_MS,
  TELEMETRY_RETRY_MAX_MS,
  TelemetryOversizeError,
  validatePendingFeatureBatch,
  validatePendingStabilityBatch,
  validatePendingTokenBatch,
  type PendingBatchBounds,
  type StoredFeatureBucketEntry,
  type StoredPendingFeatureBatch,
  type StoredPendingStabilityBatch,
  type StoredPendingTokenBatch,
  type StoredStabilityBucket,
  type StoredTokenUsageMetrics,
  type StoredTokenUsageModel,
  type TelemetryRetryState,
} from "./telemetry-pending";

export {
  canonicalJsonStringify,
  compactPendingFeatureBatch,
  compactPendingStabilityBatch,
  compactPendingTokenBatch,
  computeNextRetryState,
  extractHttpStatusFromError,
  hashTelemetryBody,
  isPlausibleTimestamp,
  isRetryBlocked,
  MAX_FUTURE_CLOCK_SKEW_MS,
  MAX_STORED_PENDING_BYTES,
  MAX_VALID_TELEMETRY_TS_MS,
  randomBatchId,
  TELEMETRY_OVERSIZE_COOLDOWN_MS,
  TELEMETRY_RATE_LIMIT_BASE_MS,
  TELEMETRY_RETRY_BASE_MS,
  TELEMETRY_RETRY_MAX_MS,
  TelemetryOversizeError,
  validatePendingFeatureBatch,
  validatePendingStabilityBatch,
  validatePendingTokenBatch,
  type PendingBatchBounds,
  type StoredFeatureBucketEntry,
  type StoredPendingFeatureBatch,
  type StoredPendingStabilityBatch,
  type StoredPendingTokenBatch,
  type StoredStabilityBucket,
  type StoredTokenUsageMetrics,
  type StoredTokenUsageModel,
  type TelemetryRetryState,
};

export const TELEMETRY_MONTHLY_ID_KEY = "hermes.telemetry-monthly-id";
export const TELEMETRY_LAST_PING_KEY = "hermes.telemetry-last-ping-at";
export const TOKEN_USAGE_LAST_REPORTED_KEY = "hermes.telemetry-token-usage-last-reported-at";
export const USAGE_MIN_ALLOWED_KEY = "hermes.telemetry-usage-min-allowed-at";
/** 旧版长期不变的 device_id：升级后删除，不再上报。 */
export const LEGACY_DEVICE_ID_KEY = "hermes.telemetry-device-id";

/** Legacy per-profile keys purged on opt-out and per-profile hydration. */
export const LEGACY_FEATURE_BUCKET_KEY = "hermes.telemetry-feature-bucket";
export const LEGACY_FEATURE_LAST_REPORTED_KEY = "hermes.telemetry-feature-usage-last-reported-at";
export const LEGACY_STABILITY_BUCKET_KEY = "hermes.telemetry-stability-bucket";
export const LEGACY_STABILITY_LAST_REPORTED_KEY = "hermes.telemetry-stability-last-reported-at";

export const TELEMETRY_V3_STATE_VERSION = 1;

const MONTH_PATTERN = /^\d{4}-(?:0[1-9]|1[0-2])$/;
const UTC_DAY_PATTERN = /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/;

export interface TelemetryV3GlobalState {
  version: 1;
  features?: Record<string, StoredFeatureBucketEntry>;
  featureLastSentAt?: number;
  featureLastReceiptUtcDay?: string;
  featurePending?: StoredPendingFeatureBatch;
  featureRetry?: TelemetryRetryState;
  perf?: PerfMetric[];
  perfLastSentAt?: number;
  perfLastReceiptUtcDay?: string;
  perfPending?: StoredPendingPerfBatch;
  perfRetry?: TelemetryRetryState;
  stability?: StoredStabilityBucket[];
  stabilityLastSentAt?: number;
  stabilityLastReceiptUtcDay?: string;
  stabilityPending?: StoredPendingStabilityBatch;
  stabilityRetry?: TelemetryRetryState;
  tokenLastReceiptUtcDay?: string;
  tokenPending?: StoredPendingTokenBatch;
  tokenRetry?: TelemetryRetryState;
  pingLastAttemptAt?: number;
  pingRetry?: TelemetryRetryState;
}

interface MonthlyIdRecord {
  month: string;
  id: string;
  v3?: TelemetryV3GlobalState;
}

/** UTC 年月，例如 2026-12。 */
export function telemetryMonth(now: number): string {
  const date = new Date(now);
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** UTC 日期，例如 2026-12-30（与 Hub 去重主键 `(device_id, event, utc_day)` 一致）。 */
export function telemetryUtcDay(now: number): string {
  const date = new Date(now);
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-${String(date.getUTCDate()).padStart(2, "0")}`;
}

export function nextCalendarMonth(month: string): string {
  const [yStr, mStr] = month.split("-");
  const y = Number(yStr);
  const m = Number(mStr);
  if (!Number.isInteger(y) || !Number.isInteger(m) || m < 1 || m > 12) return month;
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
}

function validUtcDay(value: unknown, now?: number): string | undefined {
  if (typeof value !== "string" || !UTC_DAY_PATTERN.test(value)) return undefined;
  if (now !== undefined && value > telemetryUtcDay(now + MAX_FUTURE_CLOCK_SKEW_MS)) return undefined;
  return value;
}

function sanitizeRetryState(raw: unknown, now?: number): TelemetryRetryState | undefined {
  if (!isPlainObj(raw)) return undefined;
  const failures =
    typeof raw.failures === "number" && Number.isFinite(raw.failures) && raw.failures >= 0
      ? Math.min(100, Math.trunc(raw.failures))
      : 0;
  const nextRetryAt = isPlausibleTimestamp(raw.nextRetryAt) ?? 0;
  if (now !== undefined && nextRetryAt > now + TELEMETRY_OVERSIZE_COOLDOWN_MS + MAX_FUTURE_CLOCK_SKEW_MS) {
    return undefined;
  }
  const oversizeHash =
    typeof raw.oversizeHash === "string" && /^[a-f0-9]{1,32}$/.test(raw.oversizeHash)
      ? raw.oversizeHash
      : undefined;
  if (failures === 0 && nextRetryAt === 0 && !oversizeHash) return undefined;
  return { failures, nextRetryAt, ...(oversizeHash ? { oversizeHash } : {}) };
}

function sanitizeV3State(raw: unknown, now?: number): TelemetryV3GlobalState {
  if (!isPlainObj(raw) || raw.version !== TELEMETRY_V3_STATE_VERSION) {
    return { version: TELEMETRY_V3_STATE_VERSION };
  }
  const out: TelemetryV3GlobalState = { version: TELEMETRY_V3_STATE_VERSION };
  if (isPlainObj(raw.features)) out.features = raw.features as Record<string, StoredFeatureBucketEntry>;
  const featureLastSentAt = isPlausibleTimestamp(raw.featureLastSentAt, now);
  if (featureLastSentAt !== undefined) out.featureLastSentAt = featureLastSentAt;
  const featureLastReceiptUtcDay = validUtcDay(raw.featureLastReceiptUtcDay, now);
  if (featureLastReceiptUtcDay) out.featureLastReceiptUtcDay = featureLastReceiptUtcDay;
  const featurePending = validatePendingFeatureBatch(raw.featurePending);
  if (featurePending) out.featurePending = featurePending;
  const featureRetry = sanitizeRetryState(raw.featureRetry, now);
  if (featureRetry) out.featureRetry = featureRetry;

  const perf = validatePerfMetrics(raw.perf);
  if (perf) out.perf = perf;
  const perfLastSentAt = isPlausibleTimestamp(raw.perfLastSentAt, now);
  if (perfLastSentAt !== undefined) out.perfLastSentAt = perfLastSentAt;
  const perfLastReceiptUtcDay = validUtcDay(raw.perfLastReceiptUtcDay, now);
  if (perfLastReceiptUtcDay) out.perfLastReceiptUtcDay = perfLastReceiptUtcDay;
  const perfPending = validatePendingPerfBatch(raw.perfPending);
  if (perfPending) out.perfPending = perfPending;
  const perfRetry = sanitizeRetryState(raw.perfRetry, now);
  if (perfRetry) out.perfRetry = perfRetry;

  if (Array.isArray(raw.stability)) out.stability = raw.stability as StoredStabilityBucket[];
  const stabilityLastSentAt = isPlausibleTimestamp(raw.stabilityLastSentAt, now);
  if (stabilityLastSentAt !== undefined) out.stabilityLastSentAt = stabilityLastSentAt;
  const stabilityLastReceiptUtcDay = validUtcDay(raw.stabilityLastReceiptUtcDay, now);
  if (stabilityLastReceiptUtcDay) out.stabilityLastReceiptUtcDay = stabilityLastReceiptUtcDay;
  const stabilityPending = validatePendingStabilityBatch(raw.stabilityPending);
  if (stabilityPending) out.stabilityPending = stabilityPending;
  const stabilityRetry = sanitizeRetryState(raw.stabilityRetry, now);
  if (stabilityRetry) out.stabilityRetry = stabilityRetry;

  const tokenLastReceiptUtcDay = validUtcDay(raw.tokenLastReceiptUtcDay, now);
  if (tokenLastReceiptUtcDay) out.tokenLastReceiptUtcDay = tokenLastReceiptUtcDay;
  const tokenPending = validatePendingTokenBatch(raw.tokenPending);
  if (tokenPending) out.tokenPending = tokenPending;
  const tokenRetry = sanitizeRetryState(raw.tokenRetry, now);
  if (tokenRetry) out.tokenRetry = tokenRetry;

  const pingLastAttemptAt = isPlausibleTimestamp(raw.pingLastAttemptAt, now);
  if (pingLastAttemptAt !== undefined) out.pingLastAttemptAt = pingLastAttemptAt;
  const pingRetry = sanitizeRetryState(raw.pingRetry, now);
  if (pingRetry) out.pingRetry = pingRetry;

  return out;
}

function readRawMonthlyRecord(): Partial<MonthlyIdRecord> | null {
  const stored = safeReadUiValue<unknown>(TELEMETRY_MONTHLY_ID_KEY, null);
  return isPlainObj(stored) ? (stored as Partial<MonthlyIdRecord>) : null;
}

export function readCurrentMonthlyId(): string | undefined {
  const id = readRawMonthlyRecord()?.id;
  return typeof id === "string" && id.trim() ? id.trim() : undefined;
}

function resolveIdentityForWrite(
  stored: Partial<MonthlyIdRecord> | null,
  now: number,
): { month: string; id: string } {
  const currentMonth = telemetryMonth(now);
  const adjacentNextMonth = nextCalendarMonth(currentMonth);
  // Preserve an already-rotated adjacent next month/id on late cross-month ACK
  // (e.g. Dec 31 ACK arriving on Jan 1), while rejecting far-future restored months (2099-12).
  if (
    stored &&
    typeof stored.month === "string" &&
    MONTH_PATTERN.test(stored.month) &&
    (stored.month === currentMonth || stored.month === adjacentNextMonth) &&
    isValidGeneratedDeviceId(stored.id)
  ) {
    return { month: stored.month, id: stored.id.trim() };
  }
  return { month: currentMonth, id: randomTelemetryId(now) };
}

/**
 * 按月轮换的随机 id：仅接受与当前 UTC 自然月一致的合法客户端 ID；
 * 跨月或恢复出远未来月份（如 2099-12）时立即重新生成并保留清洗后的 `v3`。
 */
export function telemetryMonthlyId(now = Date.now()): string {
  if (!safeIsDemoMode()) safeRemoveUiValue(LEGACY_DEVICE_ID_KEY);
  const currentMonth = telemetryMonth(now);
  const stored = readRawMonthlyRecord();
  if (
    stored &&
    typeof stored.month === "string" &&
    MONTH_PATTERN.test(stored.month) &&
    stored.month === currentMonth &&
    isValidGeneratedDeviceId(stored.id)
  ) {
    return stored.id.trim();
  }
  const id = randomTelemetryId(now);
  if (!safeIsDemoMode()) {
    const preservedV3 = stored?.v3 ? sanitizeV3State(stored.v3, now) : undefined;
    const nextRecord: MonthlyIdRecord = preservedV3
      ? { month: currentMonth, id, v3: preservedV3 }
      : { month: currentMonth, id };
    safeWriteUiValue(TELEMETRY_MONTHLY_ID_KEY, nextRecord);
  }
  return id;
}

export function readGlobalV3State(now?: number): TelemetryV3GlobalState {
  ensureTelemetryStorageScrubber();
  return sanitizeV3State(readRawMonthlyRecord()?.v3, now);
}

/** Raw check whether an unvalidated pending entry exists on disk (so corrupt entries can be cleaned up). */
export function hasRawPendingField(field: "perfPending" | "featurePending" | "stabilityPending" | "tokenPending"): boolean {
  const rawV3 = readRawMonthlyRecord()?.v3;
  return isPlainObj(rawV3) && rawV3[field] !== undefined;
}

function buildUpdatedMonthlyRecord(
  updater: (current: TelemetryV3GlobalState) => TelemetryV3GlobalState,
  now: number,
): MonthlyIdRecord {
  const stored = readRawMonthlyRecord();
  const { month, id } = resolveIdentityForWrite(stored, now);
  const next = sanitizeV3State(updater(sanitizeV3State(stored?.v3, now)), now);
  return { month, id, v3: next };
}

export function updateGlobalV3State(
  updater: (current: TelemetryV3GlobalState) => TelemetryV3GlobalState,
  now = Date.now(),
): boolean {
  if (safeIsDemoMode()) return false;
  return safeWriteUiValue(TELEMETRY_MONTHLY_ID_KEY, buildUpdatedMonthlyRecord(updater, now));
}

/** Durable global v3 update (R2 P1-4): resolves `true` ONLY after native `uiStoreSetKv` commits. */
export async function updateGlobalV3StateDurable(
  updater: (current: TelemetryV3GlobalState) => TelemetryV3GlobalState,
  now = Date.now(),
): Promise<boolean> {
  if (safeIsDemoMode()) return false;
  return safeWriteUiValueDurable(TELEMETRY_MONTHLY_ID_KEY, buildUpdatedMonthlyRecord(updater, now));
}

function buildCleanReenableMonthlyRecord(now: number, prevId?: string): MonthlyIdRecord {
  const prior = prevId ?? readRawMonthlyRecord()?.id;
  let id = randomTelemetryId(now);
  if (prior && id === prior) id = randomTelemetryId(now + 1);
  return {
    month: telemetryMonth(now),
    id,
    v3: { version: TELEMETRY_V3_STATE_VERSION, featureLastSentAt: now, stabilityLastSentAt: now, perfLastSentAt: now },
  };
}

/** Clean-slate reset for re-enabling telemetry (R2 P1-1): fresh random ID + empty v3, zero spread of prior state. */
export function resetGlobalTelemetryStateForReenable(now = Date.now(), prevId?: string): string {
  const cleanRecord = buildCleanReenableMonthlyRecord(now, prevId);
  if (!safeIsDemoMode()) safeWriteUiValue(TELEMETRY_MONTHLY_ID_KEY, cleanRecord);
  return cleanRecord.id;
}

/** Durable clean-slate reset for native re-enable transaction (R3 P1-2). */
export async function resetGlobalTelemetryStateForReenableDurable(
  now = Date.now(),
  prevId?: string,
): Promise<boolean> {
  if (safeIsDemoMode()) return false;
  return safeWriteUiValueDurable(TELEMETRY_MONTHLY_ID_KEY, buildCleanReenableMonthlyRecord(now, prevId));
}

const GLOBAL_TELEMETRY_DATA_KEYS = [
  LEGACY_DEVICE_ID_KEY,
  TELEMETRY_MONTHLY_ID_KEY,
  TELEMETRY_LAST_PING_KEY,
  TOKEN_USAGE_LAST_REPORTED_KEY,
  USAGE_MIN_ALLOWED_KEY,
] as const;

const LEGACY_PER_PROFILE_KEYS = [
  LEGACY_FEATURE_BUCKET_KEY,
  LEGACY_FEATURE_LAST_REPORTED_KEY,
  LEGACY_STABILITY_BUCKET_KEY,
  LEGACY_STABILITY_LAST_REPORTED_KEY,
] as const;

export const ALL_TELEMETRY_CLEANUP_KEYS = [
  ...GLOBAL_TELEMETRY_DATA_KEYS,
  ...LEGACY_PER_PROFILE_KEYS,
] as const;

const unpersistedPendingBatchIds = new Set<string>();

export function markPendingBatchUnpersisted(batchId: string): void {
  unpersistedPendingBatchIds.add(batchId);
}

export function clearPendingBatchUnpersisted(batchId: string): void {
  unpersistedPendingBatchIds.delete(batchId);
}

export function isPendingBatchUnpersisted(batchId: string): boolean {
  return unpersistedPendingBatchIds.has(batchId);
}

export function clearUnpersistedPendingBatches(): void {
  unpersistedPendingBatchIds.clear();
}

/** Wipe all device-wide global telemetry keys + legacy per-profile keys (never in Demo). */
export function clearAllGlobalTelemetryStorage(): void {
  unpersistedPendingBatchIds.clear();
  if (safeIsDemoMode()) return;
  for (const key of ALL_TELEMETRY_CLEANUP_KEYS) safeRemoveUiValue(key);
}

let scrubbingStorage = false;
let scrubberPauseDepth = 0;
let scrubberInstalled = false;

export function pauseTelemetryScrubber(): void {
  scrubberPauseDepth += 1;
}

export function resumeTelemetryScrubber(): void {
  scrubberPauseDepth = Math.max(0, scrubberPauseDepth - 1);
}

/**
 * R2/R3 P1-1 hydration scrubber:
 * - Suppressed while `setTelemetryEnabledPreference` is actively transitioning consent
 *   so opt-out never queues deletions ahead of `enabled=false`.
 * - If telemetry is disabled (`enabled === false`) and any residual telemetry key remains
 *   (e.g. interrupted opt-out or Rust mirror repair), immediately retry cleanup without
 *   touching non-telemetry preferences.
 * - On every profile hydration, purge any obsolete legacy per-profile telemetry keys.
 */
export function scrubDisabledOrLegacyTelemetryStorage(): void {
  if (scrubbingStorage || scrubberPauseDepth > 0 || safeIsDemoMode() || !safeIsUiStoreReady()) return;
  scrubbingStorage = true;
  try {
    const disabled = safeReadUiValue<unknown>(TELEMETRY_ENABLED_KEY, undefined) === false;
    if (disabled) {
      const hasResidual = ALL_TELEMETRY_CLEANUP_KEYS.some((k) => safePeekUiValue(k) !== undefined);
      if (hasResidual) clearAllGlobalTelemetryStorage();
      return;
    }
    for (const key of LEGACY_PER_PROFILE_KEYS) {
      if (safePeekUiValue(key) !== undefined) safeRemoveUiValue(key);
    }
  } finally {
    scrubbingStorage = false;
  }
}

export function runWithTelemetryScrubberPaused<T>(fn: () => T): T {
  pauseTelemetryScrubber();
  try {
    return fn();
  } finally {
    resumeTelemetryScrubber();
  }
}

export function ensureTelemetryStorageScrubber(): void {
  if (scrubberInstalled) return;
  scrubberInstalled = true;
  safeSubscribeUiStore(() => scrubDisabledOrLegacyTelemetryStorage());
  scrubDisabledOrLegacyTelemetryStorage();
}

export function __resetTelemetryStoreForTests(): void {
  unpersistedPendingBatchIds.clear();
  scrubberPauseDepth = 0;
}
