// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  __resetRailNavOrderForTests,
  readPinnedRailShortcuts,
} from "@/lib/rail-nav-order";
import { MEMORY_SYSTEM_TABS } from "@/components/memory/memory-system-tabs";
import { IM_PLATFORM_TABS } from "@/routes/im-onboarding/platform-tabs";
import {
  BACKUP_ITEMS,
  CAPABILITY_SECTIONS,
  CORE_MODEL_ITEMS,
  CapabilitySidebar,
  EXTENSION_ITEMS,
  WEB_MULTIMODAL_ITEMS,
} from "./capability-sidebar";
import { TOP_TABS } from "./use-active-top-tab";

const mocks = vi.hoisted(() => ({
  pendingCount: 0,
  supportedProviders: ["openviking", "hindsight"] as Array<"openviking" | "hindsight">,
}));

vi.mock("@/hooks/use-profiles", () => ({
  useActiveProfileName: () => "default",
}));

vi.mock("@/hooks/use-memory-pending", () => ({
  useMemoryPendingSummary: () => ({ data: { pendingCount: mocks.pendingCount } }),
}));

vi.mock("@/hooks/use-memory-provider-support", () => ({
  useSupportedMemoryProviders: () => mocks.supportedProviders,
}));

function renderSidebar(route: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[route]}>
        <CapabilitySidebar />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("CapabilitySidebar H241 flattened 4-group 18-item IA + auto-expanding subtrees", () => {
  afterEach(() => {
    cleanup();
    mocks.pendingCount = 0;
    mocks.supportedProviders = ["openviking", "hindsight"];
    __resetRailNavOrderForTests();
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

  it("routes all config pages under 02 config and /background, /console, /env-vars, /mobile-access under 03 advanced", () => {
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
      "/memory/bridge",
      "/memconfig",
      "/openviking",
      "/hindsight",
      "/plugins",
      "/im/feishu",
      "/im/weixin",
      "/profiles",
      "/soul",
      "/backup",
      "/config-migration",
    ]) {
      expect(configTab?.matches(p)).toBe(true);
    }
    for (const p of ["/background", "/console", "/env-vars", "/mobile-access"]) {
      expect(configTab?.matches(p)).toBe(false);
      expect(advancedTab?.matches(p)).toBe(true);
    }
  });

  it("organizes 02 configuration sidebar into 4 clean groups and 18 visible top-level items", () => {
    expect(CAPABILITY_SECTIONS.map((s) => s.label)).toEqual([
      "核心与模型",
      "联网与多模态",
      "扩展与自动化",
      "档案与数据",
    ]);
    expect(CORE_MODEL_ITEMS.map((item) => [item.label, item.path])).toEqual([
      ["能力总览", "/capabilities"],
      ["模型", "/models"],
      ["记忆系统", "/memory"],
    ]);
    expect(WEB_MULTIMODAL_ITEMS.map((item) => [item.label, item.path])).toEqual([
      ["联网检索", "/web"],
      ["浏览器自动化", "/browser"],
      ["图片理解", "/vision"],
      ["图片生成", "/image-gen"],
      ["语音", "/voice"],
    ]);
    expect(EXTENSION_ITEMS.map((item) => [item.label, item.path])).toEqual([
      ["技能", "/skills"],
      ["MCP", "/mcp"],
      ["插件", "/plugins"],
      ["编程 Agent", "/coding-agents"],
      ["消息接入", "/im/feishu"],
      ["定时任务", "/cron"],
    ]);
    expect(BACKUP_ITEMS.map((item) => [item.label, item.path])).toEqual([
      ["档案管理", "/profiles"],
      ["人格与 SOUL", "/soul"],
      ["备份恢复", "/backup"],
      ["配置迁移", "/config-migration"],
    ]);
    expect(MEMORY_SYSTEM_TABS[0]).toMatchObject({ label: "内置记忆", path: "/memory" });
  });

  it.each<[string, string]>([
    ["/capabilities", "能力总览"],
    ["/web", "联网检索"],
    ["/browser", "浏览器自动化"],
    ["/vision", "图片理解"],
    ["/image-gen", "图片生成"],
    ["/voice", "语音"],
    ["/skills", "技能"],
    ["/mcp", "MCP"],
    ["/plugins", "插件"],
    ["/coding-agents", "编程 Agent"],
    ["/im/weixin", "消息接入"],
    ["/cron", "定时任务"],
    ["/profiles", "档案管理"],
    ["/soul", "人格与 SOUL"],
    ["/backup", "备份恢复"],
    ["/config-migration", "配置迁移"],
  ])("directly highlights flattened item for route %s -> %s", (route, expectedLabel) => {
    renderSidebar(route);
    expect(screen.getByRole("link", { name: expectedLabel }).getAttribute("data-active")).toBe("true");
  });

  it("auto-expands 模型 subtree (主模型/账号订阅/辅助模型/上下文/多模型协作) on model routes and highlights active child", () => {
    renderSidebar("/subscriptions");
    const subtree = screen.getByTestId("sidebar-subtree-models");
    expect(subtree).toBeTruthy();
    for (const label of ["主模型", "账号订阅", "辅助模型", "上下文", "多模型协作"]) {
      expect(screen.getByRole("link", { name: label })).toBeTruthy();
    }
    expect(screen.getByRole("link", { name: "账号订阅" }).getAttribute("data-active")).toBe("true");
    expect(screen.getByRole("link", { name: "主模型" }).getAttribute("data-active")).toBeNull();
  });

  it("auto-expands 记忆系统 subtree (内置记忆/跨工具记忆/外置记忆/OpenViking) with pending badge and supports manual toggle", () => {
    mocks.pendingCount = 5;
    mocks.supportedProviders = ["openviking"];
    renderSidebar("/openviking");

    expect(screen.getByTestId("sidebar-subtree-memory")).toBeTruthy();
    expect(screen.getByRole("link", { name: /内置记忆/ })).toBeTruthy();
    expect(screen.getByRole("link", { name: "跨工具记忆" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "外置记忆" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "OpenViking" }).getAttribute("data-active")).toBe("true");
    expect(screen.queryByRole("link", { name: "Hindsight" })).toBeNull();
    // While subtree is expanded, show the pending badge only on the 内置记忆 child (not duplicated on parent).
    expect(screen.queryByTestId("sidebar-memory-pending-badge")).toBeNull();
    expect(screen.getByTestId("sidebar-memory-sub-pending-badge").textContent).toBe("5");

    // Manual collapse hides subtree and surfaces the pending badge on the parent 记忆系统 row.
    fireEvent.click(screen.getByTestId("sidebar-expand-memory"));
    expect(screen.queryByTestId("sidebar-subtree-memory")).toBeNull();
    expect(screen.queryByTestId("sidebar-memory-sub-pending-badge")).toBeNull();
    expect(screen.getByTestId("sidebar-memory-pending-badge").textContent).toBe("5");
  });

  it("supports pinning/unpinning secondary config items (including 插件) to Level-1 rail", () => {
    renderSidebar("/plugins");
    expect(readPinnedRailShortcuts()).toEqual(["models", "skills"]);

    fireEvent.click(screen.getByTestId("sidebar-pin-plugins"));
    expect(readPinnedRailShortcuts()).toEqual(["models", "skills", "plugins"]);

    fireEvent.click(screen.getByTestId("sidebar-pin-mcp"));
    expect(readPinnedRailShortcuts()).toEqual(["models", "skills", "plugins", "mcp"]);

    fireEvent.click(screen.getByTestId("sidebar-pin-skills"));
    expect(readPinnedRailShortcuts()).toEqual(["models", "plugins", "mcp"]);
  });
});
