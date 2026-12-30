// Device-wide global persistence for Schema v3 telemetry (Layer 1).
//
// Zero Rust edits: native `src/ui_store.rs:21-34` routes ONLY the fixed
// `GLOBAL_TELEMETRY_KEYS` allowlist to `desktop-telemetry-prefs.json`. All v3
// state lives inside `hermes.telemetry-monthly-id` under a strictly validated,
// bounded `v3` record alongside top-level `{ month, id }`.
// - R2 P1-1: clean-slate re-enable + disabled/legacy auto-scrubbing on hydration.
// - R2 P1-2: deep whitelist validation & normalization of restored pending batches.
// - R2 P1-3: per-lane UTC receipt day (`*LastReceiptUtcDay`) prevents same-day Hub dedupe loss.
// - R2 P1-4: durable write API (`updateGlobalV3StateDurable`) + unpersisted batch tracking.
import {
  isTelemetryFeatureId,
  STABILITY_ERROR_CODES,
  TELEMETRY_FEATURE_GROUPS,
  VALID_CONNECTION_MODES,
  VALID_INSTALL_KINDS,
  VALID_ITEM_COUNT_BUCKETS,
  VALID_PROFILE_COUNT_BUCKETS,
  VALID_STABILITY_CATEGORIES,
} from "./telemetry-catalog";
import { normalizeModelName, telemetryProvider } from "./telemetry-dimensions";
import {
  isIpLiteral,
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
export const TELEMETRY_RETRY_BASE_MS = 5 * 60_000;
export const TELEMETRY_RATE_LIMIT_BASE_MS = 15 * 60_000;
export const TELEMETRY_RETRY_MAX_MS = 60 * 60_000;
export const TELEMETRY_OVERSIZE_COOLDOWN_MS = 24 * 60 * 60_000;
export const MAX_VALID_TELEMETRY_TS_MS = Date.UTC(2100, 0, 1);
export const MAX_STORED_PENDING_BYTES = 32_768;

const MAX_TOKEN_MODELS = 50;
const MAX_FEATURE_ITEMS = 60;
const MAX_STABILITY_ITEMS = 16;
const MAX_COUNT = 9_999;
const MONTH_PATTERN = /^\d{4}-(?:0[1-9]|1[0-2])$/;
const UTC_DAY_PATTERN = /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/;

const TOKEN_METRIC_KEYS = [
  "input_tokens", "output_tokens", "total_tokens", "cache_read_tokens",
  "cache_write_tokens", "reasoning_tokens", "api_calls", "turns", "failed_turns",
] as const;
const TOKEN_MODEL_KEYS = new Set<string>(["provider", "model", ...TOKEN_METRIC_KEYS]);
const TOKEN_TOTAL_KEYS = new Set<string>(TOKEN_METRIC_KEYS);
const TOKEN_BATCH_KEYS = new Set<string>(["batchId", "periodStartMs", "periodEndMs", "totals", "models"]);
const FEATURE_ITEM_KEYS = new Set<string>(["feature_id", "feature_group", "used_count", "visit_count", "configured", "item_count_bucket"]);
const FEATURE_BATCH_KEYS = new Set<string>(["batchId", "periodStartMs", "periodEndMs", "items", "installKind", "connectionMode", "profileCountBucket"]);
const STABILITY_ITEM_KEYS = new Set<string>(["category", "error_code", "count"]);
const STABILITY_BATCH_KEYS = new Set<string>(["batchId", "periodStartMs", "periodEndMs", "errors"]);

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
  featureLastReceiptUtcDay?: string;
  featurePending?: StoredPendingFeatureBatch;
  featureRetry?: TelemetryRetryState;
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

function isPlainObj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function hasOnlyKeys(obj: Record<string, unknown>, allowed: ReadonlySet<string>): boolean {
  for (const k of Object.keys(obj)) {
    if (!allowed.has(k)) return false;
  }
  return true;
}

function safeNonNegInt(v: unknown): number | null {
  return typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : null;
}

function validPositiveTimestamp(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return undefined;
  const n = Math.trunc(value);
  return Number.isSafeInteger(n) && n <= MAX_VALID_TELEMETRY_TS_MS ? n : undefined;
}

function validUtcDay(value: unknown): string | undefined {
  return typeof value === "string" && UTC_DAY_PATTERN.test(value) ? value : undefined;
}

function withinStoredSizeLimit(raw: unknown): boolean {
  try {
    const json = JSON.stringify(raw);
    return typeof json === "string" && new TextEncoder().encode(json).byteLength <= MAX_STORED_PENDING_BYTES;
  } catch {
    return false;
  }
}

export interface PendingBatchBounds {
  minAllowedMs?: number;
  maxEndMs?: number;
}

function validateBatchWindow(
  rec: Record<string, unknown>,
  bounds?: PendingBatchBounds,
): { batchId: string; periodStartMs: number; periodEndMs: number } | null {
  const batchId = typeof rec.batchId === "string" ? rec.batchId.trim() : "";
  if (!batchId || batchId.length > 64) return null;
  const start = safeNonNegInt(rec.periodStartMs);
  const end = safeNonNegInt(rec.periodEndMs);
  if (start === null || end === null || end <= 0 || start > end || end > MAX_VALID_TELEMETRY_TS_MS) return null;
  if (bounds?.maxEndMs !== undefined && end > bounds.maxEndMs) return null;
  if (bounds?.minAllowedMs !== undefined && (start < bounds.minAllowedMs || end <= bounds.minAllowedMs)) return null;
  return { batchId, periodStartMs: start, periodEndMs: end };
}

function validateTokenMetricsObj(
  raw: unknown,
  allowedKeys: ReadonlySet<string>,
  requireTurns: boolean,
): StoredTokenUsageMetrics | null {
  if (!isPlainObj(raw) || !hasOnlyKeys(raw, allowedKeys)) return null;
  const out: Record<string, number> = {};
  for (const key of TOKEN_METRIC_KEYS) {
    const n = safeNonNegInt(raw[key]);
    if (n === null) return null;
    out[key] = n;
  }
  if (requireTurns && out.turns! < 1) return null;
  if (out.failed_turns! > out.turns!) return null;
  return out as unknown as StoredTokenUsageMetrics;
}

/**
 * Deep whitelist validator & normalizer for restored/serialized `tokenPending` batches (R2 P1-2).
 * Rejects tampered providers/models (paths, IP literals, unnormalized slugs), extra keys,
 * null rows, safe-int overflows, `detail > total` violations, and pre-consent windows.
 */
export function validatePendingTokenBatch(
  raw: unknown,
  bounds?: PendingBatchBounds,
): StoredPendingTokenBatch | null {
  if (!isPlainObj(raw) || !hasOnlyKeys(raw, TOKEN_BATCH_KEYS) || !withinStoredSizeLimit(raw)) return null;
  const win = validateBatchWindow(raw, bounds);
  if (!win) return null;
  const totals = validateTokenMetricsObj(raw.totals, TOKEN_TOTAL_KEYS, true);
  if (!totals || !Array.isArray(raw.models) || raw.models.length > MAX_TOKEN_MODELS) return null;

  const models: StoredTokenUsageModel[] = [];
  const seenKeys = new Set<string>();
  const detailSums: Record<string, number> = {};
  for (const key of TOKEN_METRIC_KEYS) detailSums[key] = 0;

  for (const entry of raw.models) {
    if (!isPlainObj(entry) || !hasOnlyKeys(entry, TOKEN_MODEL_KEYS)) return null;
    const provider = typeof entry.provider === "string" ? entry.provider : "";
    const model = typeof entry.model === "string" ? entry.model : "";
    if (!provider || !model || isIpLiteral(provider)) return null;
    if (provider !== "unknown" && telemetryProvider(provider) !== provider) return null;
    if (model !== "unknown" && normalizeModelName(model) !== model) return null;
    const pairKey = `${provider}:${model}`;
    if (seenKeys.has(pairKey)) return null;
    seenKeys.add(pairKey);

    const metrics = validateTokenMetricsObj(entry, TOKEN_MODEL_KEYS, false);
    if (!metrics) return null;
    for (const key of TOKEN_METRIC_KEYS) {
      const nextSum = detailSums[key]! + metrics[key];
      if (!Number.isSafeInteger(nextSum) || nextSum > totals[key]) return null;
      detailSums[key] = nextSum;
    }
    models.push({ provider, model, ...metrics });
  }
  return { ...win, totals, models };
}

/** Deep whitelist validator for restored `featurePending` batches (R2 P1-2). */
export function validatePendingFeatureBatch(
  raw: unknown,
  bounds?: PendingBatchBounds,
): StoredPendingFeatureBatch | null {
  if (!isPlainObj(raw) || !hasOnlyKeys(raw, FEATURE_BATCH_KEYS) || !withinStoredSizeLimit(raw)) return null;
  const win = validateBatchWindow(raw, bounds);
  if (!win || !Array.isArray(raw.items) || raw.items.length > MAX_FEATURE_ITEMS) return null;
  if (raw.installKind !== undefined && (typeof raw.installKind !== "string" || !VALID_INSTALL_KINDS.has(raw.installKind))) return null;
  if (raw.connectionMode !== undefined && (typeof raw.connectionMode !== "string" || !VALID_CONNECTION_MODES.has(raw.connectionMode))) return null;
  if (raw.profileCountBucket !== undefined && (typeof raw.profileCountBucket !== "string" || !VALID_PROFILE_COUNT_BUCKETS.has(raw.profileCountBucket))) return null;

  const items: StoredPendingFeatureBatch["items"] = [];
  const seen = new Set<string>();
  for (const entry of raw.items) {
    if (!isPlainObj(entry) || !hasOnlyKeys(entry, FEATURE_ITEM_KEYS)) return null;
    if (!isTelemetryFeatureId(entry.feature_id) || seen.has(entry.feature_id)) return null;
    seen.add(entry.feature_id);
    const expectedGroup = TELEMETRY_FEATURE_GROUPS[entry.feature_id];
    if (entry.feature_group !== expectedGroup) return null;
    const used = safeNonNegInt(entry.used_count);
    const visit = safeNonNegInt(entry.visit_count);
    if (used === null || visit === null || used > MAX_COUNT || visit > MAX_COUNT) return null;
    if (typeof entry.configured !== "boolean") return null;
    if (used === 0 && visit === 0 && !entry.configured) return null;
    if (entry.item_count_bucket !== undefined && (typeof entry.item_count_bucket !== "string" || !VALID_ITEM_COUNT_BUCKETS.has(entry.item_count_bucket))) {
      return null;
    }
    items.push({
      feature_id: entry.feature_id,
      feature_group: expectedGroup,
      used_count: used,
      visit_count: visit,
      configured: entry.configured,
      ...(typeof entry.item_count_bucket === "string" ? { item_count_bucket: entry.item_count_bucket } : {}),
    });
  }
  return {
    ...win,
    items,
    ...(typeof raw.installKind === "string" ? { installKind: raw.installKind } : {}),
    ...(typeof raw.connectionMode === "string" ? { connectionMode: raw.connectionMode } : {}),
    ...(typeof raw.profileCountBucket === "string" ? { profileCountBucket: raw.profileCountBucket } : {}),
  };
}

/** Deep whitelist validator for restored `stabilityPending` batches (rejects empty/corrupt without moving cursor). */
export function validatePendingStabilityBatch(
  raw: unknown,
  bounds?: PendingBatchBounds,
): StoredPendingStabilityBatch | null {
  if (!isPlainObj(raw) || !hasOnlyKeys(raw, STABILITY_BATCH_KEYS) || !withinStoredSizeLimit(raw)) return null;
  const win = validateBatchWindow(raw, bounds);
  if (!win || !Array.isArray(raw.errors) || raw.errors.length === 0 || raw.errors.length > MAX_STABILITY_ITEMS) return null;

  const errors: StoredStabilityBucket[] = [];
  const seen = new Set<string>();
  for (const entry of raw.errors) {
    if (!isPlainObj(entry) || !hasOnlyKeys(entry, STABILITY_ITEM_KEYS)) return null;
    if (typeof entry.category !== "string" || !VALID_STABILITY_CATEGORIES.has(entry.category)) return null;
    if (typeof entry.error_code !== "string" || !STABILITY_ERROR_CODES.has(entry.error_code)) return null;
    const count = safeNonNegInt(entry.count);
    if (count === null || count < 1 || count > MAX_COUNT) return null;
    const key = `${entry.category}:${entry.error_code}`;
    if (seen.has(key)) return null;
    seen.add(key);
    errors.push({ category: entry.category, error_code: entry.error_code, count });
  }
  return { ...win, errors };
}

function randomTelemetryId(now = Date.now()): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    const b = new Uint8Array(16);
    crypto.getRandomValues(b);
    b[6] = (b[6]! & 0x0f) | 0x40;
    b[8] = (b[8]! & 0x3f) | 0x80;
    const hex = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
  const ts = Math.max(Date.UTC(2020, 0, 1), Math.min(MAX_VALID_TELEMETRY_TS_MS, Math.trunc(now))).toString(36);
  const rand = `${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`.slice(0, 12).padEnd(8, "0");
  return `fb-${ts}-${rand}`;
}

export function randomBatchId(): string {
  return randomTelemetryId();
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

function sanitizeRetryState(raw: unknown): TelemetryRetryState | undefined {
  if (!isPlainObj(raw)) return undefined;
  const failures =
    typeof raw.failures === "number" && Number.isFinite(raw.failures) && raw.failures >= 0
      ? Math.min(100, Math.trunc(raw.failures))
      : 0;
  const nextRetryAt = validPositiveTimestamp(raw.nextRetryAt) ?? 0;
  const oversizeHash =
    typeof raw.oversizeHash === "string" && /^[a-f0-9]{1,32}$/.test(raw.oversizeHash)
      ? raw.oversizeHash
      : undefined;
  if (failures === 0 && nextRetryAt === 0 && !oversizeHash) return undefined;
  return { failures, nextRetryAt, ...(oversizeHash ? { oversizeHash } : {}) };
}

function sanitizeV3State(raw: unknown): TelemetryV3GlobalState {
  if (!isPlainObj(raw) || raw.version !== TELEMETRY_V3_STATE_VERSION) {
    return { version: TELEMETRY_V3_STATE_VERSION };
  }
  const out: TelemetryV3GlobalState = { version: TELEMETRY_V3_STATE_VERSION };
  if (isPlainObj(raw.features)) out.features = raw.features as Record<string, StoredFeatureBucketEntry>;
  const featureLastSentAt = validPositiveTimestamp(raw.featureLastSentAt);
  if (featureLastSentAt !== undefined) out.featureLastSentAt = featureLastSentAt;
  const featureLastReceiptUtcDay = validUtcDay(raw.featureLastReceiptUtcDay);
  if (featureLastReceiptUtcDay) out.featureLastReceiptUtcDay = featureLastReceiptUtcDay;
  const featurePending = validatePendingFeatureBatch(raw.featurePending);
  if (featurePending) out.featurePending = featurePending;
  const featureRetry = sanitizeRetryState(raw.featureRetry);
  if (featureRetry) out.featureRetry = featureRetry;

  if (Array.isArray(raw.stability)) out.stability = raw.stability as StoredStabilityBucket[];
  const stabilityLastSentAt = validPositiveTimestamp(raw.stabilityLastSentAt);
  if (stabilityLastSentAt !== undefined) out.stabilityLastSentAt = stabilityLastSentAt;
  const stabilityLastReceiptUtcDay = validUtcDay(raw.stabilityLastReceiptUtcDay);
  if (stabilityLastReceiptUtcDay) out.stabilityLastReceiptUtcDay = stabilityLastReceiptUtcDay;
  const stabilityPending = validatePendingStabilityBatch(raw.stabilityPending);
  if (stabilityPending) out.stabilityPending = stabilityPending;
  const stabilityRetry = sanitizeRetryState(raw.stabilityRetry);
  if (stabilityRetry) out.stabilityRetry = stabilityRetry;

  const tokenLastReceiptUtcDay = validUtcDay(raw.tokenLastReceiptUtcDay);
  if (tokenLastReceiptUtcDay) out.tokenLastReceiptUtcDay = tokenLastReceiptUtcDay;
  const tokenPending = validatePendingTokenBatch(raw.tokenPending);
  if (tokenPending) out.tokenPending = tokenPending;
  const tokenRetry = sanitizeRetryState(raw.tokenRetry);
  if (tokenRetry) out.tokenRetry = tokenRetry;

  const pingLastAttemptAt = validPositiveTimestamp(raw.pingLastAttemptAt);
  if (pingLastAttemptAt !== undefined) out.pingLastAttemptAt = pingLastAttemptAt;
  const pingRetry = sanitizeRetryState(raw.pingRetry);
  if (pingRetry) out.pingRetry = pingRetry;

  return out;
}

function readRawMonthlyRecord(): Partial<MonthlyIdRecord> | null {
  const stored = safeReadUiValue<unknown>(TELEMETRY_MONTHLY_ID_KEY, null);
  return isPlainObj(stored) ? (stored as Partial<MonthlyIdRecord>) : null;
}

function resolveIdentityForWrite(
  stored: Partial<MonthlyIdRecord> | null,
  now: number,
): { month: string; id: string } {
  const currentMonth = telemetryMonth(now);
  // P2-3: Preserve an already-rotated newer or matching month/id so a late Dec 31 ACK
  // arriving on Jan 1 never regresses the stored month or creates a duplicate Jan ID.
  if (
    stored &&
    typeof stored.month === "string" &&
    MONTH_PATTERN.test(stored.month) &&
    stored.month >= currentMonth &&
    isValidGeneratedDeviceId(stored.id)
  ) {
    return { month: stored.month, id: stored.id.trim() };
  }
  return { month: currentMonth, id: randomTelemetryId(now) };
}

/**
 * 按月轮换的随机 id：同一个自然月（UTC）内不变；跨月重新生成并保留 `v3`。
 * 严查格式（拒收 IP 字面值、`sample-project` 等非法串与超长值），绝不把已轮换到新月的记录写回旧月。
 */
export function telemetryMonthlyId(now = Date.now()): string {
  if (!safeIsDemoMode()) safeRemoveUiValue(LEGACY_DEVICE_ID_KEY);
  const currentMonth = telemetryMonth(now);
  const stored = readRawMonthlyRecord();
  if (
    stored &&
    typeof stored.month === "string" &&
    MONTH_PATTERN.test(stored.month) &&
    stored.month >= currentMonth &&
    isValidGeneratedDeviceId(stored.id)
  ) {
    return stored.id.trim();
  }
  const id = randomTelemetryId(now);
  if (!safeIsDemoMode()) {
    const preservedV3 = stored?.v3 ? sanitizeV3State(stored.v3) : undefined;
    const nextRecord: MonthlyIdRecord = preservedV3
      ? { month: currentMonth, id, v3: preservedV3 }
      : { month: currentMonth, id };
    safeWriteUiValue(TELEMETRY_MONTHLY_ID_KEY, nextRecord);
  }
  return id;
}

export function readGlobalV3State(): TelemetryV3GlobalState {
  ensureTelemetryStorageScrubber();
  return sanitizeV3State(readRawMonthlyRecord()?.v3);
}

/** Raw check whether an unvalidated pending entry exists on disk (so corrupt entries can be cleaned up). */
export function hasRawPendingField(field: "featurePending" | "stabilityPending" | "tokenPending"): boolean {
  const rawV3 = readRawMonthlyRecord()?.v3;
  return isPlainObj(rawV3) && rawV3[field] !== undefined;
}

function buildUpdatedMonthlyRecord(
  updater: (current: TelemetryV3GlobalState) => TelemetryV3GlobalState,
  now: number,
): MonthlyIdRecord {
  const stored = readRawMonthlyRecord();
  const { month, id } = resolveIdentityForWrite(stored, now);
  const next = sanitizeV3State(updater(sanitizeV3State(stored?.v3)));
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

/** Clean-slate reset for re-enabling telemetry (R2 P1-1): fresh random ID + empty v3, zero spread of prior state. */
export function resetGlobalTelemetryStateForReenable(now = Date.now()): string {
  const prevId = readRawMonthlyRecord()?.id;
  let id = randomTelemetryId(now);
  if (prevId && id === prevId) id = randomTelemetryId(now + 1);
  if (!safeIsDemoMode()) {
    const cleanRecord: MonthlyIdRecord = {
      month: telemetryMonth(now),
      id,
      v3: { version: TELEMETRY_V3_STATE_VERSION, featureLastSentAt: now, stabilityLastSentAt: now },
    };
    safeWriteUiValue(TELEMETRY_MONTHLY_ID_KEY, cleanRecord);
  }
  return id;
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

/** Wipe all device-wide global telemetry keys + legacy per-profile keys (never in Demo). */
export function clearAllGlobalTelemetryStorage(): void {
  unpersistedPendingBatchIds.clear();
  if (safeIsDemoMode()) return;
  for (const key of GLOBAL_TELEMETRY_DATA_KEYS) safeRemoveUiValue(key);
  for (const key of LEGACY_PER_PROFILE_KEYS) safeRemoveUiValue(key);
}

let scrubbingStorage = false;
let scrubberInstalled = false;

/**
 * R2 P1-1 & P2 #9 hydration scrubber:
 * - If telemetry is disabled (`enabled === false`) and any residual telemetry key remains
 *   (e.g. interrupted opt-out or Rust mirror repair), immediately retry cleanup without
 *   touching non-telemetry preferences.
 * - On every profile hydration, purge any obsolete legacy per-profile telemetry keys.
 */
export function scrubDisabledOrLegacyTelemetryStorage(): void {
  if (scrubbingStorage || safeIsDemoMode() || !safeIsUiStoreReady()) return;
  scrubbingStorage = true;
  try {
    const disabled = safeReadUiValue<unknown>(TELEMETRY_ENABLED_KEY, undefined) === false;
    if (disabled) {
      const hasResidual =
        GLOBAL_TELEMETRY_DATA_KEYS.some((k) => safePeekUiValue(k) !== undefined) ||
        LEGACY_PER_PROFILE_KEYS.some((k) => safePeekUiValue(k) !== undefined);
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
  const prev = scrubbingStorage;
  scrubbingStorage = true;
  try {
    return fn();
  } finally {
    scrubbingStorage = prev;
  }
}

export function ensureTelemetryStorageScrubber(): void {
  if (scrubberInstalled) return;
  scrubberInstalled = true;
  safeSubscribeUiStore(() => scrubDisabledOrLegacyTelemetryStorage());
  scrubDisabledOrLegacyTelemetryStorage();
}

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

/**
 * Bounded retry gate:
 * - While `now < nextRetryAt`: blocks retries (and suppresses unchanged oversized hashes).
 * - Once `now >= nextRetryAt`: unblocks so a 413-rejected pending batch can be compacted/rebuilt
 *   instead of permanently stalling later activity (P2-1).
 */
export function isRetryBlocked(
  retry: TelemetryRetryState | undefined,
  now: number,
  payloadHash?: string,
): boolean {
  if (!retry) return false;
  if (retry.oversizeHash) {
    if (now >= retry.nextRetryAt) return false;
    return payloadHash ? retry.oversizeHash === payloadHash : true;
  }
  return retry.nextRetryAt > now;
}

/** Shrink a 413-rejected token batch by dropping least-token tail models while preserving `detail <= total`. */
export function compactPendingTokenBatch(batch: StoredPendingTokenBatch): StoredPendingTokenBatch | null {
  if (batch.models.length === 0) return null;
  const nextLen = Math.floor(batch.models.length / 2);
  return { ...batch, batchId: randomBatchId(), models: batch.models.slice(0, nextLen) };
}

/** Shrink a 413-rejected feature batch by keeping the highest-activity half. */
export function compactPendingFeatureBatch(batch: StoredPendingFeatureBatch): StoredPendingFeatureBatch | null {
  if (batch.items.length === 0) return null;
  const sorted = [...batch.items].sort(
    (a, b) => (b.used_count + b.visit_count) - (a.used_count + a.visit_count) || a.feature_id.localeCompare(b.feature_id),
  );
  return { ...batch, batchId: randomBatchId(), items: sorted.slice(0, Math.floor(sorted.length / 2)) };
}

/** Shrink a 413-rejected stability batch by keeping the highest-count half (or dropping if <= 1). */
export function compactPendingStabilityBatch(batch: StoredPendingStabilityBatch): StoredPendingStabilityBatch | null {
  if (batch.errors.length <= 1) return null;
  const sorted = [...batch.errors].sort((a, b) => b.count - a.count || a.error_code.localeCompare(b.error_code));
  return { ...batch, batchId: randomBatchId(), errors: sorted.slice(0, Math.floor(sorted.length / 2)) };
}

export function __resetTelemetryStoreForTests(): void {
  unpersistedPendingBatchIds.clear();
}
