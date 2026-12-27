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

it("流式期间从无产物切换为含产物时保持外层容器与前段 Streamdown 不卸载重挂", () => {
  const prefix = "前面已经输出的正文说明。";
  const slidesBlock = "\n\n```slides\n# 封面\n\n---\n\n## 第二页\n```";

  const { container, rerender } = render(<MarkdownText text={prefix} streaming />);
  const rootBefore = container.firstElementChild;
  const firstStreamdownBefore = rootBefore?.firstElementChild;
  expect(rootBefore).not.toBeNull();
  expect(firstStreamdownBefore).not.toBeNull();

  rerender(<MarkdownText text={`${prefix}${slidesBlock}`} streaming />);
  const rootAfter = container.firstElementChild;
  const firstStreamdownAfter = rootAfter?.firstElementChild;

  expect(rootAfter).toBe(rootBefore);
  expect(firstStreamdownAfter).toBe(firstStreamdownBefore);
  expect(container.querySelector('[data-testid="chat-artifact-card"]')).not.toBeNull();
});
