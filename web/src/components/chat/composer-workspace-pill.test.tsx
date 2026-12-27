// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ComposerWorkspacePill } from "./composer-workspace-pill";

afterEach(cleanup);

describe("ComposerWorkspacePill", () => {
  it("renders a plain workspace trigger button without clear action when no workspace is selected", () => {
    const onPick = vi.fn();
    const onClear = vi.fn();
    render(
      <ComposerWorkspacePill
        workspacePath=""
        workspaceName=""
        disabled={false}
        onPick={onPick}
        onClear={onClear}
      />,
    );

    const btn = screen.getByRole("button", { name: "选择工作区" });
    expect(btn.textContent).toContain("工作区");
    expect(screen.queryByTestId("composer-workspace-pill")).toBeNull();
    expect(screen.queryByTestId("composer-workspace-clear")).toBeNull();

    fireEvent.click(btn);
    expect(onPick).toHaveBeenCalledTimes(1);
  });

  it("embeds the clear button as a sibling inside the unified rounded pill container without nesting buttons", () => {
    const onPick = vi.fn();
    const onClear = vi.fn();
    render(
      <ComposerWorkspacePill
        workspacePath="/Users/demo/sample-project"
        workspaceName="sample-project"
        disabled={false}
        onPick={onPick}
        onClear={onClear}
      />,
    );

    const pill = screen.getByTestId("composer-workspace-pill");
    expect(pill.tagName).toBe("DIV");

    const mainBtn = screen.getByRole("button", { name: "选择工作区，当前：/Users/demo/sample-project" });
    const clearBtn = screen.getByRole("button", { name: "不使用默认工作区：/Users/demo/sample-project" });
    expect(pill.contains(mainBtn)).toBe(true);
    expect(pill.contains(clearBtn)).toBe(true);
    expect(mainBtn.contains(clearBtn)).toBe(false);
    expect(clearBtn.contains(mainBtn)).toBe(false);

    fireEvent.click(mainBtn);
    expect(onPick).toHaveBeenCalledTimes(1);

    fireEvent.click(clearBtn);
    expect(onClear).toHaveBeenCalledTimes(1);
  });
});
