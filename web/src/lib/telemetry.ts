// 使用统计（Schema v3）。社区版上报到官方统计端点，企业版与纯净版 telemetryUrl 为空，
// 零外联。默认开启，可在首次引导第 1 步或「高级 → 偏好设置 → 安全与隐私」关闭
// （hermes.telemetry-enabled）。
import { fetchExternalJSON } from "./transport";
import { getUiTurnStatsWindow, readUiValue, writeUiValue } from "./ui-store";
import {
  bumpTelemetryToggleEpoch,
  canRecordTelemetry,
  getTelemetryToggleEpoch,
  isTelemetryEnabled,
  isTelemetryGuideBlocked,
  resolveTelemetryUrl,
  safeIsDemoMode,
  safeUiStoreGeneration,
  TELEMETRY_ENABLED_KEY,
  TELEMETRY_PRIVACY_URL,
  TELEMETRY_SCHEMA_VERSION,
} from "./telemetry-gate";
import {
  clearAllGlobalTelemetryStorage,
  clearPendingBatchUnpersisted,
  compactPendingFeatureBatch,
  compactPendingStabilityBatch,
  compactPendingTokenBatch,
  computeNextRetryState,
  ensureTelemetryStorageScrubber,
  hashTelemetryBody,
  hasRawPendingField,
  isPendingBatchUnpersisted,
  isRetryBlocked,
  markPendingBatchUnpersisted,
  randomBatchId,
  readGlobalV3State,
  resetGlobalTelemetryStateForReenable,
  runWithTelemetryScrubberPaused,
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
  acknowledgeFeaturePendingBatch,
  clearFeatureTelemetryState,
  discardFeaturePendingBatch,
  flushFeatureTelemetryBucket,
  freezeFeaturePendingBatchDurable,
  persistExistingFeaturePendingDurable,
  snapshotFeatureTelemetryForReport,
  type ProfileCountBucket,
  type TelemetryFeatureItem,
} from "./telemetry-features";
import { collectReadOnlyCapabilitySnapshot } from "./telemetry-snapshot";
import {
  acknowledgeStabilityPendingBatch,
  clearStabilityTelemetryState,
  discardStabilityPendingBatch,
  flushStabilityTelemetryBucket,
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
  buildFeatureUsageTelemetryPayload,
  buildStabilityTelemetryPayload,
  buildTelemetryPayload,
  buildTokenUsagePayloadFromFrozen,
  buildTokenUsageTelemetryPayload,
  buildUpdateOutcomePayload,
  captureColdStartBucketOnce,
  hasTurnScopedUsage,
  isTelemetryEnabled,
  recordStabilityError,
  sanitizeTelemetryVersion,
  TELEMETRY_ENABLED_KEY,
  TELEMETRY_LAST_PING_KEY,
  TELEMETRY_MONTHLY_ID_KEY,
  TELEMETRY_OVERSIZE_COOLDOWN_MS,
  TELEMETRY_PRIVACY_URL,
  TELEMETRY_RATE_LIMIT_BASE_MS,
  TELEMETRY_RETRY_BASE_MS,
  TELEMETRY_RETRY_MAX_MS,
  TELEMETRY_SCHEMA_VERSION,
  telemetryArch,
  telemetryBootstrapOutcome,
  telemetryColdStartBucket,
  telemetryConnectionMode,
  telemetryCoreVersion,
  telemetryInstallKind,
  telemetryMonth,
  telemetryMonthlyId,
  telemetryUtcDay,
  TOKEN_USAGE_LAST_REPORTED_KEY,
};
export type {
  BasicTelemetryPayload,
  FeatureUsageDailyTelemetryPayload,
  FeatureUsagePayloadInput,
  StabilityCategory,
  StabilityDailyTelemetryPayload,
  StabilityErrorBucket,
  StabilityPayloadInput,
  TelemetryArch,
  TelemetryBootstrapOutcome,
  TelemetryColdStartBucket,
  TelemetryConnectionMode,
  TelemetryInstallKind,
  TelemetryPayload,
  TelemetryPingContext,
  TokenUsageDailyTelemetryPayload,
  TokenUsageTelemetryMetrics,
  TokenUsageTelemetryModel,
  UpdateMirrorSource,
  UpdateOutcomeComponent,
  UpdateOutcomeInput,
  UpdateOutcomeResult,
  UpdateOutcomeStage,
  UpdateOutcomeTelemetryPayload,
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

function numericTimestamp(value: unknown): number | null {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function usageCursor(): number | null {
  return numericTimestamp(readUiValue<unknown>(TOKEN_USAGE_LAST_REPORTED_KEY, 0));
}

function featureCursor(): number | null {
  return numericTimestamp(readGlobalV3State().featureLastSentAt);
}

function stabilityCursor(): number | null {
  return numericTimestamp(readGlobalV3State().stabilityLastSentAt);
}

function ensureUsageFloor(now: number): number {
  const existing = numericTimestamp(readUiValue<unknown>(USAGE_MIN_ALLOWED_KEY, 0));
  if (existing !== null) return existing;
  const floor = usageCursor() ?? now;
  writeUiValue(USAGE_MIN_ALLOWED_KEY, floor);
  return floor;
}

export function advanceTelemetryUsageCursor(now = Date.now()): void {
  writeUiValue(TOKEN_USAGE_LAST_REPORTED_KEY, Math.max(usageCursor() ?? 0, now));
}

/** Flush pending in-memory counters into global storage before Demo or profile transitions. */
export function flushAllTelemetryBucketsNow(now = Date.now()): void {
  flushFeatureTelemetryBucket(now);
  flushStabilityTelemetryBucket(now);
}

/**
 * R2 P1-1 clean-slate toggle:
 * - On disable: persist `enabled = false` and wipe all in-memory + global + legacy telemetry state.
 * - On re-enable: FIRST wipe any prior residual state (e.g. interrupted opt-out / Rust mirror
 *   repair), THEN persist the new consent floor, token cursor, and a brand-new random monthly ID
 *   with empty v3 state, and FINALLY publish `enabled = true` LAST so pre-consent data can never
 *   resurrect across crashes or profile switches.
 */
export function setTelemetryEnabledPreference(next: boolean, now = Date.now()): void {
  if (safeIsDemoMode()) return;
  bumpTelemetryToggleEpoch();
  const enabled = next === true;
  const wasDisabled = readUiValue<unknown>(TELEMETRY_ENABLED_KEY, undefined) === false;
  if (!enabled) {
    writeUiValue(TELEMETRY_ENABLED_KEY, false);
    clearTelemetryLocalState();
    return;
  }
  if (wasDisabled) {
    runWithTelemetryScrubberPaused(() => {
      clearTelemetryLocalState();
      if (!isTelemetryGuideBlocked()) {
        writeUiValue(USAGE_MIN_ALLOWED_KEY, now);
        writeUiValue(TOKEN_USAGE_LAST_REPORTED_KEY, now);
        resetGlobalTelemetryStateForReenable(now);
      }
      writeUiValue(TELEMETRY_ENABLED_KEY, true);
    });
    return;
  }
  writeUiValue(TELEMETRY_ENABLED_KEY, true);
}

/** 关闭统计时清掉设备级全部统计 id、ping 时间戳、功能桶、稳定性桶、挂起批次和待发游标。 */
export function clearTelemetryLocalState(): void {
  if (safeIsDemoMode()) return;
  clearFeatureTelemetryState();
  clearStabilityTelemetryState();
  clearAllGlobalTelemetryStorage();
}

export function isPingDue(lastPingAt: unknown, now: number, interval = PING_INTERVAL_MS): boolean {
  const last = typeof lastPingAt === "number" ? lastPingAt : Number(lastPingAt);
  if (!Number.isFinite(last) || last <= 0) return true;
  return now - last >= interval;
}

function serializeAndMeasure(payload: TelemetryPayload): { body: string; byteLength: number; hash: string } {
  const body = JSON.stringify(payload);
  const byteLength = new TextEncoder().encode(body).byteLength;
  const { period_end_ms: _end, ...stableContent } = payload as unknown as Record<string, unknown>;
  return { body, byteLength, hash: hashTelemetryBody(JSON.stringify(stableContent)) };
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
  const v3 = readGlobalV3State();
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
  scrubDisabledOrLegacyTelemetryStorage();
  if (!canRecordTelemetry()) return false;
  const startEpoch = getTelemetryToggleEpoch();
  const originGen = safeUiStoreGeneration();
  const minAllowedMs = ensureUsageFloor(untilMs);
  const currentCursor = usageCursor() ?? 0;
  const maxEndMs = untilMs + PING_INTERVAL_MS;

  const stillEnabled = () =>
    startEpoch === getTelemetryToggleEpoch() &&
    originGen === safeUiStoreGeneration() &&
    canRecordTelemetry() &&
    readUiValue<unknown>(USAGE_MIN_ALLOWED_KEY, null) === minAllowedMs;

  const v3Initial = readGlobalV3State();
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

  // P2-1: After 413 cooldown expires, compact oversized pending token batch instead of permanent stall.
  if (pending && v3Initial.tokenRetry?.oversizeHash && untilMs >= v3Initial.tokenRetry.nextRetryAt) {
    const compacted = compactPendingTokenBatch(pending);
    if (!compacted) {
      discardTokenPending(untilMs);
      pending = undefined;
    } else {
      markPendingBatchUnpersisted(compacted.batchId);
      const durable = await updateGlobalV3StateDurable((current) => {
        const { tokenRetry: _r, ...rest } = current;
        return { ...rest, tokenPending: compacted };
      }, untilMs);
      if (!durable || !stillEnabled()) return false;
      clearPendingBatchUnpersisted(compacted.batchId);
      pending = compacted;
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
    if (isRetryBlocked(readGlobalV3State().tokenRetry, untilMs, hash)) return false;
    if (isPendingBatchUnpersisted(pending.batchId)) {
      const durable = await updateGlobalV3StateDurable((current) => ({ ...current, tokenPending: pending }), untilMs);
      if (!durable || !stillEnabled() || readGlobalV3State().tokenPending?.batchId !== pending.batchId) return false;
      clearPendingBatchUnpersisted(pending.batchId);
    }
  } else {
    // R2 P1-3: Never start a second token_usage_daily window on the same Hub UTC receipt day.
    if (readGlobalV3State().tokenLastReceiptUtcDay === telemetryUtcDay(untilMs)) return false;
    const sinceMs = Math.max(minAllowedMs, currentCursor);
    if (!isPingDue(sinceMs, untilMs)) return false;
    const tokenRetry = readGlobalV3State().tokenRetry;
    if (!tokenRetry?.oversizeHash && isRetryBlocked(tokenRetry, untilMs)) return false;

    const aggregate = createTokenUsageAggregator();
    let afterId: string | undefined;
    try {
      for (;;) {
        const page = await getUiTurnStatsWindow({
          sinceMs, untilMs, minAllowedMs, allProfiles: true, limit: USAGE_PAGE_SIZE, afterId,
        });
        if (!stillEnabled() || (usageCursor() ?? 0) > sinceMs) return false;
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
    if (isRetryBlocked(readGlobalV3State().tokenRetry, untilMs, hash)) return false;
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
    // R2 P1-4: Await durable persistence of the frozen batch BEFORE issuing POST.
    markPendingBatchUnpersisted(frozen.batchId);
    const durable = await updateGlobalV3StateDurable(
      (current) => (current.tokenPending ? current : { ...current, tokenPending: frozen }),
      untilMs,
    );
    if (!durable || !stillEnabled()) return false;
    clearPendingBatchUnpersisted(frozen.batchId);
    pending = readGlobalV3State().tokenPending;
    if (!pending || pending.batchId !== frozen.batchId) return false;
  }

  const { hash } = serializeAndMeasure(payload);
  try {
    await post(payload);
    if (!stillEnabled() || (usageCursor() ?? 0) > pending.periodStartMs) return false;
    let acked = false;
    updateGlobalV3State((current) => {
      if (!current.tokenPending || current.tokenPending.batchId !== pending!.batchId) return current;
      acked = true;
      const { tokenPending: _p, tokenRetry: _r, ...rest } = current;
      return { ...rest, tokenLastReceiptUtcDay: telemetryUtcDay(untilMs) };
    }, untilMs);
    if (acked) {
      clearPendingBatchUnpersisted(pending.batchId);
      advanceTelemetryUsageCursor(pending.periodEndMs);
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

  const v3 = readGlobalV3State();
  let pending = validatePendingFeatureBatch(v3.featurePending, { minAllowedMs, maxEndMs }) ?? undefined;
  if (!pending && hasRawPendingField("featurePending")) {
    discardFeaturePendingBatch(untilMs);
  }

  // P2-1: Compact 413-rejected frozen feature batch after cooldown instead of permanent stall.
  if (pending && v3.featureRetry?.oversizeHash && untilMs >= v3.featureRetry.nextRetryAt) {
    const compacted = compactPendingFeatureBatch(pending);
    if (!compacted) {
      discardFeaturePendingBatch(untilMs);
      pending = undefined;
    } else {
      const durable = await persistExistingFeaturePendingDurable(compacted, untilMs, true);
      if (!durable || !stillEnabled()) return false;
      pending = compacted;
    }
  }

  if (!pending) {
    // R2 P1-3: Never start a second feature_usage_daily window on the same Hub UTC receipt day.
    if (readGlobalV3State().featureLastReceiptUtcDay === telemetryUtcDay(untilMs)) return false;
    const sinceMs = Math.max(minAllowedMs, featureCursor() ?? 0);
    if (!isPingDue(sinceMs, untilMs)) return false;
    const retry = readGlobalV3State().featureRetry;
    if (!retry?.oversizeHash && isRetryBlocked(retry, untilMs)) return false;
    const { profileCountBucket } = collectReadOnlyCapabilitySnapshot(untilMs);
    if (!stillEnabled() || (featureCursor() ?? 0) > sinceMs) return false;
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
    if (isRetryBlocked(readGlobalV3State().featureRetry, untilMs, candidateInfo.hash)) return false;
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
    // R2 P1-4: Await durable persistence of the frozen batch BEFORE issuing POST.
    const frozen = await freezeFeaturePendingBatchDurable({
      periodStartMs: sinceMs,
      periodEndMs: untilMs,
      installKind: telemetryInstallKind(),
      connectionMode: telemetryConnectionMode(),
      profileCountBucket,
      now: untilMs,
    });
    if (!frozen || !frozen.durable || !stillEnabled()) return false;
    if (readGlobalV3State().featurePending?.batchId !== frozen.batch.batchId) return false;
    pending = frozen.batch;
  } else if (isPendingBatchUnpersisted(pending.batchId)) {
    const durable = await persistExistingFeaturePendingDurable(pending, untilMs);
    if (!durable || !stillEnabled() || readGlobalV3State().featurePending?.batchId !== pending.batchId) return false;
  }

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
  if (isRetryBlocked(readGlobalV3State().featureRetry, untilMs, hash)) return false;

  try {
    await post(payload);
    if (!stillEnabled()) return false;
    return acknowledgeFeaturePendingBatch(pending.batchId, untilMs);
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

  const v3 = readGlobalV3State();
  let pending = validatePendingStabilityBatch(v3.stabilityPending, { minAllowedMs, maxEndMs }) ?? undefined;
  // Discard empty/corrupt/pre-consent stabilityPending WITHOUT advancing cursor (R2 P1-1, P1-2, P2-1).
  if (!pending && hasRawPendingField("stabilityPending")) {
    discardStabilityPendingBatch(untilMs);
  }

  if (pending && v3.stabilityRetry?.oversizeHash && untilMs >= v3.stabilityRetry.nextRetryAt) {
    const compacted = compactPendingStabilityBatch(pending);
    if (!compacted) {
      discardStabilityPendingBatch(untilMs);
      pending = undefined;
    } else {
      const durable = await persistExistingStabilityPendingDurable(compacted, untilMs, true);
      if (!durable || !stillEnabled()) return false;
      pending = compacted;
    }
  }

  if (!pending) {
    // R2 P1-3: Never start a second stability_daily window on the same Hub UTC receipt day.
    if (readGlobalV3State().stabilityLastReceiptUtcDay === telemetryUtcDay(untilMs)) return false;
    const sinceMs = Math.max(minAllowedMs, stabilityCursor() ?? 0);
    if (!isPingDue(sinceMs, untilMs)) return false;
    const retry = readGlobalV3State().stabilityRetry;
    if (!retry?.oversizeHash && isRetryBlocked(retry, untilMs)) return false;
    const preview = buildStabilityTelemetryPayload({
      deviceId: telemetryMonthlyId(untilMs),
      errors: snapshotStabilityErrorsForReport().errors,
      periodStartMs: sinceMs,
      periodEndMs: untilMs,
    });
    if (!preview) return false;
    const previewInfo = serializeAndMeasure(preview);
    if (isRetryBlocked(readGlobalV3State().stabilityRetry, untilMs, previewInfo.hash)) return false;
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
    if (!frozen || !frozen.durable || !stillEnabled()) return false;
    if (readGlobalV3State().stabilityPending?.batchId !== frozen.batch.batchId) return false;
    pending = frozen.batch;
  } else if (isPendingBatchUnpersisted(pending.batchId)) {
    const durable = await persistExistingStabilityPendingDurable(pending, untilMs);
    if (!durable || !stillEnabled() || readGlobalV3State().stabilityPending?.batchId !== pending.batchId) return false;
  }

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
  if (isRetryBlocked(readGlobalV3State().stabilityRetry, untilMs, hash)) return false;

  try {
    await post(payload);
    if (!stillEnabled()) return false;
    return acknowledgeStabilityPendingBatch(pending.batchId, untilMs);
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
