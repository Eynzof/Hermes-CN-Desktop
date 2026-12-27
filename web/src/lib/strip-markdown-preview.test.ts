import { describe, expect, it } from "vitest";
import { stripMarkdownPreview } from "./strip-markdown-preview";

describe("stripMarkdownPreview", () => {
  it("strips inline emphasis, strikethrough, inline code, links, and images", () => {
    expect(
      stripMarkdownPreview(
        "请看 **核心结论**、__重点__、*斜体*、~~废弃~~、`read_file`、[架构文档](https://example.com) 和 ![示意图](chart.png)",
      ),
    ).toBe("请看 核心结论、重点、斜体、废弃、read_file、架构文档 和 [图片]");
  });

  it("strips headings, blockquotes, lists, horizontal rules, and collapses newlines", () => {
    const md = [
      "## 六维对比",
      "",
      "> 引用说明",
      "> 第二行",
      "---",
      "- [x] 第一项",
      "- 第二项",
      "1. 第三项",
    ].join("\n");

    expect(stripMarkdownPreview(md)).toBe("六维对比 引用说明 第二行 第一项 第二项 第三项");
  });

  it("cleans backend-truncated previews with unclosed Markdown markers", () => {
    expect(stripMarkdownPreview("**研发组月度订阅审...")).toBe("研发组月度订阅审...");
    expect(stripMarkdownPreview("**核心判断：6 人试...")).toBe("核心判断：6 人试...");
    expect(stripMarkdownPreview("归档完成：**《Q1 AI 报告...")).toBe("归档完成：《Q1 AI 报告...");
    expect(stripMarkdownPreview("查看 [完整报告](https://example.com/long...")).toBe("查看 完整报告");
    expect(stripMarkdownPreview("附图：![架构图](https://example.com/a...")).toBe("附图：[图片]");
  });

  it("flattens Markdown tables cleanly and drops separator lines", () => {
    const md = [
      "| 维度 | 本地开源 | 云端闭源 |",
      "|---|---|---|",
      "| 成本 | 前期重投入 | 按量付费 |",
    ].join("\n");

    expect(stripMarkdownPreview(md)).toBe("维度 · 本地开源 · 云端闭源 成本 · 前期重投入 · 按量付费");
  });

  it("preserves snake_case identifiers and arithmetic asterisks", () => {
    expect(stripMarkdownPreview("检查 foo_bar_baz 和 2 * 3 + 4 * 5 的结果")).toBe(
      "检查 foo_bar_baz 和 2 * 3 + 4 * 5 的结果",
    );
  });

  it("supports maxLength truncation with ellipsis", () => {
    expect(stripMarkdownPreview("**一段非常长的思考内容**需要截断展示", 8)).toBe("一段非常长的思考…");
    expect(stripMarkdownPreview("", 20)).toBe("");
    expect(stripMarkdownPreview(null, 20)).toBe("");
  });

  it("strips complete [Hermes UI Workspace] context blocks while preserving real user text", () => {
    const multiline = [
      "[Hermes UI Workspace]",
      "workspace=/workspace/demo-project",
      "instruction=The user selected this folder as the workspace. Use it as the root for relative file paths and new shell commands.",
      "[/Hermes UI Workspace]",
      "",
      "帮我检查一下配置文件",
    ].join("\n");

    expect(stripMarkdownPreview(multiline)).toBe("帮我检查一下配置文件");

    const singleLine =
      "[Hermes UI Workspace] workspace=/workspace/demo instruction=The user selected this folder. [/Hermes UI Workspace] 在吗在吗";
    expect(stripMarkdownPreview(singleLine)).toBe("在吗在吗");

    const headerOnly =
      "[Hermes UI Workspace]\nworkspace=/workspace/demo\ninstruction=The user selected this folder.\n[/Hermes UI Workspace]";
    expect(stripMarkdownPreview(headerOnly)).toBe("");
  });

  it("strips truncated unclosed [Hermes UI Workspace] remnants and missing-bracket prefixes safely", () => {
    expect(
      stripMarkdownPreview(
        "[Hermes UI Workspace] workspace=/workspace/demo-project instruction=The user selec...",
      ),
    ).toBe("");
    expect(stripMarkdownPreview("[Hermes UI Workspace] workspace...")).toBe("");
    expect(stripMarkdownPreview("[Hermes UI Workspace]...")).toBe("");
    expect(
      stripMarkdownPreview(
        "Hermes UI Workspace] workspace=/workspace/demo-project instruction=The user...",
      ),
    ).toBe("");
    expect(stripMarkdownPreview("Hermes UI Workspace] workspace...")).toBe("");
    expect(stripMarkdownPreview("Hermes UI Workspace]...")).toBe("");
    expect(
      stripMarkdownPreview(
        "Hermes UI Workspace] workspace=/workspace/demo instruction=desc [/Hermes UI Workspace] 收到请回复",
      ),
    ).toBe("收到请回复");
    // Normal prose mentioning the label without the injected header format stays intact.
    expect(stripMarkdownPreview("请解释一下 Hermes UI Workspace 的作用")).toBe(
      "请解释一下 Hermes UI Workspace 的作用",
    );
  });
});
