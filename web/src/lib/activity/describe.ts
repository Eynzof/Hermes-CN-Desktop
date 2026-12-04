// 一步调用「在做什么」的几个字：状态行说「正在运行 pnpm check」，时间线的
// 组标题和展开后的每一行也用同一套说法。

import { basename, clip, commandLine, firstLine, hostOf, isRecord, str, type Args } from "./args";
import { kindOf, mcpServerOf, resolveTool, toolBaseName } from "./tool-kind";
import type { ToolEvent, ToolKind } from "./types";

/** 展开一组后每行开头的类别词。 */
export const KIND_LABEL: Record<ToolKind, string> = {
  read: "读取",
  search: "搜索",
  edit: "编辑",
  command: "命令",
  code: "代码",
  web: "网页",
  agent: "子 agent",
  skill: "技能",
  memory: "记忆",
  plan: "待办",
  ask: "提问",
  other: "工具",
};

export interface ToolBrief {
  kind: ToolKind;
  /** 动词：运行、读取、编辑…… */
  verb: string;
  /** 作用对象：命令行、文件名、关键词……可以为空。 */
  target: string;
  /** 调用自带的一句话说明（description 字段），有就优先用它。 */
  said?: string;
}

const PROCESS_VERBS: Record<string, string> = {
  wait: "等待后台进程",
  poll: "查看后台进程",
  log: "读取后台进程输出",
  output: "读取后台进程输出",
  kill: "结束后台进程",
  stop: "结束后台进程",
  list: "列出后台进程",
  write: "向后台进程输入",
  submit: "向后台进程输入",
  send: "向后台进程输入",
};

/** 工具名读成人话：`mcp__github__search_code` → `search code（github）`。 */
export function humanToolName(name: string): string {
  const base = toolBaseName(name).replace(/[_-]+/g, " ").trim() || "tool";
  const server = mcpServerOf(name);
  return server ? `${base}（${server}）` : base;
}

/** 读/改文件类调用作用的文件路径；拿不到时 null。 */
export function filePathOf(name: string, args: Args | null): string | null {
  if (!args) return null;
  const base = toolBaseName(name).toLowerCase();
  if (base === "vision_analyze" || base === "video_analyze") {
    return str(args.image_url) ?? str(args.video_url) ?? str(args.path) ?? null;
  }
  for (const key of ["path", "file_path", "notebook_path", "filename"]) {
    const value = str(args[key]);
    if (value && value.trim() !== "") return value;
  }
  const patch = str(args.patch) ?? str(args.input);
  if (patch) {
    const match = /^\*\*\* (?:Update|Add|Delete) File:\s*(.+)$/m.exec(patch);
    if (match?.[1]) return match[1].trim();
  }
  return null;
}

function firstQuestion(args: Args): string {
  if (Array.isArray(args.questions)) {
    const first = args.questions.find(isRecord);
    const text = first ? str(first.question) ?? str(first.text) : undefined;
    if (text) return text;
  }
  return str(args.question) ?? str(args.prompt) ?? "";
}

function briefOf(name: string, args: Args | null): Omit<ToolBrief, "said"> {
  const a = args ?? {};
  const base = toolBaseName(name).toLowerCase();
  const kind = kindOf(name);
  const file = filePathOf(name, args);
  const fileName = file ? basename(file) : "";

  switch (kind) {
    case "command": {
      if (base === "process" || base === "process_manage") {
        const action = (str(a.action) ?? "").toLowerCase();
        return { kind, verb: PROCESS_VERBS[action] ?? (action ? `后台进程 ${action}` : "管理后台进程"), target: "" };
      }
      if (base === "close_terminal") return { kind, verb: "关闭终端", target: "" };
      const command = str(a.command) ?? str(a.cmd) ?? (Array.isArray(a.command) ? a.command.join(" ") : "");
      const line = clip(commandLine(command), 80);
      const background = a.background === true ? "（后台）" : "";
      return { kind, verb: "运行", target: `${line}${background}` };
    }
    case "read":
      if (base === "vision_analyze") return { kind, verb: "查看图片", target: fileName };
      if (base === "video_analyze") return { kind, verb: "查看视频", target: fileName };
      if (base === "read_terminal") return { kind, verb: "读取终端输出", target: "" };
      return { kind, verb: "读取", target: fileName };
    case "edit":
      if (base === "write_file" || base === "write" || base === "create_file" || base === "file_write") {
        return { kind, verb: "写入", target: fileName };
      }
      return { kind, verb: "编辑", target: fileName };
    case "search": {
      if (base === "web_search" || base === "websearch") {
        return { kind, verb: "搜索网页", target: clip(firstLine(str(a.query) ?? ""), 60) };
      }
      if (base === "x_search") return { kind, verb: "搜索 X", target: clip(firstLine(str(a.query) ?? ""), 60) };
      if (base === "session_search") return { kind, verb: "搜索历史会话", target: clip(str(a.query) ?? "", 60) };
      if (base === "tool_describe") {
        const names = Array.isArray(a.names) ? a.names.filter((v): v is string => typeof v === "string") : [];
        return { kind, verb: "查看工具说明", target: names.length > 0 ? clip(names.join("、"), 60) : "" };
      }
      const pattern = str(a.pattern) ?? str(a.query) ?? str(a.glob) ?? "";
      const verb = str(a.target) === "files" ? "查找文件" : "搜索";
      return { kind, verb, target: clip(firstLine(pattern), 60) };
    }
    case "web": {
      const urls = Array.isArray(a.urls) ? a.urls.filter((v): v is string => typeof v === "string") : [];
      const url = str(a.url) ?? urls[0];
      if (base === "web_extract" || base === "web_fetch" || base === "webfetch" || base === "fetch" || base === "fetch_url") {
        const more = urls.length > 1 ? ` 等 ${urls.length} 个` : "";
        return { kind, verb: "读取网页", target: url ? `${hostOf(url)}${more}` : "" };
      }
      if (base === "browser_navigate" || base === "browser_open") {
        return { kind, verb: "打开网页", target: url ? hostOf(url) : "" };
      }
      if (base === "browser_exec") return { kind, verb: "在浏览器里执行脚本", target: "" };
      if (base === "browser_click") return { kind, verb: "点击页面", target: clip(str(a.element) ?? str(a.ref) ?? "", 40) };
      if (base === "browser_type") return { kind, verb: "在页面里输入", target: "" };
      if (base === "browser_snapshot") return { kind, verb: "读取页面", target: "" };
      if (base === "browser_vision" || base === "browser_screenshot") return { kind, verb: "截取页面", target: "" };
      const action = base.startsWith("browser_") ? base.slice("browser_".length).replace(/_/g, " ") : "";
      return { kind, verb: "操作浏览器", target: action };
    }
    case "code": {
      const code = str(a.code) ?? str(a.source) ?? "";
      const line = code
        .split(/\r?\n/)
        .map((l) => l.trim())
        .find((l) => l !== "" && !l.startsWith("#") && !/^(?:import|from)\s/.test(l));
      return { kind, verb: "执行代码", target: line ? clip(line, 60) : "" };
    }
    case "agent": {
      const tasks = Array.isArray(a.tasks) ? a.tasks.filter(isRecord) : [];
      if (tasks.length > 1) return { kind, verb: `派出 ${tasks.length} 个子 agent`, target: "" };
      const goal = str(a.goal) ?? (tasks[0] ? str(tasks[0].goal) : undefined) ?? str(a.prompt) ?? str(a.description) ?? "";
      return { kind, verb: "派出子 agent", target: clip(firstLine(goal), 60) };
    }
    case "skill": {
      const skill = str(a.name) ?? str(a.skill) ?? "";
      if (base === "skills_list") return { kind, verb: "列出技能", target: "" };
      if (base === "skill_manage") return { kind, verb: "修改技能", target: skill };
      return { kind, verb: "查看技能", target: skill };
    }
    case "memory":
      return { kind, verb: str(a.target) === "user" ? "更新用户画像" : "更新记忆", target: "" };
    case "plan": {
      const todos = Array.isArray(a.todos) ? a.todos.filter(isRecord) : [];
      if (todos.length === 0) return { kind, verb: "查看待办", target: "" };
      const done = todos.filter((t) => str(t.status) === "completed").length;
      return { kind, verb: "更新待办", target: `${done}/${todos.length}` };
    }
    case "ask":
      return { kind, verb: "向你提问", target: clip(firstLine(firstQuestion(a)), 60) };
    default:
      return { kind, verb: humanToolName(name), target: "" };
  }
}

/** 一步调用的动词、对象和自带说明。tool_call 批量外壳按内层第一个调用说。 */
export function toolBrief(event: Pick<ToolEvent, "name" | "args" | "description">): ToolBrief {
  const resolved = resolveTool(event.name, event.args);
  const brief = briefOf(resolved.name, resolved.args);
  const rawSaid = event.description ?? str(resolved.args?.description);
  const said = rawSaid ? clip(firstLine(rawSaid), 80) : undefined;
  const extra = resolved.batch.length > 0 ? ` 等 ${resolved.batch.length + 1} 个调用` : "";
  return { ...brief, target: `${brief.target}${extra}`.trim(), ...(said ? { said } : {}) };
}

/** 「运行 pnpm check」：组标题（单条时）和状态行用的说法。 */
export function describeTool(event: Pick<ToolEvent, "name" | "args" | "description">): string {
  const brief = toolBrief(event);
  if (brief.said) return brief.said;
  return brief.target ? `${brief.verb} ${brief.target}` : brief.verb;
}

/** 展开一组后每行的正文（行首另有类别词）。 */
export function stepText(event: Pick<ToolEvent, "name" | "args" | "description">): string {
  const brief = toolBrief(event);
  if (brief.said) return brief.said;
  // 行首已有类别词：命令行只写命令本身，其余动词和类别词不同的保留动词。
  if (brief.kind === "command" && brief.verb === "运行") return brief.target;
  if (brief.verb === KIND_LABEL[brief.kind]) return brief.target || brief.verb;
  return brief.target ? `${brief.verb} ${brief.target}` : brief.verb;
}

/** 思考的一句话：第一行非空文字，去掉 Markdown 标记。 */
export function thoughtLine(text: string, max = 80): string {
  const line = firstLine(text)
    .replace(/^#{1,6}\s+/, "")
    .replace(/^[-*>]\s+/, "")
    .replace(/\*\*|__|`/g, "")
    .trim();
  return clip(line, max);
}
