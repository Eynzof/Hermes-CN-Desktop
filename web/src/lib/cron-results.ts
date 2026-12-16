// 定时任务的新结果：哪些还没看过、要不要提醒。
//
// 在聊天里建的定时任务默认只把结果存在本机（deliver = local），内核不会把它
// 发回对话，所以由桌面端自己发现新结果、提醒用户（通知 + 状态栏入口）。
// 判断只看任务列表里的 last_run_at，网关在不在跑都一样。
//
// 本文件都是纯函数，副作用在 hooks/use-cron-results.ts。

import type { CronJob, CronRun } from "@hermes/protocol";

/** 任务 key（`档案:任务 id`）→ 用户看过的那次运行的 last_run_at。 */
export type CronSeenMap = Record<string, string>;

export function cronJobKey(job: Pick<CronJob, "id" | "profile" | "profile_name">): string {
  return `${job.profile || job.profile_name || "default"}:${job.id}`;
}

export function normalizeCronSeen(value: unknown): CronSeenMap | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return Object.fromEntries(
    Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
  );
}

function runStamp(job: CronJob): string {
  return typeof job.last_run_at === "string" ? job.last_run_at.trim() : "";
}

/** 结果只留在本机：没有发到 IM、邮件等别处。 */
export function staysLocal(job: CronJob): boolean {
  const targets = (job.deliver ?? "").split(",").map((item) => item.trim().toLowerCase()).filter(Boolean);
  return targets.every((item) => item === "local" || item === "inbox" || item === "origin");
}

/**
 * 这次运行需要用户来看吗？
 * 已经发到别处的不重复提醒；但运行失败、或没发出去的，桌面端也要提醒。
 * 任务自己说「没什么要汇报」的不提醒。
 */
export function hasReportableResult(job: CronJob): boolean {
  if (!runStamp(job)) return false;
  if (job.last_status === "error" || job.last_delivery_error) return true;
  if (job.last_run_silent === true) return false;
  return staysLocal(job);
}

/** 还没看过的结果，最新的在前。seen 为 null 表示还没有基线，一律不算未读。 */
export function unseenCronJobs(jobs: readonly CronJob[], seen: CronSeenMap | null): CronJob[] {
  if (!seen) return [];
  return jobs
    .filter((job) => hasReportableResult(job) && seen[cronJobKey(job)] !== runStamp(job))
    .sort((a, b) => Date.parse(runStamp(b)) - Date.parse(runStamp(a)));
}

/** 把这些任务当前的结果记为看过。内容没变时返回原对象，避免多余的写入。 */
export function markCronJobsSeen(seen: CronSeenMap | null, jobs: readonly CronJob[]): CronSeenMap {
  const next: CronSeenMap = { ...seen };
  let changed = seen === null;
  for (const job of jobs) {
    const stamp = runStamp(job);
    const key = cronJobKey(job);
    if (!stamp || next[key] === stamp) continue;
    next[key] = stamp;
    changed = true;
  }
  return changed ? next : seen!;
}

export function cronNotificationText(job: CronJob, run: CronRun | undefined): { title: string; body: string } {
  const name = Array.from((job.name || job.prompt || job.id).replace(/\s+/g, " ").trim());
  const shortName = name.length > 24 ? `${name.slice(0, 23).join("")}…` : name.join("");
  if (job.last_status === "error") {
    return { title: `定时任务「${shortName}」运行失败`, body: job.last_error || "点击查看详情" };
  }
  if (typeof job.last_delivery_error === "string" && job.last_delivery_error) {
    return { title: `定时任务「${shortName}」的结果没发出去`, body: job.last_delivery_error };
  }
  return { title: `定时任务「${shortName}」有结果了`, body: run?.summary || "点击查看结果" };
}

/**
 * 从运行记录里取出回答部分。记录前面是内核拼的整段提示词，很长，用户要看的在
 * 最后的 Response 里；没有这一段（失败、被拦截）时返回 null，照旧显示全文。
 */
export function cronRunResponse(content: string): string | null {
  const heading = "\n## Response\n";
  const normalized = content.replace(/\r\n/g, "\n");
  const start = normalized.lastIndexOf(heading);
  if (start < 0) return null;
  return normalized.slice(start + heading.length).trim() || null;
}
