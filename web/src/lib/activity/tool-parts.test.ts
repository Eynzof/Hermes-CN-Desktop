import { describe, expect, it } from "vitest";
import { codingSession } from "./__fixtures__/sessions";
import {
  diffStrings,
  languageOf,
  parseDiff,
  previewLines,
  readNumberedLines,
  toolCallParts,
  toolResultParts,
} from "./tool-parts";
import type { ToolEvent } from "./types";

const byId = (id: string) => codingSession.find((e): e is ToolEvent => e.kind === "tool" && e.id === id)!;

function tool(name: string, args: unknown, extra: Partial<ToolEvent> = {}): ToolEvent {
  return { kind: "tool", id: "x", at: 0, name, args, status: "ok", ...extra };
}

describe("toolCallParts", () => {
  it("命令 → sh 代码块，加目录和超时", () => {
    expect(toolCallParts(byId("t7"))).toEqual([
      { kind: "code", text: "pnpm build", lang: "sh" },
      { kind: "facts", items: [{ key: "目录", value: "~/work/docs-site" }, { key: "超时", value: "300 秒" }] },
    ]);
  });

  it("description 已当标题时不重复列出", () => {
    const parts = toolCallParts(tool("terminal", { command: "ls", description: "列出目录", background: true }));
    expect(parts).toEqual([
      { kind: "code", text: "ls", lang: "sh" },
      { kind: "facts", items: [{ key: "后台运行" }] },
    ]);
  });

  it("读文件 → path · a–b 行", () => {
    expect(toolCallParts(byId("t3"))).toEqual([{ kind: "path", path: "src/theme/index.ts", extra: "1–40 行" }]);
    expect(toolCallParts(tool("read_file", { path: "a.ts", offset: 100 }))).toEqual([{ kind: "path", path: "a.ts", extra: "从第 100 行起" }]);
    expect(toolCallParts(tool("read_file", { path: "a.ts" }))).toEqual([{ kind: "path", path: "a.ts" }]);
  });

  it("patch（替换模式）→ 路径 + diff", () => {
    expect(toolCallParts(byId("t5"))).toEqual([
      { kind: "path", path: "src/theme/index.ts" },
      {
        kind: "diff",
        rows: [
          { mark: "-", text: "export * from './colors'" },
          { mark: "+", text: "export * from './colors.legacy'" },
        ],
      },
    ]);
    const all = toolCallParts(tool("patch", { path: "a.ts", old_string: "x", new_string: "y", replace_all: true }));
    expect(all[0]).toEqual({ kind: "path", path: "a.ts", extra: "全部替换" });
  });

  it("patch（V4A 补丁模式）→ diff，文件头作为 @ 行", () => {
    const patch = "*** Begin Patch\n*** Update File: src/x.py\n@@ def f():\n-    return 1\n+    return 2\n     pass\n*** End Patch";
    expect(toolCallParts(tool("patch", { mode: "patch", patch }))).toEqual([
      {
        kind: "diff",
        rows: [
          { mark: "@", text: "*** Update File: src/x.py" },
          { mark: "@", text: "@@ def f():" },
          { mark: "-", text: "    return 1" },
          { mark: "+", text: "    return 2" },
          { mark: " ", text: "    pass" },
        ],
      },
    ]);
  });

  it("写文件 → 路径（行数）+ 带语言的代码", () => {
    const parts = toolCallParts(byId("t6"));
    expect(parts[0]).toEqual({ kind: "path", path: "src/theme/README.md", extra: "4 行" });
    expect(parts[1]).toMatchObject({ kind: "code", lang: "markdown" });
  });

  it("待办 → 清单", () => {
    expect(toolCallParts(byId("t8"))).toEqual([
      {
        kind: "checklist",
        items: [
          { text: "修复 theme 入口导出", status: "done" },
          { text: "跑 pnpm check", status: "active" },
          { text: "补一段 theme 说明", status: "done" },
        ],
      },
    ]);
  });

  it("搜索 → 关键词单独一行，其余是小事实", () => {
    expect(toolCallParts(byId("t2"))).toEqual([
      { kind: "lead", text: "colors*" },
      { kind: "facts", items: [{ key: "范围", value: "src/theme" }, { key: "对象", value: "files" }] },
    ]);
    expect(toolCallParts(byId("t11"))).toEqual([{ kind: "lead", text: "https://vite.dev/guide/migration" }]);
  });

  it("提问 → 问题和选项", () => {
    expect(toolCallParts(byId("t13"))).toEqual([{ kind: "markdown", text: "要不要现在就升级到 Vite 6？\n- 现在升级\n- 先不升级" }]);
  });

  it("子 agent → 目标和上下文，工具集是小事实", () => {
    expect(toolCallParts(byId("t12"))).toEqual([
      { kind: "markdown", text: "对照 Vite 6 迁移指南检查 docs-site 的 vite.config.ts 和插件\n\n只读检查，不要改文件。列出受影响的配置项。" },
      { kind: "facts", items: [{ key: "工具集", value: "file、terminal" }] },
    ]);
  });

  it("代码执行 → 带语言的代码", () => {
    expect(toolCallParts(tool("execute_code", { code: "print(1)" }))).toEqual([{ kind: "code", text: "print(1)", lang: "python" }]);
    expect(toolCallParts(tool("browser_exec", { code: "document.title", session: "s1" }))).toEqual([
      { kind: "code", text: "document.title", lang: "js" },
      { kind: "facts", items: [{ key: "session", value: "s1" }] },
    ]);
  });

  it("其余工具：字段一行一个，长文本成块，嵌套数据是 JSON", () => {
    const parts = toolCallParts(tool("image_generate", { prompt: "猫", size: "1024x1024", options: { n: 2 }, notes: "a\nb" }));
    expect(parts).toEqual([
      {
        kind: "fields",
        rows: [
          { key: "prompt", value: "猫", form: "short" },
          { key: "size", value: "1024x1024", form: "short" },
          { key: "options", value: '{\n  "n": 2\n}', form: "json" },
          { key: "notes", value: "a\nb", form: "long" },
        ],
      },
    ]);
    expect(toolCallParts(tool("noop", {}))).toEqual([{ kind: "none", text: "没有参数" }]);
  });

  it("参数不是 JSON 时原样显示；截断的 JSON 尽量读", () => {
    expect(toolCallParts(tool("custom", "free text args"))).toEqual([{ kind: "code", text: "free text args" }]);
    expect(toolCallParts(tool("terminal", '{"command":"pnpm te'))).toEqual([{ kind: "code", text: "pnpm te…", lang: "sh" }]);
  });

  it("批量调用：每个内层调用一段，前面标工具名", () => {
    const parts = toolCallParts(tool("tool_call", { calls: [{ name: "terminal", arguments: { command: "a" } }, { name: "read_file", arguments: { path: "b.ts" } }] }));
    expect(parts).toEqual([
      { kind: "lead", text: "terminal" },
      { kind: "code", text: "a", lang: "sh" },
      { kind: "lead", text: "read_file" },
      { kind: "path", path: "b.ts" },
    ]);
  });
});

describe("toolResultParts", () => {
  it("还没结果（进行中）时为空", () => {
    expect(toolResultParts(tool("terminal", { command: "x" }, { status: "running" }))).toEqual([]);
  });

  it("命令失败：退出码 + 红色输出", () => {
    const parts = toolResultParts(byId("t1"));
    expect(parts[0]).toEqual({ kind: "facts", items: [{ key: "退出码", value: "1" }, { key: "用时", value: "8.2 秒" }] });
    expect(parts[1]).toMatchObject({ kind: "output", failed: true });
    expect(parts).toHaveLength(2);
  });

  it("命令成功：去掉 ANSI 颜色", () => {
    const parts = toolResultParts(byId("t7"));
    expect(parts[1]).toEqual({
      kind: "output",
      text: "> docs-site@1.4.0 build\n> vite build\n\n✓ 214 modules transformed.\n✓ built in 12.4s",
    });
  });

  it("命令超时（124）单独说明", () => {
    const parts = toolResultParts(tool("terminal", { command: "x" }, { result: JSON.stringify({ output: "", exit_code: 124, error: "timed out" }) }));
    expect(parts).toEqual([
      { kind: "facts", items: [{ key: "退出码", value: "124" }, { key: "已超时" }] },
      { kind: "output", text: "timed out", failed: true },
    ]);
  });

  it("读文件：去掉 `N|` 行号，记下起始行号，按扩展名标语言", () => {
    expect(toolResultParts(byId("t3"))).toEqual([
      { kind: "code", text: "export * from './colors'\nexport * from './spacing'\nexport * from './type-scale'", lang: "ts", startLine: 1 },
      { kind: "facts", items: [{ key: "共", value: "3 行" }] },
    ]);
  });

  it("patch 结果的 unified diff", () => {
    const parts = toolResultParts(byId("t5"));
    expect(parts[0]).toEqual({
      kind: "diff",
      rows: [
        { mark: "@", text: "--- a/src/theme/index.ts" },
        { mark: "@", text: "+++ b/src/theme/index.ts" },
        { mark: "@", text: "@@ -1,3 +1,3 @@" },
        { mark: "-", text: "export * from './colors'" },
        { mark: "+", text: "export * from './colors.legacy'" },
        { mark: " ", text: "export * from './spacing'" },
        { mark: " ", text: "export * from './type-scale'" },
      ],
    });
  });

  it("写文件结果：写入字节数", () => {
    expect(toolResultParts(byId("t6"))).toEqual([{ kind: "facts", items: [{ key: "已写入", value: "132 字节" }] }]);
  });

  it("搜索结果：命中数 + 文件列表", () => {
    expect(toolResultParts(byId("t2"))).toEqual([
      { kind: "facts", items: [{ key: "找到文件", value: "2 处" }] },
      { kind: "output", text: "src/theme/colors.legacy.ts\nsrc/theme/index.ts" },
    ]);
  });

  it("网页结果：去掉不可信外壳后按文本显示", () => {
    expect(toolResultParts(byId("t10"))).toEqual([
      { kind: "output", text: "1. Migration from v5 — vite.dev/guide/migration\n2. Vite 6.0 is out! — vite.dev/blog/announcing-vite6" },
    ]);
  });

  it("失败的 JSON 结果：错误红色在前，其余字段在后", () => {
    expect(toolResultParts(tool("skill_manage", {}, { status: "error", result: JSON.stringify({ success: false, error: "no such skill", failed_index: 0 }) }))).toEqual([
      { kind: "output", text: "no such skill", failed: true },
      { kind: "fields", rows: [{ key: "failed_index", value: "0", form: "short" }] },
    ]);
  });

  it("长 JSON 结果读成字段", () => {
    const parts = toolResultParts(byId("t12"));
    expect(parts).toEqual([{ kind: "fields", rows: [{ key: "summary", value: "受影响 1 项：resolve.conditions 默认值变化；其余插件兼容。", form: "short" }] }]);
  });

  it("空结果和纯文本结果", () => {
    expect(toolResultParts(tool("x", {}, { result: "  " }))).toEqual([{ kind: "none", text: "没有输出" }]);
    expect(toolResultParts(tool("x", {}, { result: "boom", status: "error" }))).toEqual([{ kind: "output", text: "boom", failed: true }]);
    expect(toolResultParts(tool("x", {}, { result: "[1,2]" }))).toEqual([{ kind: "code", text: "[\n  1,\n  2\n]", lang: "json" }]);
  });
});

describe("result shapes added for §2.3", () => {
  it("shows todo results as counts instead of raw fields", () => {
    const event = codingSession.find((e): e is ToolEvent => e.kind === "tool" && e.id === "t8")!;
    expect(toolResultParts(event)).toEqual([
      { kind: "facts", items: [{ key: "共", value: "3 项" }, { key: "完成", value: "2 项" }] },
    ]);
    const listed = toolResultParts({
      name: "todo",
      args: {},
      status: "ok",
      result: JSON.stringify({ todos: [{ content: "a", status: "completed" }, { content: "b", status: "pending" }] }),
    });
    expect(listed).toEqual([
      { kind: "facts", items: [{ key: "共", value: "2 项" }, { key: "完成", value: "1 项" }] },
    ]);
  });

  it("shortens long JSON results and keeps the full text for copying", () => {
    const rows = Array.from({ length: 30 }, (_, i) => ({ id: i }));
    const [part] = toolResultParts({ name: "mcp_db_query", args: {}, status: "ok", result: JSON.stringify(rows) });
    expect(part).toMatchObject({ kind: "code", lang: "json" });
    if (part.kind !== "code") throw new Error("expected code");
    expect(part.text).toContain("… 还有 10 项");
    expect(part.full).toBe(JSON.stringify(rows, null, 2));
  });

  it("shortens nested JSON fields with the full value kept", () => {
    const [part] = toolResultParts({
      name: "mcp_api_call",
      args: {},
      status: "ok",
      result: JSON.stringify({ data: { items: Array.from({ length: 25 }, (_, i) => i) } }),
    });
    if (part.kind !== "fields") throw new Error("expected fields");
    expect(part.rows[0]).toMatchObject({ key: "data", form: "json" });
    expect(part.rows[0].value).toContain("… 还有 5 项");
    expect(part.rows[0].full).toContain('"items"');
  });
});

describe("helpers", () => {
  it("diffStrings 保留两头相同的行作为上下文", () => {
    expect(diffStrings("a\nb\nc", "a\nB\nc")).toEqual([
      { mark: " ", text: "a" },
      { mark: "-", text: "b" },
      { mark: "+", text: "B" },
      { mark: " ", text: "c" },
    ]);
  });

  it("parseDiff 跳过 `\\ No newline` 和补丁首尾标记", () => {
    expect(parseDiff("-a\n\\ No newline at end of file\n+b\n")).toEqual([
      { mark: "-", text: "a" },
      { mark: "+", text: "b" },
    ]);
  });

  it("readNumberedLines：大部分行带行号才剥", () => {
    expect(readNumberedLines("12|a\n13|b")).toEqual({ text: "a\nb", startLine: 12 });
    expect(readNumberedLines("plain\ntext")).toEqual({ text: "plain\ntext" });
  });

  it("languageOf", () => {
    expect(languageOf("a/b.tsx")).toBe("tsx");
    expect(languageOf("x.PY")).toBe("python");
    expect(languageOf("Makefile")).toBeUndefined();
  });

  it("previewLines：展开 · 还有 N 行", () => {
    expect(previewLines("1\n2\n3\n4\n5", 3)).toEqual({ shown: "1\n2\n3", hidden: 2 });
    expect(previewLines("1\n2\n", 3)).toEqual({ shown: "1\n2", hidden: 0 });
  });
});
