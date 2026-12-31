// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __resetUiStoreForTests, readUiValue } from "./ui-store";
import {
  INITIAL_UPDATE_STATE, UPDATE_REMINDER_KEY, UPDATE_REMIND_MS,
  acceptSoftwareUpdateState, applyUpdateLabel, formatDownloadSourceLabel,
  formatUpdateChannelLabel, formatUpdatePhaseLabel, maskDeviceId,
  postponeUpdate, restoreBundledUi, shouldRemindUpdate, updateStatusLabel,
} from "./software-update";

const available = {
  ...INITIAL_UPDATE_STATE, phase: "available" as const, currentVersion: "0.9.0-rc.1",
  targets: [{ kind: "app" as const, version: "0.9.1", currentVersion: "0.9.0-rc.1", notes: "修复问题", publishedAt: null, size: 1024 }],
};

describe("software update decisions", () => {
  beforeEach(() => {
    __resetUiStoreForTests();
    acceptSoftwareUpdateState(INITIAL_UPDATE_STATE);
  });

  afterEach(() => {
    delete window.hermesDesktop;
  });

  it("initializes UI hotfix fields on INITIAL_UPDATE_STATE", () => {
    expect(INITIAL_UPDATE_STATE.uiVersion).toBe(INITIAL_UPDATE_STATE.currentVersion);
    expect(INITIAL_UPDATE_STATE.uiHotfixActive).toBe(false);
    expect(INITIAL_UPDATE_STATE.uiHotfixInstalledAt).toBeNull();
  });

  it("reminds after 24 hours, keeps the badge, and immediately allows a newer release", () => {
    postponeUpdate(available, 1000);
    const remembered = readUiValue<Record<string, number>>(UPDATE_REMINDER_KEY, {});
    expect(shouldRemindUpdate(available, remembered, 1001)).toBe(false);
    expect(updateStatusLabel(available)).toBe("有可用更新");
    expect(shouldRemindUpdate(available, remembered, 1000 + UPDATE_REMIND_MS)).toBe(true);
    expect(shouldRemindUpdate({ ...available, targets: [{ ...available.targets[0], version: "0.9.2" }] }, remembered, 1001)).toBe(true);
  });

  it("waits for real work and does not infer that unknown activity is idle", () => {
    expect(shouldRemindUpdate({ ...available, activities: [{ id: "a", kind: "cron", sessionId: "", pid: 42, started: null }] }, {})).toBe(false);
    expect(shouldRemindUpdate({ ...available, activityError: "unavailable" }, {})).toBe(false);
    expect(shouldRemindUpdate(available, {})).toBe(true);
  });

  it("can remind when a user-requested download becomes ready", () => {
    postponeUpdate(available, 1000);
    expect(shouldRemindUpdate({ ...available, phase: "ready" }, readUiValue(UPDATE_REMINDER_KEY, {}), 1001)).toBe(true);
  });

  it("keeps component updates separate from the installed desktop version", () => {
    const ui = { ...available, targets: [{ ...available.targets[0], kind: "ui" as const }] };
    expect(applyUpdateLabel(ui)).toBe("刷新界面并应用");
    expect(updateStatusLabel({ ...ui, phase: "completed" })).toBe("v0.9.0-rc.1");
    expect(updateStatusLabel({ ...ui, phase: "downloading", progress: null })).toBe("更新下载中");
  });

  it("formats channels, download sources, phases, and masked device IDs in Chinese without internal jargon", () => {
    expect(formatUpdateChannelLabel("stable")).toBe("稳定版");
    expect(formatUpdateChannelLabel("beta")).toBe("测试版");
    expect(formatUpdateChannelLabel("prototype")).toBe("内测版");
    expect(formatUpdateChannelLabel("canary")).toBe("内测版（预览通道）");

    expect(formatDownloadSourceLabel(null, false)).toBe("尚未下载");
    expect(formatDownloadSourceLabel("cloudflare-cache", false)).toBe("主下载站");
    expect(formatDownloadSourceLabel("cloudflare-cache", true)).toBe("自定义镜像");
    expect(formatDownloadSourceLabel("github-release", false)).toBe("备用下载站");
    expect(formatDownloadSourceLabel("https://mirror.example.cn/pkg", true)).toBe("自定义镜像");

    expect(formatUpdatePhaseLabel("idle")).toBe("空闲");
    expect(formatUpdatePhaseLabel("ready")).toBe("已就绪");
    expect(formatUpdatePhaseLabel("error")).toBe("未完成");

    expect(maskDeviceId("inst-8f3a9d21-0c41-4e7a-9b10-c92e")).toMatch(/^inst-8f3.*••••c92e$/);
    expect(maskDeviceId("dev-enzo-macstudio-88a1-4b19")).toBe("dev-enzo••••4b19");
    expect(maskDeviceId("")).toBe("");
  });

  it("invokes softwareUpdateRollback('ui') via restoreBundledUi", async () => {
    const restored = {
      ...INITIAL_UPDATE_STATE,
      phase: "completed" as const,
      uiHotfixActive: false,
      uiVersion: INITIAL_UPDATE_STATE.currentVersion,
      uiHotfixInstalledAt: null,
      reloadRequired: false,
    };
    const rollbackSpy = vi.fn(async () => restored);
    window.hermesDesktop = {
      softwareUpdateRollback: rollbackSpy,
    } as unknown as typeof window.hermesDesktop;

    const result = await restoreBundledUi();
    expect(rollbackSpy).toHaveBeenCalledWith("ui");
    expect(result.uiHotfixActive).toBe(false);
  });
});
