// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { acceptSoftwareUpdateState, INITIAL_UPDATE_STATE } from "@/lib/software-update";
import type { SoftwareUpdateState } from "@hermes/protocol";

let mockRuntimeInfo: { current?: { runtimeVersion?: string; kernelVersion?: string } } | undefined;

vi.mock("@/hooks/use-runtime-update", () => ({ useRuntimeInfo: () => ({ data: mockRuntimeInfo }) }));
vi.mock("@/lib/use-confirm", () => ({ useConfirm: () => ({ confirm: vi.fn(async () => true) }) }));
vi.mock("./managed-runtime-panel", () => ({ ManagedRuntimePanel: () => <div>高级组件入口</div> }));
vi.mock("@/lib/runtime", () => ({ runtime: { isManaged: () => true } }));
vi.mock("@/lib/transport", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/transport")>();
  return {
    ...actual,
    fetchExternalJSON: vi.fn().mockRejectedValue(new Error("offline")),
  };
});

import { __resetChangelogFeedForTests } from "@/hooks/use-changelog-feed";
import { UpdatesRoute } from "./updates";
import { SoftwareUpdateStatus } from "@/components/app-shell/software-update-status";

let current: SoftwareUpdateState;
const available = {
  ...INITIAL_UPDATE_STATE,
  currentVersion: "0.9.0",
  phase: "available" as const,
  checkedAt: 1,
  targets: [{ kind: "ui" as const, currentVersion: "0.9.0", version: "0.9.1", notes: "改进对话体验", publishedAt: null, size: 1024 }],
};

beforeEach(() => {
  localStorage.clear();
  __resetChangelogFeedForTests();
  mockRuntimeInfo = undefined;
  Element.prototype.scrollIntoView = vi.fn();
  current = available;
  acceptSoftwareUpdateState(current);
  window.hermesDesktop = {
    softwareUpdateSnapshot: vi.fn(async () => current),
    softwareUpdateCheck: vi.fn(async () => current),
    softwareUpdateDownload: vi.fn(async () => current),
    softwareUpdateCancel: vi.fn(async () => current),
    softwareUpdateApply: vi.fn(async () => current),
  } as unknown as typeof window.hermesDesktop;
});

afterEach(() => {
  cleanup();
  delete window.hermesDesktop;
});

async function mount() {
  await act(async () => {
    render(<MemoryRouter><UpdatesRoute /><SoftwareUpdateStatus /></MemoryRouter>);
  });
}

async function update(next: SoftwareUpdateState) {
  current = next;
  await act(async () => acceptSoftwareUpdateState(next));
}

describe("consumer software updates", () => {
  it("starts with one download action, shows modern release history, and keeps advanced controls collapsed", async () => {
    await mount();
    expect(screen.getByText("Hermes Desktop v0.9.0")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "近期更新日志" })).toBeTruthy();
    expect(screen.getByText("v1.0.6")).toBeTruthy();
    expect(screen.getByText("v1.0.5")).toBeTruthy();
    expect(screen.getByText("v1.0.4")).toBeTruthy();
    expect(screen.getByText("v1.0.3")).toBeTruthy();
    expect(screen.queryByText("高级组件入口")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "下载更新" }));
    expect(window.hermesDesktop!.softwareUpdateDownload).toHaveBeenCalledOnce();
    expect(window.hermesDesktop!.softwareUpdateApply).not.toHaveBeenCalled();

    // P0-3: both release details and advanced panel use Monoid Collapsible + CollapsibleChevron (no native <details>)
    expect(document.querySelectorAll("details")).toHaveLength(0);
    const versionDetailsToggle = screen.getByRole("button", { name: "版本详情" });
    expect(versionDetailsToggle.getAttribute("aria-expanded")).toBe("false");
    expect(versionDetailsToggle.querySelector('[data-collapsible-chevron="true"]')).not.toBeNull();
    fireEvent.click(versionDetailsToggle);
    expect(versionDetailsToggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText(/0\.9\.0 → 0\.9\.1/)).toBeTruthy();

    const advancedToggle = screen.getByTestId("updates-advanced-toggle");
    expect(advancedToggle.getAttribute("aria-expanded")).toBe("false");
    expect(advancedToggle.querySelector('[data-collapsible-chevron="true"]')).not.toBeNull();
    fireEvent.click(advancedToggle);
    expect(advancedToggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("高级组件入口")).toBeTruthy();
    expect(screen.getByText("查看日志").getAttribute("href")).toBe("/logs");
  });

  it("opens the offline diagnostic route from advanced updates and hides UpdatesAboutTabs when showHubTabs=false", async () => {
    await act(async () => { render(<MemoryRouter><UpdatesRoute showHubTabs={false} /></MemoryRouter>); });
    expect(screen.queryByRole("tab", { name: "软件更新" })).toBeNull();
    expect(screen.queryByRole("tab", { name: "关于" })).toBeNull();
    fireEvent.click(screen.getByTestId("updates-advanced-toggle"));
    expect(screen.getByText("查看日志").getAttribute("href")).toBe("/debug");

    cleanup();
    await act(async () => { render(<MemoryRouter><UpdatesRoute /></MemoryRouter>); });
    expect(screen.getByRole("tab", { name: "软件更新" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tab", { name: "关于" }).querySelector("svg")).not.toBeNull();
  });

  it("replaces old category filter pills with desktop/core segmented tabs and version badges", async () => {
    current = {
      ...INITIAL_UPDATE_STATE,
      currentVersion: "1.0.6",
      phase: "idle",
      checkedAt: 1,
      targets: [],
    };
    mockRuntimeInfo = {
      current: {
        runtimeVersion: "1.0.3-cn.13",
        kernelVersion: "1.0.3",
      },
    };
    acceptSoftwareUpdateState(current);
    await mount();

    // Old top category filter controls are completely removed.
    expect(screen.queryByRole("group", { name: "按变更类型筛选" })).toBeNull();
    expect(screen.queryByRole("button", { name: "全部" })).toBeNull();
    expect(screen.queryByRole("button", { name: "新功能" })).toBeNull();
    expect(screen.queryByRole("button", { name: "改进" })).toBeNull();
    expect(screen.queryByRole("button", { name: "修复" })).toBeNull();

    // Default tab is 桌面端 with matching 当前版本 badge, semantic row badges, and Desktop Releases link.
    const desktopTab = screen.getByRole("tab", { name: "桌面端" });
    const coreTab = screen.getByRole("tab", { name: "内核" });
    expect(desktopTab.getAttribute("aria-selected")).toBe("true");
    expect(coreTab.getAttribute("aria-selected")).toBe("false");
    expect(screen.getByText("当前版本")).toBeTruthy();
    expect(screen.getByText(/Bot 模式、多智能体名册/)).toBeTruthy();
    expect(screen.getAllByText("新功能").length).toBeGreaterThan(0);
    expect(screen.getByRole("link", { name: "在 GitHub 查看桌面端全部版本" }).getAttribute("href"))
      .toBe("https://github.com/Eynzof/Hermes-CN-Desktop/releases");

    // Switching to 内核 renders core releases, 当前内核 badge, and Core Releases link.
    fireEvent.click(coreTab);
    expect(desktopTab.getAttribute("aria-selected")).toBe("false");
    expect(coreTab.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByText("当前内核")).toBeTruthy();
    expect(screen.getByText("1.0.3-cn.13")).toBeTruthy();
    expect(screen.getByText("1.0.3-cn.5")).toBeTruthy();
    expect(screen.getByText("1.0.3-cn.4")).toBeTruthy();
    expect(screen.getByText(/前缀缓存稳态与火山方舟原生提供方/)).toBeTruthy();
    expect(screen.queryByText(/Bot 模式、多智能体名册/)).toBeNull();
    expect(screen.getByRole("link", { name: "在 GitHub 查看内核全部版本" }).getAttribute("href"))
      .toBe("https://github.com/Eynzof/Hermes-CN-Core/releases");

    // Keyboard arrow switches back to 桌面端 cleanly.
    fireEvent.keyDown(coreTab, { key: "ArrowLeft" });
    expect(desktopTab.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByText(/Bot 模式、多智能体名册/)).toBeTruthy();
  });

  it("surfaces live available runtime update on the core tab with 可更新 badge", async () => {
    current = {
      ...INITIAL_UPDATE_STATE,
      currentVersion: "1.0.6",
      phase: "available",
      checkedAt: 1,
      targets: [
        {
          kind: "runtime",
          currentVersion: "1.0.3-cn.13",
          version: "1.0.3-cn.15",
          notes: "新增热更新核心优化",
          publishedAt: "2026-12-28T00:00:00Z",
          size: 4096,
        },
      ],
    };
    mockRuntimeInfo = {
      current: {
        runtimeVersion: "1.0.3-cn.13",
        kernelVersion: "1.0.3",
      },
    };
    acceptSoftwareUpdateState(current);
    await mount();

    fireEvent.click(screen.getByRole("tab", { name: "内核" }));
    expect(screen.getByText("1.0.3-cn.15")).toBeTruthy();
    expect(screen.getByText("可更新")).toBeTruthy();
    expect(screen.getByText("当前内核")).toBeTruthy();
  });

  it("shows received bytes and cancellation while the footer shares progress", async () => {
    await mount();
    await update({ ...available, phase: "downloading", progress: 42, downloadedBytes: 4200, totalBytes: 10000 });
    expect(screen.getByRole("progressbar").getAttribute("value")).toBe("42");
    const status = screen.getByRole("link", { name: /更新下载中 42%/ });
    expect(status.getAttribute("href")).toBe("/updates");
    fireEvent.click(screen.getByRole("button", { name: "取消下载" }));
    expect(window.hermesDesktop!.softwareUpdateCancel).toHaveBeenCalledOnce();
  });

  it("waits for running work and only offers apply after it finishes", async () => {
    await mount();
    await update({ ...available, phase: "waiting", activities: [{ id: "a", kind: "cron", sessionId: "job-a", pid: 42, started: null }] });
    expect(screen.getByText("等待进行中的任务结束")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "刷新界面并应用" })).toBeNull();
    await update({ ...available, phase: "ready" });
    expect(screen.getByRole("button", { name: "刷新界面并应用" })).toBeTruthy();
    expect(window.hermesDesktop!.softwareUpdateApply).not.toHaveBeenCalled();
  });

  it("keeps technical errors in advanced details and desktop version unchanged for components", async () => {
    current = {
      ...available,
      phase: "error",
      error: { code: "verification_failed", message: "更新包验证未通过，请重新下载。", detail: "SHA256 expected 123" },
    };
    acceptSoftwareUpdateState(current);
    await mount();
    expect(screen.queryByText(/SHA256 expected/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "查看详细原因" }));
    expect(screen.getByText(/SHA256 expected/)).toBeTruthy();
    expect(screen.getByText("Hermes Desktop v0.9.0")).toBeTruthy();
  });
});
