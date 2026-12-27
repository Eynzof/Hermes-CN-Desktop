import { describe, expect, it } from "vitest";
import { buildArtifactThemeMessage } from "./artifact-theme";
import { buildStandaloneSlidesHtml, parseSlidesMarkdown } from "./slides-parser";

describe("parseSlidesMarkdown", () => {
  it("splits slides on blank-line-delimited --- and defaults to 16:9", () => {
    const md = [
      "# Hermes 发布概览",
      "",
      "第一页副标题",
      "",
      "---",
      "",
      "## 核心特性",
      "",
      "- 多格式产物渲染",
      "- 安全沙箱预览",
      "",
      "---",
      "",
      "## 架构图",
      "",
      "```yaml",
      "---",
      "key: value",
      "---",
      "```",
    ].join("\n");

    const deck = parseSlidesMarkdown(md);
    expect(deck.aspect).toBe("16:9");
    expect(deck.slides).toHaveLength(3);
    expect(deck.slides[0]?.isCover).toBe(true);
    expect(deck.slides[0]?.title).toBe("Hermes 发布概览");
    expect(deck.slides[1]?.isCover).toBe(false);
    expect(deck.slides[1]?.title).toBe("核心特性");
    // `---` inside a fenced YAML block must NOT split into extra slides.
    expect(deck.slides[2]?.markdown).toContain("key: value");
  });

  it("recognizes <!-- aspect: 4:3 --> on slide 1 and strips the directive from markdown", () => {
    const md = [
      "<!-- aspect: 4:3 -->",
      "# 季度复盘",
      "",
      "---",
      "",
      "## 指标总结",
    ].join("\n");

    const deck = parseSlidesMarkdown(md);
    expect(deck.aspect).toBe("4:3");
    expect(deck.slides).toHaveLength(2);
    expect(deck.slides[0]?.isCover).toBe(true);
    expect(deck.slides[0]?.markdown).not.toContain("aspect:");
    expect(deck.slides[0]?.markdown).toContain("# 季度复盘");
  });

  it("extracts trailing Note: speaker notes without corrupting fenced code blocks", () => {
    const md = [
      "# 封面",
      "",
      "Note: 开场问候，控制在 30 秒内。",
      "提醒听众提问环节在最后。",
      "",
      "---",
      "",
      "## 代码演示",
      "",
      "```txt",
      "Note: this is inside a code fence, not speaker notes",
      "```",
      "",
      "Note: 这里重点讲解沙箱隔离策略。",
    ].join("\n");

    const deck = parseSlidesMarkdown(md);
    expect(deck.slides).toHaveLength(2);
    expect(deck.slides[0]?.notes).toBe("开场问候，控制在 30 秒内。\n提醒听众提问环节在最后。");
    expect(deck.slides[0]?.markdown).not.toContain("开场问候");

    expect(deck.slides[1]?.markdown).toContain("Note: this is inside a code fence");
    expect(deck.slides[1]?.notes).toBe("这里重点讲解沙箱隔离策略。");
    expect(deck.slides[1]?.markdown).not.toContain("沙箱隔离策略");
  });

  it("builds a standalone HTML deck with print page breaks and keyboard controls", () => {
    const deck = parseSlidesMarkdown("<!-- aspect: 4:3 -->\n# 标题\n\nNote: 备注\n\n---\n\n## 第二页");
    const html = buildStandaloneSlidesHtml("季度汇报", deck, buildArtifactThemeMessage("dark-modern"));

    expect(html).toContain("<!DOCTYPE html>");
    expect(html).toContain("<title>季度汇报</title>");
    expect(html).toContain("aspect-ratio: 4 / 3");
    expect(html).toContain("@media print");
    expect(html).toContain("ArrowRight");
    expect(html).toContain("备注");
    expect(html).toContain("#111111");
  });
});
