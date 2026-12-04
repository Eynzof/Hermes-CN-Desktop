import { describe, expect, it } from "vitest";
import { describeTool, stepText, thoughtLine } from "./describe";
import { countKinds, listNames, splitTurns, summarizeGroup, summarizeTurn } from "./summary";
import { kindOf } from "./tool-kind";
import type { ActivityEvent, GroupRow, ToolEvent } from "./types";

let seq = 0;
function tool(name: string, args: unknown, extra: Partial<ToolEvent> = {}): ToolEvent {
  seq += 1;
  return { kind: "tool", id: `t${seq}`, at: seq * 1000, name, args, status: "ok", ...extra };
}
function step(event: ToolEvent): GroupRow {
  return { type: "step", event, kind: kindOf(event.name), children: [] };
}
function thought(text: string): GroupRow {
  seq += 1;
  return { type: "thought", event: { kind: "reasoning", id: `r${seq}`, at: seq * 1000, text } };
}

describe("describeTool", () => {
  it("命令写命令行本身（跳过 cd），后台命令加标记", () => {
    expect(describeTool(tool("terminal", { command: "cd ~/app && pnpm check" }))).toBe("运行 pnpm check");
    expect(describeTool(tool("terminal", { command: "pnpm dev", background: true }))).toBe("运行 pnpm dev（后台）");
  });

  it("有 description 时直接用它", () => {
    expect(describeTool(tool("terminal", { command: "docker logs x", description: "Check deko logs" }))).toBe("Check deko logs");
    expect(describeTool(tool("terminal", { command: "ls" }, { description: "列出目录\n第二行不要" }))).toBe("列出目录");
  });

  it("各类工具的说法", () => {
    expect(describeTool(tool("read_file", { path: "src/theme/index.ts" }))).toBe("读取 index.ts");
    expect(describeTool(tool("write_file", { path: "/a/README.md", content: "x" }))).toBe("写入 README.md");
    expect(describeTool(tool("patch", { path: "a/b.ts", old_string: "a", new_string: "b" }))).toBe("编辑 b.ts");
    expect(describeTool(tool("patch", { mode: "patch", patch: "*** Begin Patch\n*** Update File: src/x.py\n@@\n-a\n+b\n*** End Patch" }))).toBe("编辑 x.py");
    expect(describeTool(tool("search_files", { pattern: "TODO", path: "src" }))).toBe("搜索 TODO");
    expect(describeTool(tool("search_files", { pattern: "*.ts", target: "files" }))).toBe("查找文件 *.ts");
    expect(describeTool(tool("web_search", { query: "vite 6 migration" }))).toBe("搜索网页 vite 6 migration");
    expect(describeTool(tool("web_extract", { urls: ["https://vite.dev/guide", "https://x.org"] }))).toBe("读取网页 vite.dev 等 2 个");
    expect(describeTool(tool("browser_navigate", { url: "https://example.com/a" }))).toBe("打开网页 example.com");
    expect(describeTool(tool("execute_code", { code: "import os\nprint(os.getcwd())" }))).toBe("执行代码 print(os.getcwd())");
    expect(describeTool(tool("delegate_task", { goal: "检查配置\n细节" }))).toBe("派出子 agent 检查配置");
    expect(describeTool(tool("delegate_task", { tasks: [{ goal: "a" }, { goal: "b" }] }))).toBe("派出 2 个子 agent");
    expect(describeTool(tool("skill_view", { name: "pdf" }))).toBe("查看技能 pdf");
    expect(describeTool(tool("memory", { operations: [], target: "user" }))).toBe("更新用户画像");
    expect(describeTool(tool("todo", { todos: [{ content: "a", status: "completed" }, { content: "b", status: "pending" }] }))).toBe("更新待办 1/2");
    expect(describeTool(tool("clarify", { questions: [{ question: "要升级吗？", choices: [] }] }))).toBe("向你提问 要升级吗？");
    expect(describeTool(tool("process_manage", { action: "wait", session_id: "p1" }))).toBe("等待后台进程");
    expect(describeTool(tool("vision_analyze", { image_url: "/tmp/shot.png", question: "?" }))).toBe("查看图片 shot.png");
    expect(describeTool(tool("mcp__github__create_issue", {}))).toBe("create issue（github）");
  });

  it("批量调用说第一个，并注明一共几个", () => {
    expect(describeTool(tool("tool_call", { calls: [{ name: "read_file", arguments: { path: "a.ts" } }, { name: "read_file", arguments: { path: "b.ts" } }] }))).toBe("读取 a.ts 等 2 个调用");
  });

  it("stepText 不重复行首的类别词", () => {
    expect(stepText(tool("terminal", { command: "pnpm check" }))).toBe("pnpm check");
    expect(stepText(tool("read_file", { path: "a/b.ts" }))).toBe("b.ts");
    expect(stepText(tool("write_file", { path: "a/b.ts", content: "" }))).toBe("写入 b.ts");
    expect(stepText(tool("web_search", { query: "q" }))).toBe("搜索网页 q");
  });

  it("thoughtLine 取第一行并去掉 Markdown 标记", () => {
    expect(thoughtLine("\n## **缺了** `colors` 模块\n后面")).toBe("缺了 colors 模块");
    expect(thoughtLine("- 第一步")).toBe("第一步");
  });
});

describe("summarizeGroup（规格 §2.3 的语法）", () => {
  it("多类：按出现顺序，用「、」连接，最后接「· 共 N 项」", () => {
    const rows = [
      step(tool("read_file", { path: "src/a.ts" })),
      step(tool("read_file", { path: "src/b.ts" })),
      step(tool("terminal", { command: "pnpm check" })),
      step(tool("read_file", { path: "lib/c.ts" })),
      step(tool("terminal", { command: "pnpm build" })),
    ];
    expect(summarizeGroup(rows)).toBe("读取 3 个文件（a.ts、b.ts 等）、运行 2 条命令 · 共 5 项");
  });

  it("括号里 1 个写（a），2 个写（a、b）", () => {
    expect(summarizeGroup([step(tool("patch", { path: "db.ts" })), step(tool("terminal", { command: "x" }))])).toBe(
      "编辑 1 个文件（db.ts）、运行 1 条命令 · 共 2 项",
    );
    expect(
      summarizeGroup([step(tool("patch", { path: "db.ts" })), step(tool("write_file", { path: "t/archive.test.ts", content: "" }))]),
    ).toBe("编辑 2 个文件（db.ts、archive.test.ts） · 共 2 项");
  });

  it("同一个文件读两次只算一个文件，但每次调用都算一项", () => {
    const rows = [step(tool("read_file", { path: "a.ts", offset: 1 })), step(tool("read_file", { path: "a.ts", offset: 80 }))];
    expect(summarizeGroup(rows)).toBe("读取 1 个文件（a.ts） · 共 2 项");
  });

  it("只有一条时不写计数，直接写那一条", () => {
    expect(summarizeGroup([step(tool("terminal", { command: "docker logs", description: "Check deko logs" }))])).toBe("Check deko logs");
  });

  it("一条调用加思考：写那一条，再写共几项", () => {
    expect(summarizeGroup([thought("想一想"), step(tool("terminal", { command: "ls" }))])).toBe("运行 ls · 共 2 项");
  });

  it("只有思考：思考：一句话", () => {
    expect(summarizeGroup([thought("**先**看看报错")])).toBe("思考：先看看报错");
    expect(summarizeGroup([thought("a"), thought("b")])).toBe("思考：a · 共 2 项");
  });

  it("其他工具、搜索、子 agent 的短语，「其他」放最后", () => {
    const rows = [
      step(tool("web_search", { query: "a" })),
      step(tool("search_files", { pattern: "b" })),
      step(tool("delegate_task", { goal: "c" })),
      step(tool("image_generate", { prompt: "d" })),
      step(tool("web_extract", { urls: ["https://a.com"] })),
    ];
    expect(summarizeGroup(rows)).toBe("搜索 2 次、派出 1 个子 agent、访问 1 个网页、其他 1 项 · 共 5 项");
  });

  it("批量调用里的每个调用各算一次", () => {
    const counts = countKinds([
      tool("tool_call", { calls: [{ name: "read_file", arguments: { path: "a.ts" } }, { name: "terminal", arguments: { command: "ls" } }] }),
    ]);
    expect(counts).toEqual([
      { kind: "read", n: 1, names: ["a.ts"] },
      { kind: "command", n: 1, names: [] },
    ]);
  });

  it("listNames", () => {
    expect(listNames(["a"])).toBe("a");
    expect(listNames(["a", "b"])).toBe("a、b");
    expect(listNames(["a", "b", "c"])).toBe("a、b 等");
  });
});

describe("summarizeTurn / splitTurns", () => {
  const events: ActivityEvent[] = [
    { kind: "user", id: "u1", at: 0, text: "hi" },
    { kind: "tool", id: "a", at: 1000, name: "terminal", args: { command: "x" }, status: "ok", durationMs: 2000 },
    { kind: "tool", id: "b", at: 4000, name: "patch", args: { path: "a.ts" }, status: "ok" },
    { kind: "tool", id: "c", at: 5000, name: "terminal", args: { command: "y" }, status: "ok", durationMs: 1000, parentId: "z" },
    { kind: "user", id: "steer", at: 6000, text: "顺便…", steer: true },
    { kind: "tool", id: "d", at: 7000, name: "terminal", args: { command: "z" }, status: "ok", durationMs: 126_000 },
    { kind: "assistant_text", id: "f", at: 133_000, text: "done", final: true },
    { kind: "user", id: "u2", at: 200_000, text: "again" },
  ];

  it("steer 不开新回合", () => {
    const turns = splitTurns(events);
    expect(turns.map((t) => t.map((e) => e.id))).toEqual([["u1", "a", "b", "c", "steer", "d", "f"], ["u2"]]);
  });

  it("用时 + 做了什么，子 agent 内部调用不计", () => {
    const [first] = splitTurns(events);
    expect(summarizeTurn(first)).toEqual({ durationMs: 133_000, text: "用时 2 分 13 秒 · 运行 2 条命令、编辑 1 个文件" });
  });

  it("空回合", () => {
    expect(summarizeTurn([])).toEqual({ durationMs: null, text: "" });
    expect(summarizeTurn([{ kind: "user", id: "u", at: 0, text: "x" }])).toEqual({ durationMs: null, text: "" });
  });
});
