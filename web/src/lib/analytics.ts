import type {
  AnalyticsDay,
  AnalyticsModelBreakdown,
  AnalyticsResponse,
  AnalyticsTopSession,
  AnalyticsTotals,
} from "@hermes/protocol";
import { DESKTOP_VERSION, EXPECTED_BACKEND_VERSION } from "@/lib/build-info";
import type { UiTurnStats } from "@/lib/ui-store";
import { getVersionCheckState, type VersionCheckState } from "@/lib/version-check";
import {
  compatibleCoreSeriesForDesktop,
  expectedCoreSeriesLabel,
  isDesktopCoreCompatible,
} from "@/lib/version-compatibility";

export interface AnalyticsDailyPoint {
  day: string;
  label: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  reasoningTokens: number;
  totalTokens: number;
  sessions: number;
  apiCalls: number;
}

export interface AnalyticsModelView {
  id: string;
  model: string;
  provider: string;
  label: string;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  reasoningTokens: number;
  sessions: number;
  apiCalls: number;
  share: number;
}

export interface AnalyticsTopSessionView {
  sessionId: string;
  title: string;
  model: string;
  provider: string;
  startedAt: number;
  endedAt: number | null;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  reasoningTokens: number;
  totalTokens: number;
  apiCalls: number;
}

export interface AnalyticsKpiView {
  key: "tokens" | "apiCalls" | "sessions" | "avgTokens";
  label: string;
  value: number;
  previous: number;
  changePercent: number | null;
}

export interface AnalyticsPerformanceDailyPoint {
  day: string;
  label: string;
  cacheHitRate: number | null;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  promptTokens: number;
}

export interface AnalyticsPerformanceModelView {
  id: string;
  model: string;
  provider: string;
  samples: number;
  avgTtftMs: number | null;
  p50TtftMs: number | null;
  p95TtftMs: number | null;
  avgTokPerSec: number | null;
  p50TokPerSec: number | null;
  p95TokPerSec: number | null;
}

export interface AnalyticsPerformanceSessionView {
  sessionId: string;
  model: string;
  provider: string;
  completedAt: number | null;
  ttftMs: number | null;
  durationMs: number | null;
  outputTokens: number;
  tokPerSec: number | null;
}

export interface AnalyticsPerformanceViewModel {
  cacheHitRate: number | null;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  promptTokens: number;
  ttftSamples: number;
  speedSamples: number;
  avgTtftMs: number | null;
  p50TtftMs: number | null;
  p95TtftMs: number | null;
  avgTokPerSec: number | null;
  p50TokPerSec: number | null;
  p95TokPerSec: number | null;
  daily: AnalyticsPerformanceDailyPoint[];
  models: AnalyticsPerformanceModelView[];
  sessions: AnalyticsPerformanceSessionView[];
}

export interface AnalyticsViewModel {
  periodDays: number;
  totals: AnalyticsTotals;
  previousTotals: AnalyticsTotals;
  daily: AnalyticsDailyPoint[];
  models: AnalyticsModelView[];
  topSessions: AnalyticsTopSessionView[];
  kpis: AnalyticsKpiView[];
  isEmpty: boolean;
}

function finite(value: number | null | undefined): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function totalTokens(row: { input_tokens: number; output_tokens: number }): number {
  return finite(row.input_tokens) + finite(row.output_tokens);
}

function avgTokensPerSession(totals: AnalyticsTotals): number {
  const sessions = finite(totals.total_sessions);
  if (sessions <= 0) return 0;
  return finite(totals.total_tokens) / sessions;
}

function changePercent(current: number, previous: number): number | null {
  if (!Number.isFinite(current) || !Number.isFinite(previous)) return null;
  if (previous === 0) return current === 0 ? 0 : null;
  return ((current - previous) / previous) * 100;
}

function utcDayString(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, "0");
  const d = String(date.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function addUtcDays(date: Date, days: number): Date {
  const next = new Date(date.getTime());
  next.setUTCDate(next.getUTCDate() + days);
  return next;
}

function formatDayLabel(day: string): string {
  const date = new Date(`${day}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return day;
  return `${date.getUTCMonth() + 1}/${date.getUTCDate()}`;
}

function fillDaily(daily: AnalyticsDay[], periodDays: number, now: Date): AnalyticsDailyPoint[] {
  const byDay = new Map(daily.map((item) => [item.day, item]));
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const start = addUtcDays(end, -(Math.max(1, periodDays) - 1));
  const points: AnalyticsDailyPoint[] = [];
  for (let i = 0; i < Math.max(1, periodDays); i += 1) {
    const day = utcDayString(addUtcDays(start, i));
    const row = byDay.get(day);
    points.push({
      day,
      label: formatDayLabel(day),
      inputTokens: finite(row?.input_tokens),
      outputTokens: finite(row?.output_tokens),
      cacheReadTokens: finite(row?.cache_read_tokens),
      cacheWriteTokens: finite(row?.cache_write_tokens),
      reasoningTokens: finite(row?.reasoning_tokens),
      totalTokens: row ? totalTokens(row) : 0,
      sessions: finite(row?.sessions),
      apiCalls: finite(row?.api_calls),
    });
  }
  return points;
}

function modelView(row: AnalyticsModelBreakdown, totalTokenCount: number): AnalyticsModelView {
  const tokens = totalTokens(row);
  return {
    id: `${row.provider || "unknown"}:${row.model}`,
    model: row.model,
    provider: row.provider || "unknown",
    label: row.provider ? `${row.provider} · ${row.model}` : row.model,
    inputTokens: finite(row.input_tokens),
    outputTokens: finite(row.output_tokens),
    totalTokens: tokens,
    cacheReadTokens: finite(row.cache_read_tokens),
    cacheWriteTokens: finite(row.cache_write_tokens),
    reasoningTokens: finite(row.reasoning_tokens),
    sessions: finite(row.sessions),
    apiCalls: finite(row.api_calls),
    share: totalTokenCount > 0 ? tokens / totalTokenCount : 0,
  };
}

function topSessionView(row: AnalyticsTopSession): AnalyticsTopSessionView {
  const tokens = totalTokens(row);
  return {
    sessionId: row.session_id,
    title: row.title?.trim() || row.session_id,
    model: row.model?.trim() || "—",
    provider: row.provider || "unknown",
    startedAt: row.started_at,
    endedAt: row.ended_at,
    inputTokens: finite(row.input_tokens),
    outputTokens: finite(row.output_tokens),
    cacheReadTokens: finite(row.cache_read_tokens),
    cacheWriteTokens: finite(row.cache_write_tokens),
    reasoningTokens: finite(row.reasoning_tokens),
    totalTokens: tokens,
    apiCalls: finite(row.api_calls),
  };
}

function percentile(values: number[], p: number): number | null {
  const sorted = values.filter((value) => Number.isFinite(value)).sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index] ?? null;
}

function average(values: number[]): number | null {
  const clean = values.filter((value) => Number.isFinite(value));
  if (clean.length === 0) return null;
  return clean.reduce((sum, value) => sum + value, 0) / clean.length;
}

function statNumber(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function statCompletedAt(stat: UiTurnStats): number | null {
  return statNumber(stat.completedAt) ?? statNumber(stat.createdAt);
}

function statOutputTokens(stat: UiTurnStats): number {
  const direct = finite(stat.tokensOutput);
  if (direct > 0) return direct;
  return Math.max(0, finite(stat.tokensTotal) - finite(stat.tokensInput));
}

function statTokPerSec(stat: UiTurnStats): number | null {
  const output = statOutputTokens(stat);
  const durationMs = statNumber(stat.durationMs);
  if (!durationMs || durationMs <= 0 || output <= 0) return null;
  return output / (durationMs / 1000);
}

function cacheHitRate(read: number, write: number, prompt: number): number | null {
  const denominator = read + write + prompt;
  if (denominator <= 0) return null;
  return read / denominator;
}

function performanceModelView(id: string, rows: UiTurnStats[]): AnalyticsPerformanceModelView {
  const [provider, ...modelParts] = id.split(":");
  const ttft = rows.map((row) => statNumber(row.ttftMs)).filter((value): value is number => value != null && value >= 0);
  const speed = rows.map(statTokPerSec).filter((value): value is number => value != null && value >= 0);
  return {
    id,
    provider: provider || "unknown",
    model: modelParts.join(":") || "unknown",
    samples: rows.length,
    avgTtftMs: average(ttft),
    p50TtftMs: percentile(ttft, 50),
    p95TtftMs: percentile(ttft, 95),
    avgTokPerSec: average(speed),
    p50TokPerSec: percentile(speed, 50),
    p95TokPerSec: percentile(speed, 95),
  };
}

export function buildAnalyticsPerformanceViewModel(
  vm: AnalyticsViewModel,
  turnStats: UiTurnStats[] = [],
): AnalyticsPerformanceViewModel {
  const cacheReadTokens = finite(vm.totals.total_cache_read);
  const cacheWriteTokens = finite(vm.totals.total_cache_write);
  const promptTokens = finite(vm.totals.total_input);
  const ttftValues = turnStats
    .map((row) => statNumber(row.ttftMs))
    .filter((value): value is number => value != null && value >= 0);
  const speedValues = turnStats
    .map(statTokPerSec)
    .filter((value): value is number => value != null && value >= 0);

  const daily = vm.daily.map((day) => ({
    day: day.day,
    label: day.label,
    cacheHitRate: cacheHitRate(day.cacheReadTokens, day.cacheWriteTokens, day.inputTokens),
    cacheReadTokens: day.cacheReadTokens,
    cacheWriteTokens: day.cacheWriteTokens,
    promptTokens: day.inputTokens,
  }));

  const byModel = new Map<string, UiTurnStats[]>();
  for (const stat of turnStats) {
    const model = stat.model?.trim();
    if (!model) continue;
    const provider = stat.provider?.trim() || "unknown";
    const key = `${provider}:${model}`;
    const rows = byModel.get(key) ?? [];
    rows.push(stat);
    byModel.set(key, rows);
  }

  const sessions = turnStats
    .map((stat) => ({
      sessionId: stat.sessionId,
      model: stat.model?.trim() || "unknown",
      provider: stat.provider?.trim() || "unknown",
      completedAt: statCompletedAt(stat),
      ttftMs: statNumber(stat.ttftMs),
      durationMs: statNumber(stat.durationMs),
      outputTokens: statOutputTokens(stat),
      tokPerSec: statTokPerSec(stat),
    }))
    .sort((a, b) => (b.tokPerSec ?? -1) - (a.tokPerSec ?? -1) || (b.completedAt ?? 0) - (a.completedAt ?? 0));

  return {
    cacheHitRate: cacheHitRate(cacheReadTokens, cacheWriteTokens, promptTokens),
    cacheReadTokens,
    cacheWriteTokens,
    promptTokens,
    ttftSamples: ttftValues.length,
    speedSamples: speedValues.length,
    avgTtftMs: average(ttftValues),
    p50TtftMs: percentile(ttftValues, 50),
    p95TtftMs: percentile(ttftValues, 95),
    avgTokPerSec: average(speedValues),
    p50TokPerSec: percentile(speedValues, 50),
    p95TokPerSec: percentile(speedValues, 95),
    daily,
    models: [...byModel.entries()]
      .map(([id, rows]) => performanceModelView(id, rows))
      .sort((a, b) => (b.avgTokPerSec ?? -1) - (a.avgTokPerSec ?? -1) || b.samples - a.samples),
    sessions,
  };
}

function buildKpis(totals: AnalyticsTotals, previous: AnalyticsTotals): AnalyticsKpiView[] {
  const currentAvgTokens = avgTokensPerSession(totals);
  const previousAvgTokens = avgTokensPerSession(previous);
  return [
    {
      key: "tokens",
      label: "总 Token",
      value: finite(totals.total_tokens),
      previous: finite(previous.total_tokens),
      changePercent: changePercent(finite(totals.total_tokens), finite(previous.total_tokens)),
    },
    {
      key: "apiCalls",
      label: "API 调用",
      value: finite(totals.total_api_calls),
      previous: finite(previous.total_api_calls),
      changePercent: changePercent(finite(totals.total_api_calls), finite(previous.total_api_calls)),
    },
    {
      key: "sessions",
      label: "对话数",
      value: finite(totals.total_sessions),
      previous: finite(previous.total_sessions),
      changePercent: changePercent(finite(totals.total_sessions), finite(previous.total_sessions)),
    },
    {
      key: "avgTokens",
      label: "每个对话平均 Token",
      value: currentAvgTokens,
      previous: previousAvgTokens,
      changePercent: changePercent(currentAvgTokens, previousAvgTokens),
    },
  ];
}

export function buildAnalyticsViewModel(data: AnalyticsResponse, now = new Date()): AnalyticsViewModel {
  const totalTokenCount = finite(data.totals.total_tokens);
  const models = data.by_model
    .map((item) => modelView(item, totalTokenCount))
    .sort((a, b) => b.totalTokens - a.totalTokens || b.apiCalls - a.apiCalls || a.label.localeCompare(b.label));
  const topSessions = data.top_sessions
    .map(topSessionView)
    .sort((a, b) => b.totalTokens - a.totalTokens || b.apiCalls - a.apiCalls || b.startedAt - a.startedAt);
  const daily = fillDaily(data.daily, data.period_days, now);
  return {
    periodDays: data.period_days,
    totals: data.totals,
    previousTotals: data.comparison.previous_totals,
    daily,
    models,
    topSessions,
    kpis: buildKpis(data.totals, data.comparison.previous_totals),
    isEmpty: totalTokenCount === 0 && finite(data.totals.total_sessions) === 0 && models.length === 0,
  };
}

export type AnalyticsErrorKind = "outdated_kernel" | "contract_mismatch" | "request_error";

export interface AnalyticsErrorContext {
  currentKernelVersion?: string | null;
  requiredKernelVersion?: string | null;
  desktopVersion?: string | null;
  versionCheckState?: VersionCheckState;
}

export interface AnalyticsErrorView {
  kind: AnalyticsErrorKind;
  title: string;
  message: string;
  detail?: string;
  currentKernelVersion: string | null;
  requiredKernelVersion: string | null;
  showKernelManagementAction: boolean;
}

interface ZodLikeIssue {
  path?: Array<string | number>;
  code?: string;
  message?: string;
}

function normalizeVersionValue(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed || trimmed === "—" || trimmed === "unknown" || trimmed === "web") return null;
  return trimmed;
}

function parseSemverTriplet(version: string | null | undefined): [number, number, number] | null {
  const match = version?.trim().replace(/^[vV]/, "").match(/^(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function compareSemverTriplets(a: [number, number, number], b: [number, number, number]): number {
  for (let index = 0; index < 3; index += 1) {
    if (a[index] !== b[index]) return a[index] - b[index];
  }
  return 0;
}

function extractHttpStatus(raw: string): number | null {
  const match = /^HTTP\s+(\d{3})\b/i.exec(raw.trim());
  return match ? Number(match[1]) : null;
}

function extractHttpErrorDetail(raw: string): string | null {
  const match = /^HTTP\s+\d{3}\s*:\s*([\s\S]+)$/i.exec(raw.trim());
  if (!match) return null;
  const body = match[1].trim();
  if (!body) return null;
  try {
    const parsed = JSON.parse(body) as { detail?: unknown; message?: unknown };
    if (typeof parsed.detail === "string" && parsed.detail.trim()) return parsed.detail.trim();
    if (parsed.detail && typeof parsed.detail === "object") {
      const nested = (parsed.detail as { message?: unknown; error?: unknown });
      if (typeof nested.message === "string" && nested.message.trim()) return nested.message.trim();
      if (typeof nested.error === "string" && nested.error.trim()) return nested.error.trim();
    }
    if (typeof parsed.message === "string" && parsed.message.trim()) return parsed.message.trim();
  } catch {
    // Plain-text HTTP body.
  }
  return body;
}

function extractZodIssues(error: unknown): ZodLikeIssue[] | null {
  if (!error || typeof error !== "object") return null;
  const candidate = error as { name?: unknown; issues?: unknown };
  if (candidate.name !== "ZodError" || !Array.isArray(candidate.issues)) return null;
  return candidate.issues as ZodLikeIssue[];
}

function formatZodIssues(issues: ZodLikeIssue[]): string {
  const parts = issues.slice(0, 3).map((issue) => {
    const path = Array.isArray(issue.path) && issue.path.length > 0 ? issue.path.join(".") : "response";
    const reason = issue.message || issue.code || "invalid";
    return `${path}: ${reason}`;
  });
  if (issues.length > 3) parts.push(`另有 ${issues.length - 3} 项字段差异`);
  return parts.join("；");
}

function looksLikeContractParseError(error: unknown, raw: string): boolean {
  if (extractZodIssues(error) !== null) return true;
  if (/\bZodError\b|"code"\s*:\s*"invalid_type"|\binvalid_type\b/i.test(raw)) return true;
  return /\bRequired\b.*\b(?:top_sessions|comparison|total_tokens|daily|by_model|totals|period_days|skills)\b/i.test(raw)
    || /\b(?:top_sessions|comparison|total_tokens|daily|by_model|totals|period_days|skills)\b.*\bRequired\b/i.test(raw);
}

function resolveCurrentKernelVersion(
  explicit: string | null | undefined,
  versionCheckState: VersionCheckState,
): string | null {
  const fromExplicit = normalizeVersionValue(explicit);
  if (fromExplicit) return fromExplicit;
  if (versionCheckState.kind === "mismatch") {
    return normalizeVersionValue(versionCheckState.backendVersion);
  }
  if (versionCheckState.kind === "ok") {
    return normalizeVersionValue(versionCheckState.backendVersion);
  }
  return null;
}

function resolveRequiredKernelVersion(
  explicit: string | null | undefined,
  desktopVersion: string,
  versionCheckState: VersionCheckState,
): string | null {
  const fromExplicit = normalizeVersionValue(explicit);
  if (fromExplicit) return fromExplicit;

  const series = compatibleCoreSeriesForDesktop(desktopVersion);
  const seriesLabel = expectedCoreSeriesLabel(desktopVersion);

  if (versionCheckState.kind === "mismatch") {
    if (versionCheckState.seriesMismatch) {
      if (series.length === 0 || isDesktopCoreCompatible(desktopVersion, EXPECTED_BACKEND_VERSION)) {
        return EXPECTED_BACKEND_VERSION;
      }
      return seriesLabel ?? normalizeVersionValue(versionCheckState.expectedVersion);
    }
    return normalizeVersionValue(versionCheckState.expectedVersion) ?? EXPECTED_BACKEND_VERSION;
  }

  if (series.length > 0 && !isDesktopCoreCompatible(desktopVersion, EXPECTED_BACKEND_VERSION)) {
    return seriesLabel ?? EXPECTED_BACKEND_VERSION;
  }
  return EXPECTED_BACKEND_VERSION;
}

function isKernelKnownOutdated(
  currentKernelVersion: string | null,
  requiredKernelVersion: string | null,
  desktopVersion: string,
  versionCheckState: VersionCheckState,
): boolean {
  if (versionCheckState.kind === "mismatch") return true;
  if (versionCheckState.kind === "deferred" && versionCheckState.reason === "external-backend-incompatible") {
    return true;
  }
  if (!currentKernelVersion) return false;
  if (
    compatibleCoreSeriesForDesktop(desktopVersion).length > 0
    && !isDesktopCoreCompatible(desktopVersion, currentKernelVersion)
  ) {
    return true;
  }
  const currentTriplet = parseSemverTriplet(currentKernelVersion);
  const requiredTriplet = parseSemverTriplet(requiredKernelVersion);
  if (currentTriplet && requiredTriplet) {
    return compareSemverTriplets(currentTriplet, requiredTriplet) < 0;
  }
  return false;
}

export function describeAnalyticsError(
  error: unknown,
  context: AnalyticsErrorContext = {},
): AnalyticsErrorView {
  const raw = error instanceof Error ? error.message : String(error ?? "");
  const desktopVersion = context.desktopVersion ?? DESKTOP_VERSION;
  const versionCheckState = context.versionCheckState ?? getVersionCheckState();
  const currentKernelVersion = resolveCurrentKernelVersion(context.currentKernelVersion, versionCheckState);
  const requiredKernelVersion = resolveRequiredKernelVersion(
    context.requiredKernelVersion,
    desktopVersion,
    versionCheckState,
  );
  const httpStatus = extractHttpStatus(raw);
  const unsupportedEndpoint = httpStatus === 404 || httpStatus === 405 || httpStatus === 501;
  const versionMismatchMessage = /backend version mismatch/i.test(raw);
  const outdatedKernel = unsupportedEndpoint
    || versionMismatchMessage
    || isKernelKnownOutdated(currentKernelVersion, requiredKernelVersion, desktopVersion, versionCheckState);

  if (outdatedKernel) {
    const message = unsupportedEndpoint
      ? `当前内核未提供数据分析接口（HTTP ${httpStatus}），请前往内核管理页更新内核后重试。`
      : "当前内核版本低于数据分析所需最低版本，请前往内核管理页检查并更新内核后重试。";
    return {
      kind: "outdated_kernel",
      title: "内核版本过旧，无法读取统计数据",
      message,
      currentKernelVersion,
      requiredKernelVersion,
      showKernelManagementAction: true,
    };
  }

  if (looksLikeContractParseError(error, raw)) {
    const issues = extractZodIssues(error);
    const detail = issues ? formatZodIssues(issues) : raw.trim() || undefined;
    return {
      kind: "contract_mismatch",
      title: "数据分析字段契约不匹配",
      message: "内核已返回统计响应，但部分数据字段格式与当前桌面端预期不一致，无法完成解析。这属于数据契约差异，并非内核版本过旧。",
      detail,
      currentKernelVersion,
      requiredKernelVersion,
      showKernelManagementAction: false,
    };
  }

  const httpDetail = httpStatus !== null ? extractHttpErrorDetail(raw) : null;
  const message = httpDetail || raw.trim() || "无法加载统计数据，请稍后重试。";
  return {
    kind: "request_error",
    title: "数据分析加载失败",
    message,
    currentKernelVersion,
    requiredKernelVersion,
    showKernelManagementAction: false,
  };
}

export function analyticsContractErrorMessage(
  error: unknown,
  context: AnalyticsErrorContext = {},
): string {
  return describeAnalyticsError(error, context).message;
}
