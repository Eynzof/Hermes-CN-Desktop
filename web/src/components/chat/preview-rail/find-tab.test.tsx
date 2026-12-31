// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FindTab } from "./find-tab";

afterEach(cleanup);

describe("FindTab Escape handling with inline editors (P1-7)", () => {
  it("yields Escape when focus is inside an inline editor textarea while still closing on non-editable focus", () => {
    const onEscape = vi.fn();
    render(
      <div>
        <FindTab
          query="关键词"
          activeIndex={0}
          matches={[]}
          onQueryChange={vi.fn()}
          onSelectMatch={vi.fn()}
          onNext={vi.fn()}
          onPrevious={vi.fn()}
          onEscape={onEscape}
        />
        <textarea aria-label="编辑消息内容" defaultValue="草稿" />
        <div tabIndex={0} data-testid="timeline-focus-target">
          时间线正文
        </div>
      </div>,
    );

    const editor = screen.getByRole("textbox", { name: "编辑消息内容" });
    editor.focus();
    fireEvent.keyDown(editor, { key: "Escape" });
    expect(onEscape).not.toHaveBeenCalled();

    const timeline = screen.getByTestId("timeline-focus-target");
    timeline.focus();
    const modal = document.createElement("div");
    modal.setAttribute("role", "dialog");
    document.body.append(modal);
    fireEvent.keyDown(timeline, { key: "Escape" });
    expect(onEscape).not.toHaveBeenCalled();
    modal.remove();
    fireEvent.keyDown(timeline, { key: "Escape" });
    expect(onEscape).toHaveBeenCalledTimes(1);
  });
});
