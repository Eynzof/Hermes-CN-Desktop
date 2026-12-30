// 使用统计（Schema v3）。社区版上报到上海轻量 Hub（POST https://hermes-hub.wanderminds.cn/api/v1/telemetry），
// 企业版与纯净版 telemetryUrl 为空，零外联。默认开启，可在首次引导第 1 步或
// 「高级 → 偏好设置 → 安全与隐私」关闭（hermes.telemetry-enabled）。
import { isDemoMode } from "@/demo/flag";
import { fetchExternalJSON } from "./transport";
import {
  getUiTurnStatsWindow,
  readUiValue,
  removeUiValue,
  writeUiValue,
} from "./ui-store";
import {
  bumpTelemetryToggleEpoch,
  getTelemetryToggleEpoch,
  isTelemetryEnabled,
  isTelemetryGuideBlocked,
  resolveTelemetryUrl,
  TELEMETRY_ENABLED_KEY,
  TELEMETRY_PRIVACY_URL,
  TELEMETRY_SCHEMA_VERSION,
} from "./telemetry-gate";
import {
  acknowledgeFeatureTelemetryFlushed,
  clearFeatureTelemetryState,
  collectReadOnlyCapabilitySnapshot,
  snapshotFeatureTelemetryForReport,
  TELEMETRY_FEATURE_LAST_REPORTED_KEY,
} from "./telemetry-features";
import {
  acknowledgeStabilityErrorsFlushed,
  clearStabilityTelemetryState,
  recordStabilityError,
  snapshotStabilityErrorsForReport,
  TELEMETRY_STABILITY_LAST_REPORTED_KEY,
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
  buildTokenUsageTelemetryPayload,
  buildUpdateOutcomePayload,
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
  buildTokenUsageTelemetryPayload,
  buildUpdateOutcomePayload,
  hasTurnScopedUsage,
  isTelemetryEnabled,
  recordStabilityError,
  sanitizeTelemetryVersion,
  TELEMETRY_ENABLED_KEY,
  TELEMETRY_PRIVACY_URL,
  TELEMETRY_SCHEMA_VERSION,
  telemetryArch,
  telemetryBootstrapOutcome,
  telemetryColdStartBucket,
  telemetryConnectionMode,
  telemetryCoreVersion,
  telemetryInstallKind,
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
export const TOKEN_USAGE_LAST_REPORTED_KEY = "hermes.telemetry-token-usage-last-reported-at";
const USAGE_MIN_ALLOWED_KEY = "hermes.telemetry-usage-min-allowed-at";
const USAGE_PAGE_SIZE = 20_000;
/** 旧版长期不变的 device_id：升级后删除，不再上报。 */
const LEGACY_DEVICE_ID_KEY = "hermes.telemetry-device-id";
const MONTHLY_ID_KEY = "hermes.telemetry-monthly-id";
const LAST_PING_KEY = "hermes.telemetry-last-ping-at";

export const PING_INTERVAL_MS = 24 * 60 * 60 * 1000;
const MAX_TELEMETRY_BODY_BYTES = 32_768;

function numericTimestamp(value: unknown): number | null {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function usageCursor(): number | null {
  return numericTimestamp(readUiValue<unknown>(TOKEN_USAGE_LAST_REPORTED_KEY, 0));
}

function featureCursor(): number | null {
  return numericTimestamp(readUiValue<unknown>(TELEMETRY_FEATURE_LAST_REPORTED_KEY, 0));
}

function stabilityCursor(): number | null {
  return numericTimestamp(readUiValue<unknown>(TELEMETRY_STABILITY_LAST_REPORTED_KEY, 0));
}

// First launch starts at consent, not a sliding "last 24h". Preserve the last
// acknowledged window on upgrade. Failed and empty attempts never shift it.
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

function advanceFeatureUsageCursor(now = Date.now()): void {
  writeUiValue(TELEMETRY_FEATURE_LAST_REPORTED_KEY, Math.max(featureCursor() ?? 0, now));
}

function advanceStabilityCursor(now = Date.now()): void {
  writeUiValue(TELEMETRY_STABILITY_LAST_REPORTED_KEY, Math.max(stabilityCursor() ?? 0, now));
}

export function setTelemetryEnabledPreference(next: boolean, now = Date.now()): void {
  bumpTelemetryToggleEpoch();
  const enabled = next === true;
  const wasDisabled = readUiValue<unknown>(TELEMETRY_ENABLED_KEY, undefined) === false;
  if (enabled && wasDisabled && !isTelemetryGuideBlocked()) {
    writeUiValue(USAGE_MIN_ALLOWED_KEY, now);
    advanceTelemetryUsageCursor(now);
    advanceFeatureUsageCursor(now);
    advanceStabilityCursor(now);
  }
  writeUiValue(TELEMETRY_ENABLED_KEY, enabled);
  if (!enabled || (wasDisabled && isTelemetryGuideBlocked())) clearTelemetryLocalState();
}

function randomId(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** UTC 年月，例如 2026-12。 */
export function telemetryMonth(now: number): string {
  const date = new Date(now);
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}

/**
 * 按月轮换的随机 id：同一个自然月（UTC）内不变，用来去重统计月活；
 * 跨月重新生成，和上个月的 id 没有任何关联。
 */
export function telemetryMonthlyId(now = Date.now()): string {
  removeUiValue(LEGACY_DEVICE_ID_KEY);
  const month = telemetryMonth(now);
  const stored = readUiValue<unknown>(MONTHLY_ID_KEY, null);
  if (
    stored && typeof stored === "object" &&
    (stored as Record<string, unknown>).month === month &&
    typeof (stored as Record<string, unknown>).id === "string" &&
    (stored as Record<string, string>).id
  ) {
    return (stored as Record<string, string>).id;
  }
  const id = randomId();
  writeUiValue(MONTHLY_ID_KEY, { month, id });
  return id;
}

/** 关闭统计时清掉本地的统计 id、功能桶、稳定性桶和待发游标。 */
export function clearTelemetryLocalState(): void {
  removeUiValue(LEGACY_DEVICE_ID_KEY);
  removeUiValue(MONTHLY_ID_KEY);
  removeUiValue(TOKEN_USAGE_LAST_REPORTED_KEY);
  removeUiValue(USAGE_MIN_ALLOWED_KEY);
  clearFeatureTelemetryState();
  clearStabilityTelemetryState();
}

/** 纯函数：距上次上报是否已超过间隔（时间戳非法视为“该发”）。 */
export function isPingDue(lastPingAt: unknown, now: number, interval = PING_INTERVAL_MS): boolean {
  const last = typeof lastPingAt === "number" ? lastPingAt : Number(lastPingAt);
  if (!Number.isFinite(last) || last <= 0) return true;
  return now - last >= interval;
}

async function post(payload: TelemetryPayload): Promise<void> {
  const body = JSON.stringify(payload);
  if (new TextEncoder().encode(body).byteLength > MAX_TELEMETRY_BODY_BYTES) return;
  await fetchExternalJSON<unknown>(resolveTelemetryUrl(), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
  });
}

/** 启动 / 每 24h 一次的 ping。失败静默，绝不影响主流程。 */
export async function sendTelemetryPingIfDue(now = Date.now()): Promise<boolean> {
  if (isDemoMode()) return false;
  if (isTelemetryGuideBlocked() || !isTelemetryEnabled()) return false;
  ensureUsageFloor(now);
  if (!isPingDue(readUiValue<unknown>(LAST_PING_KEY, 0), now)) return false;
  // 先落时间戳再发送：失败也等下个周期重试，避免异常时高频打点。
  writeUiValue(LAST_PING_KEY, now);
  try {
    await post(buildTelemetryPayload("ping", telemetryMonthlyId(now), undefined, collectPingContext()));
    return true;
  } catch {
    return false;
  }
}

let tokenUsageTelemetryInFlight: Promise<boolean> | null = null;

async function sendTokenUsageTelemetry(untilMs: number): Promise<boolean> {
  if (isDemoMode() || isTelemetryGuideBlocked() || !isTelemetryEnabled()) return false;
  const startEpoch = getTelemetryToggleEpoch();
  const minAllowedMs = ensureUsageFloor(untilMs);
  const sinceMs = Math.max(minAllowedMs, usageCursor() ?? 0);
  if (!isPingDue(sinceMs, untilMs)) return false;

  const stillEnabled = () => startEpoch === getTelemetryToggleEpoch() && isTelemetryEnabled() && !isTelemetryGuideBlocked()
    && readUiValue<unknown>(USAGE_MIN_ALLOWED_KEY, null) === minAllowedMs;
  try {
    const aggregate = createTokenUsageAggregator();
    let afterId: string | undefined;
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

    const payload = aggregate.payload({
      deviceId: telemetryMonthlyId(untilMs),
      periodStartMs: sinceMs,
      periodEndMs: untilMs,
    });
    if (!payload || !stillEnabled()) return false;
    await post(payload);
    // An earlier POST may finish after opt-out and even after opting back in.
    if (stillEnabled()) advanceTelemetryUsageCursor(untilMs);
    return true;
  } catch {
    return false;
  }
}

/** 每 24h 最多一次的 Token 用量汇总上报。失败静默，绝不影响主流程。 */
export async function sendTokenUsageTelemetryIfDue(now = Date.now()): Promise<boolean> {
  if (tokenUsageTelemetryInFlight) return tokenUsageTelemetryInFlight;
  tokenUsageTelemetryInFlight = sendTokenUsageTelemetry(now).finally(() => {
    tokenUsageTelemetryInFlight = null;
  });
  return tokenUsageTelemetryInFlight;
}

let featureUsageTelemetryInFlight: Promise<boolean> | null = null;

async function sendFeatureUsageTelemetry(untilMs: number): Promise<boolean> {
  if (isDemoMode() || isTelemetryGuideBlocked() || !isTelemetryEnabled()) return false;
  const startEpoch = getTelemetryToggleEpoch();
  const minAllowedMs = ensureUsageFloor(untilMs);
  const sinceMs = Math.max(minAllowedMs, featureCursor() ?? 0);
  if (!isPingDue(sinceMs, untilMs)) return false;

  const stillEnabled = () =>
    startEpoch === getTelemetryToggleEpoch() &&
    isTelemetryEnabled() &&
    !isTelemetryGuideBlocked() &&
    readUiValue<unknown>(USAGE_MIN_ALLOWED_KEY, null) === minAllowedMs;

  try {
    const { profileCountBucket } = collectReadOnlyCapabilitySnapshot(untilMs);
    const { items, counts } = snapshotFeatureTelemetryForReport();
    if (!stillEnabled() || (featureCursor() ?? 0) > sinceMs) return false;

    const payload = buildFeatureUsageTelemetryPayload({
      deviceId: telemetryMonthlyId(untilMs),
      features: items,
      periodStartMs: sinceMs,
      periodEndMs: untilMs,
      installKind: telemetryInstallKind(),
      connectionMode: telemetryConnectionMode(),
      profileCountBucket,
    });
    await post(payload);
    if (stillEnabled()) {
      acknowledgeFeatureTelemetryFlushed(counts);
      advanceFeatureUsageCursor(untilMs);
    }
    return true;
  } catch {
    return false;
  }
}

/** 每 24h 最多一次的 51 项功能使用汇总上报。失败静默，绝不影响主流程。 */
export async function sendFeatureUsageTelemetryIfDue(now = Date.now()): Promise<boolean> {
  if (featureUsageTelemetryInFlight) return featureUsageTelemetryInFlight;
  featureUsageTelemetryInFlight = sendFeatureUsageTelemetry(now).finally(() => {
    featureUsageTelemetryInFlight = null;
  });
  return featureUsageTelemetryInFlight;
}

let stabilityTelemetryInFlight: Promise<boolean> | null = null;

async function sendStabilityTelemetry(untilMs: number): Promise<boolean> {
  if (isDemoMode() || isTelemetryGuideBlocked() || !isTelemetryEnabled()) return false;
  const startEpoch = getTelemetryToggleEpoch();
  const minAllowedMs = ensureUsageFloor(untilMs);
  const sinceMs = Math.max(minAllowedMs, stabilityCursor() ?? 0);
  if (!isPingDue(sinceMs, untilMs)) return false;

  const stillEnabled = () =>
    startEpoch === getTelemetryToggleEpoch() &&
    isTelemetryEnabled() &&
    !isTelemetryGuideBlocked() &&
    readUiValue<unknown>(USAGE_MIN_ALLOWED_KEY, null) === minAllowedMs;

  try {
    const { errors, counts } = snapshotStabilityErrorsForReport();
    if (errors.length === 0 || !stillEnabled() || (stabilityCursor() ?? 0) > sinceMs) return false;

    const payload = buildStabilityTelemetryPayload({
      deviceId: telemetryMonthlyId(untilMs),
      errors,
      periodStartMs: sinceMs,
      periodEndMs: untilMs,
    });
    if (!payload || !stillEnabled()) return false;
    await post(payload);
    if (stillEnabled()) {
      acknowledgeStabilityErrorsFlushed(counts);
      advanceStabilityCursor(untilMs);
    }
    return true;
  } catch {
    return false;
  }
}

/** 每 24h 最多一次的稳定性封闭错误码汇总上报。无错误时不发。 */
export async function sendStabilityTelemetryIfDue(now = Date.now()): Promise<boolean> {
  if (stabilityTelemetryInFlight) return stabilityTelemetryInFlight;
  stabilityTelemetryInFlight = sendStabilityTelemetry(now).finally(() => {
    stabilityTelemetryInFlight = null;
  });
  return stabilityTelemetryInFlight;
}

/** 更新阶段结果上报（fire-and-forget），仅发封闭枚举、镜像来源、字节数与耗时。 */
export function reportUpdateOutcome(input: UpdateOutcomeInput, now = Date.now()): void {
  if (isDemoMode()) return;
  if (isTelemetryGuideBlocked() || !isTelemetryEnabled()) return;
  const payload = buildUpdateOutcomePayload(input, telemetryMonthlyId(now));
  if (!payload) return;
  void post(payload).catch(() => {});
}

/** 「前往官网」点击事件（fire-and-forget），用于评估各服务商推广位转化。 */
export function reportPromoClick(providerId: string): void {
  if (isDemoMode()) return;
  if (isTelemetryGuideBlocked() || !isTelemetryEnabled() || !providerId) return;
  void post(buildTelemetryPayload("promo_click", telemetryMonthlyId(), providerId)).catch(() => {});
}
