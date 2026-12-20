// 看板的纯函数：格式化、错误文本、卡片的执行状态。
// 移植自 NousResearch/hermes-agent apps/desktop/src/plugins/kanban/ui.tsx 的非组件部分
// （MIT，Copyright (c) 2025 Nous Research，全文见 legal/hermes-agent.MIT.txt）。

import { relativeTime } from "@/lib/format";
import type { KanbanTask } from "./types";

// 系统占用的列：卡片只能从这里拖出去，不能拖进来。running / review 由调度器设，
// scheduled 需要唤醒时间（只有智能体或命令行能给），直接改状态内核回 409。
export const LOCKED_COLUMNS = ["review", "running", "scheduled"] as const;

export const isLockedTarget = (name: string): boolean => (LOCKED_COLUMNS as readonly string[]).includes(name);

export const shortId = (id?: null | string): string => (id ?? "").replace(/^t_/, "").slice(0, 6);

/** 从 `HTTP 409: {"detail":"…"}` 里取出给人看的 detail。 */
export function errText(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  const brace = raw.indexOf("{");
  if (brace !== -1) {
    try {
      const detail = (JSON.parse(raw.slice(brace)) as { detail?: unknown }).detail;
      if (typeof detail === "string") return detail;
    } catch {
      // 不是 JSON，用原文。
    }
  }
  return raw;
}

/** 内核时间戳是秒。 */
export const ago = (seconds?: null | number): null | string => (seconds ? relativeTime(seconds) : null);

/** 紧凑时长（“42秒”“3分”）。 */
export function compactElapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}秒`;
  if (s < 3600) return `${Math.floor(s / 60)}分`;
  if (s < 86400) return `${Math.floor(s / 3600)}小时`;
  return `${Math.floor(s / 86400)}天`;
}

export function duration(start?: null | number, end?: null | number): null | string {
  if (!start || !end || end < start) return null;
  return compactElapsed((end - start) * 1000);
}

/** 大数紧凑写法：1234 → 1.2k。 */
export function compactNumber(value?: number): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "?";
  if (Math.abs(value) >= 1_000_000) return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (Math.abs(value) >= 1_000) return `${(value / 1_000).toFixed(1).replace(/\.0$/, "")}k`;
  return String(value);
}

export type ArcState = "queued" | "running" | "stale";

/**
 * 卡片的执行状态。running = 有执行进程在干活；超过 2 分钟没心跳 = stale
 * （调度器会收回，但不该一直显示正常）；queued = 分诊 / 有人接的就绪 / 审查。
 */
export function arcState(task: KanbanTask, fallbackAssignee: string, nowSec = Date.now() / 1000): ArcState | null {
  if (task.status === "running") {
    const stale = task.last_heartbeat_at ? nowSec - task.last_heartbeat_at > 120 : false;
    return stale ? "stale" : "running";
  }
  const queued =
    task.status === "triage" ||
    task.status === "review" ||
    (task.status === "ready" && Boolean(task.assignee || fallbackAssignee));
  return queued ? "queued" : null;
}

/** `latest_summary` 被重新领取写进的管理备注，不当摘要显示（运行记录里还能看到）。 */
export const isAdminSummary = (summary: string): boolean =>
  /^status changed to \w+ \(dashboard\/direct\)$/.test(summary);

const AVATAR_TONES = [
  "var(--h-accent)",
  "var(--h-color-info-fg)",
  "var(--h-ok)",
  "var(--h-warn)",
  "var(--h-err)",
  "var(--h-text-2)",
];

/** 档案的识别色（default / 空名用中性色）。 */
export function profileTone(name: string): string | null {
  const key = name.trim();
  if (!key || key === "default") return null;
  let hash = 0;
  for (const ch of key) hash = (hash * 31 + ch.codePointAt(0)!) >>> 0;
  return AVATAR_TONES[hash % AVATAR_TONES.length];
}

export function initials(name: string): string {
  const parts = name
    .trim()
    .split(/[\s_\-./]+/)
    .filter(Boolean);
  const first = parts[0] ? Array.from(parts[0])[0] : "?";
  const second = parts[1] ? Array.from(parts[1])[0] : "";
  return `${first}${second}`.toUpperCase();
}

/** 看板名 → slug（内核规则：小写字母数字，其余换成 -）。中文名得不到 slug 时用 board-<时间>。 */
export function boardSlugFromName(name: string, now = Date.now()): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  if (slug) return slug;
  return name.trim() ? `board-${now.toString(36)}` : "";
}
