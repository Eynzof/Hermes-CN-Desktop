import type { DebugEntry } from "./debug-bus";

export const feedbackCategories = {
  startup_failure: "启动失败",
  model_connection: "模型连接",
  ui_freeze_or_bug: "界面卡顿或异常",
  update_failure: "更新失败",
  feature_request: "功能建议",
} as const;
export type Category = keyof typeof feedbackCategories;
export type Reproducibility = "first" | "intermittent" | "always";
export type FeedbackConfig = { enabled: boolean; baseUrl: string };
export type FeedbackSeed = { category?: Category; description?: string };
export type PreviewInput = { frontendDebug: Pick<DebugEntry, "level" | "type" | "summary">[] };
export interface FeedbackPreview {
  previewId: string;
  summaryJson: string;
  files: { id: string; name: string; sizeBytes: number; defaultSelected: boolean }[];
  estimatedZipBytes: number;
  warnings: string[];
}
export interface Submission {
  previewId: string;
  category: Category;
  reproducibility: Reproducibility | null;
  description: string;
  contact?: string;
  includeBundle: boolean;
  selectedFiles: string[];
  retryTicketId?: string;
}
export interface SubmitResult {
  ok: true;
  ticketId: string;
  ticketToken?: string | null;
  duplicate: boolean;
  bundleUploaded: boolean;
  bundleError?: string | null;
  canRetry: boolean;
}
export const statusNames = {
  new: "已收到",
  triaged: "已分类",
  promoted: "已转交开发",
  resolved: "已解决",
  wontfix: "暂不处理",
  spam: "已标记为垃圾反馈",
} as const;
type Status = keyof typeof statusNames;
type TicketAuth = { ticketId: string; ticketToken: string };
export interface Receipt extends TicketAuth {
  category: Category;
  title: string;
  createdAt: number;
  status?: Status;
  fixedInVersion?: string | null;
  publicIssueUrl?: string | null;
  lastReplyCount?: number;
}
export interface Reply {
  id: number;
  author: "team" | "reporter";
  by_name: string;
  body: string;
  created_at: number;
}
export interface TicketStatus {
  ticket_id: string;
  status: Status;
  category: Category;
  created_at: number;
  has_bundle: boolean;
  fixed_in_version: string | null;
  public_issue_url: string | null;
  replies: Reply[];
}
export interface FeedbackBridge {
  feedbackGetConfig(): Promise<FeedbackConfig>;
  prepareFeedbackPreview(input: PreviewInput): Promise<FeedbackPreview>;
  submitFeedback(input: Submission): Promise<SubmitResult>;
  exportFeedbackFallback(input: Submission): Promise<string>;
  feedbackGetStatus(input: TicketAuth): Promise<TicketStatus>;
  feedbackPostReply(input: TicketAuth & { body: string }): Promise<Reply>;
}

export function canGiveFeedback() {
  return typeof window !== "undefined" && Boolean(window.hermesDesktop?.prepareFeedbackPreview);
}

export function previewInput(entries: readonly DebugEntry[]): PreviewInput {
  return {
    frontendDebug: entries
      .filter(({ level }) => level === "warn" || level === "error")
      .slice(-30)
      .map(({ level, type, summary }) => ({
        level, type,
        // Exception messages may quote user content. Keep the exception class only.
        summary: type === "exception" || summary.startsWith("[ErrorBoundary]")
          ? summary.match(/\b(?:Type|Range|Syntax|Reference|URI|Eval)?Error\b/)?.[0] ?? "Error"
          : summary.replace(/ · sid=\S+/g, "").slice(0, 1000),
      })),
  };
}

export function crashSeed(name: string, route: string): FeedbackSeed {
  const safeName = /^(?:Type|Range|Syntax|Reference|URI|Eval)?Error$/.test(name) ? name : "Error";
  const section = route.replace(/^#/, "").split(/[/?#]/)[1] ?? "";
  const safeRoute = /^(chat|settings|models|debug|guide|about|history|updates|health|projects|skills|groups|new)$/.test(section)
    ? "/" + section : "/";
  return { category: "ui_freeze_or_bug", description: "页面崩溃，错误类型 " + safeName + "，所在页面 " + safeRoute };
}

export function publicIssue(value: unknown): string | undefined {
  return typeof value === "string" && /^https:\/\/github\.com\/[\w-]+\/[\w.-]+\/issues\/[1-9]\d*$/.test(value)
    ? value : undefined;
}

// This is deliberately separate from ui-store, chat, workspace sync and query
// caches. A self-hosted intake must never receive another intake's tokens.
function storageKey(baseUrl: string) {
  return "hermes.feedback.receipts.v1:" + baseUrl;
}

function sanitizeReceipt(item: Receipt): Receipt | null {
  if (!item || !/^FB-\d{8}-[A-Z0-9]{4}$/.test(item.ticketId) ||
      !/^fbt_[0-9a-f]{64}$/.test(item.ticketToken) || !Object.hasOwn(feedbackCategories, item.category) ||
      !Number.isFinite(item.createdAt)) return null;
  return {
    ticketId: item.ticketId,
    ticketToken: item.ticketToken,
    category: item.category,
    title: feedbackCategories[item.category],
    createdAt: item.createdAt,
    status: item.status && Object.hasOwn(statusNames, item.status) ? item.status : "new",
    fixedInVersion: typeof item.fixedInVersion === "string" && /^v?\d[\w.+-]{0,31}$/.test(item.fixedInVersion)
      ? item.fixedInVersion : undefined,
    publicIssueUrl: publicIssue(item.publicIssueUrl),
    lastReplyCount: Number.isSafeInteger(item.lastReplyCount) ? item.lastReplyCount : 0,
  };
}

export function receipts(baseUrl: string): Receipt[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(storageKey(baseUrl)) ?? "[]");
    return Array.isArray(raw) ? raw.map(sanitizeReceipt).filter((r): r is Receipt => !!r).slice(0, 50) : [];
  } catch {
    return [];
  }
}

export function saveReceipt(baseUrl: string, item: Receipt): boolean {
  const record = sanitizeReceipt(item);
  if (!baseUrl || !record) return false;
  const current = receipts(baseUrl).filter((r) => r.ticketId !== record.ticketId);
  try {
    const next = [record, ...current].sort((a, b) => b.createdAt - a.createdAt).slice(0, 50);
    localStorage.setItem(storageKey(baseUrl), JSON.stringify(next));
    return true;
  } catch {
    return false;
  }
}

export function rememberSubmission(baseUrl: string, result: SubmitResult, category: Category) {
  const known = receipts(baseUrl).find((r) => r.ticketId === result.ticketId);
  if (known) return true;
  if (!result.ticketToken) return false;
  return saveReceipt(baseUrl, {
    category, title: feedbackCategories[category], createdAt: Date.now(), status: "new",
    ticketId: result.ticketId, ticketToken: result.ticketToken,
  });
}

export function feedbackError(error: unknown) {
  return error instanceof Error ? error.message : typeof error === "string" ? error : "操作失败，请重试";
}
