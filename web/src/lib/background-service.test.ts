import { describe, expect, it } from "vitest";
import {
  CLOSE_BEHAVIOR_OPTIONS,
  DEFAULT_BACKGROUND_SETTINGS,
  formatQuitConfirmSummary,
  imPlatformLabel,
  imPlatformRoute,
  mergeGatewayPlatforms,
  platformHealthTone,
  platformStateLabel,
  wakeReasonLabel,
  watchdogPhaseLabel,
} from "./background-service";
import { COMMAND_PALETTE_COMMANDS, filterCommandPaletteGroups } from "./command-palette";
import { routeKeyForPath } from "./route-preload";

describe("background-service helpers", () => {
  it("defaults to keep-background with App Nap & active work sleep protection enabled", () => {
    expect(DEFAULT_BACKGROUND_SETTINGS.closeBehavior).toBe("keep-background");
    expect(DEFAULT_BACKGROUND_SETTINGS.preventAppNap).toBe(true);
    expect(DEFAULT_BACKGROUND_SETTINGS.preventSleepDuringWork).toBe(true);
    expect(DEFAULT_BACKGROUND_SETTINGS.preventSleepOnAcGateway).toBe(false);
    expect(DEFAULT_BACKGROUND_SETTINGS.wakeReconnectEnabled).toBe(true);
    expect(DEFAULT_BACKGROUND_SETTINGS.confirmBeforeQuit).toBe(true);
    expect(CLOSE_BEHAVIOR_OPTIONS.map((o) => o.value)).toEqual([
      "keep-background",
      "hide-only",
      "quit-all",
    ]);
  });

  it("maps IM platform identifiers to Chinese labels, routes, and health tones", () => {
    expect(imPlatformLabel("feishu")).toBe("飞书");
    expect(imPlatformLabel("weixin")).toBe("微信");
    expect(imPlatformLabel("wecom")).toBe("企业微信");
    expect(imPlatformLabel("dingtalk")).toBe("钉钉");
    expect(imPlatformLabel("qqbot")).toBe("QQ");
    expect(imPlatformRoute("qqbot")).toBe("/im/qq");
    expect(imPlatformRoute("qq")).toBe("/im/qq");
    expect(imPlatformLabel("telegram")).toBe("Telegram");
    expect(imPlatformRoute("telegram")).toBe("/im/telegram");

    expect(platformHealthTone("connected")).toBe("ok");
    expect(platformHealthTone("connecting")).toBe("warn");
    expect(platformHealthTone("error")).toBe("error");
    expect(platformHealthTone("stopped")).toBe("idle");
    expect(platformStateLabel("connected")).toBe("已连接");
  });

  it("merges Rust watchdog platforms with live /api/status platforms without duplicates", () => {
    const merged = mergeGatewayPlatforms(
      [{ id: "feishu", state: "connecting" }],
      {
        feishu: { state: "connected", error_code: null, error_message: null, updated_at: null },
        weixin: { state: "connected", error_code: null, error_message: null, updated_at: null },
      },
    );
    expect(merged).toHaveLength(2);
    expect(merged.find((p) => p.id === "feishu")?.state).toBe("connected");
    expect(merged.find((p) => p.id === "weixin")?.state).toBe("connected");
  });

  it("counts a platform once even when multiple served profiles report it", () => {
    const merged = mergeGatewayPlatforms(
      [{ id: "feishu", state: "online" }],
      {
        "work:feishu": { state: "error", error_code: null, error_message: null, updated_at: null },
        "sales:wecom": { state: "connected", error_code: null, error_message: null, updated_at: null },
        wecom: { state: "starting", error_code: null, error_message: null, updated_at: null },
      },
    );
    expect(merged.map(({ id, state }) => [id, state])).toEqual([["feishu", "online"], ["wecom", "connected"]]);
    expect(imPlatformLabel("sales:wecom")).toBe("企业微信");
    expect(imPlatformRoute("sales:wecom")).toBe("/im/wecom");
  });

  it("formats watchdog phases, wake reasons, and quit confirmation summaries", () => {
    expect(watchdogPhaseLabel("running").tone).toBe("ok");
    expect(watchdogPhaseLabel("paused").tone).toBe("error");
    expect(watchdogPhaseLabel("off").detail).toBe("接入飞书、微信、企业微信、钉钉、QQ 或 Telegram 后自动保活");
    expect(wakeReasonLabel("system_resume")).toBe("系统合盖或休眠唤醒");

    const summary = formatQuitConfirmSummary({
      activeTurns: 1,
      activeTasks: 2,
      gatewayRunning: true,
      connectedPlatforms: ["feishu", "weixin"],
    });
    expect(summary).toContain("飞书 / 微信");
    expect(summary).toContain("2 个活跃后台任务");
  });

  it("registers /background in route preload and ⌘K command palette", () => {
    expect(routeKeyForPath("/background")).toBe("background");
    const groups = filterCommandPaletteGroups(COMMAND_PALETTE_COMMANDS, "后台服务");
    expect(groups[0]?.items.some((item) => item.id === "command-background")).toBe(true);
  });
});
