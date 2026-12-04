// 工具名 → 类别。Hermes 自己的工具名为主，也认 Claude Code / Codex 的常见名字，
// MCP 工具（`mcp__<server>__<tool>`）按去掉前缀后的名字判定。

import { isRecord, parseArgs, str, type Args } from "./args";
import type { ToolKind } from "./types";

const MCP_PREFIX = "mcp__";

/** 去掉 MCP 前缀后的工具名：`mcp__github__search_code` → `search_code`。 */
export function toolBaseName(name: string): string {
  const trimmed = name.trim();
  if (!trimmed.startsWith(MCP_PREFIX)) return trimmed;
  const rest = trimmed.slice(MCP_PREFIX.length);
  const cut = rest.indexOf("__");
  return cut >= 0 ? rest.slice(cut + 2) : rest;
}

/** MCP 工具所属的 server；不是 MCP 工具时返回 null。 */
export function mcpServerOf(name: string): string | null {
  const trimmed = name.trim();
  if (!trimmed.startsWith(MCP_PREFIX)) return null;
  const rest = trimmed.slice(MCP_PREFIX.length);
  const cut = rest.indexOf("__");
  return cut > 0 ? rest.slice(0, cut) : null;
}

const KIND_BY_NAME: Record<string, ToolKind> = {
  // 读文件 / 看图
  read_file: "read",
  file_read: "read",
  read: "read",
  view: "read",
  view_image: "read",
  notebookread: "read",
  read_terminal: "read",
  read_window_below: "read",
  feishu_doc_read: "read",
  vision_analyze: "read",
  video_analyze: "read",
  // 搜索（含网页搜索：读起来是「搜索 n 次」）
  search_files: "search",
  grep: "search",
  glob: "search",
  ls: "search",
  list_dir: "search",
  list_directory: "search",
  find_files: "search",
  search_code: "search",
  session_search: "search",
  tool_describe: "search",
  toolsearch: "search",
  web_search: "search",
  websearch: "search",
  x_search: "search",
  // 改文件
  write_file: "edit",
  file_write: "edit",
  create_file: "edit",
  patch: "edit",
  apply_patch: "edit",
  edit: "edit",
  edit_file: "edit",
  multiedit: "edit",
  write: "edit",
  notebookedit: "edit",
  str_replace: "edit",
  str_replace_editor: "edit",
  // 命令与后台进程
  terminal: "command",
  process: "command",
  process_manage: "command",
  close_terminal: "command",
  bash: "command",
  shell: "command",
  local_shell: "command",
  exec_command: "command",
  write_stdin: "command",
  unified_exec: "command",
  bashoutput: "command",
  killshell: "command",
  // 代码执行
  execute_code: "code",
  code_interpreter: "code",
  python: "code",
  // 网页
  web_extract: "web",
  web_fetch: "web",
  webfetch: "web",
  fetch: "web",
  fetch_url: "web",
  browser: "web",
  // 子 agent
  delegate_task: "agent",
  agent_swarm: "agent",
  mixture_of_agents: "agent",
  task: "agent",
  agent: "agent",
  subagent: "agent",
  spawn_agent: "agent",
  // 技能
  skill_view: "skill",
  skill_manage: "skill",
  skills_list: "skill",
  // 记忆
  memory: "memory",
  // 待办 / 计划
  todo: "plan",
  todo_list: "plan",
  todowrite: "plan",
  update_plan: "plan",
  // 向用户提问
  clarify: "ask",
  request_user_input: "ask",
  ask_user: "ask",
  askuserquestion: "ask",
};

/** 工具做的是哪一类事。未知工具归为 other。 */
export function kindOf(name: string): ToolKind {
  const base = toolBaseName(name).toLowerCase();
  const direct = KIND_BY_NAME[base];
  if (direct) return direct;
  if (base.startsWith("browser_")) return "web";
  if (base.startsWith("skill_") || base.startsWith("skills_")) return "skill";
  if (base.startsWith("memory_")) return "memory";
  return "other";
}

export interface ResolvedTool {
  /** 实际生效的工具名（拆开 tool_call 批量调用后的内层名字）。 */
  name: string;
  args: Args | null;
  /** tool_call 一次带了多个调用时，其余的那些。 */
  batch: { name: string; args: Args | null }[];
}

/**
 * Hermes 的 `tool_call` 是「一次调用多个工具」的外壳：`{calls:[{name, arguments}]}`。
 * 拆开它，用第一个内层调用代表这一步；只有外壳时原样返回。
 */
export function resolveTool(name: string, rawArgs: unknown): ResolvedTool {
  const args = parseArgs(rawArgs);
  if (toolBaseName(name) !== "tool_call" || !args || !Array.isArray(args.calls)) {
    return { name, args, batch: [] };
  }
  const calls = args.calls
    .filter(isRecord)
    .map((call) => ({
      name: str(call.name) ?? str(call.tool) ?? "",
      args: parseArgs(call.arguments ?? call.args),
    }))
    .filter((call) => call.name !== "");
  const [first, ...rest] = calls;
  if (!first) return { name, args, batch: [] };
  return { name: first.name, args: first.args, batch: rest };
}

/**
 * 状态行里「即使一闪而过也要轮到它显示」的步骤：改文件、派子 agent、问用户。
 * 命令和未知工具什么都可能做，不从字面猜它重不重要。
 */
export function isImportantTool(name: string, rawArgs?: unknown): boolean {
  const resolved = resolveTool(name, rawArgs);
  const kinds = [resolved.name, ...resolved.batch.map((call) => call.name)].map(kindOf);
  return kinds.some((kind) => kind === "edit" || kind === "agent" || kind === "ask");
}
