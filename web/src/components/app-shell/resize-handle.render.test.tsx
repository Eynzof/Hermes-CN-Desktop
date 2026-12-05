// @vitest-environment jsdom
import { createRef } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ResizeHandle } from "./resize-handle";
import { RIGHT_PANEL_WIDTH, SIDEBAR_WIDTH } from "./shell-state";

afterEach(cleanup);

function setup(edge: "left" | "right", width: number) {
  const onCommit = vi.fn();
  const limits = edge === "left" ? RIGHT_PANEL_WIDTH : SIDEBAR_WIDTH;
  render(
    <ResizeHandle
      shellRef={createRef<HTMLElement>()}
      edge={edge}
      cssVar="--w"
      limits={limits}
      width={width}
      label="调整宽度"
      controls="panel"
      onCommit={onCommit}
    />,
  );
  return { onCommit, handle: screen.getByRole("separator", { name: "调整宽度" }) };
}

describe("ResizeHandle", () => {
  it("right panel (handle on its left edge): ← widens, → narrows, Home/End jump to the limits", () => {
    const { onCommit, handle } = setup("left", 360);
    fireEvent.keyDown(handle, { key: "ArrowLeft" });
    fireEvent.keyDown(handle, { key: "ArrowRight" });
    fireEvent.keyDown(handle, { key: "Home" });
    fireEvent.keyDown(handle, { key: "End" });
    expect(onCommit.mock.calls.map(([w]) => w)).toEqual([376, 344, 320, 560]);
  });

  it("sidebar (handle on its right edge): → widens", () => {
    const { onCommit, handle } = setup("right", 248);
    fireEvent.keyDown(handle, { key: "ArrowRight" });
    expect(onCommit).toHaveBeenCalledWith(264);
  });

  it("double-click resets to the default width", () => {
    const { onCommit, handle } = setup("left", 512);
    fireEvent.doubleClick(handle);
    expect(onCommit).toHaveBeenCalledWith(360);
  });

  it("reports its range for assistive tech", () => {
    const { handle } = setup("left", 400);
    expect(handle.getAttribute("aria-valuemin")).toBe("320");
    expect(handle.getAttribute("aria-valuemax")).toBe("560");
    expect(handle.getAttribute("aria-valuenow")).toBe("400");
  });
});
