import { describe, expect, it } from "vitest";
import {
  GENERATED_TITLE_MAX_WIDTH,
  sessionDisplayTitle,
  textVisualWidth,
  titleFromPrompt,
  titleWithSessionSuffix,
} from "./session-title";

describe("session title helpers", () => {
  it("builds a compact title from the first prompt", () => {
    expect(titleFromPrompt("  分析一下\n\n这个项目的架构  ")).toBe(
      "分析一下 这个项目的架构",
    );
  });

  it("stops naturally at Chinese punctuation within 30 visual units without ellipsis", () => {
    const title = titleFromPrompt("这是一次调度连通性测试。请调用终端工具检查当前机器架构与目录");
    expect(title).toBe("这是一次调度连通性测试");
    expect(title).not.toContain("...");
    expect(textVisualWidth(title)).toBeLessThanOrEqual(GENERATED_TITLE_MAX_WIDTH);
  });

  it("avoids cutting at very early punctuation and caps long CJK prompts cleanly without ellipsis", () => {
    const withEarlyComma = titleFromPrompt("你好，请帮我排查卡巴斯基杀毒误报并整理打包排查方案");
    expect(withEarlyComma).not.toBe("你好");
    expect(withEarlyComma).not.toContain("...");
    expect(textVisualWidth(withEarlyComma)).toBeLessThanOrEqual(GENERATED_TITLE_MAX_WIDTH);

    const pureCjk = titleFromPrompt("排查左侧双栏宽度字体对比度和文件夹展开动画收口清单");
    expect(pureCjk).toBe("排查左侧双栏宽度字体对比度和文");
    expect(pureCjk).not.toContain("...");
    expect(textVisualWidth(pureCjk)).toBeLessThanOrEqual(GENERATED_TITLE_MAX_WIDTH);
  });

  it("caps English and mixed prompts on word boundaries within 30 visual units without ellipsis", () => {
    const english = titleFromPrompt("Investigate websocket reconnection loop after macOS wake");
    expect(english).toBe("Investigate websocket");
    expect(english).not.toContain("...");
    expect(textVisualWidth(english)).toBeLessThanOrEqual(GENERATED_TITLE_MAX_WIDTH);

    const mixed = titleFromPrompt("修复 MoA 配置页面报错与 subagent watchdog 误报问题");
    expect(mixed).not.toContain("...");
    expect(textVisualWidth(mixed)).toBeLessThanOrEqual(GENERATED_TITLE_MAX_WIDTH);

    const markerPrompt = titleFromPrompt("e2e-busy-run-00m1234567 slow-reply-e2e 正在回复的对话");
    expect(markerPrompt).toContain("e2e-busy-run-00m1234567");
    expect(textVisualWidth(markerPrompt)).toBeLessThanOrEqual(GENERATED_TITLE_MAX_WIDTH);
  });

  it("falls back from title to preview to id for display", () => {
    expect(
      sessionDisplayTitle({
        id: "20260426_000000_abcd",
        title: "",
        preview: "帮我检查 UI 会话标题",
      }),
    ).toBe("帮我检查 UI 会话标题");

    expect(
      sessionDisplayTitle({
        id: "20260426_000000_abcd",
        title: null,
        preview: "",
      }),
    ).toBe("20260426_000000_abcd");
  });

  it("strips Markdown syntax from titles and truncated previews", () => {
    expect(
      sessionDisplayTitle({
        id: "20260426_000000_abcd",
        title: null,
        preview: "**核心判断：6 人试...",
      }),
    ).toBe("核心判断：6 人试...");

    expect(titleFromPrompt("## 架构评审\n请看 **关键指标**")).toBe("架构评审 请看 关键指标");
  });

  it("can add a session suffix after duplicate-title failures without overflowing width", () => {
    expect(titleWithSessionSuffix("重复标题", "20260426_000000_abcd12")).toBe(
      "重复标题 abcd12",
    );

    const longWithSuffix = titleWithSessionSuffix(
      "这是一个非常长的重复会话标题需要追加后缀",
      "20260426_000000_abcd12",
    );
    expect(longWithSuffix.endsWith(" abcd12")).toBe(true);
    expect(longWithSuffix).not.toContain("...");
    expect(textVisualWidth(longWithSuffix)).toBeLessThanOrEqual(GENERATED_TITLE_MAX_WIDTH);
  });

  it("strips complete [Hermes UI Image] blocks and keeps visible user text", () => {
    const multiline = [
      "[Hermes UI Image]",
      "name=rc1-icon.png",
      "description:",
      "[User attached image: rc1-icon.png]",
      "[/Hermes UI Image]",
      "",
      "帮我看下这张图里的配色是否协调",
    ].join("\n");
    expect(sessionDisplayTitle({ id: "s1", title: null, preview: multiline })).toBe(
      "帮我看下这张图里的配色是否协调",
    );
    expect(titleFromPrompt(multiline)).toBe("帮我看下这张图里的配色是否协调");

    const singleLine =
      "[Hermes UI Image] name=rc1-icon.png description: [User attached image: rc1-icon.png] [/Hermes UI Image] 检查这个按钮对齐";
    expect(sessionDisplayTitle({ id: "s2", title: "", preview: singleLine })).toBe("检查这个按钮对齐");

    const withoutDescription =
      "[Hermes UI Image] name=photo.jpg [/Hermes UI Image] 这张照片在哪拍的";
    expect(sessionDisplayTitle({ id: "s3", title: null, preview: withoutDescription })).toBe(
      "这张照片在哪拍的",
    );

    const multipleImages = [
      "[Hermes UI Image]",
      "name=before.png",
      "description:",
      "Before screenshot",
      "[/Hermes UI Image]",
      "",
      "[Hermes UI Image]",
      "name=after.png",
      "description:",
      "After screenshot",
      "[/Hermes UI Image]",
      "",
      "对比两张截图的差异",
    ].join("\n");
    expect(sessionDisplayTitle({ id: "s4", title: null, preview: multipleImages })).toBe(
      "对比两张截图的差异",
    );

    const withWorkspaceAndImage = [
      "[Hermes UI Workspace]",
      "workspace=/Users/enzo/demo",
      "instruction=Treat this as workspace.",
      "[/Hermes UI Workspace]",
      "",
      "[Hermes UI Image]",
      "name=ga.png",
      "description:",
      "[User attached image: ga.png]",
      "[/Hermes UI Image]",
      "",
      "分析这张报表",
    ].join("\n");
    expect(sessionDisplayTitle({ id: "s5", title: null, preview: withWorkspaceAndImage })).toBe(
      "分析这张报表",
    );
  });

  it("falls back to readable image title for image-only or SQLite-truncated [Hermes UI Image] previews", () => {
    expect(
      sessionDisplayTitle({
        id: "s-trunc-1",
        title: null,
        preview: "[Hermes UI Image] name=rc1-icon.png description: [User at...",
      }),
    ).toBe("图片：rc1-icon.png");

    expect(
      sessionDisplayTitle({
        id: "s-trunc-space",
        title: null,
        preview: "[Hermes UI Image] name=my screen shot.png description: [User at...",
      }),
    ).toBe("图片：my screen shot.png");

    expect(
      sessionDisplayTitle({
        id: "s-trunc-desc-word",
        title: null,
        preview: "[Hermes UI Image] name=rc1-icon.png descr...",
      }),
    ).toBe("图片：rc1-icon.png");

    expect(
      sessionDisplayTitle({
        id: "s-no-desc-only",
        title: null,
        preview: "[Hermes UI Image]\nname=photo.jpg\n[/Hermes UI Image]",
      }),
    ).toBe("图片：photo.jpg");

    expect(
      sessionDisplayTitle({
        id: "s-multi-trunc",
        title: null,
        preview:
          "[Hermes UI Image] name=first.png description: ok [/Hermes UI Image] [Hermes UI Image] name=second.png description: [User at...",
      }),
    ).toBe("图片：first.png");

    expect(
      sessionDisplayTitle({
        id: "s-workspace-then-image-only",
        title: null,
        preview:
          "[Hermes UI Workspace]\nworkspace=/demo\ninstruction=root\n[/Hermes UI Workspace]\n\n[Hermes UI Image]\nname=shot.png\ndescription:\n[User attached image: upload.png]\n[/Hermes UI Image]\n\n@image:/opt/hermes/images/upload.png\n[screenshot]",
      }),
    ).toBe("图片：shot.png");

    expect(
      sessionDisplayTitle({
        id: "s-missing-bracket",
        title: null,
        preview: "Hermes UI Image] name=legacy.png description: [User at...",
      }),
    ).toBe("图片：legacy.png");

    for (const noName of [
      "[Hermes UI Image]",
      "[Hermes UI Image]...",
      "[Hermes UI Image] nam...",
      "[Hermes UI Image] name=",
      "[Hermes UI Image] name=...",
      "[Hermes UI Image] name= description: [User at...",
      "Hermes UI Image]...",
    ]) {
      const display = sessionDisplayTitle({ id: "s-no-name", title: null, preview: noName });
      expect(display).toBe("图片对话");
      expect(display).not.toContain("[Hermes UI Image]");
      expect(display).not.toContain("description:");
    }
  });

  it("preserves formal titles and ordinary text mentioning Hermes UI Image", () => {
    expect(
      sessionDisplayTitle({
        id: "s-formal",
        title: "RC1 图标验收",
        preview: "[Hermes UI Image] name=rc1-icon.png description: [User at...",
      }),
    ).toBe("RC1 图标验收");

    expect(
      sessionDisplayTitle({
        id: "s-prose",
        title: null,
        preview: "请解释一下 Hermes UI Image 的协议格式",
      }),
    ).toBe("请解释一下 Hermes UI Image 的协议格式");

    expect(
      sessionDisplayTitle({
        id: "s-prose-tag-mid",
        title: null,
        preview: "请帮我修一下 [Hermes UI Image] 显示在侧边栏的 bug",
      }),
    ).toBe("请帮我修一下 [Hermes UI Image] 显示在侧边栏的 bug");

    expect(
      sessionDisplayTitle({
        id: "s-prose-tag-end",
        title: null,
        preview: "请解释一下什么是 [Hermes UI Image]",
      }),
    ).toBe("请解释一下什么是 [Hermes UI Image]");
  });

  it("falls back to image title when preview is truncated to ellipsis right after closing tag", () => {
    expect(
      sessionDisplayTitle({
        id: "s-after-close-1",
        title: null,
        preview: "[Hermes UI Image] name=rc1-icon.png description: ok [/Hermes UI Image]...",
      }),
    ).toBe("图片：rc1-icon.png");

    expect(
      sessionDisplayTitle({
        id: "s-after-close-2",
        title: null,
        preview: "[Hermes UI Image] name=rc1-icon.png description: ok [/Hermes UI Image] ...",
      }),
    ).toBe("图片：rc1-icon.png");

    expect(
      sessionDisplayTitle({
        id: "s-after-close-3",
        title: null,
        preview: "[Hermes UI Image] name=rc1-icon.png description: ok [/Hermes UI Image]…",
      }),
    ).toBe("图片：rc1-icon.png");

    expect(
      sessionDisplayTitle({
        id: "s-after-close-noname",
        title: null,
        preview: "[Hermes UI Image] name= description: ok [/Hermes UI Image]...",
      }),
    ).toBe("图片对话");
  });

  it("filters dirty bare/numbered/unclosed protocol tag titles and falls back to cleaned preview without harming bracketed user titles", () => {
    expect(
      sessionDisplayTitle({
        id: "s-ws-bare",
        title: "[Hermes UI Workspace]",
        preview: "帮我排查登录接口超时",
      }),
    ).toBe("帮我排查登录接口超时");

    expect(
      sessionDisplayTitle({
        id: "s-ws-numbered",
        title: "[Hermes UI Workspace] #2",
        preview: "修复子 Agent 面板窄栏溢出",
      }),
    ).toBe("修复子 Agent 面板窄栏溢出");

    expect(
      sessionDisplayTitle({
        id: "s-ws-case-insensitive",
        title: "  [hermes ui workspace] #12  ",
        preview: "[Hermes UI Workspace]\nworkspace=/Users/enzo/demo\n[/Hermes UI Workspace]\n升级网关协议",
      }),
    ).toBe("升级网关协议");

    expect(
      sessionDisplayTitle({
        id: "s-ws-unclosed",
        title: "[Hermes UI Workspace]\nworkspace=/foo",
        preview: "梳理历史脏标题兜底方案",
      }),
    ).toBe("梳理历史脏标题兜底方案");

    expect(
      sessionDisplayTitle({
        id: "s-ws-no-preview",
        title: "[Hermes UI Workspace] #2",
        preview: "[Hermes UI Workspace]\nworkspace=/foo",
      }),
    ).toBe("s-ws-no-preview");

    expect(titleFromPrompt("[Hermes UI Workspace]\nworkspace=/foo")).toBe("");
    expect(titleFromPrompt("[Hermes UI Workspace] #2")).toBe("");
    expect(
      sessionDisplayTitle({
        id: "s-ws-trunc-prefix",
        title: "[Hermes UI Workspace] work...",
        preview: "截断前缀回退预览",
      }),
    ).toBe("截断前缀回退预览");
    expect(
      sessionDisplayTitle({
        id: "s-ws-trunc-instr",
        title: "[Hermes UI Workspace] instr...",
        preview: "指令截断回退预览",
      }),
    ).toBe("指令截断回退预览");

    // Unclosed `[Hermes UI Workspace]` followed by real user prose must NOT be misclassified as dirty.
    expect(
      sessionDisplayTitle({
        id: "s-ws-prose",
        title: "[Hermes UI Workspace] 实现细节讨论",
        preview: "正文预览",
      }),
    ).toBe("[Hermes UI Workspace] 实现细节讨论");

    expect(
      sessionDisplayTitle({
        id: "s-ws-prose-empty-preview",
        title: "[Hermes UI Workspace] 实现细节讨论",
        preview: "",
      }),
    ).toBe("[Hermes UI Workspace] 实现细节讨论");

    expect(titleFromPrompt("[Hermes UI Workspace] 实现细节讨论")).toBe("[Hermes UI Workspace] 实现细节");

    // Leading whitespace exceeding PREVIEW_MARKDOWN_WINDOW (2048) must not drop the real body.
    expect(
      sessionDisplayTitle({
        id: "s-leading-ws",
        title: `${" ".repeat(5_000)}前导超长空格后的真实标题`,
        preview: "fallback",
      }),
    ).toBe("前导超长空格后的真实标题");

    expect(
      sessionDisplayTitle({
        id: "s-img-bare",
        title: "[Hermes UI Image]",
        preview: "帮我检查这张架构图的配色",
      }),
    ).toBe("帮我检查这张架构图的配色");

    expect(
      sessionDisplayTitle({
        id: "s-img-numbered",
        title: "[Hermes UI Image] #3",
        preview: "对比两张截图的布局差异",
      }),
    ).toBe("对比两张截图的布局差异");

    expect(
      sessionDisplayTitle({
        id: "s-img-numbered-named-preview",
        title: "[hermes ui image] #3",
        preview: "[Hermes UI Image]\nname=layout.png\n[/Hermes UI Image]",
      }),
    ).toBe("图片：layout.png");

    expect(
      sessionDisplayTitle({
        id: "s-img-numbered-no-preview",
        title: "[Hermes UI Image] #3",
        preview: "",
      }),
    ).toBe("图片对话");

    // Genuine user titles with brackets must remain completely intact.
    expect(
      sessionDisplayTitle({
        id: "s-bug",
        title: "[Bug] 登录失败",
        preview: "复现步骤如下",
      }),
    ).toBe("[Bug] 登录失败");

    expect(
      sessionDisplayTitle({
        id: "s-rfc",
        title: "[RFC-12] API 设计评审",
        preview: "背景说明",
      }),
    ).toBe("[RFC-12] API 设计评审");
  });

  it("handles large adversarial unclosed/whitespace inputs in linear time (< 50ms)", () => {
    const cases = [
      `${"[The user attached an image".repeat(20_000)} [Hermes UI Image] name=a.png [/Hermes UI Image]`,
      `[Hermes UI Image] name=a${" ".repeat(50_000)}x`,
      "[Hermes UI Image]".repeat(20_000),
      `${"[Hermes UI Image]".repeat(20_000)}${" ".repeat(50_000)}`,
      `${"[Hermes UI Workspace]".repeat(20_000)}${" ".repeat(50_000)}`,
      `[Hermes UI Image] name=a.png [/Hermes UI Image] ${".".repeat(50_000)}a`,
      `[Hermes UI Workspace]${" ".repeat(50_000)}#2`,
      `[Hermes UI Image]${" ".repeat(50_000)}#3`,
    ];

    for (const input of cases) {
      const start = performance.now();
      sessionDisplayTitle({ id: "s-perf", title: null, preview: input });
      const elapsed = performance.now() - start;
      expect(elapsed).toBeLessThan(50);
    }
  });

  it("strips [User attached file/directory: ...] and @file/@folder markers from sidebar titles with clean fallbacks (H367)", () => {
    expect(
      sessionDisplayTitle({
        id: "s-file-prose",
        title: null,
        preview: "[User attached file: /Users/enzo/docs/report.pdf]\n\n帮我总结要点",
      }),
    ).toBe("帮我总结要点");

    expect(
      sessionDisplayTitle({
        id: "s-dir-prose",
        title: null,
        preview: "[User attached directory: /Users/enzo/work/logs] 排查超时原因",
      }),
    ).toBe("排查超时原因");

    expect(
      sessionDisplayTitle({
        id: "s-file-only",
        title: null,
        preview: "[User attached file: /Users/enzo/docs/q4-report.pdf]",
      }),
    ).toBe("文件：q4-report.pdf");

    expect(
      sessionDisplayTitle({
        id: "s-dir-only",
        title: null,
        preview: "[User attached directory: D:\\rdsh\\logs]",
      }),
    ).toBe("文件夹：logs");

    expect(
      sessionDisplayTitle({
        id: "s-atfile-only",
        title: null,
        preview: "@file:.hermes/desktop-attachments/spec.md",
      }),
    ).toBe("文件：spec.md");

    expect(
      sessionDisplayTitle({
        id: "s-truncated-file",
        title: null,
        preview: "[User attached file: /Users/enzo/very/long/path/report.p...",
      }),
    ).toBe("文件对话");

    expect(
      titleFromPrompt("[User attached directory: /tmp/logs]\n\n检查错误堆栈"),
    ).toBe("检查错误堆栈");
  });
});
