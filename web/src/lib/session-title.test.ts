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
});
