import { describe, expect, it } from "vitest";
import type { ChatToolItem } from "./chat-types";
import { summarizeToolActivity } from "./tool-activity";

function tool(overrides: Partial<ChatToolItem> = {}): ChatToolItem {
  return {
    tool_id: overrides.tool_id ?? "tool-1",
    name: overrides.name ?? "terminal",
    status: overrides.status ?? "done",
    startedAt: overrides.startedAt ?? 1_000,
    completedAt: overrides.completedAt ?? 1_300,
    ...overrides,
  };
}

describe("summarizeToolActivity", () => {
  it("collapses repeated terminal commands into one summary", () => {
    const summary = summarizeToolActivity(
      Array.from({ length: 10 }, (_, index) =>
        tool({
          tool_id: `terminal-${index}`,
          startedAt: 1_000 + index * 100,
          completedAt: 1_050 + index * 100,
        }),
      ),
      5_000,
    );

    expect(summary.status).toBe("done");
    expect(summary.label).toBe("运行了 10 条终端命令");
    expect(summary.meta).toBeUndefined();
    expect(summary.elapsedMs).toBe(950);
  });

  it("summarizes mixed tool batches by what they did, not raw tool names", () => {
    const summary = summarizeToolActivity([
      tool({ tool_id: "terminal-1", name: "terminal" }),
      tool({ tool_id: "terminal-2", name: "terminal" }),
      tool({ tool_id: "search-1", name: "web_search" }),
      tool({ tool_id: "read-1", name: "read_file" }),
      tool({ tool_id: "edit-1", name: "patch" }),
      tool({ tool_id: "todo-1", name: "todo" }),
    ]);

    expect(summary.status).toBe("done");
    expect(summary.label).toBe("运行了 6 个工具");
    // 前三类按次数排序，其余用省略号收起
    expect(summary.meta).toBe("2 条终端命令、1 次文件修改、1 次读取文件…");
  });

  it("groups search-like and browser tools into one category each", () => {
    const summary = summarizeToolActivity([
      tool({ tool_id: "s-1", name: "web_search" }),
      tool({ tool_id: "s-2", name: "search_files" }),
      tool({ tool_id: "b-1", name: "browser_navigate" }),
      tool({ tool_id: "b-2", name: "browser_click" }),
      tool({ tool_id: "b-3", name: "browser_snapshot" }),
    ]);

    expect(summary.meta).toBe("3 次浏览器操作、2 次搜索");
  });

  it("falls back to the tool name for unknown tools and localizes known tools", () => {
    const known = summarizeToolActivity([
      tool({ tool_id: "m-1", name: "skill_view" }),
      tool({ tool_id: "m-2", name: "skill_view" }),
    ]);

    expect(known.label).toBe("运行了 2 个工具");
    expect(known.meta).toBe("2 次技能调用");

    const unknown = summarizeToolActivity([
      tool({ tool_id: "u-1", name: "custom_vendor_tool" }),
      tool({ tool_id: "u-2", name: "custom_vendor_tool" }),
    ]);
    expect(unknown.label).toBe("运行了 2 个工具");
    expect(unknown.meta).toBe("custom vendor tool ×2");
  });

  it("renders single non-terminal tool summaries in Chinese instead of raw English names", () => {
    expect(summarizeToolActivity([tool({ name: "read_file" })]).label).toBe("读取了文件");
    expect(summarizeToolActivity([tool({ name: "web_search", status: "running" })]).label).toBe("正在网页搜索");
    expect(summarizeToolActivity([tool({ name: "delegate_task", status: "error", error: "boom" })]).label).toBe("委派子任务失败");
  });

  it("follows the currently running tool while a batch is in flight", () => {
    const summary = summarizeToolActivity(
      [
        tool({ tool_id: "t-1", name: "terminal", context: "npm test" }),
        tool({ tool_id: "t-2", name: "read_file", status: "running", context: "src/app.ts", completedAt: undefined }),
      ],
      2_000,
    );

    expect(summary.status).toBe("running");
    expect(summary.label).toBe("正在运行第 2 个工具");
    expect(summary.meta).toBe("src/app.ts");
  });

  it("keeps running batches visible with elapsed time", () => {
    const summary = summarizeToolActivity(
      [tool({ status: "running", startedAt: 1_000, completedAt: undefined })],
      2_500,
    );

    expect(summary.status).toBe("running");
    expect(summary.label).toBe("正在运行终端命令");
    expect(summary.elapsedMs).toBe(1_500);
  });

  it("surfaces errors in the collapsed summary", () => {
    const summary = summarizeToolActivity([
      tool({ tool_id: "terminal-1", name: "terminal" }),
      tool({
        tool_id: "read-1",
        name: "file_read",
        status: "error",
        error: "permission denied",
        completedAt: 1_400,
      }),
    ]);

    expect(summary.status).toBe("error");
    expect(summary.label).toBe("运行了 2 个工具，1 个失败");
    expect(summary.error).toBe("permission denied");
    expect(summary.errors).toEqual([{ name: "读取文件", error: "permission denied" }]);
  });

  it("P2-1: denoises running command boilerplate and suppresses opaque IDs in collapsed summary meta", () => {
    const noisyTerminal = summarizeToolActivity([
      tool({
        tool_id: "t-1",
        name: "terminal",
        status: "running",
        completedAt: undefined,
        arguments: {
          workdir: "/Users/enzo/repo",
          command: "cd /Users/enzo/repo && export NODE_ENV=test && pnpm test /Users/enzo/repo/src/a.test.ts",
        },
      }),
    ]);
    expect(noisyTerminal.meta).toBe("pnpm test src/a.test.ts");

    const opaqueAgent = summarizeToolActivity([
      tool({ tool_id: "t-1", name: "read_file", context: "a.ts" }),
      tool({
        tool_id: "t-2",
        name: "delegate_task",
        status: "running",
        completedAt: undefined,
        context: "550e8400-e29b-41d4-a716-446655440000",
      }),
    ]);
    expect(opaqueAgent.meta).toBe("委派子任务");
  });

  it("suppresses collapsed error badges when a later call to the same normalized tool succeeds", () => {
    const healed = summarizeToolActivity([
      tool({
        tool_id: "w-1",
        name: "wiki_write",
        status: "error",
        error: "HTTP 400: invalid entries payload",
        startedAt: 1_000,
        completedAt: 1_200,
      }),
      tool({
        tool_id: "w-2",
        name: "wiki-write",
        status: "done",
        startedAt: 3_200,
        completedAt: 3_400,
      }),
      tool({
        tool_id: "r-1",
        name: "wiki_read",
        status: "done",
        startedAt: 3_500,
        completedAt: 3_600,
      }),
    ]);

    expect(healed.status).toBe("done");
    expect(healed.label).toBe("运行了 3 个工具");
    expect(healed.meta).toBe("3 次记忆操作");
    expect(healed.error).toBeUndefined();
    expect(healed.errors).toEqual([]);
  });

  it("keeps errors visible when no later same-tool call finishes with done", () => {
    const differentTool = summarizeToolActivity([
      tool({ tool_id: "w-1", name: "wiki_write", status: "error", error: "bad payload" }),
      tool({ tool_id: "r-1", name: "wiki_read", status: "done" }),
    ]);
    expect(differentTool.status).toBe("error");
    expect(differentTool.label).toBe("运行了 2 个工具，1 个失败");
    expect(differentTool.errors).toEqual([{ name: "更新记忆星图", error: "bad payload" }]);

    const stillRunning = summarizeToolActivity([
      tool({ tool_id: "w-1", name: "wiki_write", status: "error", error: "bad payload" }),
      tool({ tool_id: "w-2", name: "wiki_write", status: "running", completedAt: undefined }),
    ]);
    expect(stillRunning.status).toBe("error");
    expect(stillRunning.error).toBe("bad payload");
    expect(stillRunning.errors).toHaveLength(1);

    const laterError = summarizeToolActivity([
      tool({ tool_id: "w-1", name: "wiki_write", status: "error", error: "first err" }),
      tool({ tool_id: "w-2", name: "wiki_write", status: "error", error: "second err" }),
    ]);
    expect(laterError.status).toBe("error");
    expect(laterError.label).toBe("运行了 2 个工具，2 个失败");
    expect(laterError.errors).toHaveLength(2);

    const errorAfterDone = summarizeToolActivity([
      tool({ tool_id: "w-1", name: "wiki_write", status: "done" }),
      tool({ tool_id: "w-2", name: "wiki_write", status: "error", error: "late err" }),
    ]);
    expect(errorAfterDone.status).toBe("error");
    expect(errorAfterDone.error).toBe("late err");
    expect(errorAfterDone.errors).toHaveLength(1);
  });

  it("summarizes wiki_search alone as memory star map recall instead of generic search", () => {
    const searchSummary = summarizeToolActivity([
      tool({ tool_id: "ws-1", name: "wiki_search", status: "done" }),
    ]);
    expect(searchSummary.status).toBe("done");
    expect(searchSummary.label).toBe("检索了记忆星图");
  });

  it("handles error-done-error, terminalOnly self-healing, and never self-heals empty tool names", () => {
    const errorDoneError = summarizeToolActivity([
      tool({ tool_id: "w-1", name: "wiki_write", status: "error", error: "first fail" }),
      tool({ tool_id: "w-2", name: "wiki_write", status: "done" }),
      tool({ tool_id: "w-3", name: "wiki_write", status: "error", error: "final fail" }),
    ]);
    expect(errorDoneError.status).toBe("error");
    expect(errorDoneError.label).toBe("运行了 3 个工具，1 个失败");
    expect(errorDoneError.error).toBe("final fail");
    expect(errorDoneError.errors).toEqual([{ name: "更新记忆星图", error: "final fail" }]);

    const terminalHealed = summarizeToolActivity([
      tool({ tool_id: "t-1", name: "terminal", status: "error", error: "exit 1" }),
      tool({ tool_id: "t-2", name: "terminal", status: "done" }),
    ]);
    expect(terminalHealed.status).toBe("done");
    expect(terminalHealed.label).toBe("运行了 2 条终端命令");
    expect(terminalHealed.error).toBeUndefined();
    expect(terminalHealed.errors).toEqual([]);

    const emptyName = summarizeToolActivity([
      tool({ tool_id: "e-1", name: "", status: "error", error: "first empty" }),
      tool({ tool_id: "e-2", name: "   ", status: "done" }),
    ]);
    expect(emptyName.status).toBe("error");
    expect(emptyName.error).toBe("first empty");
    expect(emptyName.errors).toHaveLength(1);
  });
});
