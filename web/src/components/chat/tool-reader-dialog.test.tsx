// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ChatToolItem } from "./chat-types";
import { ToolReaderDialog, detectToolReaderFormat } from "./tool-reader-dialog";
import { ToolActivity } from "./tool-trace";

afterEach(() => {
  cleanup();
});

describe("ToolReaderDialog & DetailCodeSection reader trigger", () => {
  it("detects JSON, diff, markdown, and plain code blocks cleanly", () => {
    expect(detectToolReaderFormat({ label: "结果", text: '{"a":1,"b":[2]}' }).format).toBe("json");
    expect(
      detectToolReaderFormat({
        label: "变更",
        text: "- a\n+ b",
        kind: "diff",
        diffLines: [
          { kind: "remove", text: "- a" },
          { kind: "add", text: "+ b" },
        ],
      }).format,
    ).toBe("diff");
    expect(detectToolReaderFormat({ label: "文档", text: "# 标题\n\n- 要点 1", mono: false }).format).toBe("markdown");
    expect(detectToolReaderFormat({ label: "输出", text: "line 1\nline 2", mono: true }).format).toBe("code");
    // P1-3: Python/Bash/YAML with explicit mono: true MUST NOT be misclassified as Markdown.
    expect(detectToolReaderFormat({ label: "输出", text: "# python comment\ndef run():\n  return 1", mono: true }).format).toBe("code");
    expect(detectToolReaderFormat({ label: "输出", text: "items:\n- alpha\n- beta", mono: true }).format).toBe("code");
    expect(detectToolReaderFormat({ label: "输出", text: "#!/bin/bash\n# setup\necho ok", mono: true }).format).toBe("code");
    // Explicit .md title upgrades mono output to Markdown view.
    expect(detectToolReaderFormat({ label: "输出", text: "# Guide\n\n- item", mono: true }, "输出 · README.md").format).toBe("markdown");
  });

  it("opens centered Dialog reader from DetailCodeSection header and toggles formatted vs raw view", () => {
    const rawJson = '{"status":"ok","items":[1,2,3]}';
    const tool: ChatToolItem = {
      tool_id: "t-reader",
      name: "terminal",
      status: "done",
      startedAt: 1_000,
      completedAt: 1_400,
      arguments: { command: "curl -s /health" },
      summary: JSON.stringify({ output: rawJson, exit_code: 0 }),
    };

    render(<ToolActivity entries={[{ kind: "tool", tool }]} />);
    fireEvent.click(screen.getByRole("button", { name: /运行了终端命令/ }));
    fireEvent.click(screen.getByRole("button", { name: /运行命令/ }));

    // Clicking the "放大查看" button on the output section (2nd section after command).
    const readerButtons = screen.getAllByTestId("tool-detail-reader-btn");
    expect(readerButtons.length).toBeGreaterThanOrEqual(2);
    // Reader trigger lives inside .detailHead preserving H237 header layout.
    expect(readerButtons[1]!.closest("[class*='detailHead']")).not.toBeNull();

    fireEvent.click(readerButtons[1]!);

    const dialog = screen.getByTestId("tool-reader-dialog");
    expect(dialog).toBeTruthy();
    // Formatted mode pretty-prints JSON into multiple numbered lines.
    const formattedCode = screen.getByTestId("tool-reader-formatted-code");
    expect(formattedCode.textContent).toContain('"status": "ok"');
    expect(screen.getByTestId("tool-reader-mode-formatted").getAttribute("aria-pressed")).toBe("true");

    // Toggle to raw mode -> shows exact compact raw string.
    fireEvent.click(screen.getByTestId("tool-reader-mode-raw"));
    expect(screen.getByTestId("tool-reader-mode-raw").getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("tool-reader-raw").textContent).toBe(rawJson);

    // One-click copy button & close button exist inside the reader dialog.
    expect(dialog.querySelector('button[aria-label="关闭"]')).not.toBeNull();
    fireEvent.click(dialog.querySelector('button[aria-label="关闭"]')!);
    expect(screen.queryByTestId("tool-reader-dialog")).toBeNull();
  });

  it("renders formatted Markdown mode cleanly and switches to raw source", () => {
    render(
      <ToolReaderDialog
        open
        onOpenChange={() => {}}
        title="分析报告"
        block={{ label: "结果", text: "# 汇总\n\n- 第一项\n- 第二项", mono: false }}
      />,
    );
    expect(screen.getByTestId("tool-reader-markdown").textContent).toContain("汇总");
    fireEvent.click(screen.getByTestId("tool-reader-mode-raw"));
    expect(screen.getByTestId("tool-reader-raw").textContent).toContain("# 汇总");
  });
});
