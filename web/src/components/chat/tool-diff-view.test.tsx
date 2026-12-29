// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ChatToolItem } from "./chat-types";
import {
  ToolDiffView,
  buildToolDiffFromStrings,
  parseUnifiedToolDiff,
} from "./tool-diff-view";
import { ToolActivity } from "./tool-trace";

afterEach(() => {
  cleanup();
});

describe("ToolDiffView & diff parsing", () => {
  it("parses unified diffs with hunk headers, add/remove/context kinds, and line numbers", () => {
    const unified = [
      "--- a/src/app.ts",
      "+++ b/src/app.ts",
      "@@ -10,4 +10,4 @@",
      " const a = 1;",
      "-const b = 2;",
      "+const b = 3;",
      " export { a, b };",
    ].join("\n");

    const parsed = parseUnifiedToolDiff(unified);
    expect(parsed.stats).toEqual({ added: 1, removed: 1 });
    expect(parsed.lines.map((l) => l.kind)).toEqual([
      "meta",
      "meta",
      "hunk",
      "context",
      "remove",
      "add",
      "context",
    ]);

    const { container } = render(<ToolDiffView lines={parsed.lines} showLineNumbers />);
    expect(container.querySelectorAll('[data-diff-kind="hunk"]')).toHaveLength(1);
    expect(container.querySelectorAll('[data-diff-kind="remove"]')).toHaveLength(1);
    expect(container.querySelectorAll('[data-diff-kind="add"]')).toHaveLength(1);
    expect(container.querySelectorAll('[data-diff-kind="context"]')).toHaveLength(2);

    // P1-6: in-hunk `+++counter` and `----` MUST classify as add/remove, NOT meta!
    const inHunkEdge = parseUnifiedToolDiff([
      "--- a/counter.ts",
      "+++ b/counter.ts",
      "@@ -1,2 +1,2 @@",
      "----",
      "+++counter",
    ].join("\n"));
    expect(inHunkEdge.lines.map((l) => l.kind)).toEqual(["meta", "meta", "hunk", "remove", "add"]);
    expect(inHunkEdge.stats).toEqual({ added: 1, removed: 1 });
  });

  it("computes surrounding context lines from old_string / new_string", () => {
    const built = buildToolDiffFromStrings(
      "function greet() {\n  return 'old';\n}",
      "function greet() {\n  return 'new';\n}",
    );
    expect(built.stats).toEqual({ added: 1, removed: 1 });
    expect(built.lines.map((l) => l.kind)).toEqual(["context", "remove", "add", "context"]);
    expect(built.lines[0]?.text).toBe("  function greet() {");
    expect(built.lines[1]?.text).toBe("-   return 'old';");
    expect(built.lines[2]?.text).toBe("+   return 'new';");
  });

  it("renders colored ToolDiffView inside ToolRow instead of plain black-and-white <pre> for edit/patch tools", () => {
    const editTool: ChatToolItem = {
      tool_id: "edit-1",
      name: "patch",
      status: "done",
      startedAt: 1_000,
      completedAt: 1_500,
      arguments: {
        path: "src/config.ts",
        old_string: "const timeout = 25;\nconst retries = 3;",
        new_string: "const timeout = 300;\nconst retries = 3;",
      },
      summary: JSON.stringify({ success: true }),
    };

    const { container } = render(<ToolActivity entries={[{ kind: "tool", tool: editTool }]} />);
    fireEvent.click(screen.getByRole("button", { name: /修改了文件/ }));
    fireEvent.click(screen.getByRole("button", { name: /修改文件/ }));

    const diffView = screen.getByTestId("tool-diff-view");
    expect(diffView).toBeTruthy();
    expect(diffView.querySelector('[data-diff-kind="remove"]')?.textContent).toContain("timeout = 25");
    expect(diffView.querySelector('[data-diff-kind="add"]')?.textContent).toContain("timeout = 300");
    expect(diffView.querySelector('[data-diff-kind="context"]')?.textContent).toContain("retries = 3");
    // Input diff MUST NOT be rendered as a plain <pre>.
    expect(diffView.closest("pre")).toBeNull();
    expect(container.querySelectorAll("pre")).toHaveLength(1); // Only the short "已更新" output block
  });
});
