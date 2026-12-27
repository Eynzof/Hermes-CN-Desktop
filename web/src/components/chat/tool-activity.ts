import type { ChatToolItem } from "./chat-types";

export type ToolActivityStatus = ChatToolItem["status"];

export interface ToolActivitySummary {
  status: ToolActivityStatus;
  label: string;
  meta?: string;
  error?: string;
  /** 所有失败工具的「名称 + 错误」，折叠时也要露出来。 */
  errors: { name: string; error: string }[];
  elapsedMs?: number;
}

const TERMINAL_TOOL_NAMES = new Set(["bash", "command", "shell", "terminal"]);

function normalizeName(name: string): string {
  const trimmed = name.trim();
  return trimmed || "tool";
}

function displayName(name: string): string {
  return normalizeName(name).replace(/[_-]+/g, " ");
}

function isTerminalTool(name: string): boolean {
  return TERMINAL_TOOL_NAMES.has(normalizeName(name).toLowerCase());
}

// 折叠摘要按「做了什么」归类，而不是罗列工具原名：用户关心的是跑了几条
// 命令、搜了几次、改了几个文件（对照 Claude Desktop 的 "Ran 6 tools"）。
interface ToolCategory {
  key: string;
  matches: (name: string) => boolean;
  format: (count: number) => string;
}

const TOOL_CATEGORIES: ToolCategory[] = [
  {
    key: "terminal",
    matches: (name) => TERMINAL_TOOL_NAMES.has(name) || name === "process",
    format: (count) => `${count} 条终端命令`,
  },
  {
    key: "code",
    matches: (name) => name === "execute_code" || name === "python" || name === "code_interpreter",
    format: (count) => `${count} 次代码运行`,
  },
  {
    key: "search",
    matches: (name) => /(^|_)(search|grep|glob|find)(_|$)/.test(name),
    format: (count) => `${count} 次搜索`,
  },
  {
    key: "edit",
    matches: (name) => /^(write_file|file_write|patch|apply_patch|edit|edit_file|str_replace|multi_edit)$/.test(name),
    format: (count) => `${count} 次文件修改`,
  },
  {
    key: "read",
    matches: (name) => /^(read_file|file_read|read|view|cat|list_dir|ls)$/.test(name),
    format: (count) => `${count} 次读取文件`,
  },
  {
    key: "web",
    matches: (name) => /^(web|web_extract|web_fetch|fetch|fetch_url)$/.test(name),
    format: (count) => `${count} 次读取网页`,
  },
  {
    key: "browser",
    matches: (name) => name.startsWith("browser_") || name === "browser",
    format: (count) => `${count} 次浏览器操作`,
  },
];

const MAX_SUMMARY_PARTS = 3;

function summarizeCounts(tools: readonly ChatToolItem[]): string | undefined {
  const counts = new Map<string, { count: number; label: (count: number) => string }>();
  tools.forEach((tool) => {
    const name = normalizeName(tool.name).toLowerCase().replace(/[\s-]+/g, "_");
    const category = TOOL_CATEGORIES.find((candidate) => candidate.matches(name));
    const key = category?.key ?? `tool:${name}`;
    const current = counts.get(key);
    if (current) {
      current.count += 1;
    } else {
      counts.set(key, {
        count: 1,
        label: category?.format ?? ((count) => `${displayName(tool.name)} ×${count}`),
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

function activityStatus(tools: readonly ChatToolItem[]): ToolActivityStatus {
  if (tools.some((tool) => tool.status === "error")) return "error";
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
  const terminalOnly = tools.every((tool) => isTerminalTool(tool.name));

  // 中文 UI：状态词本地化，工具原始名称（displayName）保留以便识别。
  if (terminalOnly) {
    if (status === "running") return "正在运行终端命令";
    if (status === "error") {
      if (count === 1) return "终端命令失败";
      return `运行了 ${count} 条终端命令，${errorCount} 条失败`;
    }
    return count === 1 ? "运行了终端命令" : `运行了 ${count} 条终端命令`;
  }

  if (count === 1) {
    const name = displayName(tools[0]?.name ?? "tool");
    if (status === "running") return `正在运行 ${name}`;
    if (status === "error") return `${name} 失败`;
    return `使用了 ${name}`;
  }

  if (status === "running") return `正在运行第 ${count} 个工具`;
  if (status === "error") return `运行了 ${count} 个工具，${errorCount} 个失败`;
  return `运行了 ${count} 个工具`;
}

export function summarizeToolActivity(
  tools: readonly ChatToolItem[],
  now = Date.now(),
): ToolActivitySummary {
  const status = activityStatus(tools);
  const failedTool = tools.find((tool) => tool.status === "error");
  const errorCount = tools.filter((tool) => tool.status === "error").length;
  const terminalOnly = tools.length > 0 && tools.every((tool) => isTerminalTool(tool.name));
  const singleTool = tools.length === 1 ? tools[0] : undefined;

  // 进行中时摘要行跟随「现在在做什么」（最后一个运行中的工具），而不是
  // 累计统计——和 Claude Desktop 一样，折叠状态下也能看出进度。
  const runningTool = status === "running"
    ? [...tools].reverse().find((tool) => tool.status === "running")
    : undefined;
  const runningMeta = runningTool && tools.length > 1
    ? runningTool.context?.trim() || displayName(runningTool.name)
    : undefined;

  return {
    status,
    label: activityLabel(tools, status, errorCount),
    meta: runningMeta || singleTool?.context?.trim() || (terminalOnly ? undefined : summarizeCounts(tools)),
    error: failedTool?.error,
    errors: tools
      .filter((tool) => tool.status === "error")
      .map((tool) => ({ name: displayName(tool.name), error: tool.error?.trim() || "执行失败" })),
    elapsedMs: activityElapsedMs(tools, status, now),
  };
}
