// 单轮 Token 用量。
//
// 旧版内核（cn.27 及更早）在 message.complete 的 usage 里发的是**会话累计值**
// （session_total_tokens 等）。桌面端过去把它当成本轮用量写进 turn_stats，
// 统计和埋点再逐轮相加，n 轮会话就被放大成 1+2+…+n 倍。
//
// 新内核（P-109 起）在 message.complete 里另带 turn_usage（本轮用量 + provider）。
// 这里统一成一份「本轮用量」：
//   1. 有 turn_usage → 直接用（scope = "core"）；
//   2. 否则用本轮累计值减去同会话上一轮的累计值（scope = "delta"）；
//      计数归零（换了 agent、会话重置）时取当前值（scope = "reset"）；
//   3. 全新会话的第一轮，累计值就是本轮（scope = "first"）；
//   4. 找不到上一轮累计值又不是新会话（升级前的老会话）→ 不知道本轮多少，
//      返回 null，统计里不计入。

export type TurnUsageScope = "core" | "delta" | "reset" | "first";

export interface UsageCounters {
  input: number;
  output: number;
  total: number;
  cacheRead: number;
  cacheWrite: number;
  reasoning: number;
  calls: number;
}

export interface TurnUsage extends UsageCounters {
  scope: TurnUsageScope;
  provider?: string;
  model?: string;
}

const COUNTER_KEYS: (keyof UsageCounters)[] = [
  "input",
  "output",
  "total",
  "cacheRead",
  "cacheWrite",
  "reasoning",
  "calls",
];

function count(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0;
}

/** Cache hits and writes are separate input buckets. A measured zero is authoritative. */
export function statOutputTokens(stat: {
  tokensOutput?: number; tokensTotal?: number; tokensInput?: number; cacheRead?: number; cacheWrite?: number;
}): number {
  const output = stat.tokensOutput;
  if (typeof output === "number" && Number.isFinite(output) && output >= 0) return Math.trunc(output);
  return Math.max(0, count(stat.tokensTotal) - count(stat.tokensInput) - count(stat.cacheRead) - count(stat.cacheWrite));
}

function hasAnyNumber(raw: Record<string, unknown>, keys: string[]): boolean {
  return keys.some((key) => typeof raw[key] === "number" && Number.isFinite(raw[key] as number));
}

/** Core usage 字段（input/output/total/cache_read/…/calls）→ 计数。没有任何计数字段时返回 null。 */
export function countersFromGatewayUsage(raw: unknown): UsageCounters | null {
  if (!raw || typeof raw !== "object") return null;
  const usage = raw as Record<string, unknown>;
  if (!hasAnyNumber(usage, ["input", "output", "total", "prompt", "completion", "calls"])) return null;
  const input = count(usage.input ?? usage.prompt);
  const cacheRead = count(usage.cache_read);
  const cacheWrite = count(usage.cache_write);
  const rawOutput = usage.output ?? usage.completion;
  const total = count(usage.total);
  const output = statOutputTokens({
    tokensOutput: typeof rawOutput === "number" ? rawOutput : undefined,
    tokensInput: input, tokensTotal: total, cacheRead, cacheWrite,
  });
  return {
    input,
    output,
    total: total || input + output + cacheRead + cacheWrite,
    cacheRead,
    cacheWrite,
    reasoning: count(usage.reasoning),
    calls: count(usage.calls),
  };
}

/** P-109 起 message.complete.turn_usage：内核直接给出的本轮用量。 */
export function turnUsageFromCore(raw: unknown): TurnUsage | null {
  const counters = countersFromGatewayUsage(raw);
  if (!counters) return null;
  const { provider, model } = raw as Record<string, unknown>;
  return {
    ...counters,
    scope: "core",
    ...(typeof provider === "string" && provider.trim() ? { provider: provider.trim() } : {}),
    ...(typeof model === "string" && model.trim() ? { model: model.trim() } : {}),
  };
}

function counterReset(current: UsageCounters, previous: UsageCounters): boolean {
  return COUNTER_KEYS.some((key) => current[key] < previous[key]);
}

/**
 * 用会话累计值算本轮用量。
 * - previous 有值：逐项相减；任一项变小视为计数归零，取当前值。
 * - previous 没有：只有确认是全新会话（freshSession）时才把累计值当本轮；
 *   否则返回 null（不知道本轮多少）。
 */
export function diffSessionUsage(
  current: UsageCounters,
  previous: UsageCounters | null | undefined,
  freshSession: boolean,
): TurnUsage | null {
  if (!previous) return freshSession ? { ...current, scope: "first" } : null;
  if (counterReset(current, previous)) return { ...current, scope: "reset" };
  const delta = {} as UsageCounters;
  for (const key of COUNTER_KEYS) delta[key] = current[key] - previous[key];
  return { ...delta, scope: "delta" };
}

/** turn_stats.metadata 里存的会话累计值（下一轮算差值用）。 */
export function countersFromMetadata(raw: unknown): UsageCounters | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  if (!COUNTER_KEYS.every((key) => typeof value[key] === "number")) return null;
  const counters = {} as UsageCounters;
  for (const key of COUNTER_KEYS) counters[key] = count(value[key]);
  return counters;
}
