// 一步调用按「它是什么」读成可渲染的片段（规格 §2.3，参考 still.fail tool-step.ts
// 重新实现）：命令是 sh 代码块，改文件是 diff，写文件是带语言的代码，待办是清单，
// 读文件是 `path · a–b 行`，其余字段一行一个，长 JSON 读成字段。
// 结果按 Hermes Core 的返回形状读：terminal 的 {output, exit_code}、read_file 的
// `N|text` 行、patch 的 unified diff、search_files 的 matches_text……

import { jsonPreview } from "./json-shorten";
import { isRecord, num, parseJson, str, stripAnsi, unwrapUntrusted, type Args } from "./args";
import { filePathOf } from "./describe";
import { kindOf, resolveTool, toolBaseName } from "./tool-kind";
import type { ToolEvent } from "./types";

export type DiffMark = " " | "+" | "-" | "@";

export interface DiffRow {
  mark: DiffMark;
  text: string;
}

export type ChecklistStatus = "done" | "active" | "pending" | "cancelled";

export type ToolPart =
  /** 代码（命令、写入/读到的文件内容）；startLine 是第一行的行号。 */
  /** full：剪短显示时复制用的完整原文。 */
  | { kind: "code"; text: string; lang?: string; startLine?: number; full?: string }
  /** 文件路径和附注（`12–40 行`、`全部替换`）。 */
  | { kind: "path"; path: string; extra?: string }
  | { kind: "diff"; rows: DiffRow[] }
  /** 主体旁边的小事实：`目录 ~/app`、`后台运行`、`退出码 1`。 */
  | { kind: "facts"; items: { key: string; value?: string }[] }
  | { kind: "checklist"; items: { text: string; status: ChecklistStatus }[] }
  /** 字段一行一个：短的同行，长文本成块，嵌套数据是 JSON。 */
  | { kind: "fields"; rows: { key: string; value: string; form: "short" | "long" | "json"; full?: string }[] }
  /** 它问的那一件事（搜索词、网址），单独一行。 */
  | { kind: "lead"; text: string }
  | { kind: "markdown"; text: string }
  /** 程序输出；failed 时用红底。 */
  | { kind: "output"; text: string; failed?: boolean }
  | { kind: "none"; text: string };

const LANG_BY_EXT: Record<string, string> = {
  ts: "ts", tsx: "tsx", mts: "ts", cts: "ts", js: "js", jsx: "jsx", mjs: "js", cjs: "js",
  py: "python", rb: "ruby", rs: "rust", go: "go", java: "java", kt: "kotlin", swift: "swift",
  c: "c", h: "c", cpp: "cpp", hpp: "cpp", cs: "csharp", php: "php",
  sh: "sh", bash: "sh", zsh: "sh", ps1: "powershell", bat: "bat",
  json: "json", jsonc: "json", yaml: "yaml", yml: "yaml", toml: "toml", ini: "ini", xml: "xml",
  html: "html", css: "css", scss: "scss", md: "markdown", sql: "sql", vue: "vue", svelte: "svelte",
};

/** 按扩展名猜语言；猜不到返回 undefined。 */
export function languageOf(path: string | null | undefined): string | undefined {
  const ext = /\.([A-Za-z0-9]+)$/.exec(path ?? "")?.[1]?.toLowerCase();
  return ext ? LANG_BY_EXT[ext] : undefined;
}

function lineCount(text: string): number {
  if (text === "") return 0;
  return text.replace(/\n$/, "").split("\n").length;
}

/** 旧文本 → 新文本：去掉两头相同的行，中间先删后加。 */
export function diffStrings(before: string, after: string): DiffRow[] {
  const a = before.split("\n");
  const b = after.split("\n");
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head += 1;
  let tail = 0;
  while (
    tail < a.length - head &&
    tail < b.length - head &&
    a[a.length - 1 - tail] === b[b.length - 1 - tail]
  ) {
    tail += 1;
  }
  return [
    ...a.slice(0, head).map((text): DiffRow => ({ mark: " ", text })),
    ...a.slice(head, a.length - tail).map((text): DiffRow => ({ mark: "-", text })),
    ...b.slice(head, b.length - tail).map((text): DiffRow => ({ mark: "+", text })),
    ...a.slice(a.length - tail).map((text): DiffRow => ({ mark: " ", text })),
  ];
}

/** unified diff（patch 工具返回的 `diff`）和 V4A 补丁（patch 的 mode=patch 输入）。 */
export function parseDiff(text: string): DiffRow[] {
  const rows: DiffRow[] = [];
  for (const line of text.replace(/\n$/, "").split("\n")) {
    if (/^\*\*\* (?:Begin|End) Patch/.test(line) || line.startsWith("\\ No newline")) continue;
    if (/^(?:---|\+\+\+) /.test(line) || line.startsWith("@@") || /^\*\*\* (?:Add|Update|Delete) File:|^\*\*\* Move to:/.test(line) || line.startsWith("diff --git")) {
      rows.push({ mark: "@", text: line });
    } else if (line.startsWith("+")) {
      rows.push({ mark: "+", text: line.slice(1) });
    } else if (line.startsWith("-")) {
      rows.push({ mark: "-", text: line.slice(1) });
    } else {
      rows.push({ mark: " ", text: line.startsWith(" ") ? line.slice(1) : line });
    }
  }
  return rows;
}

const FACT_KEYS: Record<string, string> = {
  workdir: "目录",
  cwd: "目录",
  timeout: "超时",
  background: "后台运行",
  pty: "交互终端",
  notify: "完成后通知",
  session_id: "会话",
  process_id: "进程",
  action: "操作",
  target: "对象",
  file_glob: "文件",
  path: "范围",
  limit: "最多",
  context: "上下文行",
  output_mode: "输出",
  toolsets: "工具集",
  file_path: "文件",
  pattern: "等待",
};

function factsOf(args: Args, skip: readonly string[]): ToolPart[] {
  const items: { key: string; value?: string }[] = [];
  for (const [key, value] of Object.entries(args)) {
    if (skip.includes(key) || value === null || value === undefined || value === false || value === "") continue;
    const label = FACT_KEYS[key] ?? key;
    if (value === true) items.push({ key: label });
    else if (typeof value === "number") items.push({ key: label, value: key === "timeout" ? `${value} 秒` : String(value) });
    else if (typeof value === "string" && !value.includes("\n") && value.length <= 120) items.push({ key: label, value });
    else if (Array.isArray(value) && value.every((v) => typeof v === "string")) items.push({ key: label, value: value.join("、") });
  }
  return items.length > 0 ? [{ kind: "facts", items }] : [];
}

/** 字段一行一个；长 JSON 不整块倒出来，而是拆成字段。 */
export function fieldsOf(args: Args, skip: readonly string[] = []): ToolPart {
  const rows = Object.entries(args)
    .filter(([key, value]) => !skip.includes(key) && value !== null && value !== undefined && value !== "")
    .map(([key, value]) => {
      if (typeof value === "string") {
        return { key, value, form: value.includes("\n") || value.length > 120 ? ("long" as const) : ("short" as const) };
      }
      if (typeof value === "object") {
        const { text, full } = jsonPreview(value);
        return { key, value: text, form: "json" as const, ...(full !== undefined ? { full } : {}) };
      }
      return { key, value: String(value), form: "short" as const };
    });
  if (rows.length === 0) return { kind: "none", text: "没有参数" };
  return { kind: "fields", rows };
}

function checklistStatus(status: string | undefined): ChecklistStatus {
  switch ((status ?? "").toLowerCase()) {
    case "completed":
    case "done":
      return "done";
    case "in_progress":
    case "active":
    case "running":
      return "active";
    case "cancelled":
    case "canceled":
      return "cancelled";
    default:
      return "pending";
  }
}

function rangeLabel(args: Args): string | undefined {
  const offset = num(args.offset);
  const limit = num(args.limit);
  if (offset !== undefined && limit !== undefined) return `${offset}–${offset + limit - 1} 行`;
  if (offset !== undefined) return `从第 ${offset} 行起`;
  if (limit !== undefined) return `前 ${limit} 行`;
  return undefined;
}

function questionsMarkdown(args: Args): string {
  const questions = Array.isArray(args.questions)
    ? args.questions.filter(isRecord)
    : [{ question: args.question, choices: args.choices }];
  return questions
    .map((q) => {
      const text = str(q.question) ?? str(q.text) ?? "";
      const choices = Array.isArray(q.choices)
        ? q.choices.map((c) => (typeof c === "string" ? c : isRecord(c) ? str(c.label) ?? str(c.text) ?? "" : "")).filter(Boolean)
        : [];
      return [text, ...choices.map((c) => `- ${c}`)].filter(Boolean).join("\n");
    })
    .filter(Boolean)
    .join("\n\n");
}

function callParts(name: string, args: Args | null, rawArgs: unknown, skipDescription: boolean): ToolPart[] {
  if (!args) {
    const raw = typeof rawArgs === "string" ? rawArgs.trim() : "";
    if (raw.startsWith("*** Begin Patch")) return [{ kind: "diff", rows: parseDiff(raw) }];
    return raw ? [{ kind: "code", text: raw }] : [];
  }
  const base = toolBaseName(name).toLowerCase();
  const kind = kindOf(name);
  const skip = skipDescription ? ["description"] : [];
  const file = filePathOf(name, args);

  // 命令
  const command = str(args.command) ?? str(args.cmd);
  if (kind === "command" && command !== undefined) {
    return [{ kind: "code", text: command, lang: "sh" }, ...factsOf(args, [...skip, "command", "cmd"])];
  }
  if (kind === "command") return factsOf(args, skip);

  // 改文件：old/new → diff；V4A 补丁 → diff；整文件写入 → 代码
  if (kind === "edit") {
    const oldText = str(args.old_string) ?? str(args.old_str) ?? str(args.old_text);
    const newText = str(args.new_string) ?? str(args.new_str) ?? str(args.new_text);
    if (oldText !== undefined && newText !== undefined) {
      const extra = args.replace_all === true ? "全部替换" : undefined;
      return [
        ...(file ? [{ kind: "path", path: file, ...(extra ? { extra } : {}) } as ToolPart] : []),
        { kind: "diff", rows: diffStrings(oldText, newText) },
      ];
    }
    const patch = str(args.patch) ?? str(args.input);
    if (patch !== undefined) return [{ kind: "diff", rows: parseDiff(patch) }];
    const content = str(args.content) ?? str(args.file_text);
    if (content !== undefined) {
      const lang = languageOf(file);
      return [
        ...(file ? [{ kind: "path", path: file, extra: `${lineCount(content)} 行` } as ToolPart] : []),
        { kind: "code", text: content, ...(lang ? { lang } : {}) },
      ];
    }
  }

  // 读文件
  if (kind === "read" && file) {
    const extra = base === "vision_analyze" ? undefined : rangeLabel(args);
    const question = str(args.question);
    return [
      { kind: "path", path: file, ...(extra ? { extra } : {}) },
      ...(question ? [{ kind: "markdown", text: question } as ToolPart] : []),
    ];
  }

  // 代码执行
  const code = str(args.code);
  if ((kind === "code" || base === "browser_exec") && code !== undefined) {
    const lang = str(args.language) ?? (base === "browser_exec" ? "js" : "python");
    return [{ kind: "code", text: code, lang }, ...factsOf(args, [...skip, "code", "language"])];
  }

  // 待办
  if (Array.isArray(args.todos) || Array.isArray(args.plan)) {
    const list = (Array.isArray(args.todos) ? args.todos : (args.plan as unknown[])).filter(isRecord);
    return [
      {
        kind: "checklist",
        items: list.map((t) => ({ text: str(t.content) ?? str(t.step) ?? str(t.text) ?? "", status: checklistStatus(str(t.status)) })),
      },
    ];
  }

  // 提问
  if (kind === "ask") {
    const text = questionsMarkdown(args);
    return text ? [{ kind: "markdown", text }] : [fieldsOf(args, skip)];
  }

  // 子 agent
  if (kind === "agent") {
    const tasks = Array.isArray(args.tasks) ? args.tasks.filter(isRecord) : [];
    if (tasks.length > 0) {
      const text = tasks.map((t, i) => `${i + 1}. ${str(t.goal) ?? str(t.prompt) ?? ""}`).join("\n");
      return [{ kind: "markdown", text }, ...factsOf(args, [...skip, "tasks"])];
    }
    const goal = str(args.goal) ?? str(args.prompt);
    const context = str(args.context);
    if (goal !== undefined) {
      return [
        { kind: "markdown", text: context ? `${goal}\n\n${context}` : goal },
        ...factsOf(args, [...skip, "goal", "prompt", "context"]),
      ];
    }
  }

  // 记忆：每个操作一行
  if (kind === "memory" && Array.isArray(args.operations)) {
    const rows = args.operations.filter(isRecord).map((op) => {
      const action = str(op.action) ?? "操作";
      const value = str(op.content) ?? str(op.new_text) ?? str(op.old_text) ?? JSON.stringify(op);
      return { key: action, value, form: value.length > 120 || value.includes("\n") ? ("long" as const) : ("short" as const) };
    });
    return [...factsOf(args, [...skip, "operations"]), { kind: "fields", rows }];
  }

  // 搜索、网址：主体单独一行，其余是小事实
  const urls = Array.isArray(args.urls) ? args.urls.filter((u): u is string => typeof u === "string") : [];
  if (urls.length > 0) return [...urls.map((text): ToolPart => ({ kind: "lead", text })), ...factsOf(args, [...skip, "urls"])];
  const lead = str(args.pattern) ?? str(args.query) ?? str(args.url) ?? (kind === "skill" ? str(args.name) : undefined);
  if (lead !== undefined) {
    const leadKey = args.pattern !== undefined ? "pattern" : args.query !== undefined ? "query" : args.url !== undefined ? "url" : "name";
    return [{ kind: "lead", text: lead }, ...factsOf(args, [...skip, leadKey])];
  }

  return [fieldsOf(args, skip)];
}

/** 调用这一侧：它要做什么。description 已作为行标题显示时不再重复。 */
export function toolCallParts(event: Pick<ToolEvent, "name" | "args" | "description">): ToolPart[] {
  const resolved = resolveTool(event.name, event.args);
  const saidAsTitle = Boolean(event.description ?? str(resolved.args?.description));
  const calls = [{ name: resolved.name, args: resolved.args }, ...resolved.batch];
  if (calls.length === 1) return callParts(resolved.name, resolved.args, event.args, saidAsTitle);
  // 批量调用：每个内层调用一段，前面标上工具名。
  return calls.flatMap((call) => [
    { kind: "lead", text: call.name } as ToolPart,
    ...callParts(call.name, call.args, undefined, saidAsTitle),
  ]);
}

/** read_file 的 `N|text` 行：去掉行号，记下第一行的行号。 */
export function readNumberedLines(content: string): { text: string; startLine?: number } {
  const lines = content.replace(/\n$/, "").split("\n");
  const numbered = /^\s*(\d+)[|→\t]/;
  let count = 0;
  while (count < lines.length && numbered.test(lines[count])) count += 1;
  if (count === 0 || count < lines.length * 0.8) return { text: content };
  const startLine = Number(numbered.exec(lines[0])?.[1]);
  const text = lines
    .map((line) => line.replace(numbered, ""))
    .join("\n");
  return { text, ...(Number.isFinite(startLine) ? { startLine } : {}) };
}

function commandResultParts(obj: Args, failed: boolean): ToolPart[] {
  const code = num(obj.exit_code);
  const seconds = num(obj.elapsed_seconds) ?? num(obj.duration_seconds);
  const facts: { key: string; value?: string }[] = [];
  if (code !== undefined && code !== 0) facts.push({ key: "退出码", value: String(code) });
  if (code === 124) facts.push({ key: "已超时" });
  if (seconds !== undefined) facts.push({ key: "用时", value: `${seconds} 秒` });
  const status = str(obj.status);
  if (status && status !== "completed" && status !== "exited") facts.push({ key: "状态", value: status });
  const output = stripAnsi(str(obj.output) ?? str(obj.stdout) ?? "");
  const error = str(obj.error) ?? str(obj.stderr);
  const red = failed || (code !== undefined && code !== 0);
  const parts: ToolPart[] = [];
  if (facts.length > 0) parts.push({ kind: "facts", items: facts });
  if (output.trim() !== "") parts.push({ kind: "output", text: output, ...(red ? { failed: true } : {}) });
  if (error && error.trim() !== "") parts.push({ kind: "output", text: stripAnsi(error), failed: true });
  if (output.trim() === "" && !error) parts.push({ kind: "none", text: "没有输出" });
  return parts;
}

/** 结果这一侧：它得到了什么。进行中（还没有结果）时返回空数组。 */
export function toolResultParts(event: Pick<ToolEvent, "name" | "args" | "status" | "result">): ToolPart[] {
  if (event.result === undefined) return [];
  const failed = event.status === "error";
  const text = unwrapUntrusted(event.result);
  if (text.trim() === "") return [{ kind: "none", text: "没有输出" }];
  const resolved = resolveTool(event.name, event.args);
  const kind = kindOf(resolved.name);
  const base = toolBaseName(resolved.name).toLowerCase();
  const file = filePathOf(resolved.name, resolved.args);
  const parsed = parseJson(text);

  if (!isRecord(parsed)) {
    if (parsed !== undefined) {
      const { text: shown, full } = jsonPreview(parsed);
      return [{ kind: "code", text: shown, lang: "json", ...(full !== undefined ? { full } : {}) }];
    }
    if (kind === "edit" && /^(?:---|\+\+\+|@@|diff --git)/m.test(text)) return [{ kind: "diff", rows: parseDiff(text) }];
    return [{ kind: "output", text: stripAnsi(text), ...(failed ? { failed: true } : {}) }];
  }
  const obj = parsed;
  const error = str(obj.error);

  if (kind === "command" && ("output" in obj || "exit_code" in obj || "stdout" in obj)) {
    return commandResultParts(obj, failed);
  }
  if (kind === "code" && ("output" in obj || "stdout" in obj || "result" in obj)) {
    const out = str(obj.output) ?? str(obj.stdout) ?? (obj.result !== undefined ? JSON.stringify(obj.result, null, 2) : "");
    return [
      ...(out.trim() ? [{ kind: "output", text: stripAnsi(out) } as ToolPart] : []),
      ...(error ? [{ kind: "output", text: error, failed: true } as ToolPart] : []),
      ...(!out.trim() && !error ? [{ kind: "none", text: "没有输出" } as ToolPart] : []),
    ];
  }
  if (kind === "read" && typeof obj.content === "string") {
    const { text: body, startLine } = readNumberedLines(obj.content);
    const lang = languageOf(file);
    const facts: { key: string; value?: string }[] = [];
    const total = num(obj.total_lines);
    if (total !== undefined) facts.push({ key: "共", value: `${total} 行` });
    if (obj.truncated === true) facts.push({ key: "已截断" });
    return [
      { kind: "code", text: body, ...(lang ? { lang } : {}), ...(startLine !== undefined ? { startLine } : {}) },
      ...(facts.length > 0 ? [{ kind: "facts", items: facts } as ToolPart] : []),
    ];
  }
  if (kind === "read" && obj.not_found === true) return [{ kind: "output", text: error ?? "文件不存在", failed: true }];
  if (kind === "read" && typeof obj.analysis === "string") return [{ kind: "markdown", text: obj.analysis }];
  if (kind === "edit") {
    const parts: ToolPart[] = [];
    const diff = str(obj.diff);
    if (diff && diff.trim() !== "") parts.push({ kind: "diff", rows: parseDiff(diff) });
    const bytes = num(obj.bytes_written);
    if (bytes !== undefined) parts.push({ kind: "facts", items: [{ key: "已写入", value: `${bytes} 字节` }] });
    if (error) parts.push({ kind: "output", text: error, failed: true });
    const lint = obj.lint;
    if (typeof lint === "string" && lint.trim() !== "") parts.push({ kind: "output", text: lint });
    if (parts.length > 0) return parts;
  }
  if (kind === "plan") {
    // 清单本身在调用那边已经画出来了，结果只给一行计数。
    const facts = planFacts(obj);
    if (facts.length > 0) return [{ kind: "facts", items: facts }];
  }
  if (base === "search_files" && ("matches_text" in obj || "files" in obj || "total_count" in obj)) {
    const total = num(obj.total_count);
    const files = Array.isArray(obj.files) ? obj.files.filter((f): f is string => typeof f === "string") : [];
    const matches = str(obj.matches_text) ?? "";
    const facts: { key: string; value?: string }[] = [];
    if (total !== undefined) facts.push({ key: files.length > 0 ? "找到文件" : "匹配", value: `${total} 处` });
    if (obj.truncated === true) facts.push({ key: "已截断" });
    const body = matches.trim() !== "" ? matches : files.join("\n");
    return [
      ...(facts.length > 0 ? [{ kind: "facts", items: facts } as ToolPart] : []),
      body.trim() !== "" ? { kind: "output", text: body } : { kind: "none", text: "没有匹配" },
    ];
  }
  if (error && (failed || obj.success === false)) {
    return [{ kind: "output", text: error, failed: true }, ...restFields(obj, ["error", "success"])];
  }
  return [fieldsOf(obj)];
}

const PLAN_COUNT_LABEL: Record<string, string> = {
  total: "共",
  todos: "共",
  completed: "完成",
  in_progress: "进行中",
  pending: "待办",
  cancelled: "已取消",
};

function planFacts(obj: Args): { key: string; value?: string }[] {
  const source = isRecord(obj.summary) ? obj.summary : obj;
  const facts = Object.entries(source)
    .filter(([key, value]) => PLAN_COUNT_LABEL[key] !== undefined && typeof value === "number")
    .map(([key, value]) => ({ key: PLAN_COUNT_LABEL[key], value: `${value as number} 项` }));
  if (facts.length > 0 || !Array.isArray(obj.todos)) return facts;
  const items = obj.todos.filter(isRecord);
  const done = items.filter((item) => checklistStatus(str(item.status)) === "done").length;
  return [
    { key: "共", value: `${items.length} 项` },
    { key: "完成", value: `${done} 项` },
  ];
}

function restFields(obj: Args, skip: string[]): ToolPart[] {
  const rest = Object.keys(obj).filter((k) => !skip.includes(k));
  return rest.length > 0 ? [fieldsOf(obj, skip)] : [];
}

/** 长文本的预览：前 max 行，以及还藏着几行（「展开 · 还有 N 行」）。 */
export function previewLines(text: string, max: number): { shown: string; hidden: number } {
  const lines = text.replace(/\n$/, "").split("\n");
  if (lines.length <= max) return { shown: lines.join("\n"), hidden: 0 };
  return { shown: lines.slice(0, max).join("\n"), hidden: lines.length - max };
}
