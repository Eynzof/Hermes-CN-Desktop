export type ToolSemanticKind =
  | "terminal"
  | "read"
  | "edit"
  | "search"
  | "memory"
  | "web"
  | "browser"
  | "skill"
  | "todo"
  | "agent"
  | "generic";

export interface ToolSemanticMeta {
  kind: ToolSemanticKind;
  label: string;
}

export interface ToolCategorySpec {
  key: string;
  format: (count: number) => string;
}

export interface ToolCatalogEntry {
  kind: ToolSemanticKind;
  /** Short Chinese action/tool label, e.g. "读取文件" / "定时任务". */
  label: string;
  /** Past-tense label for single completed tool, e.g. "读取了文件". */
  singlePast: string;
  /** In-progress label for single running tool, e.g. "正在读取文件". */
  singleRunning: string;
  /** Error label for single failed tool, e.g. "读取文件失败". */
  singleError: string;
  /** Preparing label for `tool.generating`, e.g. "正在准备读取文件…". */
  preparing: string;
  /** Optional category for grouped batch summary counts. */
  category?: ToolCategorySpec;
  /** True when the tool is recognized in the built-in catalog (not unknown fallback). */
  known: boolean;
}

export const TERMINAL_TOOL_NAMES = new Set(["terminal", "bash", "shell", "command"]);
const TERMINAL_AND_PROCESS_NAMES = new Set(["terminal", "bash", "shell", "command", "process"]);
const READ_NAMES = new Set(["read_file", "file_read", "read", "view", "cat"]);
const LIST_DIR_NAMES = new Set(["list_dir", "ls", "list_files"]);
const EDIT_NAMES = new Set([
  "write_file",
  "file_write",
  "create_file",
  "patch",
  "apply_patch",
  "edit",
  "edit_file",
  "str_replace",
  "multi_edit",
]);
const DELETE_FILE_NAMES = new Set(["delete_file", "remove_file"]);
const WEB_NAMES = new Set(["web", "web_extract", "web_fetch", "fetch", "fetch_url"]);
const MEMORY_NAMES = new Set(["memory", "add_memory", "save_memory", "update_memory", "delete_memory"]);
const TODO_NAMES = new Set(["todo", "todo_write", "todos", "create_todo", "update_todo"]);
const AGENT_NAMES = new Set(["delegate_task", "send_message", "message_agent", "spawn_agent"]);
const CRON_NAMES = new Set(["cronjob", "schedule_cronjob", "list_cronjobs", "remove_cronjob"]);
const COMPUTER_USE_NAMES = new Set(["computer_use", "desktop_control"]);

export function normalizeToolKey(name: string): string {
  return name.trim().toLowerCase().replace(/[\s-]+/g, "_");
}

export function fallbackToolDisplayName(name: string): string {
  const trimmed = name.trim();
  return trimmed ? trimmed.replace(/[_-]+/g, " ") : "工具";
}

export function isTerminalToolName(name: string): boolean {
  return TERMINAL_TOOL_NAMES.has(normalizeToolKey(name));
}

export function lookupToolCatalog(rawName: string): ToolCatalogEntry {
  const key = normalizeToolKey(rawName);

  if (TERMINAL_AND_PROCESS_NAMES.has(key)) {
    return {
      kind: "terminal",
      label: "运行命令",
      singlePast: "运行了终端命令",
      singleRunning: "正在运行终端命令",
      singleError: "终端命令失败",
      preparing: "正在准备运行终端命令…",
      category: { key: "terminal", format: (count) => `${count} 条终端命令` },
      known: true,
    };
  }
  if (key === "execute_code" || key === "python" || key === "code_interpreter") {
    return {
      kind: "terminal",
      label: "运行代码",
      singlePast: "运行了代码",
      singleRunning: "正在运行代码",
      singleError: "运行代码失败",
      preparing: "正在准备运行代码…",
      category: { key: "code", format: (count) => `${count} 次代码运行` },
      known: true,
    };
  }
  if (READ_NAMES.has(key)) {
    return {
      kind: "read",
      label: "读取文件",
      singlePast: "读取了文件",
      singleRunning: "正在读取文件",
      singleError: "读取文件失败",
      preparing: "正在准备读取文件…",
      category: { key: "read", format: (count) => `${count} 次读取文件` },
      known: true,
    };
  }
  if (LIST_DIR_NAMES.has(key)) {
    return {
      kind: "read",
      label: "浏览目录",
      singlePast: "浏览了目录",
      singleRunning: "正在浏览目录",
      singleError: "浏览目录失败",
      preparing: "正在准备浏览目录…",
      category: { key: "read", format: (count) => `${count} 次读取文件` },
      known: true,
    };
  }
  if (DELETE_FILE_NAMES.has(key)) {
    return {
      kind: "edit",
      label: "删除文件",
      singlePast: "删除了文件",
      singleRunning: "正在删除文件",
      singleError: "删除文件失败",
      preparing: "正在准备删除文件…",
      category: { key: "edit", format: (count) => `${count} 次文件修改` },
      known: true,
    };
  }
  if (EDIT_NAMES.has(key)) {
    return {
      kind: "edit",
      label: "修改文件",
      singlePast: "修改了文件",
      singleRunning: "正在修改文件",
      singleError: "修改文件失败",
      preparing: "正在准备修改文件…",
      category: { key: "edit", format: (count) => `${count} 次文件修改` },
      known: true,
    };
  }
  if (key === "wiki_search") {
    return {
      kind: "memory",
      label: "检索记忆星图",
      singlePast: "检索了记忆星图",
      singleRunning: "正在检索记忆星图",
      singleError: "检索记忆星图失败",
      preparing: "正在准备检索记忆星图…",
      category: { key: "memory", format: (count) => `${count} 次记忆操作` },
      known: true,
    };
  }
  if (key === "wiki_read") {
    return {
      kind: "memory",
      label: "读取记忆星图",
      singlePast: "读取了记忆星图",
      singleRunning: "正在读取记忆星图",
      singleError: "读取记忆星图失败",
      preparing: "正在准备读取记忆星图…",
      category: { key: "memory", format: (count) => `${count} 次记忆操作` },
      known: true,
    };
  }
  if (key === "wiki_write") {
    return {
      kind: "memory",
      label: "更新记忆星图",
      singlePast: "更新了记忆星图",
      singleRunning: "正在更新记忆星图",
      singleError: "更新记忆星图失败",
      preparing: "正在准备更新记忆星图…",
      category: { key: "memory", format: (count) => `${count} 次记忆操作` },
      known: true,
    };
  }
  if (key === "wiki_clarify") {
    return {
      kind: "memory",
      label: "记录待确认记忆",
      singlePast: "提交了记忆确认",
      singleRunning: "正在提交记忆确认",
      singleError: "提交记忆确认失败",
      preparing: "正在准备提交记忆确认…",
      category: { key: "memory", format: (count) => `${count} 次记忆操作` },
      known: true,
    };
  }
  if (/(^|_)(search|grep|glob|find)(_|$)/.test(key)) {
    if (key.startsWith("web_")) {
      return {
        kind: "search",
        label: "网页搜索",
        singlePast: "进行了网页搜索",
        singleRunning: "正在网页搜索",
        singleError: "网页搜索失败",
        preparing: "正在准备网页搜索…",
        category: { key: "search", format: (count) => `${count} 次搜索` },
        known: true,
      };
    }
    if (key.includes("session")) {
      return {
        kind: "search",
        label: "检索对话",
        singlePast: "检索了历史对话",
        singleRunning: "正在检索历史对话",
        singleError: "检索历史对话失败",
        preparing: "正在准备检索对话…",
        category: { key: "search", format: (count) => `${count} 次搜索` },
        known: true,
      };
    }
    if (key.includes("memory")) {
      return {
        kind: "search",
        label: "检索记忆",
        singlePast: "检索了记忆",
        singleRunning: "正在检索记忆",
        singleError: "检索记忆失败",
        preparing: "正在准备检索记忆…",
        category: { key: "search", format: (count) => `${count} 次搜索` },
        known: true,
      };
    }
    return {
      kind: "search",
      label: "搜索",
      singlePast: "执行了搜索",
      singleRunning: "正在搜索",
      singleError: "搜索失败",
      preparing: "正在准备搜索…",
      category: { key: "search", format: (count) => `${count} 次搜索` },
      known: true,
    };
  }
  if (MEMORY_NAMES.has(key) || key.startsWith("memory_")) {
    return {
      kind: "memory",
      label: "记忆",
      singlePast: "更新了记忆",
      singleRunning: "正在更新记忆",
      singleError: "记忆操作失败",
      preparing: "正在准备更新记忆…",
      category: { key: "memory", format: (count) => `${count} 次记忆操作` },
      known: true,
    };
  }
  if (WEB_NAMES.has(key)) {
    return {
      kind: "web",
      label: "读取网页",
      singlePast: "读取了网页",
      singleRunning: "正在读取网页",
      singleError: "读取网页失败",
      preparing: "正在准备读取网页…",
      category: { key: "web", format: (count) => `${count} 次读取网页` },
      known: true,
    };
  }
  if (key === "browser" || key.startsWith("browser_")) {
    return {
      kind: "browser",
      label: "浏览器",
      singlePast: "操作了浏览器",
      singleRunning: "正在操作浏览器",
      singleError: "浏览器操作失败",
      preparing: "正在准备操作浏览器…",
      category: { key: "browser", format: (count) => `${count} 次浏览器操作` },
      known: true,
    };
  }
  if (COMPUTER_USE_NAMES.has(key)) {
    return {
      kind: "browser",
      label: "桌面操控",
      singlePast: "执行了桌面操控",
      singleRunning: "正在执行桌面操控",
      singleError: "桌面操控失败",
      preparing: "正在准备桌面操控…",
      category: { key: "computer_use", format: (count) => `${count} 次桌面操控` },
      known: true,
    };
  }
  if (key.startsWith("skill")) {
    return {
      kind: "skill",
      label: "技能",
      singlePast: "调用了技能",
      singleRunning: "正在调用技能",
      singleError: "技能调用失败",
      preparing: "正在准备调用技能…",
      category: { key: "skill", format: (count) => `${count} 次技能调用` },
      known: true,
    };
  }
  if (TODO_NAMES.has(key) || key.startsWith("todo_")) {
    return {
      kind: "todo",
      label: "待办",
      singlePast: "更新了待办",
      singleRunning: "正在更新待办",
      singleError: "待办操作失败",
      preparing: "正在准备更新待办…",
      category: { key: "todo", format: (count) => `${count} 次待办操作` },
      known: true,
    };
  }
  if (key === "delegate_task") {
    return {
      kind: "agent",
      label: "委派子任务",
      singlePast: "委派了子任务",
      singleRunning: "正在委派子任务",
      singleError: "委派子任务失败",
      preparing: "正在准备委派子任务…",
      category: { key: "agent", format: (count) => `${count} 次子任务委派` },
      known: true,
    };
  }
  if (AGENT_NAMES.has(key)) {
    return {
      kind: "agent",
      label: "智能体协作",
      singlePast: "发起了智能体协作",
      singleRunning: "正在进行智能体协作",
      singleError: "智能体协作失败",
      preparing: "正在准备智能体协作…",
      category: { key: "agent", format: (count) => `${count} 次智能体协作` },
      known: true,
    };
  }
  if (CRON_NAMES.has(key) || key.startsWith("cron_")) {
    return {
      kind: "generic",
      label: "定时任务",
      singlePast: "操作了定时任务",
      singleRunning: "正在操作定时任务",
      singleError: "定时任务操作失败",
      preparing: "正在准备操作定时任务…",
      category: { key: "cron", format: (count) => `${count} 次定时任务操作` },
      known: true,
    };
  }
  if (key === "vision_analyze") {
    return {
      kind: "generic",
      label: "图片分析",
      singlePast: "分析了图片",
      singleRunning: "正在分析图片",
      singleError: "图片分析失败",
      preparing: "正在准备分析图片…",
      category: { key: "vision", format: (count) => `${count} 次图片分析` },
      known: true,
    };
  }
  if (key === "image_generate") {
    return {
      kind: "generic",
      label: "生成图片",
      singlePast: "生成了图片",
      singleRunning: "正在生成图片",
      singleError: "生成图片失败",
      preparing: "正在准备生成图片…",
      category: { key: "image", format: (count) => `${count} 次图片生成` },
      known: true,
    };
  }
  if (key === "text_to_speech") {
    return {
      kind: "generic",
      label: "语音合成",
      singlePast: "合成了语音",
      singleRunning: "正在合成语音",
      singleError: "语音合成失败",
      preparing: "正在准备语音合成…",
      category: { key: "tts", format: (count) => `${count} 次语音合成` },
      known: true,
    };
  }
  if (key === "clarify") {
    return {
      kind: "generic",
      label: "发起确认",
      singlePast: "发起了确认提问",
      singleRunning: "正在发起确认",
      singleError: "发起确认失败",
      preparing: "正在准备发起确认…",
      category: { key: "clarify", format: (count) => `${count} 次确认提问` },
      known: true,
    };
  }
  if (key === "publish_artifact") {
    return {
      kind: "generic",
      label: "发布产物",
      singlePast: "发布了产物",
      singleRunning: "正在发布产物",
      singleError: "发布产物失败",
      preparing: "正在准备发布产物…",
      category: { key: "artifact", format: (count) => `${count} 次发布产物` },
      known: true,
    };
  }
  if (key.startsWith("kanban_")) {
    return {
      kind: "generic",
      label: "看板操作",
      singlePast: "操作了看板",
      singleRunning: "正在操作看板",
      singleError: "看板操作失败",
      preparing: "正在准备看板操作…",
      category: { key: "kanban", format: (count) => `${count} 次看板操作` },
      known: true,
    };
  }
  if (key.startsWith("mcp_")) {
    const rest = fallbackToolDisplayName(rawName.trim().slice(4));
    const label = rest && rest !== "工具" ? `MCP · ${rest}` : "MCP 工具";
    return {
      kind: "generic",
      label,
      singlePast: `调用了 ${label}`,
      singleRunning: `正在调用 ${label}`,
      singleError: `${label} 失败`,
      preparing: `正在准备调用 ${label}…`,
      category: { key: "mcp", format: (count) => `${count} 次 MCP 调用` },
      known: true,
    };
  }

  const display = fallbackToolDisplayName(rawName);
  return {
    kind: "generic",
    label: display,
    singlePast: `使用了 ${display}`,
    singleRunning: `正在运行 ${display}`,
    singleError: `${display} 失败`,
    preparing: display === "工具" ? "正在准备调用工具…" : `正在准备调用 ${display}…`,
    known: false,
  };
}

export function toolSemanticMeta(name: string): ToolSemanticMeta {
  const entry = lookupToolCatalog(name);
  return { kind: entry.kind, label: entry.label };
}

export function toolDisplayLabel(name: string): string {
  return lookupToolCatalog(name).label;
}

export function toolPreparingLabel(name: string): string {
  if (!name.trim()) return "正在准备调用工具…";
  return lookupToolCatalog(name).preparing;
}

const TOOL_ARG_LABELS: Readonly<Record<string, string>> = {
  goal: "任务目标",
  task: "任务",
  tasks: "任务列表",
  toolsets: "工具集",
  schedule: "计划",
  prompt: "提示词",
  question: "问题",
  questions: "问题列表",
  choices: "选项",
  options: "选项",
  name: "名称",
  title: "标题",
  description: "说明",
  action: "操作",
  target: "目标",
  path: "路径",
  url: "链接",
  image_url: "图片地址",
  model: "模型",
  voice: "音色",
  text: "内容",
  content: "内容",
  status: "状态",
  priority: "优先级",
  kind: "类型",
  category: "分类",
  context: "上下文",
  reason: "原因",
  timeout: "超时时间",
  limit: "数量上限",
  query: "查询",
  page: "主题页",
  entries: "条目",
  aliases: "别名",
  facts: "事实",
  replaces: "替换条目",
  format: "格式",
  size: "尺寸",
};

export function localizeToolArgKey(key: string): string {
  return TOOL_ARG_LABELS[key.trim().toLowerCase()] ?? key;
}

/** Localize Core `tui_gateway/tool_progress.py` English summary/truncation phrases for display. */
export function localizeToolProgressSummary(text: string): string {
  if (!text) return text;
  let result = text;
  result = result.replace(
    /\bDid\s+(\d+)\s+search(?:es)?\s+in\s+([\d.]+)s\b/gi,
    (_, count, secs) => `完成 ${count} 次搜索（${secs} 秒）`,
  );
  result = result.replace(
    /\bExtracted\s+(\d+)\s+page(?:s)?\s+in\s+([\d.]+)s\b/gi,
    (_, count, secs) => `抓取 ${count} 个网页（${secs} 秒）`,
  );
  result = result.replace(
    /\[showing verbose tail;\s*omitted\s+(\d+)\s+lines?\s*\/\s*(\d+)\s+chars?\]/gi,
    (_, lines, chars) => `[仅显示末尾详细输出，已省略 ${lines} 行 / ${chars} 字符]`,
  );
  return result;
}
