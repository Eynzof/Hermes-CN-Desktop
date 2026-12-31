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
    expect(stripMarkdownPreview("[Hermes UI Workspace] 实现细节讨论")).toBe(
      "[Hermes UI Workspace] 实现细节讨论",
    );
  });

  it("strips complete, truncated, and missing-bracket [Hermes UI Image] protocol blocks while preserving ordinary prose (P2-04)", () => {
    const multiline = [
      "[Hermes UI Image]",
      "name=rc1-icon.png",
      "description:",
      "[User attached image: rc1-icon.png]",
      "[/Hermes UI Image]",
      "",
      "帮我看下这张图里的配色",
    ].join("\n");
    expect(stripMarkdownPreview(multiline)).toBe("帮我看下这张图里的配色");

    const singleLine =
      "[Hermes UI Image] name=shot.png description: [User attached image: shot.png] [/Hermes UI Image] 检查对齐";
    expect(stripMarkdownPreview(singleLine)).toBe("检查对齐");

    const multiple =
      "[Hermes UI Image] name=a.png [/Hermes UI Image] [Hermes UI Image] name=b.png description: ok [/Hermes UI Image] 对比差异";
    expect(stripMarkdownPreview(multiple)).toBe("对比差异");

    // Truncated unclosed forms
    expect(stripMarkdownPreview("[Hermes UI Image] name=rc1.png description: [User at...")).toBe("");
    expect(stripMarkdownPreview("[Hermes UI Image] nam...")).toBe("");
    expect(stripMarkdownPreview("[Hermes UI Image]...")).toBe("");
    expect(stripMarkdownPreview("[Hermes UI Image]")).toBe("");
    expect(stripMarkdownPreview("[Hermes UI Image] name=a.png [/Hermes UI Image]...")).toBe("");

    // Missing leading '[' forms
    expect(stripMarkdownPreview("Hermes UI Image] name=legacy.png description: [User at...")).toBe("");
    expect(stripMarkdownPreview("Hermes UI Image]...")).toBe("");
    expect(
      stripMarkdownPreview("Hermes UI Image] name=legacy.png description: ok [/Hermes UI Image] 收到请回复"),
    ).toBe("收到请回复");

    // Combined workspace + image blocks
    expect(
      stripMarkdownPreview(
        "[Hermes UI Workspace]\nworkspace=/demo\n[/Hermes UI Workspace]\n\n[Hermes UI Image]\nname=shot.png\ndescription:\n[User attached image: shot.png]\n[/Hermes UI Image]\n\n分析这份截图",
      ),
    ).toBe("分析这份截图");

    // Ordinary prose discussing [Hermes UI Image] must NOT be stripped
    expect(stripMarkdownPreview("讨论 [Hermes UI Image] 实现细节")).toBe(
      "讨论 [Hermes UI Image] 实现细节",
    );
    expect(stripMarkdownPreview("[Hermes UI Image] 实现细节")).toBe(
      "[Hermes UI Image] 实现细节",
    );
    expect(stripMarkdownPreview("请解释什么是 [Hermes UI Image]")).toBe(
      "请解释什么是 [Hermes UI Image]",
    );
  });

  it("preserves exact UTF-16 indices around variable-length lowercase Unicode chars like İ (U+0130)", () => {
    // Single and multiple İ before a complete [Hermes UI Image] block
    expect(
      stripMarkdownPreview(
        "İ [Hermes UI Image]\nname=a.png\n[/Hermes UI Image] 1234567890",
      ),
    ).toBe("İ 1234567890");
    expect(
      stripMarkdownPreview(
        "İİİİİ [Hermes UI Image]\nname=a.png\n[/Hermes UI Image] 1234567890",
      ),
    ).toBe("İİİİİ 1234567890");
    expect(
      stripMarkdownPreview(
        "İİİİİ [Hermes UI Workspace]\nworkspace=/demo\n[/Hermes UI Workspace] 保留后缀",
      ),
    ).toBe("İİİİİ 保留后缀");

    // İ inside [Hermes UI Workspace] and [Hermes UI Image] blocks must not swallow trailing text
    expect(
      stripMarkdownPreview(
        "[Hermes UI Workspace]\nworkspace=/İİİİİ\n[/Hermes UI Workspace] 保留全部中文后缀",
      ),
    ).toBe("保留全部中文后缀");
    expect(
      stripMarkdownPreview(
        "[Hermes UI Image]\nname=İstanbul_İzmir.png\ndescription:\nİçerik açıklaması\n[/Hermes UI Image] 保留全部中文后缀",
      ),
    ).toBe("保留全部中文后缀");

    // İ between two protocol blocks
    expect(
      stripMarkdownPreview(
        "[Hermes UI Workspace]\nworkspace=/İstanbul\n[/Hermes UI Workspace]\nİİİİİ 中间正文\n[Hermes UI Image]\nname=İzmir.png\n[/Hermes UI Image]\n结尾全部保留",
      ),
    ).toBe("İİİİİ 中间正文 结尾全部保留");

    // İ before truncated unclosed protocol blocks
    expect(
      stripMarkdownPreview(
        "İİİİİ [Hermes UI Image] name=İstanbul.png description: [User at...",
      ),
    ).toBe("İİİİİ");
    expect(
      stripMarkdownPreview(
        "İİİİİ [Hermes UI Workspace] workspace=/İİİİİ instruction=The user selec...",
      ),
    ).toBe("İİİİİ");

    // İ inside missing-leading-bracket block and in ordinary prose mentioning the tag
    expect(
      stripMarkdownPreview(
        "Hermes UI Image] name=İstanbul_İzmir.png [/Hermes UI Image] 保留全部后缀",
      ),
    ).toBe("保留全部后缀");
    expect(
      stripMarkdownPreview("İİİİİ 讨论 [Hermes UI Image] 实现细节"),
    ).toBe("İİİİİ 讨论 [Hermes UI Image] 实现细节");
  });

  it("handles huge repeated unclosed protocol tags and spaces in linear O(N) time (< 50ms) (P2-04)", () => {
    const cases = [
      `${"[Hermes UI Image]".repeat(20_000)}${" ".repeat(50_000)}`,
      `${"[Hermes UI Workspace]".repeat(20_000)}${" ".repeat(50_000)}`,
      `${"[Hermes UI Image]".repeat(20_000)}${" ".repeat(50_000)}x`,
      `${"İ".repeat(20_000)}${"[Hermes UI Image]".repeat(20_000)}${" ".repeat(50_000)}`,
    ];

    for (const input of cases) {
      const start = performance.now();
      stripMarkdownPreview(input);
      const elapsed = performance.now() - start;
      expect(elapsed).toBeLessThan(50);
    }
  });
});
