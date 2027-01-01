// Pure Schema v3 telemetry payload builders & closed-enum sanitizers.
// 100% parity with `hermes-hub-infra/internal/telemetry/{catalog,report,tokens,json}.go`.
import { validatePendingPerfBatch, type PerfMetric, type StoredPendingPerfBatch } from "./telemetry-perf-contract";
import { DESKTOP_VERSION } from "./build-info";
import { BUILTIN_PROVIDER_CATALOG_VERSION } from "./provider-catalog-parts/builtin";
import { detectHostOS, runtime } from "./runtime";
import { normalizeModelName, telemetryLocale, telemetryProvider } from "./telemetry-dimensions";
import {
  clampFeatureCount,
  isTelemetryFeatureId,
  MAX_FEATURES_PER_REPORT,
  sanitizeItemCountBucket,
  TELEMETRY_FEATURE_GROUPS,
  type ProfileCountBucket,
  type TelemetryFeatureItem,
} from "./telemetry-features";
import { isIpLiteral, TELEMETRY_SCHEMA_VERSION } from "./telemetry-gate";
import { validatePendingTokenBatch } from "./telemetry-store";
import {
  classifyMirrorSource,
  MAX_STABILITY_BUCKETS,
  sanitizeStabilityErrorCode,
  sanitizeUpdateErrorCode,
  type StabilityCategory,
  type StabilityErrorBucket,
  type UpdateMirrorSource,
  type UpdateOutcomeComponent,
  type UpdateOutcomeInput,
  type UpdateOutcomeResult,
  type UpdateOutcomeStage,
} from "./telemetry-stability";
import { statOutputTokens } from "./turn-usage";
import type { UiTurnStats } from "./ui-store";

const MAX_TOKEN_USAGE_MODELS = 50;
const MAX_UPDATE_DURATION_MS = 3_600_000;
const MAX_UPDATE_BYTES = 2_147_483_648;

const VERSION_PATTERN =
  /^(unknown|v?[0-9]{1,6}([.][0-9]{1,6}){0,3}([+-]((alpha|beta|rc|dev|pre|cn|stable|nightly|preview|canary|prototype|hotfix)[0-9]*|[0-9]+)([.][0-9]+){0,3}){0,2})$/;

const VALID_ARCH = new Set(["x86_64", "amd64", "arm64", "aarch64", "x64", "x86", "arm", "ia32", "unknown"]);
const VALID_INSTALL_KIND = new Set(["installed", "portable", "unknown"]);
const VALID_CONNECTION_MODE = new Set(["local", "remote", "unknown"]);
const VALID_COLD_START = new Set(["lt_1s", "1_3s", "3_5s", "5_10s", "10s_plus", "unknown"]);
const VALID_BOOTSTRAP = new Set(["success", "failed", "fallback", "cancelled", "timeout", "unknown"]);
const VALID_PROFILE_BUCKETS = new Set(["1", "2-3", "4+"]);
const VALID_UPDATE_COMPONENTS = new Set<UpdateOutcomeComponent>(["shell", "runtime", "ui"]);
const VALID_UPDATE_STAGES = new Set<UpdateOutcomeStage>(["check", "download", "verify", "install"]);
const VALID_UPDATE_OUTCOMES = new Set<UpdateOutcomeResult>(["success", "failed", "fallback", "cancelled"]);
const VALID_STABILITY_CATEGORIES = new Set<StabilityCategory>([
  "rust_panic",
  "frontend_boundary",
  "core_crash",
  "ws_disconnect",
  "turn_error",
]);

export type TelemetryInstallKind = "installed" | "portable" | "unknown";
export type TelemetryConnectionMode = "local" | "remote" | "unknown";
export type TelemetryArch =
  | "x86_64"
  | "amd64"
  | "arm64"
  | "aarch64"
  | "x64"
  | "x86"
  | "arm"
  | "ia32"
  | "unknown";
export type TelemetryColdStartBucket =
  | "lt_1s"
  | "1_3s"
  | "3_5s"
  | "5_10s"
  | "10s_plus"
  | "unknown";
export type TelemetryBootstrapOutcome =
  | "success"
  | "failed"
  | "fallback"
  | "cancelled"
  | "timeout"
  | "unknown";

export interface TelemetryPingContext {
  install_kind?: TelemetryInstallKind;
  connection_mode?: TelemetryConnectionMode;
  arch?: TelemetryArch;
  core_version?: string;
  cold_start_bucket?: TelemetryColdStartBucket;
  bootstrap_outcome?: TelemetryBootstrapOutcome;
}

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

export interface TelemetryBasePayload {
  schema_version: number;
  device_id: string;
  app_version: string;
  os: string;
  locale: string;
  catalog_version: string;
}

export interface BasicTelemetryPayload extends TelemetryBasePayload, TelemetryPingContext {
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

export interface FeatureUsageDailyTelemetryPayload extends TelemetryBasePayload {
  event: "feature_usage_daily";
  period_start_ms?: number;
  period_end_ms?: number;
  install_kind?: TelemetryInstallKind;
  connection_mode?: TelemetryConnectionMode;
  profile_count_bucket?: ProfileCountBucket;
  features: TelemetryFeatureItem[];
}

export interface UpdateOutcomeTelemetryPayload extends TelemetryBasePayload {
  event: "update_outcome";
  component: UpdateOutcomeComponent;
  stage: UpdateOutcomeStage;
  outcome: UpdateOutcomeResult;
  mirror_source: UpdateMirrorSource;
  duration_ms: number;
  bytes: number;
  error_code?: string;
}

export interface PerfDailyTelemetryPayload extends TelemetryBasePayload {
  event: "perf_daily";
  arch?: TelemetryArch;
  install_kind: TelemetryInstallKind;
  connection_mode: TelemetryConnectionMode;
  period_start_ms: number;
  period_end_ms: number;
  metrics: PerfMetric[];
}

export interface StabilityDailyTelemetryPayload extends TelemetryBasePayload {
  event: "stability_daily";
  period_start_ms?: number;
  period_end_ms?: number;
  errors: StabilityErrorBucket[];
}

export type TelemetryPayload =
  | BasicTelemetryPayload
  | TokenUsageDailyTelemetryPayload
  | FeatureUsageDailyTelemetryPayload
  | UpdateOutcomeTelemetryPayload
  | PerfDailyTelemetryPayload
  | StabilityDailyTelemetryPayload;

function safeSerializedProvider(raw: string | undefined | null): string {
  const resolved = telemetryProvider(raw);
  return isIpLiteral(resolved) ? "other" : resolved;
}

/** Matches server `report.go` `versionPattern` + IP-literal rejection. */
export function sanitizeTelemetryVersion(raw: string | undefined | null): string {
  const trimmed = (raw ?? "").trim().replace(/^runtime-/i, "");
  if (!trimmed || trimmed.length > 32 || !VERSION_PATTERN.test(trimmed)) return "unknown";
  const body = trimmed.startsWith("v") ? trimmed.slice(1) : trimmed;
  for (const part of body.split(/[+-]/)) {
    const stripped = part.replace(/^[a-z]+/, "");
    if (isIpLiteral(stripped)) return "unknown";
  }
  return trimmed;
}

export function telemetryInstallKind(): TelemetryInstallKind {
  if (typeof window === "undefined") return "unknown";
  if (typeof runtime?.isPortable === "function" && runtime.isPortable()) return "portable";
  if (runtime?.platform === "tauri" || runtime?.platform === "electron") return "installed";
  return "unknown";
}

/** Server enum only accepts `local`, `remote`, or `unknown` (`managed` runs locally). */
export function telemetryConnectionMode(): TelemetryConnectionMode {
  if (typeof window === "undefined") return "unknown";
  const mode = window.__HERMES_RUNTIME__?.connectionMode;
  if (mode === "remote") return "remote";
  if (mode === "local" || mode === "managed") return "local";
  return "unknown";
}

export function telemetryArch(): TelemetryArch | undefined {
  if (typeof window === "undefined") return undefined;
  const raw = window.__HERMES_RUNTIME__?.hostArch?.trim().toLowerCase();
  if (!raw || !VALID_ARCH.has(raw)) return undefined;
  return raw as TelemetryArch;
}

export function telemetryCoreVersion(): string | undefined {
  if (typeof window === "undefined") return undefined;
  const raw = window.__HERMES_RUNTIME__?.kernelVersion;
  if (!raw) return undefined;
  const sanitized = sanitizeTelemetryVersion(raw);
  return sanitized === "unknown" ? undefined : sanitized;
}

let capturedColdStartBucket: TelemetryColdStartBucket | undefined;

/** Capture startup cold-start bucket ONCE at initial readiness (never document age on day 2+). */
export function captureColdStartBucketOnce(): TelemetryColdStartBucket | undefined {
  if (capturedColdStartBucket !== undefined) return capturedColdStartBucket;
  if (typeof performance === "undefined" || typeof performance.now !== "function") return undefined;
  const elapsed = performance.now();
  if (!Number.isFinite(elapsed) || elapsed < 0) return undefined;
  if (elapsed < 1_000) capturedColdStartBucket = "lt_1s";
  else if (elapsed < 3_000) capturedColdStartBucket = "1_3s";
  else if (elapsed < 5_000) capturedColdStartBucket = "3_5s";
  else if (elapsed < 10_000) capturedColdStartBucket = "5_10s";
  else capturedColdStartBucket = "10s_plus";
  return capturedColdStartBucket;
}

export function telemetryColdStartBucket(): TelemetryColdStartBucket | undefined {
  return capturedColdStartBucket;
}

export function __resetColdStartBucketForTests(): void {
  capturedColdStartBucket = undefined;
}

export function telemetryBootstrapOutcome(): TelemetryBootstrapOutcome | undefined {
  if (typeof window === "undefined" || !window.__HERMES_RUNTIME__) return undefined;
  if (typeof runtime?.isBackendReady === "function" && runtime.isBackendReady()) return "success";
  if (window.__HERMES_RUNTIME__.backendRecoveryReason) return "failed";
  return undefined;
}

export function collectPingContext(): TelemetryPingContext {
  const ctx: TelemetryPingContext = {};
  const install = telemetryInstallKind();
  if (VALID_INSTALL_KIND.has(install) && install !== "unknown") ctx.install_kind = install;
  const conn = telemetryConnectionMode();
  if (VALID_CONNECTION_MODE.has(conn) && conn !== "unknown") ctx.connection_mode = conn;
  const arch = telemetryArch();
  if (arch) ctx.arch = arch;
  const core = telemetryCoreVersion();
  if (core) ctx.core_version = core;
  const cold = telemetryColdStartBucket();
  if (cold && VALID_COLD_START.has(cold)) ctx.cold_start_bucket = cold;
  const bootstrap = telemetryBootstrapOutcome();
  if (bootstrap && VALID_BOOTSTRAP.has(bootstrap)) ctx.bootstrap_outcome = bootstrap;
  return ctx;
}

function safeIntRange(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, Math.trunc(value)));
}

function basePayload(deviceId: string): TelemetryBasePayload {
  return {
    schema_version: TELEMETRY_SCHEMA_VERSION,
    device_id: deviceId,
    app_version: sanitizeTelemetryVersion(DESKTOP_VERSION),
    os: typeof detectHostOS === "function" ? detectHostOS() : "unknown",
    locale: telemetryLocale(typeof navigator !== "undefined" ? navigator.language : undefined),
    catalog_version: sanitizeTelemetryVersion(BUILTIN_PROVIDER_CATALOG_VERSION),
  };
}

export function buildPerfTelemetryPayload(
  deviceId: string, input: StoredPendingPerfBatch,
): PerfDailyTelemetryPayload | null {
  const batch = validatePendingPerfBatch(input);
  if (!batch) return null;
  const arch = telemetryArch();
  return {
    event: "perf_daily",
    ...basePayload(deviceId),
    ...(arch ? { arch } : {}),
    connection_mode: telemetryConnectionMode(),
    install_kind: telemetryInstallKind(),
    period_start_ms: batch.periodStartMs,
    period_end_ms: batch.periodEndMs,
    metrics: batch.metrics,
  };
}

export function buildTelemetryPayload(
  event: BasicTelemetryPayload["event"],
  deviceId: string,
  providerId?: string,
  pingContext?: TelemetryPingContext,
): BasicTelemetryPayload {
  if (event === "promo_click") {
    const provider = providerId ? safeSerializedProvider(providerId) : undefined;
    return {
      event,
      ...basePayload(deviceId),
      ...(provider && provider !== "unknown" ? { provider_id: provider } : {}),
    };
  }
  const extras: TelemetryPingContext = {};
  if (pingContext) {
    if (pingContext.install_kind && VALID_INSTALL_KIND.has(pingContext.install_kind)) {
      extras.install_kind = pingContext.install_kind;
    }
    if (pingContext.connection_mode && VALID_CONNECTION_MODE.has(pingContext.connection_mode)) {
      extras.connection_mode = pingContext.connection_mode;
    }
    if (pingContext.arch && VALID_ARCH.has(pingContext.arch)) {
      extras.arch = pingContext.arch;
    }
    if (pingContext.core_version) {
      const core = sanitizeTelemetryVersion(pingContext.core_version);
      if (core !== "unknown") extras.core_version = core;
    }
    if (pingContext.cold_start_bucket && VALID_COLD_START.has(pingContext.cold_start_bucket)) {
      extras.cold_start_bucket = pingContext.cold_start_bucket;
    }
    if (pingContext.bootstrap_outcome && VALID_BOOTSTRAP.has(pingContext.bootstrap_outcome)) {
      extras.bootstrap_outcome = pingContext.bootstrap_outcome;
    }
  }
  return {
    event,
    ...basePayload(deviceId),
    ...extras,
  };
}

function safeTokenMetric(value: number | null | undefined): number | null {
  if (value === null || value === undefined) return 0;
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return 0;
  const truncated = Math.trunc(value);
  return Number.isSafeInteger(truncated) ? truncated : null;
}

function safeAdd(a: number, b: number): number | null {
  if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b) || a < 0 || b < 0) return null;
  const sum = a + b;
  return Number.isSafeInteger(sum) ? sum : null;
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

function tokensForStat(stat: UiTurnStats): TokenUsageTelemetryMetrics | null {
  const input = safeTokenMetric(stat.tokensInput);
  const rawOutput = statOutputTokens(stat);
  const output = safeTokenMetric(rawOutput);
  const explicitTotal = safeTokenMetric(stat.tokensTotal);
  const cacheRead = safeTokenMetric(stat.cacheRead);
  const cacheWrite = safeTokenMetric(stat.cacheWrite);
  const reasoning = safeTokenMetric(stat.reasoningTokens);
  const apiCalls = safeTokenMetric(stat.apiCalls);
  if (
    input === null ||
    output === null ||
    explicitTotal === null ||
    cacheRead === null ||
    cacheWrite === null ||
    reasoning === null ||
    apiCalls === null
  ) {
    return null;
  }
  let total = explicitTotal;
  if (total === 0) {
    const s1 = safeAdd(input, output);
    const s2 = s1 === null ? null : safeAdd(s1, cacheRead);
    const s3 = s2 === null ? null : safeAdd(s2, cacheWrite);
    if (s3 === null) return null;
    total = s3;
  }
  return {
    input_tokens: input,
    output_tokens: output,
    total_tokens: total,
    cache_read_tokens: cacheRead,
    cache_write_tokens: cacheWrite,
    reasoning_tokens: reasoning,
    api_calls: apiCalls,
    turns: 1,
    failed_turns: isFailedTurn(stat) ? 1 : 0,
  };
}

function tryAddMetrics(
  target: TokenUsageTelemetryMetrics,
  source: TokenUsageTelemetryMetrics,
): TokenUsageTelemetryMetrics | null {
  const input_tokens = safeAdd(target.input_tokens, source.input_tokens);
  const output_tokens = safeAdd(target.output_tokens, source.output_tokens);
  const total_tokens = safeAdd(target.total_tokens, source.total_tokens);
  const cache_read_tokens = safeAdd(target.cache_read_tokens, source.cache_read_tokens);
  const cache_write_tokens = safeAdd(target.cache_write_tokens, source.cache_write_tokens);
  const reasoning_tokens = safeAdd(target.reasoning_tokens, source.reasoning_tokens);
  const api_calls = safeAdd(target.api_calls, source.api_calls);
  const turns = safeAdd(target.turns, source.turns);
  const failed_turns = safeAdd(target.failed_turns, source.failed_turns);
  if (
    input_tokens === null ||
    output_tokens === null ||
    total_tokens === null ||
    cache_read_tokens === null ||
    cache_write_tokens === null ||
    reasoning_tokens === null ||
    api_calls === null ||
    turns === null ||
    failed_turns === null
  ) {
    return null;
  }
  return {
    input_tokens,
    output_tokens,
    total_tokens,
    cache_read_tokens,
    cache_write_tokens,
    reasoning_tokens,
    api_calls,
    turns,
    failed_turns,
  };
}

function providerForStat(stat: UiTurnStats): string {
  const turnUsage = (stat.metadata as Record<string, unknown> | undefined)?.turnUsage as
    | Record<string, unknown>
    | undefined;
  const raw = stat.provider || (typeof turnUsage?.provider === "string" ? turnUsage.provider : "");
  return safeSerializedProvider(raw);
}

export interface UsagePeriod {
  deviceId: string;
  periodStartMs: number;
  periodEndMs: number;
}

export function createTokenUsageAggregator() {
  let totals = emptyTokenUsageMetrics();
  const byModel = new Map<string, TokenUsageTelemetryModel>();
  const seen = new Set<string>();

  function add(rows: UiTurnStats[]) {
    for (const stat of rows) {
      if (!hasTurnScopedUsage(stat)) continue;
      if (stat.id) {
        if (seen.has(stat.id)) continue;
        seen.add(stat.id);
      }
      // Quarantine rows whose individual values or cumulative sums would exceed
      // MAX_SAFE_INTEGER while guaranteeing `sum(models[k]) <= totals[k]`.
      const metrics = tokensForStat(stat);
      if (!metrics) continue;
      const model = normalizeModelName(stat.model);
      const provider = providerForStat(stat);
      const key = `${provider}:${model}`;
      const existing = byModel.get(key) ?? { ...emptyTokenUsageMetrics(), provider, model };
      const nextModelMetrics = tryAddMetrics(existing, metrics);
      const nextTotals = tryAddMetrics(totals, metrics);
      if (!nextModelMetrics || !nextTotals) continue;
      byModel.set(key, { provider, model, ...nextModelMetrics });
      totals = nextTotals;
    }
  }

  function payload(input: UsagePeriod): TokenUsageDailyTelemetryPayload | null {
    if (totals.turns <= 0) return null;
    const start = safeIntRange(input.periodStartMs, 0, Number.MAX_SAFE_INTEGER);
    const end = Math.max(start, safeIntRange(input.periodEndMs, 0, Number.MAX_SAFE_INTEGER));
    return {
      event: "token_usage_daily",
      ...basePayload(input.deviceId),
      period_start_ms: start,
      period_end_ms: end,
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
  const aggregate = createTokenUsageAggregator();
  aggregate.add(rows);
  return aggregate.payload(input);
}

export function buildTokenUsagePayloadFromFrozen(input: {
  deviceId: string;
  batchId?: string;
  periodStartMs: number;
  periodEndMs: number;
  totals: TokenUsageTelemetryMetrics;
  models: TokenUsageTelemetryModel[];
}): TokenUsageDailyTelemetryPayload | null {
  // R2 P1-2: Enforce deep whitelist, safe-int, detail <= total, and strict
  // provider/model normalization at serialization time as well as hydration.
  const validated = validatePendingTokenBatch({
    batchId: input.batchId ?? "frozen",
    periodStartMs: input.periodStartMs,
    periodEndMs: input.periodEndMs,
    totals: input.totals,
    models: input.models,
  });
  if (!validated) return null;
  return {
    event: "token_usage_daily",
    ...basePayload(input.deviceId),
    period_start_ms: validated.periodStartMs,
    period_end_ms: validated.periodEndMs,
    totals: validated.totals,
    models: validated.models.slice(0, MAX_TOKEN_USAGE_MODELS),
  };
}

export interface FeatureUsagePayloadInput {
  deviceId: string;
  features: readonly TelemetryFeatureItem[];
  periodStartMs?: number;
  periodEndMs?: number;
  installKind?: TelemetryInstallKind;
  connectionMode?: TelemetryConnectionMode;
  profileCountBucket?: ProfileCountBucket;
}

export function buildFeatureUsageTelemetryPayload(
  input: FeatureUsagePayloadInput,
): FeatureUsageDailyTelemetryPayload {
  const seen = new Set<string>();
  const sanitized: TelemetryFeatureItem[] = [];
  for (const raw of input.features) {
    if (!raw || !isTelemetryFeatureId(raw.feature_id) || seen.has(raw.feature_id)) continue;
    seen.add(raw.feature_id);
    const used = clampFeatureCount(raw.used_count);
    const visit = clampFeatureCount(raw.visit_count);
    const configured = raw.configured === true;
    if (used === 0 && visit === 0 && !configured) continue;
    const bucket = sanitizeItemCountBucket(raw.item_count_bucket);
    sanitized.push({
      feature_id: raw.feature_id,
      feature_group: TELEMETRY_FEATURE_GROUPS[raw.feature_id],
      used_count: used,
      visit_count: visit,
      configured,
      ...(bucket ? { item_count_bucket: bucket } : {}),
    });
  }
  sanitized.sort((a, b) => a.feature_id.localeCompare(b.feature_id));
  const boundedFeatures = sanitized.slice(0, MAX_FEATURES_PER_REPORT);

  const start =
    typeof input.periodStartMs === "number" && Number.isFinite(input.periodStartMs) && input.periodStartMs >= 0
      ? safeIntRange(input.periodStartMs, 0, Number.MAX_SAFE_INTEGER)
      : undefined;
  const end =
    typeof input.periodEndMs === "number" && Number.isFinite(input.periodEndMs) && input.periodEndMs >= 0
      ? Math.max(start ?? 0, safeIntRange(input.periodEndMs, 0, Number.MAX_SAFE_INTEGER))
      : undefined;

  return {
    event: "feature_usage_daily",
    ...basePayload(input.deviceId),
    ...(start !== undefined && end !== undefined ? { period_start_ms: start, period_end_ms: end } : {}),
    ...(input.installKind && VALID_INSTALL_KIND.has(input.installKind) ? { install_kind: input.installKind } : {}),
    ...(input.connectionMode && VALID_CONNECTION_MODE.has(input.connectionMode)
      ? { connection_mode: input.connectionMode }
      : {}),
    ...(input.profileCountBucket && VALID_PROFILE_BUCKETS.has(input.profileCountBucket)
      ? { profile_count_bucket: input.profileCountBucket }
      : {}),
    features: boundedFeatures,
  };
}

export function buildUpdateOutcomePayload(
  input: UpdateOutcomeInput,
  deviceId: string,
): UpdateOutcomeTelemetryPayload | null {
  if (
    !VALID_UPDATE_COMPONENTS.has(input.component) ||
    !VALID_UPDATE_STAGES.has(input.stage) ||
    !VALID_UPDATE_OUTCOMES.has(input.outcome)
  ) {
    return null;
  }
  const errorCode = sanitizeUpdateErrorCode(input.errorCode);
  return {
    event: "update_outcome",
    ...basePayload(deviceId),
    component: input.component,
    stage: input.stage,
    outcome: input.outcome,
    mirror_source: classifyMirrorSource(input.mirrorSource),
    duration_ms: safeIntRange(input.durationMs, 0, MAX_UPDATE_DURATION_MS),
    bytes: safeIntRange(input.bytes, 0, MAX_UPDATE_BYTES),
    ...(errorCode ? { error_code: errorCode } : {}),
  };
}

export interface StabilityPayloadInput {
  deviceId: string;
  errors: readonly StabilityErrorBucket[];
  periodStartMs?: number;
  periodEndMs?: number;
}

export function buildStabilityTelemetryPayload(
  input: StabilityPayloadInput,
): StabilityDailyTelemetryPayload | null {
  const merged = new Map<string, StabilityErrorBucket>();
  for (const item of input.errors) {
    if (!item || !VALID_STABILITY_CATEGORIES.has(item.category)) continue;
    const code = sanitizeStabilityErrorCode(item.error_code);
    const count = safeIntRange(item.count, 0, 9_999);
    if (count < 1) continue;
    const key = `${item.category}:${code}`;
    const prev = merged.get(key);
    if (!prev && merged.size >= MAX_STABILITY_BUCKETS) continue;
    merged.set(key, {
      category: item.category,
      error_code: code,
      count: safeIntRange((prev?.count ?? 0) + count, 1, 9_999),
    });
  }
  const errors = [...merged.values()]
    .sort((a, b) => b.count - a.count || a.category.localeCompare(b.category) || a.error_code.localeCompare(b.error_code))
    .slice(0, MAX_STABILITY_BUCKETS);
  if (errors.length === 0) return null;

  const start =
    typeof input.periodStartMs === "number" && Number.isFinite(input.periodStartMs) && input.periodStartMs >= 0
      ? safeIntRange(input.periodStartMs, 0, Number.MAX_SAFE_INTEGER)
      : undefined;
  const end =
    typeof input.periodEndMs === "number" && Number.isFinite(input.periodEndMs) && input.periodEndMs >= 0
      ? Math.max(start ?? 0, safeIntRange(input.periodEndMs, 0, Number.MAX_SAFE_INTEGER))
      : undefined;

  return {
    event: "stability_daily",
    ...basePayload(input.deviceId),
    ...(start !== undefined && end !== undefined ? { period_start_ms: start, period_end_ms: end } : {}),
    errors,
  };
}
