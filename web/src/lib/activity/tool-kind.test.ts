import { describe, expect, it } from "vitest";
import { closeTruncatedJson, commandLine, parseArgs, basename, clip, stripAnsi, unwrapUntrusted } from "./args";
import { isImportantTool, kindOf, mcpServerOf, resolveTool, toolBaseName } from "./tool-kind";

describe("kindOf", () => {
  it.each([
    ["terminal", "command"],
    ["process", "command"],
    ["process_manage", "command"],
    ["read_file", "read"],
    ["vision_analyze", "read"],
    ["write_file", "edit"],
    ["patch", "edit"],
    ["search_files", "search"],
    ["web_search", "search"],
    ["session_search", "search"],
    ["web_extract", "web"],
    ["browser_navigate", "web"],
    ["browser_click", "web"],
    ["browser_exec", "web"],
    ["execute_code", "code"],
    ["delegate_task", "agent"],
    ["skill_view", "skill"],
    ["skill_manage", "skill"],
    ["skills_list", "skill"],
    ["memory", "memory"],
    ["todo", "plan"],
    ["todo_list", "plan"],
    ["clarify", "ask"],
    ["image_generate", "other"],
    ["text_to_speech", "other"],
  ])("Hermes 工具 %s → %s", (name, kind) => {
    expect(kindOf(name)).toBe(kind);
  });

  it("认 Claude Code / Codex 的工具名（大小写不敏感）", () => {
    expect(kindOf("Bash")).toBe("command");
    expect(kindOf("Read")).toBe("read");
    expect(kindOf("Edit")).toBe("edit");
    expect(kindOf("MultiEdit")).toBe("edit");
    expect(kindOf("Grep")).toBe("search");
    expect(kindOf("apply_patch")).toBe("edit");
    expect(kindOf("Task")).toBe("agent");
    expect(kindOf("TodoWrite")).toBe("plan");
  });

  it("MCP 工具按去掉前缀后的名字判定", () => {
    expect(kindOf("mcp__filesystem__read_file")).toBe("read");
    expect(kindOf("mcp__playwright__browser_navigate")).toBe("web");
    expect(kindOf("mcp__github__create_issue")).toBe("other");
    expect(toolBaseName("mcp__my_server__list_items")).toBe("list_items");
    expect(mcpServerOf("mcp__my_server__list_items")).toBe("my_server");
    expect(mcpServerOf("terminal")).toBeNull();
  });
});

describe("resolveTool", () => {
  it("拆开 tool_call 批量外壳，用第一个内层调用代表", () => {
    const resolved = resolveTool("tool_call", JSON.stringify({
      calls: [
        { name: "process_manage", arguments: { action: "wait", session_id: "p1" } },
        { name: "read_file", arguments: JSON.stringify({ path: "a.ts" }) },
      ],
    }));
    expect(resolved.name).toBe("process_manage");
    expect(resolved.args).toEqual({ action: "wait", session_id: "p1" });
    expect(resolved.batch).toEqual([{ name: "read_file", args: { path: "a.ts" } }]);
  });

  it("普通工具原样返回，参数字符串读成对象", () => {
    expect(resolveTool("terminal", '{"command":"ls"}')).toEqual({ name: "terminal", args: { command: "ls" }, batch: [] });
  });
});

describe("isImportantTool", () => {
  it("改文件、派子 agent、问用户是重要步骤；读、搜、命令不是", () => {
    expect(isImportantTool("patch")).toBe(true);
    expect(isImportantTool("write_file")).toBe(true);
    expect(isImportantTool("delegate_task")).toBe(true);
    expect(isImportantTool("clarify")).toBe(true);
    expect(isImportantTool("read_file")).toBe(false);
    expect(isImportantTool("search_files")).toBe(false);
    expect(isImportantTool("terminal", { command: "rm -rf build" })).toBe(false);
  });

  it("批量调用里只要有一个重要就算重要", () => {
    expect(isImportantTool("tool_call", { calls: [{ name: "read_file", arguments: {} }, { name: "patch", arguments: {} }] })).toBe(true);
  });
});

describe("args helpers", () => {
  it("读截断的 JSON：未闭合的字符串补省略号", () => {
    expect(parseArgs('{"command":"pnpm che')).toEqual({ command: "pnpm che…" });
    expect(closeTruncatedJson('{"a":[1,2')).toBe('{"a":[1,2]}');
    expect(parseArgs('{"a":1,"b":')).toEqual({ a: 1, b: null });
  });

  it("截断在键名中间时退回上一个完整字段", () => {
    expect(parseArgs('{"path":"a.ts","off')).toEqual({ path: "a.ts" });
  });

  it("不是对象时返回 null", () => {
    expect(parseArgs("ls -la")).toBeNull();
    expect(parseArgs("[1,2]")).toBeNull();
    expect(parseArgs(undefined)).toBeNull();
  });

  it("commandLine 跳过注释、set -e 和开头的 cd", () => {
    expect(commandLine("# 先构建\nset -euo pipefail\ncd ~/app && pnpm build")).toBe("pnpm build");
    expect(commandLine("cd \"my dir\"; make test")).toBe("make test");
    expect(commandLine("")).toBe("");
  });

  it("clip 按字符截断，basename 兼容反斜杠", () => {
    expect(clip("一二三四五六", 4)).toBe("一二三…");
    expect(clip("abc", 4)).toBe("abc");
    expect(basename("C:\\work\\app\\main.ts")).toBe("main.ts");
    expect(basename("src/theme/")).toBe("theme");
  });

  it("去掉 ANSI 颜色和不可信外壳", () => {
    expect(stripAnsi("\u001b[32m✓ ok\u001b[39m")).toBe("✓ ok");
    expect(unwrapUntrusted('<untrusted_tool_output source="web">\nhello\n</untrusted_tool_output>')).toBe("hello");
    expect(unwrapUntrusted('<untrusted_tool_output source="web">\ncut sho')).toBe("cut sho");
    expect(unwrapUntrusted("plain")).toBe("plain");
  });
});
