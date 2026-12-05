// 会话列表（左栏）的纯函数：按天分组、每行的状态点与第二行文字、筛选。
// 规格：design-refs/stillfail-study.zh.md §4。
//
// 第二行"正在…"的说法来自 lib/activity（toolActivityText），和聊天底部、执行历史
// 一致；防抖在 workbench-sidebar.tsx 的 useSteadyText，等 activity-panel 的
// <ActivityLine> 合并后整行换成它。
import type { HermesUIMessage, SessionSummary } from "@hermes/protocol";
import { toolActivityText } from "@/lib/activity";
import { lastActivitySec } from "@/lib/sidebar-session-lists";

/** 只读取会话列表需要的那部分运行时，避免和 stores/chat.ts 的内部结构耦合。 */
export interface SidebarRuntime {
  streamStatus: string;
  messages: readonly HermesUIMessage[];
  pendingApprovals: readonly { command?: string }[];
  pendingClarifications?: readonly {
    question?: string;
    questions?: readonly { question?: string }[];
  }[];
}

export type SessionRowDot = "running" | "waiting" | "failed" | "unread" | null;
export type SessionRowLineKind = "running" | "waiting" | "failed" | "done" | "preview" | "empty";

export interface SessionRowStatus {
  dot: SessionRowDot;
  /** 第二行的类型，决定样式（待处理加粗、失败红色等）。 */
  kind: SessionRowLineKind;
  /** 第二行前缀（"待处理"、"已完成"），单独渲染以便加粗。 */
  lead: string | null;
  text: string;
  running: boolean;
  waiting: boolean;
  failed: boolean;
  unread: boolean;
}

export type SessionFilter = "all" | "running" | "attention" | "archived";

export const SESSION_FILTERS: ReadonlyArray<{ value: SessionFilter; label: string; empty: string }> = [
  { value: "all", label: "全部", empty: "还没有对话" },
  { value: "running", label: "运行中", empty: "没有运行中的对话" },
  { value: "attention", label: "待处理", empty: "没有需要处理的对话" },
  { value: "archived", label: "已归档", empty: "没有已归档的对话" },
];

// ── 按天分组 ─────────────────────────────────────────────────────────────

const WEEKDAYS = ["星期日", "星期一", "星期二", "星期三", "星期四", "星期五", "星期六"];
const DAY_MS = 86_400_000;

export interface DayGroup<T> {
  key: string;
  label: string;
  items: T[];
}

function startOfDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/** 今天 / 昨天 / 星期X（一周内）/ 更早。未来的时间算今天。 */
export function dayGroupOf(unixSec: number, now: Date): { key: string; label: string } {
  const then = new Date(unixSec * 1000);
  const days = Math.round((startOfDay(now) - startOfDay(then)) / DAY_MS);
  if (days <= 0) return { key: "today", label: "今天" };
  if (days === 1) return { key: "yesterday", label: "昨天" };
  if (days < 7) return { key: `weekday-${then.getDay()}`, label: WEEKDAYS[then.getDay()] };
  return { key: "earlier", label: "更早" };
}

/** 按最近活动时间倒序，再按天分组；组的顺序跟随第一次出现的顺序。 */
export function groupSessionsByDay<T extends SessionSummary>(sessions: readonly T[], now: Date): DayGroup<T>[] {
  const sorted = [...sessions].sort((a, b) => lastActivitySec(b) - lastActivitySec(a));
  const groups: DayGroup<T>[] = [];
  const byKey = new Map<string, DayGroup<T>>();
  for (const session of sorted) {
    const { key, label } = dayGroupOf(lastActivitySec(session), now);
    let group = byKey.get(key);
    if (!group) {
      group = { key, label, items: [] };
      byKey.set(key, group);
      groups.push(group);
    }
    group.items.push(session);
  }
  return groups;
}

/** 行尾的时间：今天显示 HH:MM，一周内显示星期X 的简写，更早显示 M/D。 */
export function rowTimeLabel(unixSec: number, now: Date): string {
  const then = new Date(unixSec * 1000);
  const days = Math.round((startOfDay(now) - startOfDay(then)) / DAY_MS);
  if (days <= 0) {
    return `${then.getHours().toString().padStart(2, "0")}:${then.getMinutes().toString().padStart(2, "0")}`;
  }
  if (days === 1) return "昨天";
  if (days < 7) return WEEKDAYS[then.getDay()].replace("星期", "周");
  return `${then.getMonth() + 1}/${then.getDate()}`;
}

// ── 摘要 ────────────────────────────────────────────────────────────────

/** 把一段 Markdown 回复压成一行：去掉标记、代码块和多余空白。 */
export function summarizeReply(text: string, max = 80): string {
  const plain = text
    .replace(/```[\s\S]*?(```|$)/g, " ")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+\.)\s+/gm, "")
    .replace(/[*_~]{1,3}([^*_~]+)[*_~]{1,3}/g, "$1")
    .replace(/\|/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (plain.length <= max) return plain;
  return `${plain.slice(0, max - 1).trimEnd()}…`;
}

/** 运行时消息里最后一段助手正文（不含思考和工具）。 */
export function lastAssistantText(messages: readonly HermesUIMessage[]): string | null {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (message.role !== "assistant") continue;
    for (let j = message.parts.length - 1; j >= 0; j -= 1) {
      const part = message.parts[j];
      if (part.type === "text" && part.text.trim()) return part.text;
    }
  }
  return null;
}

/** 已落库的历史（/api/sessions/:id/messages）里最后一条助手正文。 */
export function lastAssistantTextFromLog(
  messages: readonly { role: string; content: unknown }[],
): string | null {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (message.role !== "assistant") continue;
    if (typeof message.content === "string" && message.content.trim()) return message.content;
  }
  return null;
}

// ── 每行的状态 ──────────────────────────────────────────────────────────

/** 一步工具调用的说法，和聊天底部、执行历史同一套（lib/activity）。 */
function toolVerb(part: { name: string; input?: unknown }): string {
  return toolActivityText({ name: part.name, args: part.input ?? null });
}

/** 运行中那一行的占位文字（未防抖）。 */
export function runningActivityText(runtime: SidebarRuntime): string {
  if (runtime.streamStatus === "connecting") return "已发送请求，等待模型响应";
  for (let i = runtime.messages.length - 1; i >= 0; i -= 1) {
    const message = runtime.messages[i];
    if (message.role !== "assistant") continue;
    const parts = message.parts;
    for (let j = parts.length - 1; j >= 0; j -= 1) {
      const part = parts[j];
      if (part.type === "tool" && part.state === "running") return toolVerb(part);
    }
    const last = parts[parts.length - 1];
    if (!last) break;
    if (last.type === "reasoning") return "正在思考…";
    if (last.type === "text") return "正在输出…";
    if (last.type === "tool") return "正在思考…";
    break;
  }
  return "正在思考…";
}

function waitingText(runtime: SidebarRuntime): string | null {
  for (const item of runtime.pendingClarifications ?? []) {
    const question = item.question?.trim() || item.questions?.find((q) => q.question?.trim())?.question?.trim();
    if (question) return summarizeReply(question, 60);
  }
  if (runtime.pendingClarifications?.length) return "Agent 在等你回答";
  const approval = runtime.pendingApprovals[0];
  if (approval) return approval.command ? `等你批准：${summarizeReply(approval.command, 48)}` : "等你批准一条命令";
  return null;
}

export function isSessionFailed(session: SessionSummary, runtime?: SidebarRuntime): boolean {
  if (runtime?.streamStatus === "error") return true;
  if (runtime && runtime.streamStatus !== "idle") return false;
  return session.end_reason === "error";
}

export interface RowStatusInput {
  session: SessionSummary;
  runtime?: SidebarRuntime;
  running: boolean;
  unread: boolean;
  /** 最后一条回复（运行时或缓存里有才有）。 */
  lastReply?: string | null;
}

export function deriveRowStatus({ session, runtime, running, unread, lastReply }: RowStatusInput): SessionRowStatus {
  const waiting = Boolean(runtime && waitingText(runtime));
  const failed = !running && isSessionFailed(session, runtime);
  const base = { running, waiting, failed, unread };

  if (waiting && runtime) {
    return { ...base, dot: "waiting", kind: "waiting", lead: "待处理", text: waitingText(runtime) ?? "" };
  }
  if (running) {
    return {
      ...base,
      dot: "running",
      kind: "running",
      lead: null,
      text: runtime ? runningActivityText(runtime) : "正在思考…",
    };
  }
  const summary = lastReply ? summarizeReply(lastReply) : "";
  if (failed) {
    return { ...base, dot: "failed", kind: "failed", lead: "出错", text: summary || summarizeReply(session.preview ?? "") };
  }
  const dot: SessionRowDot = unread ? "unread" : null;
  if (summary) return { ...base, dot, kind: "done", lead: "已完成", text: summary };
  // 预览是第一条用户消息；它常常就是标题本身，那时改显示消息数，避免两行重复。
  const preview = summarizeReply(session.preview ?? "");
  const title = (session.title ?? "").trim();
  const echoesTitle = Boolean(preview && title && (title.startsWith(preview) || preview.startsWith(title)));
  if (preview && !echoesTitle) return { ...base, dot, kind: "preview", lead: null, text: preview };
  if (session.message_count > 0) return { ...base, dot, kind: "empty", lead: null, text: `${session.message_count} 条消息` };
  return { ...base, dot, kind: "empty", lead: null, text: "还没有消息" };
}

/** 筛选：运行中 = 正在跑；待处理 = 等你回答/批准、未读或出错；已归档单独取数。 */
export function matchesFilter(filter: SessionFilter, status: SessionRowStatus, archived: boolean): boolean {
  if (filter === "archived") return archived;
  if (archived) return false;
  if (filter === "running") return status.running;
  if (filter === "attention") return status.waiting || status.unread || status.failed;
  return true;
}
