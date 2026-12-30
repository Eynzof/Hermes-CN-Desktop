// Device-wide global persistence for Schema v3 telemetry (Layer 1).
//
// P1-1 (zero Rust edits): Native `src/ui_store.rs:21-34` routes ONLY the fixed
// `GLOBAL_TELEMETRY_KEYS` allowlist to `desktop-telemetry-prefs.json`; any other
// key lands in per-profile SQLite. To ensure device-wide opt-out, cursors,
// pending batches, and retry state stay strictly consistent across ALL profiles,
// v3 state lives inside the existing global `hermes.telemetry-monthly-id` record
// under a versioned, bounded `v3` field alongside top-level `{ month, id }`.
// Monthly ID rotation rotates ONLY `{ month, id }` and preserves `v3`.
import {
  isValidGeneratedDeviceId,
  safeIsDemoMode,
  safeReadUiValue,
  safeRemoveUiValue,
  safeWriteUiValue,
} from "./telemetry-gate";

export const TELEMETRY_MONTHLY_ID_KEY = "hermes.telemetry-monthly-id";
export const TELEMETRY_LAST_PING_KEY = "hermes.telemetry-last-ping-at";
export const TOKEN_USAGE_LAST_REPORTED_KEY = "hermes.telemetry-token-usage-last-reported-at";
export const USAGE_MIN_ALLOWED_KEY = "hermes.telemetry-usage-min-allowed-at";
/** 旧版长期不变的 device_id：升级后删除，不再上报。 */
export const LEGACY_DEVICE_ID_KEY = "hermes.telemetry-device-id";

/** Legacy per-profile keys cleaned up on opt-out so pre-R1 residue never lingers. */
export const LEGACY_FEATURE_BUCKET_KEY = "hermes.telemetry-feature-bucket";
export const LEGACY_FEATURE_LAST_REPORTED_KEY = "hermes.telemetry-feature-usage-last-reported-at";
export const LEGACY_STABILITY_BUCKET_KEY = "hermes.telemetry-stability-bucket";
export const LEGACY_STABILITY_LAST_REPORTED_KEY = "hermes.telemetry-stability-last-reported-at";

export const TELEMETRY_V3_STATE_VERSION = 1;
export const TELEMETRY_RETRY_BASE_MS = 5 * 60_000;
export const TELEMETRY_RATE_LIMIT_BASE_MS = 15 * 60_000;
export const TELEMETRY_RETRY_MAX_MS = 60 * 60_000;
export const TELEMETRY_OVERSIZE_COOLDOWN_MS = 24 * 60 * 60_000;

export interface StoredFeatureBucketEntry {
  used: number;
  visit: number;
  configured: boolean;
  bucket?: string;
}

export interface StoredPendingFeatureBatch {
  batchId: string;
  periodStartMs: number;
  periodEndMs: number;
  items: Array<{
    feature_id: string;
    feature_group: string;
    used_count: number;
    visit_count: number;
    configured: boolean;
    item_count_bucket?: string;
  }>;
  installKind?: string;
  connectionMode?: string;
  profileCountBucket?: string;
}

export interface StoredStabilityBucket {
  category: string;
  error_code: string;
  count: number;
}

export interface StoredPendingStabilityBatch {
  batchId: string;
  periodStartMs: number;
  periodEndMs: number;
  errors: StoredStabilityBucket[];
}

export interface StoredTokenUsageMetrics {
  input_tokens: number;
  output_tokens: number;
  total_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  reasoning_tokens: number;
  api_calls: number;
  turns: number;
  failed_turns: number;
}

export interface StoredTokenUsageModel extends StoredTokenUsageMetrics {
  provider: string;
  model: string;
}

export interface StoredPendingTokenBatch {
  batchId: string;
  periodStartMs: number;
  periodEndMs: number;
  totals: StoredTokenUsageMetrics;
  models: StoredTokenUsageModel[];
}

export interface TelemetryRetryState {
  failures: number;
  nextRetryAt: number;
  oversizeHash?: string;
}

export interface TelemetryV3GlobalState {
  version: 1;
  features?: Record<string, StoredFeatureBucketEntry>;
  featureLastSentAt?: number;
  featurePending?: StoredPendingFeatureBatch;
  featureRetry?: TelemetryRetryState;
  stability?: StoredStabilityBucket[];
  stabilityLastSentAt?: number;
  stabilityPending?: StoredPendingStabilityBatch;
  stabilityRetry?: TelemetryRetryState;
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

function randomTelemetryId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  const timePart = Date.now().toString(36).padStart(6, "0");
  const randPart = Math.random().toString(36).slice(2, 10).padEnd(6, "0");
  return `${timePart}-${randPart}`;
}

export function randomBatchId(): string {
  return randomTelemetryId();
}

/** UTC 年月，例如 2026-12。 */
export function telemetryMonth(now: number): string {
  const date = new Date(now);
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}

function validPositiveTimestamp(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return undefined;
  return Math.trunc(value);
}

function sanitizeRetryState(raw: unknown): TelemetryRetryState | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const rec = raw as Record<string, unknown>;
  const failures =
    typeof rec.failures === "number" && Number.isFinite(rec.failures) && rec.failures >= 0
      ? Math.min(100, Math.trunc(rec.failures))
      : 0;
  const nextRetryAt = validPositiveTimestamp(rec.nextRetryAt) ?? 0;
  const oversizeHash =
    typeof rec.oversizeHash === "string" && /^[a-f0-9]{1,32}$/.test(rec.oversizeHash)
      ? rec.oversizeHash
      : undefined;
  if (failures === 0 && nextRetryAt === 0 && !oversizeHash) return undefined;
  return { failures, nextRetryAt, ...(oversizeHash ? { oversizeHash } : {}) };
}

function sanitizeV3State(raw: unknown): TelemetryV3GlobalState {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { version: TELEMETRY_V3_STATE_VERSION };
  }
  const rec = raw as Record<string, unknown>;
  if (rec.version !== TELEMETRY_V3_STATE_VERSION) {
    return { version: TELEMETRY_V3_STATE_VERSION };
  }
  const out: TelemetryV3GlobalState = { version: TELEMETRY_V3_STATE_VERSION };
  if (rec.features && typeof rec.features === "object" && !Array.isArray(rec.features)) {
    out.features = rec.features as Record<string, StoredFeatureBucketEntry>;
  }
  const featureLastSentAt = validPositiveTimestamp(rec.featureLastSentAt);
  if (featureLastSentAt !== undefined) out.featureLastSentAt = featureLastSentAt;
  if (rec.featurePending && typeof rec.featurePending === "object" && !Array.isArray(rec.featurePending)) {
    const p = rec.featurePending as Record<string, unknown>;
    if (typeof p.batchId === "string" && Array.isArray(p.items) && typeof p.periodEndMs === "number") {
      out.featurePending = rec.featurePending as StoredPendingFeatureBatch;
    }
  }
  const featureRetry = sanitizeRetryState(rec.featureRetry);
  if (featureRetry) out.featureRetry = featureRetry;

  if (Array.isArray(rec.stability)) {
    out.stability = rec.stability as StoredStabilityBucket[];
  }
  const stabilityLastSentAt = validPositiveTimestamp(rec.stabilityLastSentAt);
  if (stabilityLastSentAt !== undefined) out.stabilityLastSentAt = stabilityLastSentAt;
  if (rec.stabilityPending && typeof rec.stabilityPending === "object" && !Array.isArray(rec.stabilityPending)) {
    const p = rec.stabilityPending as Record<string, unknown>;
    if (typeof p.batchId === "string" && Array.isArray(p.errors) && typeof p.periodEndMs === "number") {
      out.stabilityPending = rec.stabilityPending as StoredPendingStabilityBatch;
    }
  }
  const stabilityRetry = sanitizeRetryState(rec.stabilityRetry);
  if (stabilityRetry) out.stabilityRetry = stabilityRetry;

  if (rec.tokenPending && typeof rec.tokenPending === "object" && !Array.isArray(rec.tokenPending)) {
    const p = rec.tokenPending as Record<string, unknown>;
    if (typeof p.batchId === "string" && p.totals && Array.isArray(p.models) && typeof p.periodEndMs === "number") {
      out.tokenPending = rec.tokenPending as StoredPendingTokenBatch;
    }
  }
  const tokenRetry = sanitizeRetryState(rec.tokenRetry);
  if (tokenRetry) out.tokenRetry = tokenRetry;

  const pingLastAttemptAt = validPositiveTimestamp(rec.pingLastAttemptAt);
  if (pingLastAttemptAt !== undefined) out.pingLastAttemptAt = pingLastAttemptAt;
  const pingRetry = sanitizeRetryState(rec.pingRetry);
  if (pingRetry) out.pingRetry = pingRetry;

  return out;
}

function readRawMonthlyRecord(): Partial<MonthlyIdRecord> | null {
  const stored = safeReadUiValue<unknown>(TELEMETRY_MONTHLY_ID_KEY, null);
  if (!stored || typeof stored !== "object" || Array.isArray(stored)) return null;
  return stored as Partial<MonthlyIdRecord>;
}

/**
 * 按月轮换的随机 id：同一个自然月（UTC）内不变，用来去重统计月活；
 * 跨月重新生成，和上个月的 id 没有任何关联。
 * - Restored IDs must match client-generated format (rejects IP literals / oversize / corrupt).
 * - Monthly rotation preserves nested `v3` aggregate state intact.
 */
export function telemetryMonthlyId(now = Date.now()): string {
  if (!safeIsDemoMode()) safeRemoveUiValue(LEGACY_DEVICE_ID_KEY);
  const month = telemetryMonth(now);
  const stored = readRawMonthlyRecord();
  if (stored && stored.month === month && isValidGeneratedDeviceId(stored.id)) {
    return stored.id.trim();
  }
  const id = randomTelemetryId();
  if (!safeIsDemoMode()) {
    const preservedV3 = stored?.v3 ? sanitizeV3State(stored.v3) : undefined;
    const nextRecord: MonthlyIdRecord = preservedV3 ? { month, id, v3: preservedV3 } : { month, id };
    safeWriteUiValue(TELEMETRY_MONTHLY_ID_KEY, nextRecord);
  }
  return id;
}

/** Read validated global v3 telemetry state from the global allowlisted monthly-ID key. */
export function readGlobalV3State(): TelemetryV3GlobalState {
  const stored = readRawMonthlyRecord();
  return sanitizeV3State(stored?.v3);
}

/**
 * Atomically update the global `v3` state inside `hermes.telemetry-monthly-id`
 * without ever mutating outside live (non-Demo) mode or losing `{ month, id }`.
 */
export function updateGlobalV3State(
  updater: (current: TelemetryV3GlobalState) => TelemetryV3GlobalState,
  now = Date.now(),
): boolean {
  if (safeIsDemoMode()) return false;
  const month = telemetryMonth(now);
  const stored = readRawMonthlyRecord();
  const id =
    stored && stored.month === month && isValidGeneratedDeviceId(stored.id)
      ? stored.id.trim()
      : randomTelemetryId();
  const current = sanitizeV3State(stored?.v3);
  const next = sanitizeV3State(updater(current));
  return safeWriteUiValue(TELEMETRY_MONTHLY_ID_KEY, { month, id, v3: next });
}

/** Wipe all device-wide global telemetry keys + legacy per-profile keys (never in Demo). */
export function clearAllGlobalTelemetryStorage(): void {
  if (safeIsDemoMode()) return;
  safeRemoveUiValue(LEGACY_DEVICE_ID_KEY);
  safeRemoveUiValue(TELEMETRY_MONTHLY_ID_KEY);
  safeRemoveUiValue(TELEMETRY_LAST_PING_KEY);
  safeRemoveUiValue(TOKEN_USAGE_LAST_REPORTED_KEY);
  safeRemoveUiValue(USAGE_MIN_ALLOWED_KEY);
  safeRemoveUiValue(LEGACY_FEATURE_BUCKET_KEY);
  safeRemoveUiValue(LEGACY_FEATURE_LAST_REPORTED_KEY);
  safeRemoveUiValue(LEGACY_STABILITY_BUCKET_KEY);
  safeRemoveUiValue(LEGACY_STABILITY_LAST_REPORTED_KEY);
}

/** Fast deterministic FNV-1a 64-bit-like hash for unchanged oversize quarantine. */
export function hashTelemetryBody(body: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < body.length; i += 1) {
    const ch = body.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0).toString(16).padStart(8, "0")}`;
}

export class TelemetryOversizeError extends Error {
  readonly code = "oversize";
  readonly payloadHash: string;
  readonly byteLength: number;

  constructor(payloadHash: string, byteLength: number) {
    super(`Telemetry payload exceeds size limit (${byteLength} bytes)`);
    this.name = "TelemetryOversizeError";
    this.payloadHash = payloadHash;
    this.byteLength = byteLength;
  }
}

export function extractHttpStatusFromError(error: unknown): number | null {
  const msg = error instanceof Error ? error.message : String(error ?? "");
  const match = /\bHTTP\s+(\d{3})\b/i.exec(msg);
  if (!match) return null;
  const status = Number(match[1]);
  return Number.isInteger(status) ? status : null;
}

export function computeNextRetryState(
  prev: TelemetryRetryState | undefined,
  error: unknown,
  now: number,
  payloadHash?: string,
): TelemetryRetryState {
  const failures = Math.min(100, (prev?.failures ?? 0) + 1);
  const status = extractHttpStatusFromError(error);
  if (error instanceof TelemetryOversizeError || status === 413) {
    const hash = error instanceof TelemetryOversizeError ? error.payloadHash : payloadHash;
    return {
      failures,
      nextRetryAt: now + TELEMETRY_OVERSIZE_COOLDOWN_MS,
      ...(hash ? { oversizeHash: hash } : {}),
    };
  }
  if (status === 429 || status === 503) {
    const delay = Math.min(
      TELEMETRY_RETRY_MAX_MS,
      TELEMETRY_RATE_LIMIT_BASE_MS * 2 ** Math.min(failures - 1, 3),
    );
    return { failures, nextRetryAt: now + delay };
  }
  const delay = Math.min(
    TELEMETRY_RETRY_MAX_MS,
    TELEMETRY_RETRY_BASE_MS * 2 ** Math.min(failures - 1, 4),
  );
  return { failures, nextRetryAt: now + delay };
}

export function isRetryBlocked(
  retry: TelemetryRetryState | undefined,
  now: number,
  payloadHash?: string,
): boolean {
  if (!retry) return false;
  if (retry.oversizeHash) {
    if (payloadHash) {
      // Unchanged oversized body stays quarantined; a changed body may be re-evaluated.
      return retry.oversizeHash === payloadHash;
    }
    return retry.nextRetryAt > now;
  }
  return retry.nextRetryAt > now;
}
