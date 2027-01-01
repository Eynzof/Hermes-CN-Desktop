import { describe, expect, it } from "vitest";
import type { SessionSummary } from "@hermes/protocol";
import type { SessionVisualState } from "@/lib/session-activity";
import { sessionDisplayTitle } from "@/lib/session-title";
import {
  formatHoverRelativeTime,
  isSessionRecommendedArchive,
  resolveWorkbenchRowSummary,
  resolveWorkbenchSemanticStatus,
} from "./workbench-session-summary";

function makeSession(overrides: Partial<SessionSummary> = {}): SessionSummary {
  return {
    id: "sess-1",
    title: "测试对话",
    model: "claude-opus-5-6",
    started_at: 1_700_000_000,
    ended_at: 1_700_000_120,
    last_active: 1_700_000_120,
    message_count: 4,
    input_tokens: 0,
    output_tokens: 0,
    estimated_cost_usd: null,
    ...overrides,
  };
}

function makeVisual(
  status: SessionVisualState["status"],
  overrides: Partial<SessionVisualState> = {},
): SessionVisualState {
  return {
    status,
    pendingHumanCount: status === "needs_human" ? 1 : 0,
    pendingApprovalCount: 0,
    waitingTaskCount: 0,
    interrupted: false,
    ...overrides,
  };
}

describe("workbench-session-summary", () => {
  it("classifies 推荐归档 strictly for non-archived, non-pinned completed substantive sessions", () => {
    const completed = makeVisual("completed");

    // Substantive completed session (message_count >= 2) -> recommended_archive
    const substantive = makeSession({ message_count: 2, ended_at: null });
    expect(isSessionRecommendedArchive(substantive, completed, false)).toBe(true);
    expect(resolveWorkbenchSemanticStatus(substantive, completed, false)).toEqual({
      kind: "recommended_archive",
      tooltip: "推荐归档",
    });

    // Session with ended_at even if message_count is 1 -> recommended_archive
    const ended = makeSession({ message_count: 1, ended_at: 1_700_000_200 });
    expect(isSessionRecommendedArchive(ended, completed, false)).toBe(true);

    // Empty / brand new session (message_count < 2 and no ended_at) -> neutral completed
    const brandNew = makeSession({ message_count: 1, ended_at: null });
    expect(isSessionRecommendedArchive(brandNew, completed, false)).toBe(false);
    expect(resolveWorkbenchSemanticStatus(brandNew, completed, false)).toEqual({
      kind: "completed",
      tooltip: "已完成",
    });

    // Pinned session -> never recommended_archive
    expect(isSessionRecommendedArchive(substantive, completed, true)).toBe(false);
    expect(resolveWorkbenchSemanticStatus(substantive, completed, true)).toEqual({
      kind: "pinned",
      tooltip: "已置顶",
    });

    // Archived session -> never recommended_archive
    const archived = makeSession({ archived: true });
    expect(isSessionRecommendedArchive(archived, completed, false)).toBe(false);
    expect(resolveWorkbenchSemanticStatus(archived, completed, false)).toEqual({
      kind: "completed",
      tooltip: "已归档",
    });
  });

  it("maps running, waiting, needs_human, and error to accurate semantic icons and tooltips", () => {
    const sess = makeSession();

    expect(resolveWorkbenchSemanticStatus(sess, makeVisual("running"), false)).toEqual({
      kind: "running",
      tooltip: "正在处理",
    });
    expect(
      resolveWorkbenchSemanticStatus(sess, makeVisual("waiting", { waitingTaskCount: 2 }), false),
    ).toEqual({
      kind: "waiting",
      tooltip: "等待后台任务",
    });
    expect(resolveWorkbenchSemanticStatus(sess, makeVisual("waiting"), false)).toEqual({
      kind: "waiting",
      tooltip: "等待中",
    });
    expect(resolveWorkbenchSemanticStatus(sess, makeVisual("needs_human"), false)).toEqual({
      kind: "needs_human",
      tooltip: "等待确认",
    });
    expect(
      resolveWorkbenchSemanticStatus(sess, makeVisual("error", { interrupted: true }), false),
    ).toEqual({
      kind: "error",
      tooltip: "已中断",
    });
    expect(
      resolveWorkbenchSemanticStatus(sess, makeVisual("error", { interrupted: false }), false),
    ).toEqual({
      kind: "error",
      tooltip: "运行出错",
    });
  });

  it("formats hover relative times accurately across buckets", () => {
    const now = new Date(2026, 11, 27, 20, 0, 0); // 2026-12-27 20:00 local
    const sec = (msAgo: number) => Math.floor((now.getTime() - msAgo) / 1000);

    expect(formatHoverRelativeTime(sec(20_000), now)).toBe("刚刚");
    expect(formatHoverRelativeTime(sec(5 * 60_000), now)).toBe("5 分钟前");
    expect(formatHoverRelativeTime(sec(2 * 3_600_000), now)).toBe("2 小时前");

    const yesterday = new Date(2026, 11, 26, 14, 0, 0);
    expect(formatHoverRelativeTime(Math.floor(yesterday.getTime() / 1000), now)).toBe("昨天");

    const earlier = new Date(2026, 11, 25, 10, 0, 0);
    expect(formatHoverRelativeTime(Math.floor(earlier.getTime() / 1000), now)).toBe("12/25");
  });

  it("resolves row 2 summary prioritizing live states, runtime summary, activity desc, distinct preview, and fallback", () => {
    const sess = makeSession({
      title: "修复登录竞态",
      preview: "**修复登录竞态**",
      message_count: 6,
    });

    // Live states
    expect(resolveWorkbenchRowSummary(sess, makeVisual("running"))).toBe("正在回复…");
    expect(
      resolveWorkbenchRowSummary(sess, makeVisual("waiting", { waitingTaskCount: 3 })),
    ).toBe("等待后台子任务（3）…");
    expect(
      resolveWorkbenchRowSummary(sess, makeVisual("needs_human", { pendingApprovalCount: 2 })),
    ).toBe("等待你的确认 · 2 项审批");
    expect(
      resolveWorkbenchRowSummary(sess, makeVisual("error", { interrupted: true })),
    ).toBe("已中断");

    // Static completed: runtime summary > last_activity_description > distinct preview > message count
    const completed = makeVisual("completed");
    expect(
      resolveWorkbenchRowSummary(sess, completed, {
        runtimeSummary: {
          running: false,
          streamStatus: "complete",
          pendingApprovalCount: 0,
          startedAt: 0,
          model: "",
          latestMessagePreview: "已完成 **PR #870** 的单测验证",
          messageCount: 6,
        },
      }),
    ).toBe("已完成 PR #870 的单测验证");

    // Backend last_activity_description beats distinct preview and fallback
    expect(
      resolveWorkbenchRowSummary(
        { ...sess, last_activity_description: "已同步 **v1.0.7** 发布清单" },
        completed,
      ),
    ).toBe("已同步 v1.0.7 发布清单");

    // Distinct preview beats fallback
    const distinctPreviewSess = makeSession({
      title: "周报整理",
      preview: "本周完成了双竖栏重构与拖拽排序",
      message_count: 4,
    });
    expect(resolveWorkbenchRowSummary(distinctPreviewSess, completed)).toBe(
      "本周完成了双竖栏重构与拖拽排序",
    );

    // Duplicate preview falls back cleanly to message count (never blank, never timestamp)
    expect(resolveWorkbenchRowSummary(sess, completed)).toBe("共 6 条消息");

    // P2-04: sidebar row 2 never leaks [Hermes UI Image] protocol tags
    const imageTruncatedSess = makeSession({
      title: "RC1 图标验收",
      preview: "[Hermes UI Image] name=rc1-icon.png description: [User at...",
      message_count: 2,
    });
    expect(resolveWorkbenchRowSummary(imageTruncatedSess, completed)).toBe("共 2 条消息");

    const imageWithCaptionSess = makeSession({
      title: "截图核对",
      preview: "[Hermes UI Image] name=shot.png [/Hermes UI Image] 帮我检查按钮边距",
      message_count: 2,
    });
    expect(resolveWorkbenchRowSummary(imageWithCaptionSess, completed)).toBe("帮我检查按钮边距");

    // H367: sidebar row 2 never leaks [User attached file/directory: ...] or @file: markers
    const fileWithCaptionSess = makeSession({
      title: "日志排查",
      preview: "[User attached directory: /Users/enzo/work/logs] 帮我找出 502 来源",
      message_count: 4,
    });
    expect(resolveWorkbenchRowSummary(fileWithCaptionSess, completed)).toBe("帮我找出 502 来源");

    const fileOnlySess = makeSession({
      title: "PDF 审阅",
      preview: "[User attached file: /Users/enzo/docs/report.pdf]",
      message_count: 2,
    });
    expect(resolveWorkbenchRowSummary(fileOnlySess, completed)).toBe("文件：report.pdf");

    const atFileTruncatedSess = makeSession({
      title: "接口文档",
      preview: "@file:.hermes/desktop-attachments/openapi.yaml 检查鉴权字段",
      message_count: 2,
    });
    expect(resolveWorkbenchRowSummary(atFileTruncatedSess, completed)).toBe("检查鉴权字段");

    // Windows backtick-truncated @file: and @image: previews never leak raw directives or local paths.
    const winTruncatedBacktickSess = makeSession({
      title: null,
      preview: "@file:`C:\\Users\\Administrator\\AppData\\Local\\Temp\\hermes-desktop\\...",
      message_count: 2,
    });
    expect(sessionDisplayTitle(winTruncatedBacktickSess)).toBe("文件对话");
    const winTruncatedRow2 = resolveWorkbenchRowSummary(winTruncatedBacktickSess, completed);
    expect(winTruncatedRow2).toBe("共 2 条消息");
    expect(winTruncatedRow2).not.toContain("@file:");
    expect(winTruncatedRow2).not.toContain("C:\\Users");

    const winQuotedFileSess = makeSession({
      title: "需求核对",
      preview: "@file:`C:\\Users\\Administrator\\Desktop\\q1 report.pdf`",
      message_count: 2,
    });
    expect(resolveWorkbenchRowSummary(winQuotedFileSess, completed)).toBe("文件：q1 report.pdf");

    const macImageOnlySess = makeSession({
      title: "界面走查",
      preview: "@image:/private/tmp/photo.png",
      message_count: 2,
    });
    expect(resolveWorkbenchRowSummary(macImageOnlySess, completed)).toBe("图片：photo.png");

    const macImageUntitledSess = makeSession({
      title: null,
      preview: "@image:/private/tmp/photo.png",
      message_count: 2,
    });
    expect(sessionDisplayTitle(macImageUntitledSess)).toBe("图片：photo.png");
    expect(resolveWorkbenchRowSummary(macImageUntitledSess, completed)).toBe("共 2 条消息");

    const macImageWithProseSess = makeSession({
      title: "样式排查",
      preview: "@image:/private/tmp/shot.png 核对按钮间距",
      message_count: 2,
    });
    expect(resolveWorkbenchRowSummary(macImageWithProseSess, completed)).toBe("核对按钮间距");

    const winTruncatedImageSess = makeSession({
      title: null,
      preview: "@image:`C:\\Users\\Administrator\\Pictures\\Very Long Screenshot...",
      message_count: 2,
    });
    expect(sessionDisplayTitle(winTruncatedImageSess)).toBe("图片对话");
    expect(resolveWorkbenchRowSummary(winTruncatedImageSess, completed)).toBe("共 2 条消息");
  });
});
