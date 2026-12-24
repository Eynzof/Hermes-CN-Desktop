// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { MarkdownText } from "./markdown-renderer";

afterEach(cleanup);

it("接着往下写时沿用同一段，换成另一段正文时重建，不留旧文字", () => {
  const { container, rerender } = render(<MarkdownText text="第五段" streaming />);
  const first = container.firstElementChild;
  rerender(<MarkdownText text="第五段说明" streaming />);
  expect(container.firstElementChild).toBe(first);
  rerender(<MarkdownText text="第一段说明" />);
  expect(container.firstElementChild).not.toBe(first);
  expect(container.textContent).toBe("第一段说明");
});
