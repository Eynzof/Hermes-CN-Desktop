// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  MarkdownText,
  normalizeTexMathDelimiters,
  repairStreamingTail,
  splitStableMarkdownBlocks,
} from "./markdown-renderer";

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

    const grown = `${p1}\n\n${p2Start}并且补充完整。\n\n第三段开始流式吐字`;
    rerender(<MarkdownText text={grown} streaming />);

    const paragraphsMid = container.querySelectorAll("p");
    expect(paragraphsMid).toHaveLength(3);
    expect(paragraphsMid[0]).toBe(firstParagraphNode);
    expect(paragraphsMid[1]!.closest("[class*='markdownBlock']")).toBe(secondBlockWrapperBefore);
    // Newly mounted third block receives stream-enter animation attribute while streaming.
    expect(paragraphsMid[2]!.closest("[data-stream-enter='true']")).not.toBeNull();

    // Flipping streaming -> false keeps all block wrappers mounted with 0 unmount/remount
    // and clears data-stream-enter.
    const wrappersBeforeComplete = Array.from(container.querySelectorAll("[class*='markdownBlock']"));
    rerender(<MarkdownText text={grown} streaming={false} />);
    const wrappersAfterComplete = Array.from(container.querySelectorAll("[class*='markdownBlock']"));

    expect(wrappersAfterComplete).toHaveLength(wrappersBeforeComplete.length);
    for (let i = 0; i < wrappersBeforeComplete.length; i += 1) {
      expect(wrappersAfterComplete[i]).toBe(wrappersBeforeComplete[i]);
    }
    expect(container.querySelectorAll("[data-stream-enter='true']")).toHaveLength(0);
    expect(container.querySelectorAll("p")[0]).toBe(firstParagraphNode);
  });

  it("never triggers data-stream-enter on non-streaming block appends (P2-1)", () => {
    const { container, rerender } = render(<MarkdownText text="第一段静态正文。" streaming={false} />);
    expect(container.querySelectorAll("[data-stream-enter='true']")).toHaveLength(0);

    rerender(<MarkdownText text={"第一段静态正文。\n\n第二段非流式追加正文。"} streaming={false} />);
    expect(container.querySelectorAll("p")).toHaveLength(2);
    expect(container.querySelectorAll("[data-stream-enter='true']")).toHaveLength(0);
  });

  it("keeps multiline reference links, non-ASCII Chinese footnotes, and late definitions in one scope without block collapse (P1-2)", () => {
    // 1. Multiline reference link definition `[doc]:\n  https://example.org`.
    const multilineRef = "[open][doc]\n\n[doc]:\n  https://example.org";
    const refView = render(<MarkdownText text={multilineRef} streaming />);
    const link = refView.container.querySelector("a");
    expect(link).not.toBeNull();
    expect(link?.textContent).toBe("open");
    expect(link?.getAttribute("href")).toBe("https://example.org/");
    refView.unmount();

    // 2. Non-ASCII Chinese footnote with indented multiline body.
    const cjkFootnote = "foo[^脚注]\n\nextra\n\n[^脚注]:\n    hello";
    const fnView = render(<MarkdownText text={cjkFootnote} streaming />);
    expect(fnView.container.textContent).toContain("foo");
    expect(fnView.container.textContent).toContain("hello");
    expect(fnView.container.querySelector("section[data-footnotes]")).not.toBeNull();
    fnView.unmount();

    // 3. Late-arriving single-line reference definition: block count stays 1 from the
    //    initial reference usage so mounted DOM wrappers never collapse or drop selection.
    const beforeDef = "[open][doc]\n\nmiddle paragraph";
    const afterDef = `${beforeDef}\n\n[doc]: https://example.org`;
    expect(splitStableMarkdownBlocks(beforeDef)).toHaveLength(1);
    expect(splitStableMarkdownBlocks(afterDef)).toHaveLength(1);

    const lateView = render(<MarkdownText text={beforeDef} streaming />);
    const wrapperBefore = lateView.container.querySelector("[class*='markdownBlock']");
    const middleBefore = lateView.container.querySelectorAll("p")[1];
    expect(wrapperBefore).not.toBeNull();
    expect(middleBefore?.textContent).toBe("middle paragraph");

    lateView.rerender(<MarkdownText text={afterDef} streaming />);
    const wrappersAfter = lateView.container.querySelectorAll("[class*='markdownBlock']");
    expect(wrappersAfter).toHaveLength(1);
    expect(wrappersAfter[0]).toBe(wrapperBefore);
    // Middle paragraph DOM node stays mounted in place so text selection is preserved.
    expect(lateView.container.querySelectorAll("p")[1]).toBe(middleBefore);
    const resolvedLink = lateView.container.querySelector("a");
    expect(resolvedLink?.textContent).toBe("open");
    expect(resolvedLink?.getAttribute("href")).toBe("https://example.org/");
  });

  it("updates incrementally growing footnotes and list/heading/blockquote/table reference links identically to fresh mount (R2 P1-1)", () => {
    // 1. Chinese footnote growing `he` -> `hello` -> completed.
    const cjkPartial = "foo[^脚注]\n\nextra\n\n[^脚注]:\n    he";
    const cjkFull = `${cjkPartial}llo`;
    const cjkLive = render(<MarkdownText text={cjkPartial} streaming />);
    expect(cjkLive.container.textContent).toContain("he");
    cjkLive.rerender(<MarkdownText text={cjkFull} streaming />);
    expect(cjkLive.container.textContent).toContain("hello");
    cjkLive.rerender(<MarkdownText text={cjkFull} streaming={false} />);
    const cjkFresh = render(<MarkdownText text={cjkFull} streaming={false} />);
    expect(cjkLive.container.innerHTML).toBe(cjkFresh.container.innerHTML);
    cjkLive.unmount();
    cjkFresh.unmount();

    // 2. ASCII footnote growing `he` -> `hello` -> completed.
    const asciiPartial = "foo[^1]\n\nextra\n\n[^1]:\n    he";
    const asciiFull = `${asciiPartial}llo`;
    const asciiLive = render(<MarkdownText text={asciiPartial} streaming />);
    asciiLive.rerender(<MarkdownText text={asciiFull} streaming />);
    asciiLive.rerender(<MarkdownText text={asciiFull} streaming={false} />);
    const asciiFresh = render(<MarkdownText text={asciiFull} streaming={false} />);
    expect(asciiLive.container.innerHTML).toBe(asciiFresh.container.innerHTML);
    asciiLive.unmount();
    asciiFresh.unmount();

    // 3. List reference link growing URL `https://example.org` -> `/path` -> completed.
    const listPartial = "- [open][doc]\n\n[doc]: https://example.org";
    const listFull = `${listPartial}/path`;
    const listLive = render(<MarkdownText text={listPartial} streaming />);
    expect(listLive.container.querySelector("a")?.getAttribute("href")).toBe("https://example.org/");
    listLive.rerender(<MarkdownText text={listFull} streaming />);
    expect(listLive.container.querySelector("a")?.getAttribute("href")).toBe(
      "https://example.org/path",
    );
    listLive.rerender(<MarkdownText text={listFull} streaming={false} />);
    const listFresh = render(<MarkdownText text={listFull} streaming={false} />);
    expect(listLive.container.innerHTML).toBe(listFresh.container.innerHTML);
    listLive.unmount();
    listFresh.unmount();

    // 4. Late-arriving definition inside heading, blockquote, and table.
    const containersBefore = "## [open][doc]\n\n> [open][doc]\n\n| Col |\n| --- |\n| [open][doc] |";
    const containersAfter = `${containersBefore}\n\n[doc]: https://example.org/late`;
    const containersLive = render(<MarkdownText text={containersBefore} streaming />);
    containersLive.rerender(<MarkdownText text={containersAfter} streaming />);
    containersLive.rerender(<MarkdownText text={containersAfter} streaming={false} />);
    const containersFresh = render(<MarkdownText text={containersAfter} streaming={false} />);
    expect(containersLive.container.querySelectorAll('a[href="https://example.org/late"]')).toHaveLength(3);
    expect(containersLive.container.innerHTML).toBe(containersFresh.container.innerHTML);
  });

  it("matches fence container prefix and <4 relative indent so > ~~~ or 4-space ~~~ inside a top-level fence never closes it early (R2 P1-2)", () => {
    const bqInsideTopFence = "~~~md\n> ~~~\n\\(literal\\)\n~~~\n\nAfter \\(outside\\)";
    const bqOut = normalizeTexMathDelimiters(bqInsideTopFence);
    expect(bqOut).toBe("~~~md\n> ~~~\n\\(literal\\)\n~~~\n\nAfter $outside$");

    const indentedInsideTopFence = "~~~md\n    ~~~\n\\(literal\\)\n~~~\n\nAfter \\(outside\\)";
    const indentedOut = normalizeTexMathDelimiters(indentedInsideTopFence);
    expect(indentedOut).toBe("~~~md\n    ~~~\n\\(literal\\)\n~~~\n\nAfter $outside$");

    // Top-level unclosed fence containing `> ~~~` must remain unclosed for tail repair.
    const unclosedWithBq = "~~~md\n> ~~~\n**inside";
    expect(repairStreamingTail(unclosedWithBq)).toBe(unclosedWithBq);

    // Exiting a blockquote closes a blockquote-nested fence cleanly.
    const bqFenceExit = "> ~~~md\n> \\(literal\\)\n\nAfter \\(outside\\)";
    expect(normalizeTexMathDelimiters(bqFenceExit)).toBe(
      "> ~~~md\n> \\(literal\\)\n\nAfter $outside$",
    );
  });

  it("normalizes LaTeX delimiters in strict O(N) time including 16k backslash stress input (P1-4)", () => {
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
    expect(elapsedMs).toBeLessThan(250);

    // P1-4 adversarial stress: 16,000 consecutive backslashes followed by \(x\) must run in O(N).
    const slashStress = `${"\\".repeat(16_000)}\\(x\\)`;
    const slashStart = performance.now();
    const slashOut = normalizeTexMathDelimiters(slashStress);
    const slashMs = performance.now() - slashStart;
    expect(slashOut).toBe(`${"\\".repeat(16_000)}$x$`);
    expect(slashMs).toBeLessThan(50);
  });

  it("repairs streaming tail in strict O(N) time and preserves multiline bold and list-indented code fences (P1-4, P1-6)", () => {
    // P1-6a: Closed multi-line bold must NOT have an extra `**` appended.
    expect(repairStreamingTail("**strong\nok** next")).toBe("**strong\nok** next");
    // Unclosed multi-line bold still closes cleanly.
    expect(repairStreamingTail("**strong\nstill bold")).toBe("**strong\nstill bold**");

    // P1-6b: List-indented unclosed fenced code block must NOT be altered.
    const listFence = '- item\n\n  ```ts\n  const s = "**"';
    expect(repairStreamingTail(listFence)).toBe(listFence);

    // Closed list-indented fence followed by unclosed bold outside fence still repairs.
    const afterClosedListFence = '- item\n\n  ```ts\n  const s = "**"\n  ```\n\n**open';
    expect(repairStreamingTail(afterClosedListFence)).toBe(`${afterClosedListFence}**`);

    // P1-4 adversarial stress: 8,000 alternating `x~` pairs must run in O(N).
    const tildeStress = "x~".repeat(8_000);
    const tildeStart = performance.now();
    const tildeOut = repairStreamingTail(tildeStress);
    const tildeMs = performance.now() - tildeStart;
    expect(tildeOut).toContain("x\\~x\\~x");
    expect(tildeMs).toBeLessThan(80);
  });
});
