// 使用统计（Schema v3）。社区版上报到官方统计端点，企业版与纯净版 telemetryUrl 为空，
// 零外联。默认开启，可在首次引导第 1 步或「高级 → 偏好设置 → 安全与隐私」关闭
// （hermes.telemetry-enabled）。
import { sendPerfDaily } from "./telemetry-perf-report";
export { buildPerfTelemetryPayload, type PerfDailyTelemetryPayload } from "./telemetry-payloads";
import { fetchExternalJSON } from "./transport";
import { getUiTurnStatsWindow, readUiValue, writeUiValue } from "./ui-store";
import {
  canRecordTelemetry,
  getTelemetryToggleEpoch,
  isTelemetryEnabled,
  resolveTelemetryUrl,
  safeUiStoreGeneration,
  TELEMETRY_ENABLED_KEY,
  TELEMETRY_PRIVACY_URL,
  TELEMETRY_SCHEMA_VERSION,
} from "./telemetry-gate";
import {
  canonicalJsonStringify,
  clearPendingBatchUnpersisted,
  compactPendingFeatureBatch,
  compactPendingStabilityBatch,
  compactPendingTokenBatch,
  computeNextRetryState,
  ensureTelemetryStorageScrubber,
  hashTelemetryBody,
  hasRawPendingField,
  isPendingBatchUnpersisted,
  isPlausibleTimestamp,
  isRetryBlocked,
  markPendingBatchUnpersisted,
  MAX_FUTURE_CLOCK_SKEW_MS,
  randomBatchId,
  readGlobalV3State,
  scrubDisabledOrLegacyTelemetryStorage,
  TELEMETRY_LAST_PING_KEY,
  TELEMETRY_MONTHLY_ID_KEY,
  TELEMETRY_OVERSIZE_COOLDOWN_MS,
  TELEMETRY_RATE_LIMIT_BASE_MS,
  TELEMETRY_RETRY_BASE_MS,
  TELEMETRY_RETRY_MAX_MS,
  telemetryMonth,
  telemetryMonthlyId,
  TelemetryOversizeError,
  telemetryUtcDay,
  TOKEN_USAGE_LAST_REPORTED_KEY,
  updateGlobalV3State,
  updateGlobalV3StateDurable,
  USAGE_MIN_ALLOWED_KEY,
  validatePendingFeatureBatch,
  validatePendingStabilityBatch,
  validatePendingTokenBatch,
  type StoredPendingTokenBatch,
} from "./telemetry-store";
import {
  clearTelemetryLocalState,
  flushAllTelemetryBucketsNow,
  setTelemetryEnabledPreference,
} from "./telemetry-consent";
import {
  acknowledgeFeaturePendingBatch,
  compactAndPersistFeaturePendingDurable,
  discardFeaturePendingBatch,
  freezeFeaturePendingBatchDurable,
  persistExistingFeaturePendingDurable,
  snapshotFeatureTelemetryForReport,
  type ProfileCountBucket,
  type TelemetryFeatureItem,
} from "./telemetry-features";
import { collectReadOnlyCapabilitySnapshot } from "./telemetry-snapshot";
import {
  acknowledgeStabilityPendingBatch,
  compactAndPersistStabilityPendingDurable,
  discardStabilityPendingBatch,
  freezeStabilityPendingBatchDurable,
  persistExistingStabilityPendingDurable,
  recordStabilityError,
  snapshotStabilityErrorsForReport,
  type StabilityCategory,
  type StabilityErrorBucket,
  type UpdateMirrorSource,
  type UpdateOutcomeComponent,
  type UpdateOutcomeInput,
  type UpdateOutcomeResult,
  type UpdateOutcomeStage,
} from "./telemetry-stability";
import {
  buildFeatureUsageTelemetryPayload,
  buildStabilityTelemetryPayload,
  buildTelemetryPayload,
  buildTokenUsagePayloadFromFrozen,
  buildTokenUsageTelemetryPayload,
  buildUpdateOutcomePayload,
  captureColdStartBucketOnce,
  collectPingContext,
  createTokenUsageAggregator,
  hasTurnScopedUsage,
  sanitizeTelemetryVersion,
  telemetryArch,
  telemetryBootstrapOutcome,
  telemetryColdStartBucket,
  telemetryConnectionMode,
  telemetryCoreVersion,
  telemetryInstallKind,
  type BasicTelemetryPayload,
  type FeatureUsageDailyTelemetryPayload,
  type FeatureUsagePayloadInput,
  type StabilityDailyTelemetryPayload,
  type StabilityPayloadInput,
  type TelemetryArch,
  type TelemetryBootstrapOutcome,
  type TelemetryColdStartBucket,
  type TelemetryConnectionMode,
  type TelemetryInstallKind,
  type TelemetryPayload,
  type TelemetryPingContext,
  type TokenUsageDailyTelemetryPayload,
  type TokenUsageTelemetryMetrics,
  type TokenUsageTelemetryModel,
  type UpdateOutcomeTelemetryPayload,
} from "./telemetry-payloads";

export {
  buildFeatureUsageTelemetryPayload, buildStabilityTelemetryPayload, buildTelemetryPayload,
  buildTokenUsagePayloadFromFrozen, buildTokenUsageTelemetryPayload, buildUpdateOutcomePayload,
  captureColdStartBucketOnce, clearTelemetryLocalState, flushAllTelemetryBucketsNow,
  hasTurnScopedUsage, isTelemetryEnabled, recordStabilityError, sanitizeTelemetryVersion,
  setTelemetryEnabledPreference, TELEMETRY_ENABLED_KEY, TELEMETRY_LAST_PING_KEY,
  TELEMETRY_MONTHLY_ID_KEY, TELEMETRY_OVERSIZE_COOLDOWN_MS, TELEMETRY_PRIVACY_URL,
  TELEMETRY_RATE_LIMIT_BASE_MS, TELEMETRY_RETRY_BASE_MS, TELEMETRY_RETRY_MAX_MS,
  TELEMETRY_SCHEMA_VERSION, telemetryArch, telemetryBootstrapOutcome, telemetryColdStartBucket,
  telemetryConnectionMode, telemetryCoreVersion, telemetryInstallKind, telemetryMonth,
  telemetryMonthlyId, telemetryUtcDay, TOKEN_USAGE_LAST_REPORTED_KEY,
};
export type {
  BasicTelemetryPayload, FeatureUsageDailyTelemetryPayload, FeatureUsagePayloadInput,
  StabilityCategory, StabilityDailyTelemetryPayload, StabilityErrorBucket, StabilityPayloadInput,
  TelemetryArch, TelemetryBootstrapOutcome, TelemetryColdStartBucket, TelemetryConnectionMode,
  TelemetryInstallKind, TelemetryPayload, TelemetryPingContext, TokenUsageDailyTelemetryPayload,
  TokenUsageTelemetryMetrics, TokenUsageTelemetryModel, UpdateMirrorSource, UpdateOutcomeComponent,
  UpdateOutcomeInput, UpdateOutcomeResult, UpdateOutcomeStage, UpdateOutcomeTelemetryPayload,
};

/**
 * 设置页「使用统计」的一句话说明。安装条款 legal/EULA.zh-CN.txt 里的「使用统计」
 * 段落用同样的说法，改这里要同步改那边。
 */
export const TELEMETRY_SETTINGS_SUMMARY = "收集必要的使用信息，帮助改进社区版。";
const USAGE_PAGE_SIZE = 20_000;
export const PING_INTERVAL_MS = 24 * 60 * 60 * 1000;
export const MAX_TELEMETRY_BODY_BYTES = 32_768;

ensureTelemetryStorageScrubber();

function numericTimestamp(value: unknown, now?: number): number | null {
  const n = typeof value === "number" ? value : Number(value);
  return isPlausibleTimestamp(n, now) ?? null;
}

function usageCursor(now?: number): number | null {
  return numericTimestamp(readUiValue<unknown>(TOKEN_USAGE_LAST_REPORTED_KEY, 0), now);
}

function featureCursor(now?: number): number | null {
  return numericTimestamp(readGlobalV3State(now).featureLastSentAt, now);
}

function stabilityCursor(now?: number): number | null {
  return numericTimestamp(readGlobalV3State(now).stabilityLastSentAt, now);
}

function ensureUsageFloor(now: number): number {
  const existing = numericTimestamp(readUiValue<unknown>(USAGE_MIN_ALLOWED_KEY, 0), now);
  if (existing !== null) return existing;
  const floor = usageCursor(now) ?? now;
  writeUiValue(USAGE_MIN_ALLOWED_KEY, floor);
  return floor;
}

export function advanceTelemetryUsageCursor(nextCursor = Date.now(), now = nextCursor): void {
  const current = usageCursor(Math.max(nextCursor, now)) ?? 0;
  writeUiValue(TOKEN_USAGE_LAST_REPORTED_KEY, Math.max(current, nextCursor));
}

export function isPingDue(lastPingAt: unknown, now: number, interval = PING_INTERVAL_MS): boolean {
  const last = typeof lastPingAt === "number" ? lastPingAt : Number(lastPingAt);
  if (!Number.isFinite(last) || last <= 0 || last > now + MAX_FUTURE_CLOCK_SKEW_MS) return true;
  return now - last >= interval;
}

function serializeAndMeasure(payload: TelemetryPayload): { body: string; byteLength: number; hash: string } {
  const body = JSON.stringify(payload);
  const byteLength = new TextEncoder().encode(body).byteLength;
  const { period_end_ms: _end, ...stableContent } = payload as unknown as Record<string, unknown>;
  return { body, byteLength, hash: hashTelemetryBody(canonicalJsonStringify(stableContent)) };
}

function isEmptyJsonObject(value: unknown): boolean {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.keys(value as Record<string, unknown>).length === 0
  );
}

/** Strict Hub success contract (P2-2): ONLY HTTP 200 with JSON `{}` counts as acknowledged. */
async function post(payload: TelemetryPayload): Promise<void> {
  const url = resolveTelemetryUrl();
  if (!url) throw new Error("Telemetry endpoint disabled");
  const { body, byteLength, hash } = serializeAndMeasure(payload);
  if (byteLength > MAX_TELEMETRY_BODY_BYTES) {
    throw new TelemetryOversizeError(hash, byteLength);
  }
  const response = await fetchExternalJSON<unknown>(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
    expectedStatus: 200,
  });
  if (!isEmptyJsonObject(response)) {
    throw new Error("Telemetry server returned unexpected response body");
  }
}

function discardTokenPending(now: number): void {
  updateGlobalV3State((current) => {
    const { tokenPending: _p, tokenRetry: _r, ...rest } = current;
    return rest;
  }, now);
}

let pingInFlight: Promise<boolean> | null = null;

async function sendTelemetryPing(now: number): Promise<boolean> {
  scrubDisabledOrLegacyTelemetryStorage();
  if (!canRecordTelemetry()) return false;
  const startEpoch = getTelemetryToggleEpoch();
  const originGen = safeUiStoreGeneration();
  const minAllowedMs = ensureUsageFloor(now);
  if (!isPingDue(readUiValue<unknown>(TELEMETRY_LAST_PING_KEY, 0), now)) return false;

  const stillEnabled = () =>
    startEpoch === getTelemetryToggleEpoch() &&
    originGen === safeUiStoreGeneration() &&
    canRecordTelemetry() &&
    readUiValue<unknown>(USAGE_MIN_ALLOWED_KEY, null) === minAllowedMs;

  const payload = buildTelemetryPayload("ping", telemetryMonthlyId(now), undefined, collectPingContext());
  const { hash } = serializeAndMeasure(payload);
  const v3 = readGlobalV3State(now);
  if (isRetryBlocked(v3.pingRetry, now, hash)) return false;

  updateGlobalV3State((current) => ({ ...current, pingLastAttemptAt: now }), now);
  try {
    await post(payload);
    if (!stillEnabled()) return false;
    writeUiValue(TELEMETRY_LAST_PING_KEY, now);
    updateGlobalV3State((current) => {
      const { pingRetry: _r, ...rest } = current;
      return rest;
    }, now);
    return true;
  } catch (error) {
    if (stillEnabled()) {
      updateGlobalV3State((current) => ({
        ...current,
        pingRetry: computeNextRetryState(current.pingRetry, error, now, hash),
      }), now);
    }
    return false;
  }
}

export async function sendTelemetryPingIfDue(now = Date.now()): Promise<boolean> {
  if (pingInFlight) return pingInFlight;
  pingInFlight = sendTelemetryPing(now).finally(() => {
    pingInFlight = null;
  });
  return pingInFlight;
}

let tokenUsageTelemetryInFlight: Promise<boolean> | null = null;

async function sendTokenUsageTelemetry(untilMs: number): Promise<boolean> {
  const enteredWallMs = Date.now();
  scrubDisabledOrLegacyTelemetryStorage();
  if (!canRecordTelemetry()) return false;
  const startEpoch = getTelemetryToggleEpoch();
  const originGen = safeUiStoreGeneration();
  const minAllowedMs = ensureUsageFloor(untilMs);
  const currentCursor = usageCursor(untilMs) ?? 0;
  const maxEndMs = untilMs + PING_INTERVAL_MS;

  const stillEnabled = () =>
    startEpoch === getTelemetryToggleEpoch() &&
    originGen === safeUiStoreGeneration() &&
    canRecordTelemetry() &&
    readUiValue<unknown>(USAGE_MIN_ALLOWED_KEY, null) === minAllowedMs;

  const verifyCommittedTokenCandidate = (expectedId: string): StoredPendingTokenBatch | null => {
    if (!stillEnabled() || isPendingBatchUnpersisted(expectedId)) return null;
    const verified = validatePendingTokenBatch(readGlobalV3State(untilMs).tokenPending, { minAllowedMs, maxEndMs });
    return verified && verified.batchId === expectedId ? verified : null;
  };

  const v3Initial = readGlobalV3State(untilMs);
  let pending: StoredPendingTokenBatch | undefined = validatePendingTokenBatch(
    v3Initial.tokenPending,
    { minAllowedMs, maxEndMs },
  ) ?? undefined;

  // Discard corrupt, tampered, or pre-consent tokenPending WITHOUT advancing cursor (R2 P1-1 & P1-2).
  if (!pending && hasRawPendingField("tokenPending")) {
    discardTokenPending(untilMs);
  }
  if (pending && currentCursor >= pending.periodEndMs) {
    discardTokenPending(untilMs);
    pending = undefined;
  }

  // P2-1 & R3 P1-4: After 413 cooldown expires, compact oversized pending token batch and verify exact ID after await.
  if (pending && v3Initial.tokenRetry?.oversizeHash && untilMs >= v3Initial.tokenRetry.nextRetryAt) {
    const prevBatchId = pending.batchId;
    const compacted = compactPendingTokenBatch(pending);
    if (!compacted) {
      discardTokenPending(untilMs);
      pending = undefined;
    } else {
      markPendingBatchUnpersisted(compacted.batchId);
      let wrote = false;
      const durable = await updateGlobalV3StateDurable((current) => {
        if (!current.tokenPending || current.tokenPending.batchId !== prevBatchId) return current;
        wrote = true;
        const { tokenRetry: _r, ...rest } = current;
        return { ...rest, tokenPending: compacted };
      }, untilMs);
      if (durable && wrote && readGlobalV3State(untilMs).tokenPending?.batchId === compacted.batchId) {
        clearPendingBatchUnpersisted(compacted.batchId);
      }
      const verified = durable && wrote ? verifyCommittedTokenCandidate(compacted.batchId) : null;
      if (!verified) return false;
      pending = verified;
    }
  }

  let payload: TokenUsageDailyTelemetryPayload | null = null;
  if (pending) {
    payload = buildTokenUsagePayloadFromFrozen({
      deviceId: telemetryMonthlyId(untilMs),
      batchId: pending.batchId,
      periodStartMs: pending.periodStartMs,
      periodEndMs: pending.periodEndMs,
      totals: pending.totals,
      models: pending.models,
    });
    if (!payload) {
      discardTokenPending(untilMs);
      return false;
    }
    const { hash } = serializeAndMeasure(payload);
    if (isRetryBlocked(readGlobalV3State(untilMs).tokenRetry, untilMs, hash)) return false;
    if (isPendingBatchUnpersisted(pending.batchId)) {
      const candidateId = pending.batchId;
      let wrote = false;
      const durable = await updateGlobalV3StateDurable((current) => {
        if (current.tokenPending && current.tokenPending.batchId !== candidateId) return current;
        wrote = true;
        return { ...current, tokenPending: pending };
      }, untilMs);
      if (durable && wrote && readGlobalV3State(untilMs).tokenPending?.batchId === candidateId) {
        clearPendingBatchUnpersisted(candidateId);
      }
      const verified = durable && wrote ? verifyCommittedTokenCandidate(candidateId) : null;
      if (!verified) return false;
      pending = verified;
    }
  } else {
    // R2 P1-3: Never start a second token_usage_daily window on the same Hub UTC receipt day.
    if (readGlobalV3State(untilMs).tokenLastReceiptUtcDay === telemetryUtcDay(untilMs)) return false;
    const sinceMs = Math.max(minAllowedMs, currentCursor);
    if (!isPingDue(sinceMs, untilMs)) return false;
    const tokenRetry = readGlobalV3State(untilMs).tokenRetry;
    if (!tokenRetry?.oversizeHash && isRetryBlocked(tokenRetry, untilMs)) return false;

    const aggregate = createTokenUsageAggregator();
    let afterId: string | undefined;
    try {
      for (;;) {
        const page = await getUiTurnStatsWindow({
          sinceMs, untilMs, minAllowedMs, allProfiles: true, limit: USAGE_PAGE_SIZE, afterId,
        });
        if (!stillEnabled() || (usageCursor(untilMs) ?? 0) > sinceMs) return false;
        aggregate.add(page);
        if (page.length < USAGE_PAGE_SIZE) break;
        const lastId = page.at(-1)?.id;
        if (!lastId || lastId === afterId) return false;
        afterId = lastId;
      }
    } catch {
      return false;
    }

    payload = aggregate.payload({
      deviceId: telemetryMonthlyId(untilMs),
      periodStartMs: sinceMs,
      periodEndMs: untilMs,
    });
    if (!payload || !stillEnabled()) return false;
    const { byteLength, hash } = serializeAndMeasure(payload);
    if (isRetryBlocked(readGlobalV3State(untilMs).tokenRetry, untilMs, hash)) return false;
    if (byteLength > MAX_TELEMETRY_BODY_BYTES) {
      updateGlobalV3State((current) => ({
        ...current,
        tokenRetry: computeNextRetryState(current.tokenRetry, new TelemetryOversizeError(hash, byteLength), untilMs, hash),
      }), untilMs);
      return false;
    }

    const frozen: StoredPendingTokenBatch = {
      batchId: randomBatchId(),
      periodStartMs: sinceMs,
      periodEndMs: untilMs,
      totals: payload.totals,
      models: payload.models,
    };
    // R2/R3 P1-4: Await durable persistence of the immutable candidate and verify exact ID before POST.
    markPendingBatchUnpersisted(frozen.batchId);
    let wrote = false;
    const durable = await updateGlobalV3StateDurable(
      (current) => {
        if (current.tokenPending) return current;
        wrote = true;
        return { ...current, tokenPending: frozen };
      },
      untilMs,
    );
    if (durable && wrote && readGlobalV3State(untilMs).tokenPending?.batchId === frozen.batchId) {
      clearPendingBatchUnpersisted(frozen.batchId);
    }
    const verified = durable && wrote ? verifyCommittedTokenCandidate(frozen.batchId) : null;
    if (!verified) return false;
    pending = verified;
  }

  if (!verifyCommittedTokenCandidate(pending.batchId)) return false;
  const { hash } = serializeAndMeasure(payload);
  try {
    await post(payload);
    if (!stillEnabled() || (usageCursor(untilMs) ?? 0) > pending.periodStartMs) return false;
    // R3 P1-3: Compute conservative receipt UTC day from fresh clock after ACK while advancing window to periodEndMs.
    const receiptNow = untilMs + Math.max(0, Date.now() - enteredWallMs);
    let acked = false;
    updateGlobalV3State((current) => {
      if (!current.tokenPending || current.tokenPending.batchId !== pending!.batchId) return current;
      acked = true;
      const { tokenPending: _p, tokenRetry: _r, ...rest } = current;
      return { ...rest, tokenLastReceiptUtcDay: telemetryUtcDay(receiptNow) };
    }, receiptNow);
    if (acked) {
      clearPendingBatchUnpersisted(pending.batchId);
      advanceTelemetryUsageCursor(pending.periodEndMs, receiptNow);
    }
    return acked;
  } catch (error) {
    if (stillEnabled()) {
      updateGlobalV3State((current) => ({
        ...current,
        tokenRetry: computeNextRetryState(current.tokenRetry, error, untilMs, hash),
      }), untilMs);
    }
    return false;
  }
}

export async function sendTokenUsageTelemetryIfDue(now = Date.now()): Promise<boolean> {
  if (tokenUsageTelemetryInFlight) return tokenUsageTelemetryInFlight;
  tokenUsageTelemetryInFlight = sendTokenUsageTelemetry(now).finally(() => {
    tokenUsageTelemetryInFlight = null;
  });
  return tokenUsageTelemetryInFlight;
}

let featureUsageTelemetryInFlight: Promise<boolean> | null = null;

async function sendFeatureUsageTelemetry(untilMs: number): Promise<boolean> {
  const enteredWallMs = Date.now();
  scrubDisabledOrLegacyTelemetryStorage();
  if (!canRecordTelemetry()) return false;
  const startEpoch = getTelemetryToggleEpoch();
  const originGen = safeUiStoreGeneration();
  const minAllowedMs = ensureUsageFloor(untilMs);
  const maxEndMs = untilMs + PING_INTERVAL_MS;

  const stillEnabled = () =>
    startEpoch === getTelemetryToggleEpoch() &&
    originGen === safeUiStoreGeneration() &&
    canRecordTelemetry() &&
    readUiValue<unknown>(USAGE_MIN_ALLOWED_KEY, null) === minAllowedMs;

  const verifyCommittedFeatureCandidate = (expectedId: string) => {
    if (!stillEnabled() || isPendingBatchUnpersisted(expectedId)) return null;
    const verified = validatePendingFeatureBatch(readGlobalV3State(untilMs).featurePending, { minAllowedMs, maxEndMs });
    return verified && verified.batchId === expectedId ? verified : null;
  };

  const v3 = readGlobalV3State(untilMs);
  let pending = validatePendingFeatureBatch(v3.featurePending, { minAllowedMs, maxEndMs }) ?? undefined;
  if (!pending && hasRawPendingField("featurePending")) {
    discardFeaturePendingBatch(untilMs);
  }

  // P2-1/P2-3 & R3 P1-4: Compact 413-rejected feature batch, requeuing omitted counts and verifying exact candidate ID.
  if (pending && v3.featureRetry?.oversizeHash && untilMs >= v3.featureRetry.nextRetryAt) {
    const prevBatchId = pending.batchId;
    const { compacted, omitted } = compactPendingFeatureBatch(pending);
    const durable = await compactAndPersistFeaturePendingDurable(prevBatchId, compacted, omitted, untilMs);
    if (!durable || !stillEnabled()) return false;
    if (!compacted) {
      pending = undefined;
    } else {
      const verified = verifyCommittedFeatureCandidate(compacted.batchId);
      if (!verified) return false;
      pending = verified;
    }
  }

  if (!pending) {
    // R2 P1-3: Never start a second feature_usage_daily window on the same Hub UTC receipt day.
    if (readGlobalV3State(untilMs).featureLastReceiptUtcDay === telemetryUtcDay(untilMs)) return false;
    const sinceMs = Math.max(minAllowedMs, featureCursor(untilMs) ?? 0);
    if (!isPingDue(sinceMs, untilMs)) return false;
    const retry = readGlobalV3State(untilMs).featureRetry;
    if (!retry?.oversizeHash && isRetryBlocked(retry, untilMs)) return false;
    const { profileCountBucket } = collectReadOnlyCapabilitySnapshot(untilMs);
    if (!stillEnabled() || (featureCursor(untilMs) ?? 0) > sinceMs) return false;
    const candidate = buildFeatureUsageTelemetryPayload({
      deviceId: telemetryMonthlyId(untilMs),
      features: snapshotFeatureTelemetryForReport().items,
      periodStartMs: sinceMs,
      periodEndMs: untilMs,
      installKind: telemetryInstallKind(),
      connectionMode: telemetryConnectionMode(),
      profileCountBucket,
    });
    const candidateInfo = serializeAndMeasure(candidate);
    if (isRetryBlocked(readGlobalV3State(untilMs).featureRetry, untilMs, candidateInfo.hash)) return false;
    if (candidateInfo.byteLength > MAX_TELEMETRY_BODY_BYTES) {
      updateGlobalV3State((current) => ({
        ...current,
        featureRetry: computeNextRetryState(
          current.featureRetry,
          new TelemetryOversizeError(candidateInfo.hash, candidateInfo.byteLength),
          untilMs,
          candidateInfo.hash,
        ),
      }), untilMs);
      return false;
    }
    // R2/R3 P1-4: Await durable persistence of the immutable candidate and verify exact ID before POST.
    const frozen = await freezeFeaturePendingBatchDurable({
      periodStartMs: sinceMs,
      periodEndMs: untilMs,
      installKind: telemetryInstallKind(),
      connectionMode: telemetryConnectionMode(),
      profileCountBucket,
      now: untilMs,
    });
    const verified = frozen && frozen.durable ? verifyCommittedFeatureCandidate(frozen.batch.batchId) : null;
    if (!verified) return false;
    pending = verified;
  } else if (isPendingBatchUnpersisted(pending.batchId)) {
    const candidateId = pending.batchId;
    const durable = await persistExistingFeaturePendingDurable(pending, untilMs);
    const verified = durable ? verifyCommittedFeatureCandidate(candidateId) : null;
    if (!verified) return false;
    pending = verified;
  }

  if (!verifyCommittedFeatureCandidate(pending.batchId)) return false;
  const payload = buildFeatureUsageTelemetryPayload({
    deviceId: telemetryMonthlyId(untilMs),
    features: pending.items as TelemetryFeatureItem[],
    periodStartMs: pending.periodStartMs,
    periodEndMs: pending.periodEndMs,
    installKind: pending.installKind as TelemetryInstallKind | undefined,
    connectionMode: pending.connectionMode as TelemetryConnectionMode | undefined,
    profileCountBucket: pending.profileCountBucket as ProfileCountBucket | undefined,
  });
  const { hash } = serializeAndMeasure(payload);
  if (isRetryBlocked(readGlobalV3State(untilMs).featureRetry, untilMs, hash)) return false;

  try {
    await post(payload);
    if (!stillEnabled()) return false;
    const receiptNow = untilMs + Math.max(0, Date.now() - enteredWallMs);
    return acknowledgeFeaturePendingBatch(pending.batchId, receiptNow);
  } catch (error) {
    if (stillEnabled()) {
      updateGlobalV3State((current) => ({
        ...current,
        featureRetry: computeNextRetryState(current.featureRetry, error, untilMs, hash),
      }), untilMs);
    }
    return false;
  }
}

export async function sendFeatureUsageTelemetryIfDue(now = Date.now()): Promise<boolean> {
  if (featureUsageTelemetryInFlight) return featureUsageTelemetryInFlight;
  featureUsageTelemetryInFlight = sendFeatureUsageTelemetry(now).finally(() => {
    featureUsageTelemetryInFlight = null;
  });
  return featureUsageTelemetryInFlight;
}

let stabilityTelemetryInFlight: Promise<boolean> | null = null;

async function sendStabilityTelemetry(untilMs: number): Promise<boolean> {
  const enteredWallMs = Date.now();
  scrubDisabledOrLegacyTelemetryStorage();
  if (!canRecordTelemetry()) return false;
  const startEpoch = getTelemetryToggleEpoch();
  const originGen = safeUiStoreGeneration();
  const minAllowedMs = ensureUsageFloor(untilMs);
  const maxEndMs = untilMs + PING_INTERVAL_MS;

  const stillEnabled = () =>
    startEpoch === getTelemetryToggleEpoch() &&
    originGen === safeUiStoreGeneration() &&
    canRecordTelemetry() &&
    readUiValue<unknown>(USAGE_MIN_ALLOWED_KEY, null) === minAllowedMs;

  const verifyCommittedStabilityCandidate = (expectedId: string) => {
    if (!stillEnabled() || isPendingBatchUnpersisted(expectedId)) return null;
    const verified = validatePendingStabilityBatch(readGlobalV3State(untilMs).stabilityPending, { minAllowedMs, maxEndMs });
    return verified && verified.batchId === expectedId ? verified : null;
  };

  const v3 = readGlobalV3State(untilMs);
  let pending = validatePendingStabilityBatch(v3.stabilityPending, { minAllowedMs, maxEndMs }) ?? undefined;
  // Discard empty/corrupt/pre-consent stabilityPending WITHOUT advancing cursor (R2 P1-1, P1-2, P2-1).
  if (!pending && hasRawPendingField("stabilityPending")) {
    discardStabilityPendingBatch(untilMs);
  }

  // P2-1/P2-3 & R3 P1-4: Compact 413-rejected stability batch, requeuing omitted counts and verifying exact candidate ID.
  if (pending && v3.stabilityRetry?.oversizeHash && untilMs >= v3.stabilityRetry.nextRetryAt) {
    const prevBatchId = pending.batchId;
    const { compacted, omitted } = compactPendingStabilityBatch(pending);
    const durable = await compactAndPersistStabilityPendingDurable(prevBatchId, compacted, omitted, untilMs);
    if (!durable || !stillEnabled()) return false;
    if (!compacted) {
      pending = undefined;
    } else {
      const verified = verifyCommittedStabilityCandidate(compacted.batchId);
      if (!verified) return false;
      pending = verified;
    }
  }

  if (!pending) {
    // R2 P1-3: Never start a second stability_daily window on the same Hub UTC receipt day.
    if (readGlobalV3State(untilMs).stabilityLastReceiptUtcDay === telemetryUtcDay(untilMs)) return false;
    const sinceMs = Math.max(minAllowedMs, stabilityCursor(untilMs) ?? 0);
    if (!isPingDue(sinceMs, untilMs)) return false;
    const retry = readGlobalV3State(untilMs).stabilityRetry;
    if (!retry?.oversizeHash && isRetryBlocked(retry, untilMs)) return false;
    const preview = buildStabilityTelemetryPayload({
      deviceId: telemetryMonthlyId(untilMs),
      errors: snapshotStabilityErrorsForReport().errors,
      periodStartMs: sinceMs,
      periodEndMs: untilMs,
    });
    if (!preview) return false;
    const previewInfo = serializeAndMeasure(preview);
    if (isRetryBlocked(readGlobalV3State(untilMs).stabilityRetry, untilMs, previewInfo.hash)) return false;
    if (previewInfo.byteLength > MAX_TELEMETRY_BODY_BYTES) {
      updateGlobalV3State((current) => ({
        ...current,
        stabilityRetry: computeNextRetryState(
          current.stabilityRetry,
          new TelemetryOversizeError(previewInfo.hash, previewInfo.byteLength),
          untilMs,
          previewInfo.hash,
        ),
      }), untilMs);
      return false;
    }
    const frozen = await freezeStabilityPendingBatchDurable({
      periodStartMs: sinceMs,
      periodEndMs: untilMs,
      now: untilMs,
    });
    const verified = frozen && frozen.durable ? verifyCommittedStabilityCandidate(frozen.batch.batchId) : null;
    if (!verified) return false;
    pending = verified;
  } else if (isPendingBatchUnpersisted(pending.batchId)) {
    const candidateId = pending.batchId;
    const durable = await persistExistingStabilityPendingDurable(pending, untilMs);
    const verified = durable ? verifyCommittedStabilityCandidate(candidateId) : null;
    if (!verified) return false;
    pending = verified;
  }

  if (!verifyCommittedStabilityCandidate(pending.batchId)) return false;
  const payload = buildStabilityTelemetryPayload({
    deviceId: telemetryMonthlyId(untilMs),
    errors: pending.errors as StabilityErrorBucket[],
    periodStartMs: pending.periodStartMs,
    periodEndMs: pending.periodEndMs,
  });
  if (!payload) {
    // Never advance cursor for an empty/invalid stability batch (P2-1).
    if (stillEnabled()) discardStabilityPendingBatch(untilMs);
    return false;
  }
  const { hash } = serializeAndMeasure(payload);
  if (isRetryBlocked(readGlobalV3State(untilMs).stabilityRetry, untilMs, hash)) return false;

  try {
    await post(payload);
    if (!stillEnabled()) return false;
    const receiptNow = untilMs + Math.max(0, Date.now() - enteredWallMs);
    return acknowledgeStabilityPendingBatch(pending.batchId, receiptNow);
  } catch (error) {
    if (stillEnabled()) {
      updateGlobalV3State((current) => ({
        ...current,
        stabilityRetry: computeNextRetryState(current.stabilityRetry, error, untilMs, hash),
      }), untilMs);
    }
    return false;
  }
}

export async function sendStabilityTelemetryIfDue(now = Date.now()): Promise<boolean> {
  if (stabilityTelemetryInFlight) return stabilityTelemetryInFlight;
  stabilityTelemetryInFlight = sendStabilityTelemetry(now).finally(() => {
    stabilityTelemetryInFlight = null;
  });
  return stabilityTelemetryInFlight;
}

export function sendPerfTelemetryIfDue(now = Date.now()): Promise<boolean> {
  return sendPerfDaily(now, {
    interval: PING_INTERVAL_MS,
    floor: ensureUsageFloor,
    measure: serializeAndMeasure,
    post,
  });
}

export function reportUpdateOutcome(input: UpdateOutcomeInput, now = Date.now()): void {
  if (!canRecordTelemetry()) return;
  const payload = buildUpdateOutcomePayload(input, telemetryMonthlyId(now));
  if (!payload) return;
  void post(payload).catch(() => {});
}

export function reportPromoClick(providerId: string): void {
  if (!canRecordTelemetry() || !providerId) return;
  void post(buildTelemetryPayload("promo_click", telemetryMonthlyId(), providerId)).catch(() => {});
}
