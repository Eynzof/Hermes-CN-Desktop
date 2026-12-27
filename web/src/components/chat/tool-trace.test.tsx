// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ChatToolItem } from "./chat-types";
import { ReasoningBlock, ToolActivity } from "./tool-trace";

afterEach(cleanup);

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

describe("ReasoningBlock (DSH Harness style)", () => {
  it("collapses to a quiet 1-line preview with stripped Markdown and expands on click", () => {
    render(
      <ReasoningBlock text={"**先检查环境**\n1. 确认 `Node 24` 版本\n2. 跑通全量测试"} />,
    );

    const toggle = screen.getByRole("button");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.textContent).toContain("思考");
    expect(toggle.textContent).toContain("先检查环境 确认 Node 24 版本");
    expect(toggle.textContent).not.toContain("**");
    expect(toggle.textContent).not.toContain("`");

    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText(/确认 `Node 24` 版本/)).toBeTruthy();
  });
});

describe("ToolActivity (DSH Harness style)", () => {
  it("expands to frameless semantic rows and clean command/output blocks with copy button", () => {
    const rawOutput = JSON.stringify({
      output: "SOUL.md\naudio_cache\nauth.lock\n",
      exit_code: 0,
      error: null,
      elapsed_seconds: 0.02,
    });

    const { container } = render(
      <ToolActivity
        entries={[
          { kind: "reasoning", text: "**检查目录**\n先列出文件", streaming: false },
          {
            kind: "tool",
            tool: makeTool({
              tool_id: "t1",
              name: "terminal",
              arguments: { command: "ls -la ~/workspace", workdir: "default-workspace" },
              summary: rawOutput,
            }),
          },
          {
            kind: "tool",
            tool: makeTool({
              tool_id: "t2",
              name: "read_file",
              arguments: { path: "SOUL.md" },
              summary: JSON.stringify({ content: "# 人设说明\n保持简洁" }),
            }),
          },
        ]}
      />,
    );

    // 完成态折叠摘要不含刺眼状态点
    expect(container.querySelector('[data-status="done"].statusMicroDot')).toBeNull();

    const summaryBtn = screen.getByRole("button", { name: /运行了 2 个工具/ });
    fireEvent.click(summaryBtn);

    // 展开后可见语义动作名（而非 raw `terminal` / `read_file`）和 1 行思考折叠
    expect(screen.getByText("思考")).toBeTruthy();
    const cmdRow = screen.getByRole("button", { name: /运行命令/ });
    expect(cmdRow.textContent).toContain("ls -la ~/workspace");

    // 点击终端行展开：直接展示干净命令 + 复制按钮 + 真实换行输出（无 JSON 壳）
    fireEvent.click(cmdRow);
    expect(screen.getByText("default-workspace")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "复制" }).length).toBeGreaterThanOrEqual(1);
    const pres = Array.from(container.querySelectorAll("pre")).map((el) => el.textContent ?? "");
    expect(pres.some((txt) => txt.includes("ls -la ~/workspace") && !txt.includes('"command"'))).toBe(true);
    expect(pres.some((txt) => txt.includes("SOUL.md\naudio_cache\nauth.lock") && !txt.includes('"output"'))).toBe(true);
  });

  it("folds very long tool outputs with an expand toggle", () => {
    const lines = Array.from({ length: 30 }, (_, i) => `line-${i + 1}`).join("\n");
    render(
      <ToolActivity
        entries={[
          {
            kind: "tool",
            tool: makeTool({
              tool_id: "t-long",
              name: "terminal",
              arguments: { command: "seq 1 30" },
              summary: JSON.stringify({ output: lines, exit_code: 0 }),
            }),
          },
        ]}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /运行了终端命令/ }));
    fireEvent.click(screen.getByRole("button", { name: /运行命令/ }));

    const expandBtn = screen.getByRole("button", { name: "展开全部（共 30 行）" });
    expect(screen.queryByText(/line-30/)).toBeNull();
    fireEvent.click(expandBtn);
    expect(screen.getByText(/line-30/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "收起输出" })).toBeTruthy();
  });
});
