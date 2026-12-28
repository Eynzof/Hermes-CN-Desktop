// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { MarkdownText, normalizeTexMathDelimiters } from "./markdown-renderer";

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

describe("H203 incremental streaming blocks & O(N) TeX math normalization", () => {
  it("freezes closed prefix blocks across streaming deltas and avoids remount when streaming finishes", () => {
    const p1 = "第一段已经写完的内容。";
    const p2Start = "第二段正在输出";
    const { container, rerender } = render(<MarkdownText text={`${p1}\n\n${p2Start}`} streaming />);

    const blocksBefore = container.querySelectorAll("p");
    expect(blocksBefore).toHaveLength(2);
    const firstParagraphNode = blocksBefore[0]!;
    const secondBlockWrapperBefore = blocksBefore[1]!.closest("[class*='markdownBlock']")!;

    // Streaming appends to paragraph 2 and opens paragraph 3: paragraph 1 DOM node must stay identical.
    const grown = `${p1}\n\n${p2Start}并且补充完整。\n\n第三段开始流式吐字`;
    rerender(<MarkdownText text={grown} streaming />);

    const paragraphsMid = container.querySelectorAll("p");
    expect(paragraphsMid).toHaveLength(3);
    expect(paragraphsMid[0]).toBe(firstParagraphNode);
    expect(paragraphsMid[1]!.closest("[class*='markdownBlock']")).toBe(secondBlockWrapperBefore);
    // Newly mounted third block receives stream-enter animation attribute.
    expect(paragraphsMid[2]!.closest("[data-stream-enter='true']")).not.toBeNull();

    // Flipping streaming -> false keeps all block wrappers mounted with 0 unmount/remount.
    const wrappersBeforeComplete = Array.from(container.querySelectorAll("[class*='markdownBlock']"));
    rerender(<MarkdownText text={grown} streaming={false} />);
    const wrappersAfterComplete = Array.from(container.querySelectorAll("[class*='markdownBlock']"));

    expect(wrappersAfterComplete).toHaveLength(wrappersBeforeComplete.length);
    for (let i = 0; i < wrappersBeforeComplete.length; i += 1) {
      expect(wrappersAfterComplete[i]).toBe(wrappersBeforeComplete[i]);
    }
    expect(container.querySelectorAll("p")[0]).toBe(firstParagraphNode);
  });

  it("keeps footnotes intact when splitting streaming blocks", () => {
    const md = "正文引用[^1]\n\n中间段落\n\n[^1]: 这里是脚注正文";
    const { container } = render(<MarkdownText text={md} streaming />);
    expect(container.textContent).toContain("正文引用");
    expect(container.textContent).toContain("这里是脚注正文");
    expect(container.querySelector("section[data-footnotes]")).not.toBeNull();
  });

  it("normalizes LaTeX delimiters in linear O(N) time while preserving code spans and fences", () => {
    const sample = [
      "行内公式 \\(a^2 + b^2 = c^2\\) 与块公式：",
      "\\[",
      "\\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}",
      "\\]",
      "行内代码 `\\(not_math\\)` 与转义 \\\\(literal\\\\) 不变。",
      "   ```tex",
      "   \\(inside_indented_fence\\)",
      "   ```",
      "~~~",
      "\\[inside_tilde_fence\\]",
      "~~~",
    ].join("\n");

    const normalized = normalizeTexMathDelimiters(sample);
    expect(normalized).toContain("$a^2 + b^2 = c^2$");
    expect(normalized).toContain("$$\n\\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}\n$$");
    expect(normalized).toContain("`\\(not_math\\)`");
    expect(normalized).toContain("\\\\(literal\\\\)");
    expect(normalized).toContain("\\(inside_indented_fence\\)");
    expect(normalized).toContain("\\[inside_tilde_fence\\]");

    // Large document regression: 400 lines with 200 inline/block formulas + unclosed \( at tail.
    const bigLines: string[] = [];
    for (let i = 0; i < 200; i += 1) {
      bigLines.push(`第 ${i} 行公式 \\(x_${i} + y_${i} = z_${i}\\) 与说明文本。`);
      bigLines.push(`\\[ f_${i}(t) = \\int_0^t g_${i}(s)\\,ds \\]`);
    }
    bigLines.push("尾部未闭合 \\(pending_token");
    const bigInput = bigLines.join("\n");

    const start = performance.now();
    const bigOut = normalizeTexMathDelimiters(bigInput);
    const elapsedMs = performance.now() - start;

    expect(bigOut).toContain("$x_0 + y_0 = z_0$");
    expect(bigOut).toContain("$x_199 + y_199 = z_199$");
    expect(bigOut).toContain("尾部未闭合 \\(pending_token");
    // O(N) single-pass takes <5ms on modern CPUs; 250ms ceiling guards against quadratic regression even on slow CI.
    expect(elapsedMs).toBeLessThan(250);
  });
});
