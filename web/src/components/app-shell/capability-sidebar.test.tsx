// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MEMORY_SYSTEM_TABS } from "@/components/memory/memory-system-tabs";
import { IM_PLATFORM_TABS } from "@/routes/im-onboarding/platform-tabs";
import {
  BACKUP_ITEMS,
  CAPABILITY_SECTIONS,
  CONFIG_ITEMS,
  CapabilitySidebar,
  EXTENSION_ITEMS,
} from "./capability-sidebar";
import { TOP_TABS } from "./use-active-top-tab";

const pendingMemory = vi.hoisted(() => ({ pendingCount: 0 }));

vi.mock("@/hooks/use-profiles", () => ({
  useActiveProfileName: () => "default",
}));

vi.mock("@/hooks/use-memory-pending", () => ({
  useMemoryPendingSummary: () => ({ data: { pendingCount: pendingMemory.pendingCount } }),
}));

describe("configuration navigation (12-item 3-group IA)", () => {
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

  it("folds capability hubs into 02 configuration and routes /background, /console, /env-vars to 03 advanced", () => {
    const configTab = TOP_TABS.find((tab) => tab.num === "02");
    const advancedTab = TOP_TABS.find((tab) => tab.num === "03");
    expect(configTab?.label).toBe("配置");
    for (const p of [
      "/capabilities",
      "/models",
      "/models/auxiliary",
      "/models/context",
      "/models/moa",
      "/subscriptions",
      "/web",
      "/browser",
      "/vision",
      "/image-gen",
      "/voice",
      "/memory",
      "/memconfig",
      "/openviking",
      "/hindsight",
      "/im/feishu",
      "/im/weixin",
      "/profiles",
      "/soul",
      "/backup",
      "/config-migration",
    ]) {
      expect(configTab?.matches(p)).toBe(true);
    }
    for (const p of ["/background", "/console", "/env-vars"]) {
      expect(configTab?.matches(p)).toBe(false);
      expect(advancedTab?.matches(p)).toBe(true);
    }
  });

  it("organizes 02 configuration sidebar into 3 groups and 12 hub items", () => {
    expect(CAPABILITY_SECTIONS.map((s) => s.label)).toEqual([
      "§021 · 模型与能力",
      "§022 · 扩展与自动化",
      "§023 · 档案与数据",
    ]);
    expect(CONFIG_ITEMS.map((item) => [item.label, item.path])).toEqual([
      ["能力总览", "/capabilities"],
      ["模型", "/models"],
      ["联网与浏览器", "/web"],
      ["图像与语音", "/vision"],
      ["记忆系统", "/memory"],
    ]);
    expect(EXTENSION_ITEMS.map((item) => [item.label, item.path])).toEqual([
      ["技能", "/skills"],
      ["MCP", "/mcp"],
      ["编程 Agent", "/coding-agents"],
      ["消息接入", "/im/feishu"],
      ["定时任务", "/cron"],
    ]);
    expect(BACKUP_ITEMS.map((item) => [item.label, item.path])).toEqual([
      ["档案与人格", "/profiles"],
      ["备份与迁移", "/backup"],
    ]);
  });

  it("places built-in memory first in the memory system horizontal tabs", () => {
    expect(MEMORY_SYSTEM_TABS.map((item) => [item.label, item.path])).toEqual([
      ["内置记忆", "/memory"],
      ["外置记忆", "/memconfig"],
      ["OpenViking", "/openviking"],
      ["Hindsight", "/hindsight"],
    ]);
  });

  it.each<[string, string]>([
    ["/subscriptions", "模型"],
    ["/models/moa", "模型"],
    ["/browser", "联网与浏览器"],
    ["/image-gen", "图像与语音"],
    ["/voice", "图像与语音"],
    ["/im/weixin", "消息接入"],
    ["/soul", "档案与人格"],
    ["/config-migration", "备份与迁移"],
  ])("highlights parent hub item for child route %s -> %s", (route, expectedLabel) => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[route]}>
          <CapabilitySidebar />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(screen.getByRole("link", { name: expectedLabel }).getAttribute("data-active")).toBe("true");
  });

  it("highlights 记忆系统 on /openviking with pending badge", () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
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
  });
});
