// Pure pending-batch validators, 413 compaction, retry backoff, and canonical
// hashing for Schema v3 telemetry (Layer 1 helper extracted from telemetry-store.ts).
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
import { isIpLiteral } from "./telemetry-gate";

export const TELEMETRY_RETRY_BASE_MS = 5 * 60_000;
export const TELEMETRY_RATE_LIMIT_BASE_MS = 15 * 60_000;
export const TELEMETRY_RETRY_MAX_MS = 60 * 60_000;
export const TELEMETRY_OVERSIZE_COOLDOWN_MS = 24 * 60 * 60_000;
export const MAX_FUTURE_CLOCK_SKEW_MS = 24 * 60 * 60_000;
export const MAX_VALID_TELEMETRY_TS_MS = Date.UTC(2100, 0, 1);
export const MAX_STORED_PENDING_BYTES = 32_768;

const MAX_TOKEN_MODELS = 50;
const MAX_FEATURE_ITEMS = 60;
const MAX_STABILITY_ITEMS = 16;
const MAX_COUNT = 9_999;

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

export interface PendingBatchBounds {
  minAllowedMs?: number;
  maxEndMs?: number;
}

export function isPlainObj(v: unknown): v is Record<string, unknown> {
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

export function isPlausibleTimestamp(value: unknown, now?: number): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return undefined;
  const n = Math.trunc(value);
  if (!Number.isSafeInteger(n) || n > MAX_VALID_TELEMETRY_TS_MS) return undefined;
  if (now !== undefined && n > now + MAX_FUTURE_CLOCK_SKEW_MS) return undefined;
  return n;
}

export function withinStoredSizeLimit(raw: unknown): boolean {
  try {
    const json = JSON.stringify(raw);
    return typeof json === "string" && new TextEncoder().encode(json).byteLength <= MAX_STORED_PENDING_BYTES;
  } catch {
    return false;
  }
}

export function validateBatchWindow(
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

/** Deep whitelist validator & normalizer for restored/serialized `tokenPending` batches (R2 P1-2). */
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

export function randomTelemetryId(now = Date.now()): string {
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

/** Order-independent canonical JSON serializer for stable 413 cooldown hashing (R3 P2-3). */
export function canonicalJsonStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJsonStringify(item)).join(",")}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  const entries: string[] = [];
  for (const k of keys) {
    if (obj[k] === undefined) continue;
    entries.push(`${JSON.stringify(k)}:${canonicalJsonStringify(obj[k])}`);
  }
  return `{${entries.join(",")}}`;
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

export function isRetryBlocked(
  retry: TelemetryRetryState | undefined,
  now: number,
  payloadHash?: string,
): boolean {
  if (!retry) return false;
  if (retry.nextRetryAt > now + TELEMETRY_OVERSIZE_COOLDOWN_MS + MAX_FUTURE_CLOCK_SKEW_MS) {
    return false;
  }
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

/** Shrink a 413-rejected feature batch, returning omitted rows so counts are requeued rather than dropped. */
export function compactPendingFeatureBatch(batch: StoredPendingFeatureBatch): {
  compacted: StoredPendingFeatureBatch | null;
  omitted: StoredPendingFeatureBatch["items"];
} {
  if (batch.items.length <= 1) {
    return { compacted: null, omitted: batch.items.map((item) => ({ ...item })) };
  }
  const sorted = [...batch.items].sort(
    (a, b) => (b.used_count + b.visit_count) - (a.used_count + a.visit_count) || a.feature_id.localeCompare(b.feature_id),
  );
  const split = Math.floor(sorted.length / 2);
  return {
    compacted: { ...batch, batchId: randomBatchId(), items: sorted.slice(0, split) },
    omitted: sorted.slice(split),
  };
}

/** Shrink a 413-rejected stability batch, returning omitted rows so counts are requeued rather than dropped. */
export function compactPendingStabilityBatch(batch: StoredPendingStabilityBatch): {
  compacted: StoredPendingStabilityBatch | null;
  omitted: StoredStabilityBucket[];
} {
  if (batch.errors.length <= 1) {
    return { compacted: null, omitted: batch.errors.map((item) => ({ ...item })) };
  }
  const sorted = [...batch.errors].sort((a, b) => b.count - a.count || a.error_code.localeCompare(b.error_code));
  const split = Math.floor(sorted.length / 2);
  return {
    compacted: { ...batch, batchId: randomBatchId(), errors: sorted.slice(0, split) },
    omitted: sorted.slice(split),
  };
}
