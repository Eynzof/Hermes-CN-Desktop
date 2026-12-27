// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MEMORY_SYSTEM_TABS } from "@/components/memory/memory-system-tabs";
import { IM_PLATFORM_TABS } from "@/routes/im-onboarding/platform-tabs";
import { CAPABILITY_SECTIONS, CapabilitySidebar } from "./capability-sidebar";
import { TOP_TABS } from "./use-active-top-tab";

const pendingMemory = vi.hoisted(() => ({ pendingCount: 0 }));

vi.mock("@/hooks/use-profiles", () => ({
  useActiveProfileName: () => "default",
}));

vi.mock("@/hooks/use-memory-pending", () => ({
  useMemoryPendingSummary: () => ({ data: { pendingCount: pendingMemory.pendingCount } }),
}));

describe("configuration navigation", () => {
  afterEach(() => {
    cleanup();
    pendingMemory.pendingCount = 0;
  });

  it("exposes 5 IM platform tabs in order for the horizontal tab panel", () => {
    expect(IM_PLATFORM_TABS.map((item) => [item.label, item.path, item.brand])).toEqual([
      ["飞书", "/im/feishu", "feishu"],
      ["微信", "/im/weixin", "weixin"],
      ["钉钉", "/im/dingtalk", "dingtalk"],
      ["企业微信", "/im/wecom", "wecom"],
      ["QQ", "/im/qq", "qq"],
    ]);
  });

  it("folds IM, background service, and memory routes into the 02 configuration top tab", () => {
    const configTab = TOP_TABS.find((tab) => tab.num === "02");
    const advancedTab = TOP_TABS.find((tab) => tab.num === "03");
    expect(configTab?.label).toBe("配置");
    expect(configTab?.matches("/im/feishu")).toBe(true);
    expect(configTab?.matches("/subscriptions")).toBe(true);
    expect(configTab?.matches("/im/weixin")).toBe(true);
    expect(configTab?.matches("/background")).toBe(true);
    expect(advancedTab?.matches("/background")).toBe(false);
    expect(configTab?.matches("/memory")).toBe(true);
    expect(configTab?.matches("/memconfig")).toBe(true);
    expect(configTab?.matches("/openviking")).toBe(true);
    expect(configTab?.matches("/hindsight")).toBe(true);
  });

  it("places backup and migration under §023 in the 02 configuration sidebar", () => {
    const backup = CAPABILITY_SECTIONS.find((section) => section.label === "§023 · 备份与恢复");
    expect(backup?.items.map((item) => [item.label, item.path])).toEqual([
      ["备份恢复", "/backup"],
      ["配置迁移", "/config-migration"],
    ]);
  });

  it("places 订阅 directly below 模型 in §021 configuration and adds 消息接入, 后台服务, and 记忆系统 without expanding sub-pages", () => {
    const config = CAPABILITY_SECTIONS.find((section) => section.label === "§021 · 配置");
    const items = config?.items ?? [];
    const modelsIdx = items.findIndex((item) => item.label === "模型" && item.path === "/models");
    const subsIdx = items.findIndex((item) => item.label === "订阅" && item.path === "/subscriptions");
    const voiceIdx = items.findIndex((item) => item.label === "语音" && item.path === "/voice");
    expect(modelsIdx).toBe(0);
    expect(subsIdx).toBe(1);
    expect(voiceIdx).toBe(2);
    const imIdx = items.findIndex((item) => item.label === "消息接入" && item.path === "/im/feishu");
    const bgIdx = items.findIndex((item) => item.label === "后台服务" && item.path === "/background");
    expect(imIdx).toBeGreaterThan(-1);
    expect(bgIdx).toBe(imIdx + 1);
    expect(items.some((item) => item.label === "记忆系统" && item.path === "/memory")).toBe(true);
    expect(items.some((item) => item.path === "/im/weixin")).toBe(false);
    expect(items.some((item) => item.path === "/memconfig")).toBe(false);
  });

  it("places built-in memory first in the memory system horizontal tabs", () => {
    expect(MEMORY_SYSTEM_TABS.map((item) => [item.label, item.path])).toEqual([
      ["内置记忆", "/memory"],
      ["外置记忆", "/memconfig"],
      ["OpenViking", "/openviking"],
      ["Hindsight", "/hindsight"],
    ]);
  });

  it("highlights 消息接入 on any /im/* route and 记忆系统 on any memory route with pending badge", () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={["/im/weixin"]}>
          <CapabilitySidebar />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(screen.getByRole("link", { name: "消息接入" }).getAttribute("data-active")).toBe("true");
    expect(screen.getByRole("link", { name: "记忆系统" }).getAttribute("data-active")).toBeNull();

    cleanup();
    pendingMemory.pendingCount = 5;
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={["/openviking"]}>
          <CapabilitySidebar />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(screen.getByRole("link", { name: /记忆系统/ }).getAttribute("data-active")).toBe("true");
    expect(screen.getByTestId("sidebar-memory-pending-badge").textContent).toBe("5");

    cleanup();
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={["/background"]}>
          <CapabilitySidebar />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const links = screen.getAllByRole("link").map((link) => link.textContent?.trim());
    const imLinkIdx = links.indexOf("消息接入");
    const bgLinkIdx = links.indexOf("后台服务");
    expect(imLinkIdx).toBeGreaterThan(-1);
    expect(bgLinkIdx).toBe(imLinkIdx + 1);
    const bgLink = screen.getByRole("link", { name: "后台服务" });
    expect(bgLink.getAttribute("data-active")).toBe("true");
    expect(bgLink.querySelector('[data-hermes-icon="im-gateway"]')).not.toBeNull();
    expect(screen.getByRole("link", { name: "消息接入" }).getAttribute("data-active")).toBeNull();
  });
});
