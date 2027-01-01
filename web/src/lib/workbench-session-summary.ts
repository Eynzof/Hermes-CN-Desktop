import type { SessionSummary } from "@hermes/protocol";
import type { ChatSessionSummary, SessionVisualState } from "@/lib/session-activity";
import { sessionDisplayTitle } from "@/lib/session-title";
import { stripMarkdownPreview } from "@/lib/strip-markdown-preview";
import {
  formatAttachmentFallbackSummary,
  sanitizeAttachmentMarkersForPreview,
} from "@/lib/user-attachments";

export type WorkbenchSemanticStatus =
  | "running"
  | "waiting"
  | "needs_human"
  | "error"
  | "recommended_archive"
  | "pinned"
  | "completed";

export interface WorkbenchSemanticStatusInfo {
  kind: WorkbenchSemanticStatus;
  tooltip: string;
}

const SUMMARY_MAX_LENGTH = 120;

const SYSTEM_NOISE_PREFIX_RE = /^(?:\[system\]|\[context\]|<system[-_]reminder>|<context>)/i;

/**
 * Whether a session qualifies for "推荐归档" (`all_done`):
 * - Not archived
 * - Not pinned
 * - Completed (not running, waiting, needs_human, or error)
 * - Has substantive conversation (`message_count >= 2` or explicit `ended_at`)
 */
export function isSessionRecommendedArchive(
  session: SessionSummary,
  visualState: SessionVisualState,
  pinned: boolean,
): boolean {
  if (session.archived || pinned) return false;
  if (visualState.status !== "completed") return false;
  return session.message_count >= 2 || session.ended_at != null;
}

/**
 * Derive the left-side non-clickable semantic status icon kind & tooltip text
 * for a workbench session row.
 */
export function resolveWorkbenchSemanticStatus(
  session: SessionSummary,
  visualState: SessionVisualState,
  pinned: boolean,
): WorkbenchSemanticStatusInfo {
  switch (visualState.status) {
    case "running":
      return { kind: "running", tooltip: "正在处理" };
    case "waiting": {
      if (visualState.waitingTaskCount > 0) {
        return { kind: "waiting", tooltip: "等待后台任务" };
      }
      if (visualState.waitingKind === "provider_retry") {
        return { kind: "waiting", tooltip: "等待模型重试" };
      }
      if (visualState.waitingKind === "moa_aggregating") {
        return { kind: "waiting", tooltip: "等待模型汇总" };
      }
      return { kind: "waiting", tooltip: "等待中" };
    }
    case "needs_human":
      return { kind: "needs_human", tooltip: "等待确认" };
    case "error":
      return {
        kind: "error",
        tooltip: visualState.interrupted ? "已中断" : "运行出错",
      };
    case "completed": {
      if (session.archived) {
        return { kind: "completed", tooltip: "已归档" };
      }
      if (pinned) {
        return { kind: "pinned", tooltip: "已置顶" };
      }
      if (isSessionRecommendedArchive(session, visualState, pinned)) {
        return { kind: "recommended_archive", tooltip: "推荐归档" };
      }
      return { kind: "completed", tooltip: "已完成" };
    }
  }
}

/**
 * Relative time text shown on row hover in the bottom-right slot:
 * `刚刚`, `5 分钟前`, `2 小时前`, `昨天`, `12/25`.
 */
export function formatHoverRelativeTime(unixSec: number, now: Date): string {
  if (!Number.isFinite(unixSec) || unixSec <= 0) return "";
  const targetMs = unixSec * 1000;
  const diffMs = Math.max(0, now.getTime() - targetMs);
  if (diffMs < 60_000) return "刚刚";
  if (diffMs < 3_600_000) {
    return `${Math.floor(diffMs / 60_000)} 分钟前`;
  }

  const target = new Date(targetMs);
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfYesterday = startOfToday - 86_400_000;

  if (targetMs >= startOfToday || diffMs < 12 * 3_600_000) {
    return `${Math.max(1, Math.floor(diffMs / 3_600_000))} 小时前`;
  }
  if (targetMs >= startOfYesterday) {
    return "昨天";
  }
  return `${target.getMonth() + 1}/${target.getDate()}`;
}

function cleanSummaryCandidate(raw: string | null | undefined): string {
  if (!raw) return "";
  const trimmed = raw.trim();
  if (!trimmed || SYSTEM_NOISE_PREFIX_RE.test(trimmed)) return "";
  return stripMarkdownPreview(trimmed, SUMMARY_MAX_LENGTH);
}

function normalizeComparable(value: string): string {
  return value.replace(/\s+/g, " ").replace(/[.…]+$/g, "").trim().toLowerCase();
}

function isDistinctFromTitle(candidate: string, title: string): boolean {
  const normCandidate = normalizeComparable(candidate);
  const normTitle = normalizeComparable(title);
  if (!normCandidate) return false;
  if (!normTitle) return true;
  if (normCandidate === normTitle) return false;
  // Avoid repeating a truncated prefix of the exact same sentence when the title was generated from preview.
  if (normTitle.length >= 8 && normCandidate.startsWith(normTitle) && normCandidate.length <= normTitle.length + 6) {
    return false;
  }
  return true;
}

export interface ResolveWorkbenchRowSummaryOptions {
  title?: string;
  runtimeSummary?: ChatSessionSummary;
}

type SessionWithOptionalActivityDescription = SessionSummary & {
  last_activity_description?: string | null;
};

/**
 * Resolve the second-line summary text for a workbench session row.
 * Never returns a timestamp and never reads hover-prefetched `session-messages`
 * query cache, so initial render and post-hover display stay strictly identical.
 */
export function resolveWorkbenchRowSummary(
  session: SessionWithOptionalActivityDescription,
  visualState: SessionVisualState,
  opts: ResolveWorkbenchRowSummaryOptions = {},
): string {
  switch (visualState.status) {
    case "needs_human":
      return visualState.pendingApprovalCount > 0
        ? `等待你的确认 · ${visualState.pendingApprovalCount} 项审批`
        : "等待你的确认";
    case "running": {
      const liveMsg = cleanSummaryCandidate(opts.runtimeSummary?.statusMessage);
      return liveMsg || "正在回复…";
    }
    case "waiting": {
      if (visualState.waitingTaskCount > 0) {
        return `等待后台子任务（${visualState.waitingTaskCount}）…`;
      }
      if (visualState.waitingKind === "provider_retry") {
        return "等待模型重试…";
      }
      if (visualState.waitingKind === "moa_aggregating") {
        const liveMsg = cleanSummaryCandidate(opts.runtimeSummary?.statusMessage);
        return liveMsg || "正在综合参考意见…";
      }
      return "等待后台任务…";
    }
    case "error":
      return visualState.interrupted ? "已中断" : "运行出错";
    case "completed": {
      const title = opts.title ?? sessionDisplayTitle(session);

      // 1. Live settled message in the in-memory runtime store (only populated
      //    for sessions that actually ran in this app session).
      const fromRuntime = cleanSummaryCandidate(opts.runtimeSummary?.latestMessagePreview);
      if (fromRuntime) return fromRuntime;

      // 2. Backend last_activity_description if available
      const fromActivityDesc = cleanSummaryCandidate(session.last_activity_description);
      if (fromActivityDesc) return fromActivityDesc;

      // 3. Session preview when meaningfully distinct from the row title
      const cleanedPreview = cleanSummaryCandidate(session.preview);
      if (cleanedPreview && isDistinctFromTitle(cleanedPreview, title)) {
        return cleanedPreview;
      }

      // 3b. Attachment-only file/folder preview when distinct from formal title
      if (!cleanedPreview && session.preview) {
        const parsedPreview = sanitizeAttachmentMarkersForPreview(session.preview);
        if (parsedPreview.attachments.some((item) => item.name && item.kind !== "image")) {
          const summary = formatAttachmentFallbackSummary(parsedPreview.attachments);
          if (summary && isDistinctFromTitle(summary, title)) {
            return summary;
          }
        }
      }

      // 4. Concise non-empty fallback
      if (session.archived) {
        return session.message_count > 0 ? `已归档 · 共 ${session.message_count} 条消息` : "已归档";
      }
      if (session.message_count > 0) {
        return `共 ${session.message_count} 条消息`;
      }
      if (cleanedPreview) return cleanedPreview;
      return "新对话";
    }
  }
}
