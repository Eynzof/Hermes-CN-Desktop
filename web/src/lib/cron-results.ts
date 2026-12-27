// 定时任务的新结果：哪些还没看过、要不要提醒。
//
// 在聊天里建的定时任务默认只把结果存在本机（deliver = local），内核不会把它
// 发回对话，所以由桌面端自己发现新结果、提醒用户（通知 + 状态栏入口）。
// 判断只看任务列表里的 last_run_at，网关在不在跑都一样。
//
// 本文件都是纯函数，副作用在 hooks/use-cron-results.ts。

import type { CronJob, CronRun } from "@hermes/protocol";
import { stripMarkdownPreview } from "./strip-markdown-preview";

/** 任务 key（`档案:任务 id`）→ 用户看过的那次结果（cronResultStamp）。 */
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

const UNDELIVERED = "|undelivered";

/**
 * 一次结果的标记：运行时间；没发出去的再加后缀。投递是排队做的，运行结束一会儿后
 * 才知道失败，那时 last_run_at 不变，要靠后缀认出来。
 */
export function cronResultStamp(job: CronJob): string {
  const at = typeof job.last_run_at === "string" ? job.last_run_at.trim() : "";
  return at && job.last_status === "delivery_failed" ? at + UNDELIVERED : at;
}

const stampTime = (stamp: string) => Date.parse(stamp.replace(UNDELIVERED, ""));

/** 只认更新的结果：切换档案时会先拿到几分钟前的旧列表，不能把旧结果当成新的。 */
export function isNewerResult(stamp: string, than: string | undefined): boolean {
  if (!stamp || stamp === than) return false;
  if (!than) return true;
  const [time, previous] = [stampTime(stamp), stampTime(than)];
  return time === previous ? stamp.endsWith(UNDELIVERED) : !(time < previous);
}

/** 在飞书、微信等会话里建的任务带着那个会话；`origin` 就是发回那里。 */
function hasOriginChat(job: CronJob): boolean {
  const origin = job.origin as { platform?: unknown; chat_id?: unknown } | null | undefined;
  return Boolean(origin && typeof origin === "object" && origin.platform && origin.chat_id);
}

/** 结果只留在本机：没有发到 IM、邮件等别处。 */
export function staysLocal(job: CronJob): boolean {
  const targets = (job.deliver ?? "").split(",").map((item) => item.trim().toLowerCase()).filter(Boolean);
  return targets.every((item) => item === "local" || item === "inbox" || (item === "origin" && !hasOriginChat(job)));
}

/**
 * 这次运行需要用户来看吗？
 * 已经发到别处的不重复提醒；但运行失败、或没发出去的，桌面端也要提醒。
 * 任务自己说「没什么要汇报」的、用户手动停掉的不提醒。
 */
export function hasReportableResult(job: CronJob): boolean {
  if (!cronResultStamp(job)) return false;
  // 看状态，不看 last_delivery_error：没什么要汇报的那次运行不会清掉上次留下的投递错误。
  if (job.last_status === "error" || job.last_status === "delivery_failed") return true;
  if (job.last_run_silent === true || job.last_status === "cancelled") return false;
  return staysLocal(job);
}

/** 还没看过的结果，最新的在前。seen 为 null 表示还没有基线，一律不算未读。 */
export function unseenCronJobs(jobs: readonly CronJob[], seen: CronSeenMap | null): CronJob[] {
  if (!seen) return [];
  return jobs
    .filter((job) => hasReportableResult(job) && isNewerResult(cronResultStamp(job), seen[cronJobKey(job)]))
    .sort((a, b) => stampTime(cronResultStamp(b)) - stampTime(cronResultStamp(a)));
}

/** 把这些任务当前的结果记为看过。内容没变时返回原对象，避免多余的写入。 */
export function markCronJobsSeen(seen: CronSeenMap | null, jobs: readonly CronJob[]): CronSeenMap {
  const next: CronSeenMap = { ...seen };
  let changed = seen === null;
  for (const job of jobs) {
    const stamp = cronResultStamp(job);
    const key = cronJobKey(job);
    if (!isNewerResult(stamp, next[key])) continue;
    next[key] = stamp;
    changed = true;
  }
  return changed ? next : seen!;
}

/**
 * 去掉已经删除的任务。某个档案一个任务都没列出来时可能只是没读到，它的记录先留着。
 * 内容没变时返回原对象。
 */
export function pruneCronSeen(seen: CronSeenMap, jobs: readonly CronJob[]): CronSeenMap {
  const keys = new Set(jobs.map(cronJobKey));
  const profiles = new Set(jobs.map((job) => cronJobKey({ ...job, id: "" })));
  const entries = Object.entries(seen);
  const kept = entries.filter(([key]) => keys.has(key) || !profiles.has(key.slice(0, key.indexOf(":") + 1)));
  return kept.length === entries.length ? seen : Object.fromEntries(kept);
}

export function cronNotificationText(job: CronJob, run: CronRun | undefined): { title: string; body: string } {
  const name = Array.from((job.name || job.prompt || job.id).replace(/\s+/g, " ").trim());
  const shortName = name.length > 24 ? `${name.slice(0, 23).join("")}…` : name.join("");
  if (job.last_status === "error") {
    return { title: `定时任务「${shortName}」运行失败`, body: job.last_error || "在「定时任务」里查看详情" };
  }
  if (job.last_status === "delivery_failed") {
    const reason = typeof job.last_delivery_error === "string" ? job.last_delivery_error : "";
    return { title: `定时任务「${shortName}」的结果没发出去`, body: reason || "在「定时任务」里查看结果" };
  }
  return { title: `定时任务「${shortName}」有结果了`, body: stripMarkdownPreview(run?.summary) || "在「定时任务」里查看结果" };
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
