import type { SessionSummary } from "@hermes/protocol";
import { stripMarkdownPreview } from "@/lib/strip-markdown-preview";

export const DISMISSED_ERRORS_STORAGE_KEY = "hermes.inbox-dismissed-errors.v1";

export type UrgentInboxKind =
  | "approval"
  | "secret"
  | "clarify"
  | "memory"
  | "group"
  | "remote_waiting";

export const URGENT_PRIORITY: Record<UrgentInboxKind, number> = {
  approval: 6,
  secret: 5,
  clarify: 4,
  memory: 3,
  group: 2,
  remote_waiting: 1,
};

export function readDismissedErrors(): Record<string, number> {
  try {
    const raw = localStorage.getItem(DISMISSED_ERRORS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === "number" && Number.isFinite(v)) out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

export function writeDismissedErrors(map: Record<string, number>): void {
  try {
    const entries = Object.entries(map).slice(-200);
    localStorage.setItem(DISMISSED_ERRORS_STORAGE_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    // Ignore storage quota errors.
  }
}

export function sessionTimestampMs(session: SessionSummary): number {
  const sec = session.last_active ?? session.last_activity_at ?? session.ended_at ?? session.started_at ?? 0;
  return sec > 100_000_000_000 ? sec : sec * 1000;
}

export function sourceBadgeLabel(source: string | undefined): string {
  const key = source?.trim().toLowerCase();
  switch (key) {
    case "feishu":
      return "未读 · 飞书";
    case "weixin":
    case "wechat":
      return "未读 · 微信";
    case "wecom":
      return "未读 · 企微";
    case "dingtalk":
      return "未读 · 钉钉";
    case "qq":
    case "qqbot":
      return "未读 · QQ";
    case "telegram":
      return "未读 · Telegram";
    case "slack":
      return "未读 · Slack";
    case "mobile":
      return "未读 · 移动端";
    default:
      return "未读对话";
  }
}

export function displaySessionTitle(session: SessionSummary | undefined, fallbackId: string): string {
  const title = session?.title?.trim();
  if (title) return title;
  const preview = stripMarkdownPreview(session?.preview ?? "", 40);
  if (preview) return preview;
  const short = (fallbackId ?? "").trim().slice(0, 8);
  return short ? `对话 ${short}` : "当前对话";
}
