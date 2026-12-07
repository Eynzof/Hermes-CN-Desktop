// 中转站测评埋点。
//
// 内核（P-110 起）在 message.complete.turn_usage 里给出本轮每次模型 API 调用的
// 统计（成功 / 失败类别、首 token 延迟、断流次数、输出 token、耗时）和 base_url。
// 这里在本机：
//   1. 用白名单（relay-catalog.ts）把 base_url 归成中转 id（custom / private 兜底），
//      base_url 本身不落盘、不上报；
//   2. 按「小时 × 中转 id × 归一化模型」累加计数和分桶；
//   3. 每天最多一次，把已经结束的小时打包上报（event = relay_stats_daily）。
// 受「使用统计」总开关和「参与中转站测评」子开关（默认开启）共同控制；任一关闭
// 都不记录、不上报，关闭子开关时清掉本地待发数据。
import { fetchExternalJSON } from "./transport";
import { readUiValue, removeUiValue, writeUiValue } from "./ui-store";
import { matchRelay, RELAY_CATALOG_VERSION } from "./relay-catalog";
import { normalizeModelName } from "./telemetry-dimensions";
import {
  buildTelemetryPayload,
  isPingDue,
  isTelemetryEnabled,
  RELAY_TELEMETRY_PENDING_KEY,
  telemetryMonthlyId,
} from "./telemetry";

const DEFAULT_TELEMETRY_URL = "https://desktop.hermesagent.org.cn/api/telemetry";

export const RELAY_TELEMETRY_ENABLED_KEY = "hermes.relay-telemetry-enabled";
const RELAY_LAST_SENT_KEY = "hermes.relay-telemetry-last-sent-at";
const HOUR_MS = 60 * 60 * 1000;
const RETENTION_MS = 8 * 24 * HOUR_MS;
const MAX_PENDING_ROWS = 2_000;
/** Analytics Engine 每次请求最多写 250 个数据点，留余量。 */
export const MAX_ROWS_PER_BATCH = 200;

export const TTFT_BUCKETS = ["lt_500ms", "500ms_1s", "1s_2s", "2s_5s", "5s_15s", "gte_15s", "not_streamed"] as const;
export const TPS_BUCKETS = ["lt_20", "20_50", "50_100", "gte_100"] as const;
/** FailoverReason → 上报的错误大类（封闭集合）。 */
export const ERROR_GROUPS = ["rate_limit", "server", "timeout_network", "auth_billing", "client", "other"] as const;

export type TtftBucket = (typeof TTFT_BUCKETS)[number];
export type TpsBucket = (typeof TPS_BUCKETS)[number];
export type ErrorGroup = (typeof ERROR_GROUPS)[number];

export interface RelayStatsRow {
  hour_start_ms: number;
  relay: string;
  model: string;
  requests: number;
  success: number;
  stream_drops: number;
  ttft: Record<TtftBucket, number>;
  tps: Record<TpsBucket, number>;
  errors: Record<ErrorGroup, number>;
}

export interface RelayTelemetryPayload {
  event: "relay_stats_daily";
  schema_version: number;
  device_id: string;
  app_version: string;
  os: string;
  locale: string;
  catalog_version: string;
  relay_catalog_version: string;
  rows: RelayStatsRow[];
}

interface ApiCallStat {
  ok?: unknown;
  ttft_ms?: unknown;
  duration_ms?: unknown;
  stream_drops?: unknown;
  output_tokens?: unknown;
  reason?: unknown;
  status_code?: unknown;
}

const ERROR_GROUP_BY_REASON: Record<string, ErrorGroup> = {
  rate_limit: "rate_limit",
  upstream_rate_limit: "rate_limit",
  server_error: "server",
  overloaded: "server",
  timeout: "timeout_network",
  ssl_cert_verification: "timeout_network",
  auth: "auth_billing",
  auth_permanent: "auth_billing",
  billing: "auth_billing",
  context_overflow: "client",
  payload_too_large: "client",
  image_too_large: "client",
  image_corrupt: "client",
  model_not_found: "client",
  provider_policy_blocked: "client",
  content_policy_blocked: "client",
  format_error: "client",
  invalid_encrypted_content: "client",
  multimodal_tool_content_unsupported: "client",
  thinking_signature: "client",
  long_context_tier: "client",
  oauth_long_context_beta_forbidden: "client",
  llama_cpp_grammar_pattern: "client",
};

export function errorGroup(reason: unknown, statusCode: unknown): ErrorGroup {
  const key = typeof reason === "string" ? reason.trim().toLowerCase() : "";
  if (ERROR_GROUP_BY_REASON[key]) return ERROR_GROUP_BY_REASON[key]!;
  if (typeof statusCode === "number") {
    if (statusCode === 429) return "rate_limit";
    if (statusCode >= 500) return "server";
    if (statusCode === 401 || statusCode === 402 || statusCode === 403) return "auth_billing";
    if (statusCode >= 400) return "client";
  }
  // 没有 HTTP 状态码的未分类错误多半是连接问题。
  if (/timeout|connect|network|dns|ssl|tls/.test(key) || statusCode == null) return "timeout_network";
  return "other";
}

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

export function ttftBucket(ttftMs: unknown): TtftBucket {
  const ms = num(ttftMs);
  if (ms === null) return "not_streamed";
  if (ms < 500) return "lt_500ms";
  if (ms < 1_000) return "500ms_1s";
  if (ms < 2_000) return "1s_2s";
  if (ms < 5_000) return "2s_5s";
  if (ms < 15_000) return "5s_15s";
  return "gte_15s";
}

/** 吞吐 = 输出 token ÷（总耗时 − 首 token 时间），不把首 token 等待算进去。 */
export function tpsBucket(call: ApiCallStat): TpsBucket | null {
  const output = num(call.output_tokens);
  const duration = num(call.duration_ms);
  if (!output || duration === null) return null;
  const generationMs = duration - (num(call.ttft_ms) ?? 0);
  if (generationMs <= 0) return null;
  const tps = output / (generationMs / 1000);
  if (tps < 20) return "lt_20";
  if (tps < 50) return "20_50";
  if (tps < 100) return "50_100";
  return "gte_100";
}

function zeros<T extends string>(keys: readonly T[]): Record<T, number> {
  return Object.fromEntries(keys.map((key) => [key, 0])) as Record<T, number>;
}

export function emptyRow(hourStartMs: number, relay: string, model: string): RelayStatsRow {
  return {
    hour_start_ms: hourStartMs,
    relay,
    model,
    requests: 0,
    success: 0,
    stream_drops: 0,
    ttft: zeros(TTFT_BUCKETS),
    tps: zeros(TPS_BUCKETS),
    errors: zeros(ERROR_GROUPS),
  };
}

export function isRelayTelemetryEnabled(): boolean {
  return isTelemetryEnabled() && readUiValue<unknown>(RELAY_TELEMETRY_ENABLED_KEY, true) !== false;
}

type Pending = Record<string, RelayStatsRow>;

function readPending(): Pending {
  const value = readUiValue<unknown>(RELAY_TELEMETRY_PENDING_KEY, {});
  return value && typeof value === "object" && !Array.isArray(value) ? { ...(value as Pending) } : {};
}

function prune(pending: Pending, now: number): Pending {
  const entries = Object.entries(pending)
    .filter(([, row]) => row && typeof row.hour_start_ms === "number" && now - row.hour_start_ms <= RETENTION_MS)
    .sort((a, b) => b[1].hour_start_ms - a[1].hour_start_ms)
    .slice(0, MAX_PENDING_ROWS);
  return Object.fromEntries(entries);
}

/** 纯函数：把本轮的调用统计累加进待发数据。 */
export function accumulateRelayCalls(
  pending: Pending,
  input: { baseUrl: string | undefined; model: string | undefined; calls: unknown; now: number },
): Pending {
  if (!Array.isArray(input.calls) || input.calls.length === 0) return pending;
  const relay = matchRelay(input.baseUrl);
  const model = normalizeModelName(input.model);
  const hour = Math.floor(input.now / HOUR_MS) * HOUR_MS;
  const key = `${hour}|${relay}|${model}`;
  const row = pending[key] ? structuredClone(pending[key]!) : emptyRow(hour, relay, model);
  for (const raw of input.calls) {
    if (!raw || typeof raw !== "object") continue;
    const call = raw as ApiCallStat;
    row.requests += 1;
    row.stream_drops += Math.min(num(call.stream_drops) ?? 0, 100);
    if (call.ok === true) {
      row.success += 1;
      row.ttft[ttftBucket(call.ttft_ms)] += 1;
      const tps = tpsBucket(call);
      if (tps) row.tps[tps] += 1;
    } else {
      row.errors[errorGroup(call.reason, call.status_code)] += 1;
    }
  }
  return { ...pending, [key]: row };
}

/** message.complete 时调用：只在两个开关都开着时记录。 */
export function recordRelayTurn(turnUsage: unknown, fallbackModel: string | undefined, now = Date.now()): void {
  if (!isRelayTelemetryEnabled() || !turnUsage || typeof turnUsage !== "object") return;
  const usage = turnUsage as Record<string, unknown>;
  const calls = usage.api_calls;
  if (!Array.isArray(calls) || calls.length === 0) return;
  const next = accumulateRelayCalls(readPending(), {
    baseUrl: typeof usage.base_url === "string" ? usage.base_url : undefined,
    model: typeof usage.model === "string" && usage.model ? usage.model : fallbackModel,
    calls,
    now,
  });
  writeUiValue(RELAY_TELEMETRY_PENDING_KEY, prune(next, now));
}

export function clearRelayTelemetryPending(): void {
  removeUiValue(RELAY_TELEMETRY_PENDING_KEY);
  removeUiValue(RELAY_LAST_SENT_KEY);
}

export function buildRelayTelemetryPayload(rows: RelayStatsRow[], deviceId: string): RelayTelemetryPayload {
  const base = buildTelemetryPayload("ping", deviceId);
  return {
    event: "relay_stats_daily",
    schema_version: base.schema_version,
    device_id: base.device_id,
    app_version: base.app_version,
    os: base.os,
    locale: base.locale,
    catalog_version: base.catalog_version,
    relay_catalog_version: RELAY_CATALOG_VERSION,
    rows,
  };
}

function telemetryUrl(): string {
  const override = import.meta.env.VITE_HERMES_TELEMETRY_URL;
  return typeof override === "string" && override.trim() ? override.trim() : DEFAULT_TELEMETRY_URL;
}

let inFlight: Promise<boolean> | null = null;

async function sendRelayTelemetry(now: number): Promise<boolean> {
  if (!isRelayTelemetryEnabled()) return false;
  if (!isPingDue(readUiValue<unknown>(RELAY_LAST_SENT_KEY, 0), now)) return false;
  const currentHour = Math.floor(now / HOUR_MS) * HOUR_MS;
  const pending = prune(readPending(), now);
  // 只发已经结束的小时；当前小时留到下次。
  const closed = Object.entries(pending).filter(([, row]) => row.hour_start_ms < currentHour);
  if (closed.length === 0) return false;
  const deviceId = telemetryMonthlyId(now);
  let sentAny = false;
  for (let i = 0; i < closed.length; i += MAX_ROWS_PER_BATCH) {
    const batch = closed.slice(i, i + MAX_ROWS_PER_BATCH);
    try {
      await fetchExternalJSON<unknown>(telemetryUrl(), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(buildRelayTelemetryPayload(batch.map(([, row]) => row), deviceId)),
      });
    } catch {
      break;
    }
    sentAny = true;
    const latest = readPending();
    for (const [key] of batch) delete latest[key];
    writeUiValue(RELAY_TELEMETRY_PENDING_KEY, latest);
  }
  if (sentAny) writeUiValue(RELAY_LAST_SENT_KEY, now);
  return sentAny;
}

/** 每天最多一次上报已结束小时的中转站统计。失败静默，下次重试。 */
export function sendRelayTelemetryIfDue(now = Date.now()): Promise<boolean> {
  if (inFlight) return inFlight;
  inFlight = sendRelayTelemetry(now).catch(() => false).finally(() => {
    inFlight = null;
  });
  return inFlight;
}
