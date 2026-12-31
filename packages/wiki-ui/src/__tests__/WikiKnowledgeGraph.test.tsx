// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { indexNotesGraph } from "../notes";
import { WikiKnowledgeGraph } from "../components/WikiKnowledgeGraph";
import { installCanvas2DMock } from "./canvas-mock";

let restoreCanvas: (() => void) | undefined;
beforeEach(() => {
  restoreCanvas = installCanvas2DMock();
});
afterEach(() => {
  cleanup();
  restoreCanvas?.();
  restoreCanvas = undefined;
});

describe("WikiKnowledgeGraph", () => {
  const indexed = indexNotesGraph({
    epoch: "e1",
    seq: 1,
    pages: [
      { uid: "p1", title: "架构蓝图", createdAt: 1, updatedAt: 1, shortcut: null, aliases: ["Blueprint"] },
      { uid: "p2", title: "安全边界", createdAt: 1, updatedAt: 1, shortcut: null },
      { uid: "p3", title: "孤立备注", createdAt: 1, updatedAt: 1, shortcut: null },
    ],
    blocks: [
      { uid: "b1", pageUid: "p1", parentUid: "p1", order: 0, string: "约束见 [[安全边界]]", open: true, heading: 0, createdAt: 1, updatedAt: 1 },
    ],
  });

  it("renders de-geeked stats, toggles orphans, searches by alias, and opens overlay reading drawer", () => {
    const onOpenFullPage = vi.fn();
    render(
      <WikiKnowledgeGraph
        indexed={indexed}
        isReadOnly
        onOpenFullPage={onOpenFullPage}
      />,
    );

    const stats = screen.getByTestId("graph-stats").textContent ?? "";
    expect(stats).toContain("星节点 3");
    expect(stats).toContain("关联 1");
    expect(screen.getByTestId("graph-toolbar")).toBeTruthy();

    fireEvent.click(screen.getByTestId("graph-toggle-orphans"));
    const statsNoOrphan = screen.getByTestId("graph-stats").textContent ?? "";
    expect(statsNoOrphan).toContain("星节点 2");
    expect(statsNoOrphan).toContain("关联 1");

    const input = screen.getByTestId("graph-node-search-input");
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "Blueprint" } });
    fireEvent.click(screen.getByTestId("graph-search-option-p1"));

    expect(screen.getByTestId("graph-page-drawer")).toBeTruthy();
    expect(screen.getByTestId("graph-neighbor-p2")).toBeTruthy();
    fireEvent.click(screen.getByTestId("graph-drawer-open-full"));
    expect(onOpenFullPage).toHaveBeenCalledWith("p1");
  });
});
