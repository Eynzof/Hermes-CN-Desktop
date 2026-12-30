import type { CronCoreRun, CronJob } from "@hermes/protocol";
import { inactiveCronExecution, type CronHistoryRun } from "@/hooks/use-cron";
import { classifyOperationError } from "@/lib/error-normalizer";
import { formatWeekdayList } from "./cron-schedule-preview";

export type CronStatusFilter = "all" | "active" | "paused" | "error" | "completed";
export type CronStatusTone = "ok" | "warn" | "err" | "neutral" | "live";

export const CRON_STATUS_FILTERS: ReadonlyArray<{ value: CronStatusFilter; label: string }> = [
  { value: "all", label: "全部" },
  { value: "active", label: "已启用" },
  { value: "paused", label: "已暂停" },
  { value: "error", label: "出错" },
  { value: "completed", label: "已完成" },
];

export const SCHEDULE_PRESETS = [
  { label: "每天 09:00", expr: "0 9 * * *" },
  { label: "工作日 09:00", expr: "0 9 * * 1-5" },
  { label: "每小时", expr: "every 1h" },
  { label: "每 30 分钟", expr: "every 30m" },
] as const;

export function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function parseTime(value: string | number | null | undefined): Date | null {
  if (value == null || value === "") return null;
  const date = typeof value === "number"
    ? new Date(value < 1_000_000_000_000 ? value * 1000 : value)
    : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function formatTime(value: string | number | null | undefined): string {
  const date = parseTime(value);
  if (!date) return "—";
  return date.toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
}

export function formatFullTime(value: string | number | null | undefined): string {
  const date = parseTime(value);
  if (!date) return "—";
  return date.toLocaleString("zh-CN");
}

export function relativeTime(value: string | number | null | undefined): string {
  const date = parseTime(value);
  if (!date) return "—";
  const diffMs = Date.now() - date.getTime();
  const future = diffMs < 0;
  const abs = Math.abs(diffMs);
  const mins = Math.round(abs / 60_000);
  if (mins < 1) return future ? "马上" : "刚刚";
  if (mins < 60) return future ? `${mins} 分钟后` : `${mins} 分钟前`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return future ? `${hours} 小时后` : `${hours} 小时前`;
  const days = Math.round(hours / 24);
  if (days < 7) return future ? `${days} 天后` : `${days} 天前`;
  const weeks = Math.round(days / 7);
  return future ? `${weeks} 周后` : `${weeks} 周前`;
}

export function titleOf(job: CronJob): string {
  return text(job.name) || text(job.prompt).slice(0, 80) || text(job.script).slice(0, 80) || job.id;
}

export function promptPreview(job: CronJob): string {
  return text(job.prompt) || (text(job.script) ? `脚本：${text(job.script)}` : "没有任务描述");
}

export function isContinuityEnabled(job: CronJob): boolean {
  return (job.context_from ?? []).some((ref) => ref.toLowerCase() === "self");
}

/**
 * Returns the raw schedule expression stored in Core. Use this for edit form
 * defaults, dirty checks, and PUT payloads — never send humanized labels back.
 */
export function rawScheduleExpr(job: CronJob): string {
  const schedule = job.schedule;
  if (schedule && typeof schedule === "object") {
    const runAt = text((schedule as { run_at?: unknown }).run_at);
    if (schedule.kind === "once" && runAt) return runAt;
    const expr = text(schedule.expr);
    if (schedule.kind === "cron" && expr) return expr;
    const display = text(job.schedule_display);
    if (display) return display;
    const fallbackRaw = text(schedule.display) || expr || text(schedule.value);
    if (fallbackRaw) return fallbackRaw;
    const obj = schedule as { every_minutes?: unknown; minutes?: unknown };
    const minutes = obj.every_minutes ?? obj.minutes;
    if (typeof minutes === "number" && Number.isFinite(minutes) && minutes > 0) {
      return `every ${minutes}m`;
    }
  }
  const display = text(job.schedule_display);
  if (display) return display;
  if (typeof schedule === "string") return text(schedule) || "未设置";
  return "未设置";
}

const WEEKDAY_LABELS: Record<number, string> = {
  0: "日",
  1: "一",
  2: "二",
  3: "三",
  4: "四",
  5: "五",
  6: "六",
  7: "日",
};

const INTERVAL_RE = /^every\s+(\d+(?:\.\d+)?)\s*(s|sec|secs|second|seconds|m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days|w|week|weeks)$/i;

const UNIT_META: Record<string, { singular: string; plural: string }> = {
  s: { singular: "每秒", plural: "秒" },
  m: { singular: "每分钟", plural: "分钟" },
  h: { singular: "每小时", plural: "小时" },
  d: { singular: "每天", plural: "天" },
  w: { singular: "每周", plural: "周" },
};

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function parseIntInRange(part: string, min: number, max: number): number | null {
  if (!/^\d+$/.test(part)) return null;
  const value = Number(part);
  return Number.isInteger(value) && value >= min && value <= max ? value : null;
}

function parseStep(part: string, min: number, max: number): number | null {
  const match = part.match(/^\*\/(\d+)$/);
  if (!match) return null;
  const value = Number(match[1]);
  return Number.isInteger(value) && value >= min && value <= max ? value : null;
}

const ONCE_PREFIX_RE = /^once\s+at\s+/i;
const ISO_DATETIME_RE = /^\d{4}-\d{2}-\d{2}(?:[T\s]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;

function humanizeCronExpr(raw: string): string {
  const lower = raw.toLowerCase();
  if (lower === "@daily" || lower === "@midnight") return "每天 00:00";
  if (lower === "@hourly") return "每小时";
  if (lower === "@weekly") return "每周日 00:00";
  if (lower === "@monthly") return "每月 1 日 00:00";
  if (lower === "@yearly" || lower === "@annually") return "每年 1 月 1 日 00:00";

  const strippedOnce = raw.replace(ONCE_PREFIX_RE, "").trim();
  if (ISO_DATETIME_RE.test(strippedOnce)) {
    const date = parseTime(strippedOnce);
    if (date) return `单次 · ${formatTime(date.getTime())}`;
  }

  const interval = raw.match(INTERVAL_RE);
  if (interval) {
    const amount = Number(interval[1]);
    if (Number.isFinite(amount) && amount > 0) {
      const unitKey = interval[2]!.charAt(0).toLowerCase();
      const unit = UNIT_META[unitKey];
      if (unit) {
        return amount === 1 ? unit.singular : `每 ${interval[1]} ${unit.plural}`;
      }
    }
  }

  const parts = raw.split(/\s+/);
  if (parts.length !== 5) return raw;
  const [minPart, hourPart, domPart, monPart, dowPart] = parts as [string, string, string, string, string];

  if (monPart !== "*") return raw;

  if (minPart === "*" && hourPart === "*" && domPart === "*" && dowPart === "*") {
    return "每分钟";
  }

  const minStep = parseStep(minPart, 1, 59);
  if (minStep !== null && hourPart === "*" && domPart === "*" && dowPart === "*") {
    return minStep === 1 ? "每分钟" : `每 ${minStep} 分钟`;
  }

  const hourStep = parseStep(hourPart, 1, 23);
  if (parseIntInRange(minPart, 0, 59) === 0 && hourStep !== null && domPart === "*" && dowPart === "*") {
    return hourStep === 1 ? "每小时" : `每 ${hourStep} 小时`;
  }

  const minute = parseIntInRange(minPart, 0, 59);
  if (minute !== null && hourPart === "*" && domPart === "*" && dowPart === "*") {
    return `每小时 :${pad2(minute)}`;
  }

  const hour = parseIntInRange(hourPart, 0, 23);
  if (minute === null || hour === null) return raw;
  const hhmm = `${pad2(hour)}:${pad2(minute)}`;

  if (domPart === "*" && dowPart === "*") {
    return `每天 ${hhmm}`;
  }
  if (domPart === "*" && dowPart === "1-5") {
    return `工作日 ${hhmm}`;
  }
  if (domPart === "*" && (dowPart === "0,6" || dowPart === "6,0" || dowPart === "6,7" || dowPart === "7,6")) {
    return `周末 ${hhmm}`;
  }
  if (domPart === "*") {
    const weekday = parseIntInRange(dowPart, 0, 7);
    if (weekday !== null) return `每周${WEEKDAY_LABELS[weekday]} ${hhmm}`;
    if (/^[0-7](?:,[0-7])+$/.test(dowPart)) {
      const days = dowPart.split(",").map(Number);
      return `${formatWeekdayList(days)} ${hhmm}`;
    }
  }
  if (dowPart === "*") {
    const day = parseIntInRange(domPart, 1, 31);
    if (day !== null) return `每月 ${day} 日 ${hhmm}`;
  }

  return raw;
}

export function humanizeSchedule(input: CronJob | string): { label: string; raw: string } {
  if (typeof input === "string") {
    const raw = text(input);
    if (!raw || raw === "未设置") return { label: "未设置", raw: raw || "未设置" };
    return { label: humanizeCronExpr(raw), raw };
  }

  const raw = rawScheduleExpr(input);
  const schedule = input.schedule;
  if (schedule && typeof schedule === "object") {
    if (schedule.kind === "once") {
      const runAt = text((schedule as { run_at?: unknown }).run_at);
      const candidate =
        runAt ||
        text(schedule.value) ||
        text(schedule.expr) ||
        text(input.next_run_at) ||
        (input.next_run != null ? input.next_run : "") ||
        raw.replace(ONCE_PREFIX_RE, "").trim();
      const normalized = typeof candidate === "string" ? candidate.replace(ONCE_PREFIX_RE, "").trim() : candidate;
      const date = parseTime(normalized);
      if (date) return { label: `单次 · ${formatTime(date.getTime())}`, raw };
      return { label: raw === "未设置" ? "单次任务" : `单次 · ${raw.replace(ONCE_PREFIX_RE, "").trim()}`, raw };
    }
    const obj = schedule as { every_minutes?: unknown; minutes?: unknown };
    const minutes = obj.every_minutes ?? obj.minutes;
    if (typeof minutes === "number" && Number.isFinite(minutes) && minutes > 0) {
      const label = minutes === 1 ? "每分钟" : `每 ${minutes} 分钟`;
      if (!text(input.schedule_display) && !text(schedule.display) && !text(schedule.expr) && !text(schedule.value)) {
        return { label, raw };
      }
    }
  }

  if (raw === "未设置") return { label: "未设置", raw };
  return { label: humanizeCronExpr(raw), raw };
}

export function jobState(job: CronJob): string {
  if (job.state === "running" && !activeCronRun(job, [])) return job.enabled ? "scheduled" : "paused";
  if (!job.enabled && job.state === "scheduled") return "paused";
  return text(job.state) || (job.enabled ? "scheduled" : "paused");
}

export function isPaused(job: CronJob): boolean {
  const state = jobState(job);
  return state === "paused" || (!job.enabled && state !== "completed" && state !== "error");
}

export function statusLabel(job: CronJob): string {
  const state = jobState(job);
  if (state === "scheduled") return "计划中";
  if (state === "paused") return "已暂停";
  if (state === "running") return "执行中";
  if (state === "completed") return "已完成";
  if (state === "error") return "出错";
  return job.enabled ? "已启用" : "已暂停";
}

export function statusTone(job: CronJob): CronStatusTone {
  const state = jobState(job);
  if (state === "running") return "live";
  if (state === "scheduled") return "ok";
  if (state === "paused") return "warn";
  if (state === "error") return "err";
  return "neutral";
}

export function lastStatusBadge(job: CronJob): { label: string; tone: "success" | "danger" | "warning" | "neutral" } | null {
  const status = text(job.last_status);
  if (!status) return null;
  if (status === "ok" || status === "completed" || status === "success") return { label: "成功", tone: "success" };
  if (status === "blocked_config" || status === "blocked") return { label: "被拦截", tone: "danger" };
  if (status === "cancelled") return { label: "已取消", tone: "warning" };
  if (status === "missed") return { label: "已错过", tone: "warning" };
  if (status === "delivery_failed") return { label: "投递失败", tone: "danger" };
  if (status === "error" || status === "failed") return { label: "失败", tone: "danger" };
  return { label: status, tone: "neutral" };
}

export function catchUpLabel(job: Pick<CronJob, "catch_up" | "grace_minutes" | "schedule">): string {
  if (job.catch_up === true) return "离线错过时补跑一次";
  if (job.catch_up === false) return "跳过错过的执行";
  const kind = typeof job.schedule === "object" && job.schedule ? job.schedule.kind : undefined;
  if (kind === "once") return "跟随默认（单次任务逾期跳过）";
  if (typeof job.grace_minutes === "number") return `跟随默认（超过 ${job.grace_minutes} 分钟跳过）`;
  return "跟随默认（周期任务合并补跑一次，单次任务跳过）";
}

export interface MissedRunInfo {
  count: number;
  capped: boolean;
  action: "skipped" | "collapsed" | "expired" | "other";
  badgeLabel: string;
  actionLabel: string;
  explanation: string;
  rawDetail: string;
}

const MISSED_LEDGER_RE = /^missed\s*[×x]\s*(\d+)\s*(?:\(([^)]*)\))?/i;
const MISSED_NEXT_RUN_RE = /next run\s+([^\s;)]+)/i;
const MISSED_CAP_RE = /counting stopped at\s+(\d+)/i;

export function parseMissedRun(rawText: string | null | undefined): MissedRunInfo | null {
  const input = text(rawText);
  if (!input) return null;
  const match = input.match(MISSED_LEDGER_RE);
  if (!match) return null;
  const count = Number(match[1]);
  if (!Number.isInteger(count) || count < 1) return null;
  const detail = (match[2] ?? "").trim();
  const cappedMatch = detail.match(MISSED_CAP_RE) ?? input.match(MISSED_CAP_RE);
  const capped = Boolean(cappedMatch);
  const countLabel = `${count}${capped ? "+" : ""}`;
  const badgeLabel = `错过 ×${countLabel}`;

  if (/collapsed into one catch-up/i.test(detail)) {
    const explanation = capped
      ? `离线期间至少错过 ${count} 次，已合并为一次补跑。`
      : `离线期间错过 ${count} 次，已合并为一次补跑。`;
    return { count, capped, action: "collapsed", badgeLabel, actionLabel: "已合并补跑", explanation, rawDetail: input };
  }
  if (/one-shot past its grace/i.test(detail)) {
    return {
      count,
      capped,
      action: "expired",
      badgeLabel,
      actionLabel: "已跳过",
      explanation: "单次任务已过宽限时间，已跳过未补跑。",
      rawDetail: input,
    };
  }
  if (/skipped/i.test(detail)) {
    const nextMatch = detail.match(MISSED_NEXT_RUN_RE);
    const nextFormatted = nextMatch ? formatTime(nextMatch[1]) : "";
    const nextSuffix = nextFormatted && nextFormatted !== "—" ? `，下次执行 ${nextFormatted}` : "";
    const explanation = capped
      ? `离线期间至少错过 ${count} 次，已跳过${nextSuffix}。`
      : `离线期间错过 ${count} 次，已跳过${nextSuffix}。`;
    return { count, capped, action: "skipped", badgeLabel, actionLabel: "已跳过", explanation, rawDetail: input };
  }
  return {
    count,
    capped,
    action: "other",
    badgeLabel,
    actionLabel: "未执行",
    explanation: detail ? `离线期间错过 ${countLabel} 次（${detail}）。` : `离线期间错过 ${countLabel} 次。`,
    rawDetail: input,
  };
}

export function matchesStatus(job: CronJob, filter: CronStatusFilter): boolean {
  if (filter === "all") return true;
  const state = jobState(job);
  if (filter === "active") return job.enabled && state !== "paused" && state !== "completed" && state !== "error";
  if (filter === "paused") return isPaused(job);
  if (filter === "error") return state === "error" || text(job.last_status) === "error";
  return state === "completed";
}

export function actionError(error: unknown): string {
  return classifyOperationError(error, {
    domain: "operation",
    fallbackTitle: "请求失败，请稍后重试",
  }).title;
}

const verdicts = {
  success: ["成功", "ok"],
  error: ["失败", "err"],
  blocked: ["被拦截", "err"],
  cancelled: ["已取消", "warn"],
  missed: ["已错过", "warn"],
  silent: ["无需汇报", "warn"],
  running: ["执行中", "live"],
  ended: ["已结束", "neutral"],
  unknown: ["状态未知", "neutral"],
} as const;

const deliveryLabels = new Map([
  ["failed", "投递失败"], ["queued", "等待投递"], ["delivered", "已投递"], ["not_configured", "未配置投递"],
]);

function isOwned(run: CronCoreRun) {
  return run.source === "cron" && run.ended_at == null && run.scheduler_owned === true && !run.execution_outcome;
}

// Core allows another claim on a recurring schedule after a next-run
// calculation error. Completed schedules have no remaining occurrences.
export function canScheduleCronJob(job: CronJob) {
  if (job.state !== "error") return job.state !== "completed";
  const kind = typeof job.schedule === "object" ? job.schedule?.kind : undefined;
  return kind === "cron" || kind === "interval";
}

// is_active is only a 300s activity window. A live attempt can also be
// hidden behind a more recent, rejected trigger in latest_execution.
export function activeCronRun(job: CronJob, runs: CronHistoryRun[]) {
  const execution = job.live_execution === undefined ? job.latest_execution : job.live_execution;
  if ((execution?.status === "running" || execution?.status === "claimed") && !inactiveCronExecution(job, execution.id)) {
    return { id: execution.id };
  }
  for (const run of runs) {
    if (run.kind === "core" && isOwned(run) && !inactiveCronExecution(job, run.cron_execution_id)) {
      return { id: run.cron_execution_id };
    }
  }
  return job.state === "running" && job.live_execution === undefined && !job.latest_execution ? { id: null } : null;
}

// Core stamps ledger-only and script rows with a status prefix. Never infer
// a verdict by searching arbitrary user prompts or agent responses.
const outputPrefix = /^(COMPLETED|FAILED|CANCELLED|MISSED|BLOCKED(?: CONFIG)?|ERROR|OK|SILENT)(?: · |$)/;
function coreVerdict(run: CronCoreRun): keyof typeof verdicts {
  if (isOwned(run)) return "running";
  const output = run.source === "cron_output";
  const prefix = output ? run.title?.match(outputPrefix)?.[1].toLowerCase() : undefined;
  const status = run.execution_outcome?.status ?? prefix ?? run.end_reason;
  if (status === "cancelled" || status === "missed") return status;
  if (output) {
    const head = run.preview?.split("## Prompt", 1)[0] ?? "";
    if (/^(?:FAILED · )?\[blocked_config(?::silent)?\]/.test(run.title ?? "") || /\*\*Status:\*\* BLOCKED\b/.test(head)) return "blocked";
    if (/^# Cron Job: .*?\(FAILED\)|\*\*Status:\*\* FAILED\b/.test(head)) return "error";
    if (/\*\*Status:\*\* (?:SILENT|NO_CHANGE)\b/.test(head)) return "silent";
  }
  switch (status) {
    case "completed": case "ok": case "cron_complete": return "success";
    case "blocked": case "blocked config": case "blocked_config": return "blocked";
    case "failed": case "error": case "cron_incomplete_no_output": return "error";
    case "silent": return "silent";
    default: return run.ended_at != null ? "ended" : "unknown";
  }
}

export function describeRun(run: CronHistoryRun, job: CronJob | null): {
  label: string;
  tone: CronStatusTone;
  title: string;
  preview: string;
  missed?: MissedRunInfo;
} {
  if (run.kind === "disk") {
    const [label, tone] = verdicts[run.status];
    return { label, tone, title: run.summary, preview: "" };
  }
  const settled = job && isOwned(run) ? inactiveCronExecution(job, run.cron_execution_id) : null;
  const status = coreVerdict(settled ? { ...run, execution_outcome: settled } : run);
  const [result, tone] = verdicts[status];
  const delivery = (settled ?? run.execution_outcome)?.delivery_outcome;
  const extra = delivery && deliveryLabels.get(delivery);
  const raw = run.title?.trim() ?? "";
  const strippedTitle = run.source === "cron_output" || status === "cancelled" || status === "missed"
    ? raw.replace(outputPrefix, "")
    : raw;
  const preview = run.preview?.trim() ?? "";
  const missed = status === "missed"
    ? (parseMissedRun(strippedTitle) ?? parseMissedRun(preview) ?? undefined)
    : undefined;
  if (missed) {
    const missedLabel = `${missed.badgeLabel} · ${missed.actionLabel}`;
    return {
      label: extra ? `${missedLabel} · ${extra}` : missedLabel,
      tone: delivery === "failed" ? "err" as const : "warn",
      title: missed.explanation,
      preview,
      missed,
    };
  }
  return {
    label: extra ? `${result} · ${extra}` : result,
    tone: delivery === "failed" ? "err" as const : tone,
    title: strippedTitle || preview || "暂无摘要",
    preview,
  };
}
