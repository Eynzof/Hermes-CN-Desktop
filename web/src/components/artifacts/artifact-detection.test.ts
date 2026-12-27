import { describe, expect, it } from "vitest";
import {
  HTML_DOC_MIN_CHARS,
  STREAMING_HTML_DOC_MIN_CHARS,
  splitMarkdownWithArtifacts,
} from "./artifact-detection";

const shortFullHtml = [
  "<!DOCTYPE html>",
  '<html lang="zh-CN">',
  "<head><title>演示页</title></head>",
  "<body><h1>代码高亮测试</h1><p>这是一段超过 160 字符但小于 600 字符的简短 HTML 示例文档，用于验证多语言教学场景与流式阶段不被误劫持。</p></body>",
  "</html>",
].join("\n");

const largeFullHtml = [
  "<!DOCTYPE html>",
  '<html lang="zh-CN">',
  "<head><title>独立报表</title></head>",
  `<body><h1>独立交互报表</h1><main>${"<section><p>可视化指标内容与说明段落。</p></section>".repeat(20)}</main></body>`,
  "</html>",
].join("\n");

const largeSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200"><title>架构图</title><path d="${"M0 0 L10 10 ".repeat(120)}"/></svg>`;

describe("splitMarkdownWithArtifacts — streaming & multi-language showcase guards", () => {
  it("keeps unclosed fences as plain markdown while streaming", () => {
    const unclosedHtml = `先看页面：\n\n\`\`\`html\n${largeFullHtml}`;
    expect(splitMarkdownWithArtifacts(unclosedHtml, true)).toEqual([
      { type: "markdown", text: unclosedHtml },
    ]);

    const unclosedSvg = `矢量图：\n\n\`\`\`svg\n${largeSvg}`;
    expect(splitMarkdownWithArtifacts(unclosedSvg, true)).toEqual([
      { type: "markdown", text: unclosedSvg },
    ]);

    const unclosedSlides = "幻灯片：\n\n```slides\n# 封面\n\n---\n\n## 正文";
    expect(splitMarkdownWithArtifacts(unclosedSlides, true)).toEqual([
      { type: "markdown", text: unclosedSlides },
    ]);
  });

  it("defers short HTML docs (< 600 chars) while streaming and extracts standalone HTML after completion", () => {
    expect(shortFullHtml.length).toBeGreaterThanOrEqual(HTML_DOC_MIN_CHARS);
    expect(shortFullHtml.length).toBeLessThan(STREAMING_HTML_DOC_MIN_CHARS);

    const standaloneMd = `已完成页面：\n\n\`\`\`html\n${shortFullHtml}\n\`\`\``;
    // During streaming: do not prematurely hijack a short HTML snippet.
    expect(splitMarkdownWithArtifacts(standaloneMd, true)).toEqual([
      { type: "markdown", text: standaloneMd },
    ]);

    // After streaming finishes: standalone HTML doc still becomes a page artifact.
    const finished = splitMarkdownWithArtifacts(standaloneMd, false);
    expect(finished).toHaveLength(2);
    expect(finished[0]).toEqual({ type: "markdown", text: "已完成页面：\n" });
    expect(finished[1]?.type).toBe("artifact");
    if (finished[1]?.type === "artifact") {
      expect(finished[1].artifact.kind).toBe("page");
      expect(finished[1].artifact.title).toBe("演示页");
    }
  });

  it("does not hijack HTML snippets or long code blocks inside >= 3-language showcases", () => {
    const longPython = Array.from(
      { length: 55 },
      (_, i) => `def step_${i}(value: int) -> int:\n    return value + ${i}`,
    ).join("\n");

    const showcase = [
      "下面展示多种语言的语法高亮效果：",
      "",
      "```tsx",
      "export function Badge({ label }: { label: string }) {",
      "  return <span>{label}</span>;",
      "}",
      "```",
      "",
      "```python",
      longPython,
      "```",
      "",
      "```rust",
      'pub fn greet() -> &\'static str { "hermes" }',
      "```",
      "",
      "```html",
      shortFullHtml,
      "```",
    ].join("\n");

    expect(splitMarkdownWithArtifacts(showcase, true)).toEqual([
      { type: "markdown", text: showcase },
    ]);
    expect(splitMarkdownWithArtifacts(showcase, false)).toEqual([
      { type: "markdown", text: showcase },
    ]);
  });

  it("still extracts standalone large HTML, SVG, and slides artifacts normally", () => {
    expect(largeFullHtml.length).toBeGreaterThanOrEqual(STREAMING_HTML_DOC_MIN_CHARS);

    const htmlMsg = `已生成报表：\n\n\`\`\`html\n${largeFullHtml}\n\`\`\``;
    const htmlStreaming = splitMarkdownWithArtifacts(htmlMsg, true);
    expect(htmlStreaming.some((seg) => seg.type === "artifact" && seg.artifact.kind === "page")).toBe(true);

    const svgMsg = `已生成拓扑图：\n\n\`\`\`svg\n${largeSvg}\n\`\`\``;
    const svgFinished = splitMarkdownWithArtifacts(svgMsg, false);
    expect(svgFinished.some((seg) => seg.type === "artifact" && seg.artifact.kind === "svg")).toBe(true);

    const slidesMsg = "已生成演示文稿：\n\n```slides\n# 封面\n\n---\n\n## 总结\n```";
    const slidesFinished = splitMarkdownWithArtifacts(slidesMsg, false);
    expect(slidesFinished.some((seg) => seg.type === "artifact" && seg.artifact.kind === "slides")).toBe(true);
  });
});
