import type { ChatToolItem } from "./chat-types";
import {
  isTerminalToolName,
  lookupToolCatalog,
  toolDisplayLabel,
} from "./tool-catalog";
import { formatToolRowSummary } from "./tool-detail";
import type { SteadyActivityInput } from "./use-steady-activity";

export type ToolActivityStatus = ChatToolItem["status"];

export interface ToolActivitySummary {
  status: ToolActivityStatus;
  label: string;
  meta?: string;
  error?: string;
  /** 所有失败工具的「名称 + 错误」，折叠时也要露出来。 */
  errors: { name: string; error: string }[];
  elapsedMs?: number;
  /** Live step descriptor for `useSteadyActivity` while the batch is running. */
  activeStep?: SteadyActivityInput;
}

const MAX_SUMMARY_PARTS = 3;
const BACKGROUND_JOB_TOOL_RE = /^(?:process|cronjob|schedule_cronjob|remove_cronjob|cron_|background_)/;

/**
 * Whether a tool call is considered "important" (file edits/writes/patches, subagent
 * spawns, background jobs) and therefore guaranteed a full dwell beat in the collapsed
 * steady-state summary row so it never flashes away invisibly.
 */
export function isImportantToolCall(tool: ChatToolItem): boolean {
  const entry = lookupToolCatalog(tool.name);
  if (entry.kind === "edit" || entry.kind === "agent") return true;
  const normalized = tool.name.trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (BACKGROUND_JOB_TOOL_RE.test(normalized)) return true;
  if (tool.arguments?.background === true) return true;
  return false;
}

function summarizeCounts(tools: readonly ChatToolItem[]): string | undefined {
  const counts = new Map<string, { count: number; label: (count: number) => string }>();
  tools.forEach((tool) => {
    const entry = lookupToolCatalog(tool.name);
    const fallbackKey = tool.name.trim().toLowerCase().replace(/[\s-]+/g, "_") || "tool";
    const key = entry.category?.key ?? `tool:${fallbackKey}`;
    const current = counts.get(key);
    if (current) {
      current.count += 1;
    } else {
      counts.set(key, {
        count: 1,
        label: entry.category?.format ?? ((count) => `${entry.label} ×${count}`),
      });
    }
  });

  const parts = Array.from(counts.entries())
    .sort(([leftKey, left], [rightKey, right]) => {
      if (left.count !== right.count) return right.count - left.count;
      return leftKey.localeCompare(rightKey);
    })
    .map(([, entry]) => entry.label(entry.count));

  if (parts.length === 0) return undefined;
  const shown = parts.slice(0, MAX_SUMMARY_PARTS).join("、");
  return parts.length > MAX_SUMMARY_PARTS ? `${shown}…` : shown;
}

function normalizeToolName(name: string): string {
  return name.trim().toLowerCase().replace(/[\s-]+/g, "_");
}

function unresolvedErrorTools(tools: readonly ChatToolItem[]): ChatToolItem[] {
  const unresolved: ChatToolItem[] = [];
  for (let i = 0; i < tools.length; i += 1) {
    const current = tools[i]!;
    if (current.status !== "error") continue;
    const key = normalizeToolName(current.name);
    let healed = false;
    for (let j = i + 1; j < tools.length; j += 1) {
      const later = tools[j]!;
      if (later.status === "done" && normalizeToolName(later.name) === key) {
        healed = true;
        break;
      }
    }
    if (!healed) unresolved.push(current);
  }
  return unresolved;
}

function activityStatus(
  tools: readonly ChatToolItem[],
  unresolvedErrors: readonly ChatToolItem[],
): ToolActivityStatus {
  if (unresolvedErrors.length > 0) return "error";
  if (tools.some((tool) => tool.status === "running")) return "running";
  return "done";
}

function activityElapsedMs(
  tools: readonly ChatToolItem[],
  status: ToolActivityStatus,
  now: number,
): number | undefined {
  const startedAt = tools
    .map((tool) => tool.startedAt)
    .filter((value) => Number.isFinite(value));
  if (startedAt.length === 0) return undefined;

  const firstStart = Math.min(...startedAt);
  const lastEnd = Math.max(
    ...tools.map((tool) => {
      if (status === "running" && tool.status === "running") return now;
      return tool.completedAt ?? tool.startedAt;
    }),
  );

  return Math.max(0, lastEnd - firstStart);
}

function activityLabel(
  tools: readonly ChatToolItem[],
  status: ToolActivityStatus,
  errorCount: number,
): string {
  const count = tools.length;
  const terminalOnly = tools.every((tool) => isTerminalToolName(tool.name));

  if (terminalOnly) {
    if (status === "running") return "正在运行终端命令";
    if (status === "error") {
      if (count === 1) return "终端命令失败";
      return `运行了 ${count} 条终端命令，${errorCount} 条失败`;
    }
    return count === 1 ? "运行了终端命令" : `运行了 ${count} 条终端命令`;
  }

  if (count === 1) {
    const entry = lookupToolCatalog(tools[0]?.name ?? "tool");
    if (status === "running") return entry.singleRunning;
    if (status === "error") return entry.singleError;
    return entry.singlePast;
  }

  if (status === "running") return `正在运行第 ${count} 个工具`;
  if (status === "error") return `运行了 ${count} 个工具，${errorCount} 个失败`;
  return `运行了 ${count} 个工具`;
}

export function summarizeToolActivity(
  tools: readonly ChatToolItem[],
  now = Date.now(),
): ToolActivitySummary {
  const unresolvedErrors = unresolvedErrorTools(tools);
  const status = activityStatus(tools, unresolvedErrors);
  const failedTool = unresolvedErrors[0];
  const errorCount = unresolvedErrors.length;
  const terminalOnly = tools.length > 0 && tools.every((tool) => isTerminalToolName(tool.name));
  const singleTool = tools.length === 1 ? tools[0] : undefined;

  // 进行中时摘要行跟随「现在在做什么」（最后一个运行中的工具），而不是
  // 累计统计——和 Claude Desktop 一样，折叠状态下也能看出进度。
  const runningTool = status === "running"
    ? [...tools].reverse().find((tool) => tool.status === "running")
    : undefined;
  const runningMeta = runningTool
    ? formatToolRowSummary(runningTool) || (tools.length > 1 ? toolDisplayLabel(runningTool.name) : undefined)
    : undefined;
  const singleMeta = singleTool ? formatToolRowSummary(singleTool) : undefined;
  const label = activityLabel(tools, status, errorCount);
  const meta =
    runningMeta || singleMeta || (terminalOnly ? undefined : summarizeCounts(tools));

  const activeStep: SteadyActivityInput | undefined = runningTool
    ? {
        key: runningTool.tool_id || `${runningTool.name}:${tools.length}`,
        label,
        meta,
        important: isImportantToolCall(runningTool),
      }
    : undefined;

  return {
    status,
    label,
    meta,
    error: failedTool?.error,
    errors: unresolvedErrors.map((tool) => ({
      name: toolDisplayLabel(tool.name),
      error: tool.error?.trim() || "执行失败",
    })),
    elapsedMs: activityElapsedMs(tools, status, now),
    activeStep,
  };
}
