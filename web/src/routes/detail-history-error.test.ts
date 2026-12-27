import { describe, expect, it } from "vitest";
import { historyLoadFailureStatus, resolveDetailTimelineStatus } from "./detail";

describe("historyLoadFailureStatus (#739)", () => {
  it("explains a failed history load instead of showing the empty state", () => {
    const status = historyLoadFailureStatus(true, new Error("500 Internal Server Error"), 0);
    expect(status).toContain("历史消息加载失败");
    expect(status).toContain("500 Internal Server Error");
    expect(status).toContain("没有被删除");
  });

  it("stays quiet when the load succeeded or messages are already shown", () => {
    expect(historyLoadFailureStatus(false, null, 0)).toBeUndefined();
    expect(historyLoadFailureStatus(true, new Error("boom"), 3)).toBeUndefined();
  });
});

describe("resolveDetailTimelineStatus (H164 session.info boundary)", () => {
  it("keeps turn-level busy status when session.info marks busy midway without activeAssistantId even with stored user history", () => {
    expect(
      resolveDetailTimelineStatus({
        runtimeIsBusy: true,
        interrupted: false,
        hasActiveBlocker: false,
        hasStreamingAssistant: false,
        statusKind: undefined,
        statusMessage: "",
        historyLoadFailed: false,
        historyLoadError: null,
        renderedCount: 1,
      }),
    ).toBe("正在处理，请稍候…");
  });

  it("stays quiet when an active approval/clarification/secret blocker or manual interrupt is active", () => {
    expect(
      resolveDetailTimelineStatus({
        runtimeIsBusy: true,
        interrupted: false,
        hasActiveBlocker: true,
        hasStreamingAssistant: false,
        statusKind: undefined,
        statusMessage: "",
        historyLoadFailed: false,
        historyLoadError: null,
        renderedCount: 1,
      }),
    ).toBeUndefined();

    expect(
      resolveDetailTimelineStatus({
        runtimeIsBusy: true,
        interrupted: true,
        hasActiveBlocker: false,
        hasStreamingAssistant: false,
        statusKind: undefined,
        statusMessage: "",
        historyLoadFailed: false,
        historyLoadError: null,
        renderedCount: 1,
      }),
    ).toBeUndefined();
  });

  it("does not duplicate provider_wait status when a streaming assistant row is already visible", () => {
    expect(
      resolveDetailTimelineStatus({
        runtimeIsBusy: true,
        interrupted: false,
        hasActiveBlocker: false,
        hasStreamingAssistant: true,
        statusKind: "provider_wait",
        statusMessage: "仍在等待模型响应…",
        historyLoadFailed: false,
        historyLoadError: null,
        renderedCount: 2,
      }),
    ).toBeUndefined();
  });
});
