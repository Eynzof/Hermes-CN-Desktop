// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SoftwareUpdateState } from "@hermes/protocol";
import { INITIAL_UPDATE_STATE } from "@/lib/software-update";
import { AppStatusBar } from "./app-status-bar";
import { SoftwareUpdateStatus } from "./software-update-status";

const update = vi.hoisted(() => ({
  supported: true,
  state: null as SoftwareUpdateState | null,
}));
vi.mock("@/hooks/use-status", () => ({ useStatus: () => ({ data: { version: "1.0.3" } }) }));
vi.mock("@/hooks/use-config", () => ({ useModelInfo: () => ({}) }));
vi.mock("@/hooks/use-runtime-update", () => ({
  useRuntimeInfo: () => ({ data: { current: { kernelVersion: "1.0.3", sourceCommit: "4b86aa" } } }),
}));
vi.mock("@/hooks/use-gateway-restart", () => ({ useGatewayRestartAction: () => ({ phase: "idle" }) }));
vi.mock("./cron-results-status", () => ({ CronResultsStatus: () => null }));
vi.mock("@/components/kanban/runtime", () => ({ KanbanStatusCount: () => null }));
vi.mock("@/hooks/use-software-update", () => ({
  useSoftwareUpdate: () => ({ state: update.state, supported: update.supported }),
}));

function renderBar(phase: SoftwareUpdateState["phase"] = "idle", extra: Partial<SoftwareUpdateState> = {}) {
  update.state = { ...INITIAL_UPDATE_STATE, currentVersion: "1.0.4", phase, ...extra };
  return render(<MemoryRouter><AppStatusBar /></MemoryRouter>);
}

const footer = () => screen.getByRole("contentinfo", { name: "运行状态" });
const updateLink = () => screen.getByRole("link", { name: /^软件更新：/ });

describe("状态栏", () => {
  afterEach(cleanup);
  beforeEach(() => { update.supported = true; update.state = null; });

  it("不再显示进行中、近 20 个对话出错和 24 小时新对话 Token", () => {
    renderBar();
    const text = footer().textContent ?? "";
    expect(text).not.toContain("进行中");
    expect(text).not.toContain("近 20 个对话出错");
    expect(text).not.toContain("24 小时新对话");
    expect(screen.getByText("默认模型")).toBeTruthy();
    expect(screen.getByText("上下文")).toBeTruthy();
  });

  it("内核和界面版本挪到右侧，和软件更新入口合成一组", () => {
    renderBar();
    const link = updateLink();
    expect(link.getAttribute("href")).toBe("/updates");
    expect(within(link).getByText("内核")).toBeTruthy();
    expect(within(link).getByText("界面")).toBeTruthy();
    expect(within(link).getByText("4b86")).toBeTruthy();
    expect(link.getAttribute("title")).toContain("内核 v1.0.3 · 4b86");
    // 左侧不再有单独的版本项：整条状态栏里「内核」「界面」只出现在这一组里。
    expect(within(footer()).getAllByText("内核")).toHaveLength(1);
    expect(within(footer()).getAllByText("界面")).toHaveLength(1);
  });

  it.each(["idle", "completed"] as const)("没有可用更新（%s）时只显示版本，不带升级图标", (phase) => {
    renderBar(phase);
    const link = updateLink();
    expect(link.getAttribute("aria-label")).toBe("软件更新：v1.0.4");
    expect(link.querySelector("svg")).toBeNull();
    expect(link.querySelector("[data-phase]")).toBeNull();
    expect(link.textContent).not.toMatch(/更新/);
  });

  it.each([
    ["checking", {}, "正在检查更新"],
    ["available", {}, "有可用更新"],
    ["downloading", { progress: 42.6 }, "更新下载中 42%"],
    ["ready", {}, "更新已就绪"],
    ["waiting", {}, "任务结束后可更新"],
    ["applying", {}, "正在应用更新"],
    ["error", {}, "更新未完成"],
  ] as const)("%s 时在版本后面带图标和状态", (phase, extra, label) => {
    renderBar(phase, extra);
    const link = updateLink();
    expect(link.getAttribute("aria-label")).toBe(`软件更新：${label}`);
    expect(link.querySelector("svg")).not.toBeNull();
    expect(within(link).getByText(label)).toBeTruthy();
    expect(within(link).getByText("内核")).toBeTruthy();
  });

  it("有更新时用强调色，检查中不强调", () => {
    renderBar("available");
    expect(updateLink().querySelector("[data-attention]")?.getAttribute("data-attention")).toBe("true");
    cleanup();
    renderBar("checking");
    expect(updateLink().querySelector("[data-attention]")?.getAttribute("data-attention")).toBe("false");
  });

  it("离线控制台不传版本时，没有更新只显示应用版本，不带图标", () => {
    update.state = { ...INITIAL_UPDATE_STATE, currentVersion: "1.0.4" };
    render(<MemoryRouter><SoftwareUpdateStatus /></MemoryRouter>);
    const link = updateLink();
    expect(link.textContent).toBe("v1.0.4");
    expect(link.querySelector("svg")).toBeNull();
  });

  it("不支持软件更新的环境只显示版本，不做成链接", () => {
    update.supported = false;
    renderBar("available");
    expect(screen.queryByRole("link", { name: /^软件更新：/ })).toBeNull();
    expect(within(footer()).getByText("内核")).toBeTruthy();
    expect(footer().textContent).not.toContain("有可用更新");
  });
});
