import { describe, expect, it } from "vitest";
import type { ChatToolItem } from "./chat-types";
import {
  cleanCommand,
  formatToolCallDetail,
  formatToolRowSummary,
  isOpaqueId,
  summaryCommand,
  toolSemanticMeta,
} from "./tool-detail";

function makeTool(overrides: Partial<ChatToolItem> = {}): ChatToolItem {
  return {
    tool_id: overrides.tool_id ?? "t1",
    name: overrides.name ?? "terminal",
    status: overrides.status ?? "done",
    startedAt: overrides.startedAt ?? 1_000,
    completedAt: overrides.completedAt ?? 2_500,
    ...overrides,
  };
}

describe("toolSemanticMeta & formatToolRowSummary", () => {
  it("maps raw tool names to calm Chinese semantic actions", () => {
    expect(toolSemanticMeta("terminal")).toEqual({ kind: "terminal", label: "运行命令" });
    expect(toolSemanticMeta("read_file")).toEqual({ kind: "read", label: "读取文件" });
    expect(toolSemanticMeta("patch")).toEqual({ kind: "edit", label: "修改文件" });
    expect(toolSemanticMeta("write_file")).toEqual({ kind: "edit", label: "修改文件" });
    expect(toolSemanticMeta("memory")).toEqual({ kind: "memory", label: "记忆" });
    expect(toolSemanticMeta("search_files")).toEqual({ kind: "search", label: "搜索" });
    expect(toolSemanticMeta("web_search")).toEqual({ kind: "search", label: "网页搜索" });
    expect(toolSemanticMeta("Web Search")).toEqual({ kind: "search", label: "网页搜索" });
    expect(toolSemanticMeta("web")).toEqual({ kind: "web", label: "读取网页" });
    expect(toolSemanticMeta("custom_mcp_tool")).toEqual({ kind: "generic", label: "custom mcp tool" });
  });

  it("extracts readable single-line summaries without JSON noise", () => {
    expect(
      formatToolRowSummary(
        makeTool({
          name: "terminal",
          arguments: { command: "echo hello\nls -la" },
        }),
      ),
    ).toBe("echo hello ls -la");

    expect(
      formatToolRowSummary(
        makeTool({
          name: "read_file",
          arguments: { path: "web/src/App.tsx", offset: 1, limit: 80 },
        }),
      ),
    ).toBe("web/src/App.tsx (L1+80)");
  });
});

describe("formatToolCallDetail", () => {
  it("unwraps terminal command and JSON output with real newlines (no raw JSON shell)", () => {
    const rawOutput = JSON.stringify({
      output: "SOUL.md\naudio_cache\nauth.lock\n2026-12-21 17:00 CST\n",
      exit_code: 0,
      error: null,
      original_path: "/workspace/sessions/demo/terminal_output_original.txt",
      elapsed_seconds: 0.02,
    });

    const detail = formatToolCallDetail(
      makeTool({
        name: "terminal",
        arguments: {
          command: 'ls "/workspace/project"\ndate "+%Y-%m-%d %H:%M %Z"',
          workdir: "default-workspace",
        },
        summary: rawOutput,
      }),
    );

    expect(detail.kind).toBe("terminal");
    expect(detail.contextLabel).toBe("default-workspace");
    expect(detail.input?.text).toBe('ls "/workspace/project"\ndate "+%Y-%m-%d %H:%M %Z"');
    expect(detail.input?.copyText).toBe(detail.input?.text);
    expect(detail.output?.text).toBe("SOUL.md\naudio_cache\nauth.lock\n2026-12-21 17:00 CST");
    expect(detail.output?.text).not.toContain("\\n");
    expect(detail.output?.text).not.toContain('"exit_code"');
    expect(detail.errorMessage).toBeUndefined();
    expect(detail.exitCode).toBe(0);
    expect(detail.hasDetail).toBe(true);
  });

  it("surfaces non-zero exit_code and error messages cleanly for terminal commands", () => {
    const detail = formatToolCallDetail(
      makeTool({
        name: "terminal",
        status: "error",
        arguments: { command: "pnpm test" },
        summary: JSON.stringify({
          output: "FAIL web/src/foo.test.ts",
          exit_code: 1,
          error: "Command exited with status 1",
        }),
      }),
    );

    expect(detail.exitCode).toBe(1);
    expect(detail.errorMessage).toBe("Command exited with status 1");
    expect(detail.output?.text).toBe("FAIL web/src/foo.test.ts");
    expect(detail.output?.isError).toBe(true);
  });

  it("gracefully decodes truncated JSON terminal outputs with literal backslash-n", () => {
    const truncated = '{"output": "SOUL.md\\naudio_cache\\nconfig.yaml\\n...';
    const detail = formatToolCallDetail(
      makeTool({
        name: "terminal",
        arguments: { command: "ls" },
        summary: truncated,
      }),
    );

    expect(detail.output?.text).toBe("SOUL.md\naudio_cache\nconfig.yaml\n...");
    expect(detail.output?.text).not.toContain("\\n");
  });

  it("formats read_file path, line range, and unwrapped file content", () => {
    const detail = formatToolCallDetail(
      makeTool({
        name: "read_file",
        arguments: { path: "src/main.rs", start_line: 10, end_line: 40 },
        summary: JSON.stringify({ content: "fn main() {\n    println!(\"hi\");\n}", total_lines: 120 }),
      }),
    );

    expect(detail.kind).toBe("read");
    expect(detail.meta).toEqual([
      { label: "路径", value: "src/main.rs" },
      { label: "行范围", value: "第 10–40 行" },
      { label: "总行数", value: "120" },
    ]);
    expect(detail.output?.text).toBe('fn main() {\n    println!("hi");\n}');
  });

  it("formats patch/edit tools with readable diff input and concise status", () => {
    const detail = formatToolCallDetail(
      makeTool({
        name: "patch",
        arguments: { path: "README.md", old_string: "old line", new_string: "new line" },
        summary: JSON.stringify({ success: true, bytes_written: 42 }),
      }),
    );

    expect(detail.kind).toBe("edit");
    expect(detail.meta).toContainEqual({ label: "路径", value: "README.md" });
    expect(detail.meta).toContainEqual({ label: "大小", value: "42 字节" });
    expect(detail.input?.text).toBe("- old line\n+ new line");
    expect(detail.output?.text).toBe("已更新");
  });

  it("formats search tool results array into clean human-readable lines", () => {
    const detail = formatToolCallDetail(
      makeTool({
        name: "web_search",
        arguments: { query: "Hermes Agent CN" },
        summary: JSON.stringify({
          total: 2,
          results: [
            { title: "官网", url: "https://hermesagent.org.cn", snippet: "中文社区版" },
            { title: "GitHub", url: "https://github.com/Eynzof/Hermes-CN-Desktop" },
          ],
        }),
      }),
    );

    expect(detail.meta).toContainEqual({ label: "查询", value: "Hermes Agent CN" });
    expect(detail.meta).toContainEqual({ label: "命中", value: "2 条" });
    expect(detail.output?.text).toContain("官网 — https://hermesagent.org.cn");
    expect(detail.output?.text).toContain("中文社区版");
  });

  it("formats memory tool calls with Chinese action and target labels", () => {
    const detail = formatToolCallDetail(
      makeTool({
        name: "memory",
        arguments: { action: "add", target: "memory", content: "默认使用 Node 24 跑单测" },
        summary: JSON.stringify({ message: "Entry added", usage: "42%" }),
      }),
    );

    expect(detail.kind).toBe("memory");
    expect(detail.meta).toEqual([
      { label: "操作", value: "新增" },
      { label: "目标", value: "长期记忆" },
      { label: "容量", value: "42%" },
    ]);
    expect(detail.input?.text).toBe("默认使用 Node 24 跑单测");
    expect(detail.output?.text).toBe("Entry added");
  });

  it("falls back gracefully for unknown structured JSON payloads", () => {
    const detail = formatToolCallDetail(
      makeTool({
        name: "custom_inspect",
        arguments: { id: "abc", nested: { foo: 1 } },
        summary: JSON.stringify({ alpha: 1, beta: 2 }),
      }),
    );

    expect(detail.meta).toContainEqual({ label: "id", value: "abc" });
    expect(detail.input?.text).toContain('"foo": 1');
    expect(detail.output?.text).toContain('"alpha": 1');
  });
});

describe("command denoising, opaque ID filtering, and structured diff blocks (H250 1.9 / 1.10)", () => {
  it("strips leading cd, export, set -euo pipefail, comments, and redundant workspace prefixes", () => {
    const noisy = [
      "# Run tests in repo",
      "set -euo pipefail",
      "cd /Users/enzo/repo && export NODE_ENV=test && pnpm test /Users/enzo/repo/src/app.test.ts",
    ].join("\n");

    expect(cleanCommand(noisy, "/Users/enzo/repo")).toBe("pnpm test src/app.test.ts");
    expect(summaryCommand(noisy, "/Users/enzo/repo")).toBe("pnpm test src/app.test.ts");

    const sessionPrefixed =
      "cd /Users/enzo/.stillfail/sessions/chat/c-abc12345/workspace && rg TODO /Users/enzo/.stillfail/sessions/chat/c-abc12345/workspace/web/src/app.tsx";
    expect(summaryCommand(sessionPrefixed)).toBe("rg TODO web/src/app.tsx");

    // P1-6: workspace root prefix stripping MUST require trailing `/` so sibling dirs are never mangled.
    expect(cleanCommand("rg foo /Users/enzo/app-v2/src/index.ts", "/Users/enzo/app")).toBe(
      "rg foo /Users/enzo/app-v2/src/index.ts",
    );

    // P2-3: `#` comments inside heredoc / python -c body after setup lines MUST be preserved.
    const pythonCmd = [
      "# leading comment to drop",
      "python3 - <<'EOF'",
      "# keep comment inside body",
      "print('ok')",
      "EOF",
    ].join("\n");
    expect(cleanCommand(pythonCmd)).toBe("python3 - <<'EOF'\n# keep comment inside body\nprint('ok')\nEOF");
  });

  it("filters opaque UUIDs, hex hashes, and prefixed subagent IDs from row summaries", () => {
    expect(isOpaqueId("550e8400-e29b-41d4-a716-446655440000")).toBe(true);
    expect(isOpaqueId("deadbeef12345678")).toBe(true);
    expect(isOpaqueId("subagent-a1b2c3d4")).toBe(true);
    expect(isOpaqueId("docs-reviewer")).toBe(false);

    // Agent tool with opaque UUID target + human goal picks human goal, never UUID.
    expect(
      formatToolRowSummary(
        makeTool({
          name: "delegate_task",
          arguments: {
            to: "550e8400-e29b-41d4-a716-446655440000",
            goal: "检查滚动锚点单测",
          },
        }),
      ),
    ).toBe("检查滚动锚点单测");

    // Tool whose only context is an opaque hex ID suppresses it instead of showing garbage.
    expect(
      formatToolRowSummary(
        makeTool({
          name: "send_message",
          arguments: { to: "subagent_9f8e7d6c5b" },
          context: "a1b2c3d4e5f60708",
        }),
      ),
    ).toBeUndefined();
  });

  it("produces structured kind='diff' blocks with surrounding context lines for patch/edit tools", () => {
    const detail = formatToolCallDetail(
      makeTool({
        name: "patch",
        arguments: {
          path: "web/src/app.ts",
          old_string: "const a = 1;\nconst b = 2;\nconst c = 3;",
          new_string: "const a = 1;\nconst b = 42;\nconst c = 3;",
        },
        summary: JSON.stringify({ success: true }),
      }),
    );

    expect(detail.input?.kind).toBe("diff");
    expect(detail.input?.diffStats).toEqual({ added: 1, removed: 1 });
    expect(detail.input?.diffLines?.map((l) => l.kind)).toEqual([
      "context",
      "remove",
      "add",
      "context",
    ]);
  });

  it("surfaces summaries, localized Chinese args, and structured outputs for all 4 wiki_* memory tools", () => {
    // 1. wiki_search: row summary shows query, expanded meta shows 查询/数量上限, output does NOT collapse to "ok"
    const wikiSearch = makeTool({
      name: "wiki_search",
      arguments: { query: "林舟 偏好", limit: 5 },
      summary: JSON.stringify({
        status: "ok",
        hits: [
          {
            pageUid: "pg_lin",
            pageTitle: "林舟",
            blockUid: "b1",
            snippet: "评审时直接先给结论",
          },
        ],
      }),
    });
    expect(formatToolRowSummary(wikiSearch)).toBe("林舟 偏好");
    const searchDetail = formatToolCallDetail(wikiSearch);
    expect(searchDetail.hasDetail).toBe(true);
    expect(searchDetail.meta).toContainEqual({ label: "查询", value: "林舟 偏好" });
    expect(searchDetail.meta).toContainEqual({ label: "数量上限", value: "5" });
    expect(searchDetail.meta).toContainEqual({ label: "命中", value: "1 条" });
    expect(searchDetail.output?.text).not.toBe("ok");
    expect(searchDetail.output?.text).toContain("林舟");
    expect(searchDetail.output?.text).toContain("pg_lin");

    // 2. wiki_read: row summary shows page, expanded meta shows 主题页, output with status="ok" + pageUid stays structured
    const wikiRead = makeTool({
      name: "wiki_read",
      arguments: { page: "林舟" },
      summary: JSON.stringify({
        status: "ok",
        pageUid: "pg_lin",
        title: "林舟",
        blocks: [{ uid: "b1", text: "负责 Hermes 桌面端交互打磨" }],
      }),
    });
    expect(formatToolRowSummary(wikiRead)).toBe("林舟");
    const readDetail = formatToolCallDetail(wikiRead);
    expect(readDetail.hasDetail).toBe(true);
    expect(readDetail.meta).toContainEqual({ label: "主题页", value: "林舟" });
    expect(readDetail.output?.text).not.toBe("ok");
    expect(readDetail.output?.text).toContain("pg_lin");
    expect(readDetail.output?.text).toContain("负责 Hermes 桌面端交互打磨");

    // 3. wiki_write: row summary shows page, all 5 new Chinese arg labels are reachable in expanded detail
    const wikiWrite = makeTool({
      name: "wiki_write",
      arguments: {
        page: "林舟",
        entries: [{ fact: "负责 Hermes 桌面端" }],
        aliases: ["Lin Zhou"],
        facts: ["偏好先说结论"],
        replaces: ["blk_old_1"],
      },
      summary: JSON.stringify({
        status: "ok",
        pageUid: "pg_lin",
        blockUid: "blk_new_1",
      }),
    });
    expect(formatToolRowSummary(wikiWrite)).toBe("林舟");
    const writeDetail = formatToolCallDetail(wikiWrite);
    expect(writeDetail.hasDetail).toBe(true);
    expect(writeDetail.meta).toContainEqual({ label: "主题页", value: "林舟" });
    expect(writeDetail.input?.text).toContain("条目");
    expect(writeDetail.input?.text).toContain("别名");
    expect(writeDetail.input?.text).toContain("事实");
    expect(writeDetail.input?.text).toContain("替换条目");
    expect(writeDetail.output?.text).not.toBe("ok");
    expect(writeDetail.output?.text).toContain("pg_lin");

    // 4. wiki_clarify: row summary shows page + question, hasDetail is true with localized meta
    const wikiClarify = makeTool({
      name: "wiki_clarify",
      arguments: { page: "林舟", question: "是否合并旧偏好记录？" },
    });
    expect(formatToolRowSummary(wikiClarify)).toBe("林舟 · 是否合并旧偏好记录？");
    const clarifyDetail = formatToolCallDetail(wikiClarify);
    expect(clarifyDetail.hasDetail).toBe(true);
    expect(clarifyDetail.meta).toContainEqual({ label: "主题页", value: "林舟" });
    expect(clarifyDetail.meta).toContainEqual({ label: "问题", value: "是否合并旧偏好记录？" });
  });
});
