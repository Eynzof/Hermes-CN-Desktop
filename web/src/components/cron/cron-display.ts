import type { CronCoreRun, CronJob } from "@hermes/protocol";
import { inactiveCronExecution, type CronHistoryRun } from "@/hooks/use-cron";

function parseTime(value: string | number | null | undefined): Date | null {
  if (value == null) return null;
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

export function describeRun(run: CronHistoryRun, job: CronJob | null) {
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
  const title = run.source === "cron_output" || status === "cancelled" ? raw.replace(outputPrefix, "") : raw;
  return {
    label: extra ? `${result} · ${extra}` : result,
    tone: delivery === "failed" ? "err" as const : tone,
    title: title || run.preview?.trim() || "暂无摘要",
    preview: run.preview?.trim() ?? "",
  };
}
