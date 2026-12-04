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

  it("falls back to the tool name for unknown tools", () => {
    const summary = summarizeToolActivity([
      tool({ tool_id: "m-1", name: "skill_view" }),
      tool({ tool_id: "m-2", name: "skill_view" }),
    ]);

    expect(summary.label).toBe("运行了 2 个工具");
    expect(summary.meta).toBe("skill view ×2");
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
    expect(summary.errors).toEqual([{ name: "file read", error: "permission denied" }]);
  });
});
