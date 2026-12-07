// 使用统计。上报到落地站的 Cloudflare Worker（POST /api/telemetry →
// Workers Analytics Engine，境外），默认开启，可在首次运行的说明卡片或
// 「设置 → 常规 → 使用统计」关闭（hermes.telemetry-enabled）。
//
// 上报内容（schema_version 2）：
//   - 公共字段：schema_version、按月轮换的随机 id（不是设备指纹，每月换一次，
//     只用于统计月活）、应用版本、系统类型、语言（如 zh-CN）、服务商目录版本；
//   - ping：每天一次；
//   - promo_click：点「前往官网」时带上服务商 id；
//   - token_usage_daily：本机按「服务商 × 归一化模型」汇总的一天的 Token 用量、
//     调用次数、轮次和失败轮次。服务商只报目录里的 id，自定义服务商记 custom；
//     模型名只报主流家族，其余记 other。
//   - relay_stats_daily（子开关「参与中转站测评」，见 relay-telemetry.ts）：
//     按「小时 × 白名单中转 id × 模型」汇总的请求数、成功数、错误大类、断流、
//     首 token 与吞吐分桶。
// 不上报：对话内容、提示词、文件、密钥、会话 id、服务地址（域名、域名哈希、
// 路径）、用户起的服务商名、错误原文、硬件信息。Worker 不保存 IP。
import { fetchExternalJSON } from "./transport";
import {
  getUiTurnStatsWindow,
  readUiValue,
  removeUiValue,
  writeUiValue,
  type UiTurnStats,
} from "./ui-store";
import { detectHostOS } from "./runtime";
import { DESKTOP_VERSION } from "./build-info";
import { BUILTIN_PROVIDER_CATALOG_VERSION } from "./provider-catalog";
import { normalizeModelName, telemetryLocale, telemetryProvider } from "./telemetry-dimensions";

const DEFAULT_TELEMETRY_URL = "https://desktop.hermesagent.org.cn/api/telemetry";

/** 上报格式版本。看板只统计 >= 2 的数据（2 起 Token 是单轮用量，不再是会话累计）。 */
export const TELEMETRY_SCHEMA_VERSION = 2;

export const TELEMETRY_ENABLED_KEY = "hermes.telemetry-enabled";
export const TOKEN_USAGE_LAST_REPORTED_KEY = "hermes.telemetry-token-usage-last-reported-at";
/** 旧版长期不变的 device_id：升级后删除，不再上报。 */
const LEGACY_DEVICE_ID_KEY = "hermes.telemetry-device-id";
const MONTHLY_ID_KEY = "hermes.telemetry-monthly-id";
const LAST_PING_KEY = "hermes.telemetry-last-ping-at";
/** 中转站测评的本地待发数据（relay-telemetry.ts 读写；关闭总开关时一并清掉）。 */
export const RELAY_TELEMETRY_PENDING_KEY = "hermes.relay-telemetry-pending";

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
  return readUiValue<unknown>(TELEMETRY_ENABLED_KEY, true) !== false;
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
  removeUiValue(RELAY_TELEMETRY_PENDING_KEY);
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
  return !!turnUsage && typeof turnUsage === "object";
}

function isFailedTurn(stat: UiTurnStats): boolean {
  const status = (stat.status ?? "").toLowerCase();
  const finish = (stat.finishReason ?? "").toLowerCase();
  return status === "error" || status === "failed" || finish === "error";
}

function tokensForStat(stat: UiTurnStats): TokenUsageTelemetryMetrics {
  const input = tokenMetric(stat.tokensInput);
  const total = tokenMetric(stat.tokensTotal) || input + tokenMetric(stat.tokensOutput);
  const output = tokenMetric(stat.tokensOutput) || Math.max(0, total - input);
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

export function buildTokenUsageTelemetryPayload(
  rows: UiTurnStats[],
  input: { deviceId: string; periodStartMs: number; periodEndMs: number },
): TokenUsageDailyTelemetryPayload | null {
  const totals = emptyTokenUsageMetrics();
  const byModel = new Map<string, TokenUsageTelemetryModel>();
  const seen = new Set<string>();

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

async function post(payload: TelemetryPayload): Promise<void> {
  await fetchExternalJSON<unknown>(telemetryUrl(), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

/** 启动 / 每 24h 一次的 ping。失败静默，绝不影响主流程。 */
export async function sendTelemetryPingIfDue(now = Date.now()): Promise<boolean> {
  if (!isTelemetryEnabled()) return false;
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

async function sendTokenUsageTelemetry(now: number): Promise<boolean> {
  if (!isTelemetryEnabled()) return false;
  const lastReportedAt = numericTimestamp(readUiValue<unknown>(TOKEN_USAGE_LAST_REPORTED_KEY, 0));
  if (!isPingDue(lastReportedAt, now)) return false;

  const periodStartMs = lastReportedAt ?? Math.max(0, now - PING_INTERVAL_MS);
  try {
    const rows = await getUiTurnStatsWindow({ sinceMs: periodStartMs, limit: 20_000 });
    const payload = buildTokenUsageTelemetryPayload(rows, {
      deviceId: telemetryMonthlyId(now),
      periodStartMs,
      periodEndMs: now,
    });
    if (!payload) return false;
    await post(payload);
    writeUiValue(TOKEN_USAGE_LAST_REPORTED_KEY, now);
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
  if (!isTelemetryEnabled() || !providerId) return;
  void post(buildTelemetryPayload("promo_click", telemetryMonthlyId(), providerId)).catch(() => {});
}
