// 使用统计。上报到落地站的 Cloudflare Worker（POST /api/telemetry →
// Workers Analytics Engine，境外），默认开启，可在首次引导第 1 步或
// 「高级 → 偏好设置 → 安全与隐私」关闭（hermes.telemetry-enabled）。
//
// 上报内容（schema_version 2）：
//   - 公共字段：schema_version、按月轮换的随机 id（不是设备指纹，每月换一次，
//     只用于统计月活）、应用版本、系统类型、语言（如 zh-CN）、服务商目录版本；
//   - ping：每天一次；
//   - promo_click：点「前往官网」时带上服务商 id；
//   - token_usage_daily：本机按「服务商 × 归一化模型」汇总的一天的 Token 用量、
//     调用次数、轮次和失败轮次。服务商只报目录里的 id，自定义服务商记 custom；
//     模型名只报主流家族，其余记 other。
// 不上报：对话内容、提示词、文件、密钥、会话 id、服务地址（域名、域名哈希、
// 路径）、用户起的服务商名、错误原文、硬件信息。Worker 不保存 IP。
import { statOutputTokens } from "./turn-usage";
import { fetchExternalJSON } from "./transport";
import { isDemoMode } from "@/demo/flag";
import {
  getUiTurnStatsWindow,
  isUiStoreReady,
  readUiValue,
  removeUiValue,
  writeUiValue,
  type UiTurnStats,
} from "./ui-store";
import { detectHostOS, runtime } from "./runtime";
import { DESKTOP_VERSION } from "./build-info";
import { BUILTIN_PROVIDER_CATALOG_VERSION } from "./provider-catalog-parts/builtin";
import { normalizeModelName, telemetryLocale, telemetryProvider } from "./telemetry-dimensions";

const DEFAULT_TELEMETRY_URL = __DESKTOP_IDENTITY__.telemetryUrl;

/** 上报格式版本。看板只统计 >= 2 的数据（2 起 Token 是单轮用量，不再是会话累计）。 */
export const TELEMETRY_SCHEMA_VERSION = 2;

export const TELEMETRY_ENABLED_KEY = "hermes.telemetry-enabled";
export const TELEMETRY_PRIVACY_URL = "https://hermesagent.org.cn/privacy";
/**
 * 设置页「使用统计」的一句话说明。安装条款 legal/EULA.zh-CN.txt 里的「使用统计」
 * 段落用同样的说法，改这里要同步改那边。
 */
export const TELEMETRY_SETTINGS_SUMMARY = "收集必要的使用信息，帮助改进社区版。";
export const TOKEN_USAGE_LAST_REPORTED_KEY = "hermes.telemetry-token-usage-last-reported-at";
const USAGE_MIN_ALLOWED_KEY = "hermes.telemetry-usage-min-allowed-at";
const USAGE_PAGE_SIZE = 20_000;
let toggleEpoch = 0;
/** 旧版长期不变的 device_id：升级后删除，不再上报。 */
const LEGACY_DEVICE_ID_KEY = "hermes.telemetry-device-id";
const MONTHLY_ID_KEY = "hermes.telemetry-monthly-id";
const LAST_PING_KEY = "hermes.telemetry-last-ping-at";

export const PING_INTERVAL_MS = 24 * 60 * 60 * 1000;
const MAX_TOKEN_USAGE_MODELS = 50;

export interface TokenUsageTelemetryMetrics {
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

export interface TokenUsageTelemetryModel extends TokenUsageTelemetryMetrics {
  provider: string;
  model: string;
}

interface TelemetryBasePayload {
  schema_version: number;
  device_id: string;
  app_version: string;
  os: string;
  locale: string;
  catalog_version: string;
}

export interface BasicTelemetryPayload extends TelemetryBasePayload {
  event: "ping" | "promo_click";
  provider_id?: string;
}

export interface TokenUsageDailyTelemetryPayload extends TelemetryBasePayload {
  event: "token_usage_daily";
  period_start_ms: number;
  period_end_ms: number;
  totals: TokenUsageTelemetryMetrics;
  models: TokenUsageTelemetryModel[];
}

function telemetryUrl(): string {
  const override = import.meta.env.VITE_HERMES_TELEMETRY_URL;
  return typeof override === "string" && override.trim()
    ? override.trim()
    : DEFAULT_TELEMETRY_URL;
}

export function isTelemetryEnabled(): boolean {
  // A stale explicit true in the cache must not override a failed or in-progress load.
  if (isDemoMode() || !telemetryUrl() || !isUiStoreReady()) return false;
  const explicit = readUiValue<unknown>(TELEMETRY_ENABLED_KEY, undefined);
  return explicit === undefined || explicit === true;
}

function isTelemetryGuideBlocked(): boolean {
  return runtime.getGuideState() === "pending";
}

function usageCursor(): number | null {
  return numericTimestamp(readUiValue<unknown>(TOKEN_USAGE_LAST_REPORTED_KEY, 0));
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

export function setTelemetryEnabledPreference(next: boolean, now = Date.now()): void {
  toggleEpoch += 1;
  const enabled = next === true;
  const wasDisabled = readUiValue<unknown>(TELEMETRY_ENABLED_KEY, undefined) === false;
  if (enabled && wasDisabled && !isTelemetryGuideBlocked()) {
    writeUiValue(USAGE_MIN_ALLOWED_KEY, now);
    advanceTelemetryUsageCursor(now);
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

/** 关闭统计时清掉本地的统计 id 和待发状态。 */
export function clearTelemetryLocalState(): void {
  removeUiValue(LEGACY_DEVICE_ID_KEY);
  removeUiValue(MONTHLY_ID_KEY);
  removeUiValue(TOKEN_USAGE_LAST_REPORTED_KEY);
  removeUiValue(USAGE_MIN_ALLOWED_KEY);
}

/** 纯函数：距上次 ping 是否已超过间隔（时间戳非法视为“该发”）。 */
export function isPingDue(lastPingAt: unknown, now: number, interval = PING_INTERVAL_MS): boolean {
  const last = typeof lastPingAt === "number" ? lastPingAt : Number(lastPingAt);
  if (!Number.isFinite(last) || last <= 0) return true;
  return now - last >= interval;
}

export type TelemetryPayload = BasicTelemetryPayload | TokenUsageDailyTelemetryPayload;

function basePayload(deviceId: string): TelemetryBasePayload {
  return {
    schema_version: TELEMETRY_SCHEMA_VERSION,
    device_id: deviceId,
    app_version: DESKTOP_VERSION,
    os: detectHostOS(),
    locale: telemetryLocale(typeof navigator !== "undefined" ? navigator.language : undefined),
    catalog_version: BUILTIN_PROVIDER_CATALOG_VERSION,
  };
}

export function buildTelemetryPayload(
  event: BasicTelemetryPayload["event"],
  deviceId: string,
  providerId?: string,
): BasicTelemetryPayload {
  const provider = providerId ? telemetryProvider(providerId) : undefined;
  return {
    event,
    ...basePayload(deviceId),
    ...(provider && provider !== "unknown" ? { provider_id: provider } : {}),
  };
}

function numericTimestamp(value: unknown): number | null {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function tokenMetric(value: number | null | undefined): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.trunc(value)
    : 0;
}

function emptyTokenUsageMetrics(): TokenUsageTelemetryMetrics {
  return {
    input_tokens: 0,
    output_tokens: 0,
    total_tokens: 0,
    cache_read_tokens: 0,
    cache_write_tokens: 0,
    reasoning_tokens: 0,
    api_calls: 0,
    turns: 0,
    failed_turns: 0,
  };
}

/**
 * 只有带 metadata.turnUsage 的行才知道「本轮」用了多少（见 lib/turn-usage.ts）。
 * 升级前写入的行 token 列是会话累计值，一律不计。
 */
export function hasTurnScopedUsage(stat: UiTurnStats): boolean {
  const turnUsage = (stat.metadata as Record<string, unknown> | undefined)?.turnUsage;
  return !!turnUsage && typeof turnUsage === "object" && !Array.isArray(turnUsage) && Object.keys(turnUsage).length > 0;
}

function isFailedTurn(stat: UiTurnStats): boolean {
  const status = (stat.status ?? "").toLowerCase();
  const finish = (stat.finishReason ?? "").toLowerCase();
  return status === "error" || status === "failed" || finish === "error";
}

function tokensForStat(stat: UiTurnStats): TokenUsageTelemetryMetrics {
  const input = tokenMetric(stat.tokensInput);
  const output = statOutputTokens(stat);
  const total = tokenMetric(stat.tokensTotal) || input + output + tokenMetric(stat.cacheRead) + tokenMetric(stat.cacheWrite);
  return {
    input_tokens: input,
    output_tokens: output,
    total_tokens: total,
    cache_read_tokens: tokenMetric(stat.cacheRead),
    cache_write_tokens: tokenMetric(stat.cacheWrite),
    reasoning_tokens: tokenMetric(stat.reasoningTokens),
    api_calls: tokenMetric(stat.apiCalls),
    turns: 1,
    failed_turns: isFailedTurn(stat) ? 1 : 0,
  };
}

function addMetrics(target: TokenUsageTelemetryMetrics, source: TokenUsageTelemetryMetrics): void {
  target.input_tokens += source.input_tokens;
  target.output_tokens += source.output_tokens;
  target.total_tokens += source.total_tokens;
  target.cache_read_tokens += source.cache_read_tokens;
  target.cache_write_tokens += source.cache_write_tokens;
  target.reasoning_tokens += source.reasoning_tokens;
  target.api_calls += source.api_calls;
  target.turns += source.turns;
  target.failed_turns += source.failed_turns;
}

function providerForStat(stat: UiTurnStats): string {
  const turnUsage = (stat.metadata as Record<string, unknown> | undefined)?.turnUsage as
    | Record<string, unknown>
    | undefined;
  const raw = stat.provider || (typeof turnUsage?.provider === "string" ? turnUsage.provider : "");
  return telemetryProvider(raw);
}

interface UsagePeriod {
  deviceId: string;
  periodStartMs: number;
  periodEndMs: number;
}

function usageAggregation() {
  const totals = emptyTokenUsageMetrics();
  const byModel = new Map<string, TokenUsageTelemetryModel>();
  const seen = new Set<string>();

  function add(rows: UiTurnStats[]) {
    for (const stat of rows) {
      if (!hasTurnScopedUsage(stat)) continue;
      if (stat.id) {
        if (seen.has(stat.id)) continue;
        seen.add(stat.id);
      }
      const metrics = tokensForStat(stat);
      const model = normalizeModelName(stat.model);
      const provider = providerForStat(stat);
      const key = `${provider}:${model}`;
      const existing = byModel.get(key) ?? { ...emptyTokenUsageMetrics(), provider, model };
      addMetrics(existing, metrics);
      byModel.set(key, existing);
      addMetrics(totals, metrics);
    }
  }

  function payload(input: UsagePeriod): TokenUsageDailyTelemetryPayload | null {
    if (totals.turns <= 0) return null;

    return {
      event: "token_usage_daily",
      ...basePayload(input.deviceId),
      period_start_ms: input.periodStartMs,
      period_end_ms: input.periodEndMs,
      totals,
      models: [...byModel.values()]
        .sort((a, b) => b.total_tokens - a.total_tokens || b.turns - a.turns)
        .slice(0, MAX_TOKEN_USAGE_MODELS),
    };
  }

  return { add, payload };
}

export function buildTokenUsageTelemetryPayload(
  rows: UiTurnStats[],
  input: UsagePeriod,
): TokenUsageDailyTelemetryPayload | null {
  const aggregate = usageAggregation();
  aggregate.add(rows);
  return aggregate.payload(input);
}

async function post(payload: TelemetryPayload): Promise<void> {
  await fetchExternalJSON<unknown>(telemetryUrl(), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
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
    await post(buildTelemetryPayload("ping", telemetryMonthlyId(now)));
    return true;
  } catch {
    return false;
  }
}

let tokenUsageTelemetryInFlight: Promise<boolean> | null = null;

async function sendTokenUsageTelemetry(untilMs: number): Promise<boolean> {
  if (isDemoMode() || isTelemetryGuideBlocked() || !isTelemetryEnabled()) return false;
  const startEpoch = toggleEpoch;
  const minAllowedMs = ensureUsageFloor(untilMs);
  const sinceMs = Math.max(minAllowedMs, usageCursor() ?? 0);
  if (!isPingDue(sinceMs, untilMs)) return false;

  const stillEnabled = () => startEpoch === toggleEpoch && isTelemetryEnabled() && !isTelemetryGuideBlocked()
    && readUiValue<unknown>(USAGE_MIN_ALLOWED_KEY, null) === minAllowedMs;
  try {
    const aggregate = usageAggregation();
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

/** 「前往官网」点击事件（fire-and-forget），用于评估各服务商推广位转化。 */
export function reportPromoClick(providerId: string): void {
  if (isDemoMode()) return;
  if (isTelemetryGuideBlocked() || !isTelemetryEnabled() || !providerId) return;
  void post(buildTelemetryPayload("promo_click", telemetryMonthlyId(), providerId)).catch(() => {});
}
