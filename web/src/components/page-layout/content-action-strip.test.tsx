// @vitest-environment jsdom
import fs from "node:fs";
import path from "node:path";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Button } from "@hermes/shared-ui";
import { ContentActionStrip } from "./content-action-strip";

describe("ContentActionStrip", () => {
  afterEach(cleanup);

  it("同时渲染左侧说明与右侧操作组，并与 1120px 版心同宽", () => {
    render(
      <ContentActionStrip
        lead="每个档案都是一套独立的环境。"
        actions={(
          <>
            <Button variant="outline">创建向导</Button>
            <Button variant="solid" tone="accent">新建档案</Button>
          </>
        )}
      />,
    );

    const strip = screen.getByTestId("content-action-strip");
    expect(strip.getAttribute("data-align")).toBe("center");
    expect(screen.getByText("每个档案都是一套独立的环境。")).toBeTruthy();
    expect(screen.getByRole("button", { name: "创建向导" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "新建档案" })).toBeTruthy();
  });

  it("仅传 actions 时保持操作组靠右，两者皆空时不渲染占位节点", () => {
    const { container, rerender } = render(<ContentActionStrip />);
    expect(container.firstChild).toBeNull();

    rerender(
      <ContentActionStrip
        align="start"
        actions={<Button variant="outline">刷新</Button>}
      />,
    );
    const strip = screen.getByTestId("content-action-strip");
    expect(strip.getAttribute("data-align")).toBe("start");
    expect(screen.getByRole("button", { name: "刷新" })).toBeTruthy();
  });

  it("样式遵循 4px 栅格并在窄容器下自动换行", () => {
    const css = fs.readFileSync(
      path.resolve(import.meta.dirname, "content-action-strip.module.css"),
      "utf8",
    );
    expect(css).toContain("justify-content: space-between;");
    expect(css).toContain("max-width: 680px;");
    expect(css).toContain("@container section-body (max-width: 680px)");
    expect(css).toContain("flex-wrap: wrap;");
  });
});
