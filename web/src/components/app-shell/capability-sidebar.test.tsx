// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  __resetRailNavOrderForTests,
  readPinnedRailShortcuts,
} from "@/lib/rail-nav-order";
import { MessagingPlatformInfo } from "@hermes/protocol";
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
  activeProfile: "default",
  pendingCount: 0,
  supportedProviders: ["openviking", "hindsight"] as Array<"openviking" | "hindsight">,
  imCapabilities: { dingtalk: true, wecom: true, qqbot: true, telegram: true } as
    | { dingtalk: boolean; wecom: boolean; qqbot: boolean; telegram: boolean }
    | undefined,
  messagingPlatforms: undefined as MessagingPlatformInfo[] | undefined,
  messagingPlatformsError: false,
  statusData: {
    version: "1.0.9",
    gateway_running: true,
    gateway_state: "running",
    gateway_platforms: {} as Record<string, { state: string }>,
  },
}));

vi.mock("@/hooks/use-profiles", () => ({
  useActiveProfileName: () => mocks.activeProfile,
}));

vi.mock("@/hooks/use-memory-pending", () => ({
  useMemoryPendingSummary: () => ({ data: { pendingCount: mocks.pendingCount } }),
}));

vi.mock("@/hooks/use-memory-provider-support", () => ({
  useSupportedMemoryProviders: () => mocks.supportedProviders,
}));

vi.mock("@/hooks/use-im-onboarding", () => ({
  useImPlatformCapabilities: () => mocks.imCapabilities,
  useMessagingPlatforms: () => ({
    data: mocks.messagingPlatforms,
    isError: mocks.messagingPlatformsError,
  }),
}));

vi.mock("@/hooks/use-status", () => ({
  useStatus: () => ({ data: mocks.statusData, isError: false }),
}));

function renderSidebar(route: string, withQueryClient = true) {
  const tree = (
    <MemoryRouter initialEntries={[route]}>
      <CapabilitySidebar />
    </MemoryRouter>
  );
  if (!withQueryClient) return render(tree);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{tree}</QueryClientProvider>);
}

describe("CapabilitySidebar H241/H270c/H290 flattened 4-group 21-item IA + auto-expanding subtrees", () => {
  beforeEach(() => {
    window.__HERMES_RUNTIME__ = { platform: "tauri" };
  });

  afterEach(() => {
    cleanup();
    delete window.__HERMES_RUNTIME__;
    mocks.activeProfile = "default";
    mocks.pendingCount = 0;
    mocks.supportedProviders = ["openviking", "hindsight"];
    mocks.imCapabilities = { dingtalk: true, wecom: true, qqbot: true, telegram: true };
    mocks.messagingPlatforms = undefined;
    mocks.messagingPlatformsError = false;
    mocks.statusData = {
      version: "1.0.9",
      gateway_running: true,
      gateway_state: "running",
      gateway_platforms: {},
    };
    __resetRailNavOrderForTests();
  });

  it("exposes 6 IM platform tabs in order for the horizontal tab panel", () => {
    expect(IM_PLATFORM_TABS.map((item) => [item.label, item.path, item.brand])).toEqual([
      ["飞书", "/im/feishu", "feishu"],
      ["微信", "/im/weixin", "weixin"],
      ["钉钉", "/im/dingtalk", "dingtalk"],
      ["企业微信", "/im/wecom", "wecom"],
      ["QQ", "/im/qq", "qq"],
      ["Telegram", "/im/telegram", "telegram"],
    ]);
  });

  it("routes all config pages (including /mobile-access) under 02 config and /background, /console, /env-vars under 03 advanced", () => {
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
      "/computer-use",
      "/vision",
      "/image-gen",
      "/voice",
      "/memory",
      "/memory/bridge",
      "/wiki",
      "/wiki/page-1",
      "/memconfig",
      "/openviking",
      "/hindsight",
      "/plugins",
      "/im/feishu",
      "/im/weixin",
      "/mobile-access",
      "/mobile-access/guide",
      "/profiles",
      "/soul",
      "/backup",
      "/config-migration",
    ]) {
      expect(configTab?.matches(p)).toBe(true);
      expect(advancedTab?.matches(p)).toBe(false);
    }
    for (const p of ["/background", "/console", "/env-vars"]) {
      expect(configTab?.matches(p)).toBe(false);
      expect(advancedTab?.matches(p)).toBe(true);
    }
  });

  it("organizes 02 configuration sidebar into 4 clean groups and 20 visible top-level items", () => {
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
      ["记忆星图", "/wiki"],
    ]);
    expect(WEB_MULTIMODAL_ITEMS.map((item) => [item.label, item.path])).toEqual([
      ["联网检索", "/web"],
      ["浏览器自动化", "/browser"],
      ["电脑操控", "/computer-use"],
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
      ["手机访问", "/mobile-access"],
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
    ["/wiki", "记忆星图"],
    ["/web", "联网检索"],
    ["/browser", "浏览器自动化"],
    ["/computer-use", "电脑操控"],
    ["/vision", "图片理解"],
    ["/image-gen", "图片生成"],
    ["/voice", "语音"],
    ["/skills", "技能"],
    ["/mcp", "MCP"],
    ["/plugins", "插件"],
    ["/coding-agents", "编程 Agent"],
    ["/im/weixin", "消息接入"],
    ["/mobile-access", "手机访问"],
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

  it("supports pinning/unpinning secondary config items (including 插件, 记忆星图 and 手机访问) to Level-1 rail", () => {
    renderSidebar("/wiki");
    const wikiLink = screen.getByRole("link", { name: "记忆星图" });
    expect(wikiLink.querySelector('svg[data-hermes-icon="nav-docs"]')).not.toBeNull();
    expect(wikiLink.getAttribute("data-active")).toBe("true");
    fireEvent.click(screen.getByTestId("sidebar-pin-wiki"));
    expect(readPinnedRailShortcuts()).toEqual(["models", "skills", "im", "profiles", "mcp", "wiki"]);
    fireEvent.click(screen.getByTestId("sidebar-pin-wiki"));
    expect(readPinnedRailShortcuts()).toEqual(["models", "skills", "im", "profiles", "mcp"]);

    cleanup();
    renderSidebar("/mobile-access");
    const mobileLink = screen.getByRole("link", { name: "手机访问" });
    expect(mobileLink.querySelector('svg[data-hermes-icon="im-mobile"]')).not.toBeNull();
    expect(mobileLink.getAttribute("title")).toBe("连接官方 Hermes Agent 手机 App 或手机浏览器中文版");
    expect(readPinnedRailShortcuts()).toEqual(["models", "skills", "im", "profiles", "mcp"]);

    fireEvent.click(screen.getByTestId("sidebar-pin-plugins"));
    expect(readPinnedRailShortcuts()).toEqual(["models", "skills", "im", "profiles", "mcp", "plugins"]);

    fireEvent.click(screen.getByTestId("sidebar-pin-mobile-access"));
    expect(readPinnedRailShortcuts()).toEqual([
      "models",
      "skills",
      "im",
      "profiles",
      "mcp",
      "plugins",
      "mobile-access",
    ]);

    fireEvent.click(screen.getByTestId("sidebar-pin-mcp"));
    expect(readPinnedRailShortcuts()).toEqual([
      "models",
      "skills",
      "im",
      "profiles",
      "plugins",
      "mobile-access",
    ]);

    fireEvent.click(screen.getByTestId("sidebar-pin-skills"));
    expect(readPinnedRailShortcuts()).toEqual([
      "models",
      "im",
      "profiles",
      "plugins",
      "mobile-access",
    ]);
  });

  it("renders independent SVG icons for every 模型 and 记忆系统 L3 child and wires Monoid Collapsible + lockstep chevron", () => {
    renderSidebar("/models");
    const modelsSubtree = screen.getByTestId("sidebar-subtree-models");
    const modelLinks = Array.from(modelsSubtree.querySelectorAll("a"));
    expect(modelLinks).toHaveLength(5);
    const modelIcons = modelLinks.map((a) => a.querySelector("svg")?.getAttribute("data-hermes-icon"));
    expect(modelIcons).toEqual([
      "ai-model",
      "nav-user",
      "ui-sliders",
      "ai-context",
      "doc-tree",
    ]);
    const collapsible = modelsSubtree.closest<HTMLElement>('[data-collapsible="true"]');
    expect(collapsible?.getAttribute("data-mode")).toBe("fold");
    expect(
      screen
        .getByTestId("sidebar-expand-models")
        .querySelector('[data-collapsible-chevron="true"][data-lockstep="true"]'),
    ).not.toBeNull();

    cleanup();
    renderSidebar("/memory");
    const memorySubtree = screen.getByTestId("sidebar-subtree-memory");
    const memoryLinks = Array.from(memorySubtree.querySelectorAll("a"));
    expect(memoryLinks).toHaveLength(5);
    const memoryIcons = memoryLinks.map((a) => a.querySelector("svg")?.getAttribute("data-hermes-icon"));
    expect(memoryIcons).toEqual([
      "ai-memory",
      "ui-sliders",
      "im-connect",
      "ai-database",
      "ai-memory-ext",
    ]);
  });

  it("auto-expands 消息接入 subtree with ImPlatformIcon, capability gating, connected green dot, and QueryClient-free fallback", () => {
    mocks.imCapabilities = { dingtalk: true, wecom: false, qqbot: true, telegram: false };
    mocks.messagingPlatforms = [
      MessagingPlatformInfo.parse({ id: "feishu", name: "Feishu", enabled: true, configured: true, gateway_running: true, state: "connected" }),
      MessagingPlatformInfo.parse({ id: "qqbot", name: "QQ", enabled: true, configured: true, gateway_running: true, state: "running" }),
      MessagingPlatformInfo.parse({ id: "weixin", name: "WeChat", enabled: true, configured: true, gateway_running: true, state: "disconnected" }),
    ];
    renderSidebar("/im/feishu");

    const subtree = screen.getByTestId("sidebar-subtree-im");
    expect(subtree).toBeTruthy();
    expect(screen.getByRole("link", { name: "飞书" }).getAttribute("data-active")).toBe("true");
    expect(screen.getByRole("link", { name: "飞书" }).querySelector('svg[data-im-platform="feishu"]')).not.toBeNull();
    expect(screen.getByRole("link", { name: "微信" }).querySelector('svg[data-im-platform="weixin"]')).not.toBeNull();
    expect(screen.getByRole("link", { name: "钉钉" }).querySelector('svg[data-im-platform="dingtalk"]')).not.toBeNull();
    expect(screen.getByRole("link", { name: "QQ" }).querySelector('svg[data-im-platform="qq"]')).not.toBeNull();
    expect(screen.queryByRole("link", { name: "Telegram" })).toBeNull();
    expect(screen.getByRole("link", { name: "消息接入" }).getAttribute("title")).toBe(
      "接入飞书、微信、钉钉、企业微信、QQ 或 Telegram，在聊天工具里和 Hermes 对话",
    );
    expect(screen.queryByRole("link", { name: "企业微信" })).toBeNull();

    expect(screen.getByTestId("sidebar-im-online-dot-feishu")).toBeTruthy();
    expect(screen.getByTestId("sidebar-im-online-dot-qq")).toBeTruthy();
    expect(screen.queryByTestId("sidebar-im-online-dot-weixin")).toBeNull();

    // Degrades gracefully when rendered without a QueryClientProvider
    cleanup();
    renderSidebar("/im/weixin", false);
    expect(screen.getByTestId("sidebar-subtree-im")).toBeTruthy();
    expect(screen.getByRole("link", { name: "飞书" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "微信" }).getAttribute("data-active")).toBe("true");
    expect(screen.queryByTestId("sidebar-im-online-dot-feishu")).toBeNull();
  });

  it("auto-expands 技能 subtree (5 items matching skills.tsx PageTabs) and syncs active state with ?tab=", () => {
    renderSidebar("/skills");
    const subtree = screen.getByTestId("sidebar-subtree-skills");
    expect(subtree).toBeTruthy();
    const expected: Array<[string, string, string]> = [
      ["内置技能", "/skills?tab=builtin", "nav-artifacts"],
      ["官方技能库", "/skills?tab=official", "doc-bundle"],
      ["技能市场", "/skills?tab=market", "nav-marketplace"],
      ["统计", "/skills?tab=stats", "sys-analytics"],
      ["我的技能", "/skills?tab=user", "nav-user"],
    ];
    for (const [label, href, iconId] of expected) {
      const link = screen.getByRole("link", { name: label });
      expect(link.getAttribute("href")).toBe(href);
      expect(link.querySelector(`svg[data-hermes-icon="${iconId}"]`)).not.toBeNull();
    }
    expect(screen.getByRole("link", { name: "内置技能" }).getAttribute("data-active")).toBe("true");

    cleanup();
    renderSidebar("/skills?tab=stats");
    expect(screen.getByRole("link", { name: "统计" }).getAttribute("data-active")).toBe("true");
    expect(screen.getByRole("link", { name: "内置技能" }).getAttribute("data-active")).toBeNull();
  });

  it("auto-expands 插件 subtree (2 items matching plugins.tsx PageTabs) and syncs active state with ?tab=", () => {
    renderSidebar("/plugins");
    const subtree = screen.getByTestId("sidebar-subtree-plugins");
    expect(subtree).toBeTruthy();
    const installedLink = screen.getByRole("link", { name: "已安装" });
    const catalogLink = screen.getByRole("link", { name: "插件目录" });
    expect(installedLink.getAttribute("href")).toBe("/plugins?tab=installed");
    expect(catalogLink.getAttribute("href")).toBe("/plugins?tab=catalog");
    expect(installedLink.querySelector('svg[data-hermes-icon="doc-bundle"]')).not.toBeNull();
    expect(catalogLink.querySelector('svg[data-hermes-icon="nav-marketplace"]')).not.toBeNull();
    expect(installedLink.getAttribute("data-active")).toBe("true");
    expect(catalogLink.getAttribute("data-active")).toBeNull();

    cleanup();
    renderSidebar("/plugins?tab=catalog");
    expect(screen.getByRole("link", { name: "插件目录" }).getAttribute("data-active")).toBe("true");
    expect(screen.getByRole("link", { name: "已安装" }).getAttribute("data-active")).toBeNull();
  });

  it("P0: never shows a false green dot on 飞书 when gateway_platforms contains api_server running or unknown keys", () => {
    mocks.messagingPlatformsError = true;
    mocks.statusData.gateway_platforms = {
      api_server: { state: "running" },
      web: { state: "connected" },
      unknown_channel: { state: "online" },
    };
    renderSidebar("/im/feishu");

    expect(screen.queryByTestId("sidebar-im-online-dot-feishu")).toBeNull();
    expect(screen.queryByTestId("sidebar-im-online-dot-weixin")).toBeNull();
    expect(screen.queryByTestId("sidebar-im-online-dot-dingtalk")).toBeNull();
    expect(screen.queryByTestId("sidebar-im-online-dot-wecom")).toBeNull();
    expect(screen.queryByTestId("sidebar-im-online-dot-qq")).toBeNull();
    expect(screen.queryByTestId("sidebar-im-online-dot-telegram")).toBeNull();
  });

  it("shows Telegram under 消息接入 with online dot when imCapabilities.telegram is true and hides it when false", () => {
    mocks.imCapabilities = { dingtalk: false, wecom: false, qqbot: false, telegram: true };
    mocks.messagingPlatforms = [
      MessagingPlatformInfo.parse({
        id: "telegram",
        name: "Telegram",
        enabled: true,
        configured: true,
        gateway_running: true,
        state: "connected",
      }),
    ];
    renderSidebar("/im/telegram");

    const telegramLink = screen.getByRole("link", { name: "Telegram" });
    expect(telegramLink.getAttribute("href")).toBe("/im/telegram");
    expect(telegramLink.getAttribute("data-active")).toBe("true");
    expect(telegramLink.querySelector('svg[data-im-platform="telegram"]')).not.toBeNull();
    expect(screen.getByTestId("sidebar-im-online-dot-telegram")).toBeTruthy();

    cleanup();
    mocks.imCapabilities = { dingtalk: false, wecom: false, qqbot: false, telegram: false };
    renderSidebar("/im/telegram");
    expect(screen.queryByRole("link", { name: "Telegram" })).toBeNull();
    expect(screen.queryByTestId("sidebar-im-online-dot-telegram")).toBeNull();
  });

  it("P0: isolates per-profile messaging platforms and never lets non-default profiles fall back to status.gateway_platforms", () => {
    mocks.activeProfile = "work";
    mocks.messagingPlatformsError = true;
    mocks.statusData.gateway_platforms = {
      feishu: { state: "connected" },
      api_server: { state: "running" },
    };
    renderSidebar("/im/feishu");

    // Non-default profile "work" must NOT inherit bare default keys or status fallback.
    expect(screen.queryByTestId("sidebar-im-online-dot-feishu")).toBeNull();

    // Per-profile messaging-platforms data drives profile-scoped dots accurately.
    cleanup();
    mocks.messagingPlatformsError = false;
    mocks.messagingPlatforms = [
      MessagingPlatformInfo.parse({ id: "feishu", name: "Feishu", enabled: false, configured: true, gateway_running: true, state: "connected" }),
      MessagingPlatformInfo.parse({ id: "weixin", name: "WeChat", enabled: true, configured: true, gateway_running: true, state: "connected" }),
    ];
    renderSidebar("/im/feishu");
    expect(screen.queryByTestId("sidebar-im-online-dot-feishu")).toBeNull();
    expect(screen.getByTestId("sidebar-im-online-dot-weixin")).toBeTruthy();

    // Legacy fallback works strictly for local default profile when platforms query errored and gateway_running === true.
    cleanup();
    mocks.activeProfile = "default";
    mocks.messagingPlatforms = undefined;
    mocks.messagingPlatformsError = true;
    mocks.statusData = {
      version: "1.0.9",
      gateway_running: true,
      gateway_state: "running",
      gateway_platforms: { feishu: { state: "connected" } },
    };
    renderSidebar("/im/feishu");
    expect(screen.getByTestId("sidebar-im-online-dot-feishu")).toBeTruthy();
  });

  it("P1: aligns 记忆系统 subtree order with MEMORY_SYSTEM_TABS and hides 跨工具记忆 on web platform", () => {
    renderSidebar("/memory");
    const desktopLabels = Array.from(
      screen.getByTestId("sidebar-subtree-memory").querySelectorAll("a"),
    ).map((a) => a.textContent?.trim());
    expect(desktopLabels).toEqual(["内置记忆", "外置记忆", "跨工具记忆", "OpenViking", "Hindsight"]);

    cleanup();
    window.__HERMES_RUNTIME__ = { platform: "web" };
    renderSidebar("/memory");
    const webLabels = Array.from(
      screen.getByTestId("sidebar-subtree-memory").querySelectorAll("a"),
    ).map((a) => a.textContent?.trim());
    expect(webLabels).toEqual(["内置记忆", "外置记忆", "OpenViking", "Hindsight"]);
    expect(screen.queryByRole("link", { name: "跨工具记忆" })).toBeNull();
  });

  it("H270d RC3-BLK-02 & RC3-LOW-01: extinguishes all IM green dots when gateway_running is false and updates 编程 Agent tooltip", () => {
    mocks.messagingPlatforms = [
      MessagingPlatformInfo.parse({ id: "feishu", name: "Feishu", enabled: true, configured: true, gateway_running: true, state: "connected" }),
      MessagingPlatformInfo.parse({ id: "qqbot", name: "QQ", enabled: true, configured: true, gateway_running: true, state: "running" }),
    ];
    mocks.statusData = {
      version: "1.0.9",
      gateway_running: false,
      gateway_state: "stopped",
      gateway_platforms: {
        feishu: { state: "connected" },
        qqbot: { state: "running" },
      },
    };
    renderSidebar("/im/feishu");

    expect(screen.queryByTestId("sidebar-im-online-dot-feishu")).toBeNull();
    expect(screen.queryByTestId("sidebar-im-online-dot-qq")).toBeNull();
    expect(screen.getByRole("link", { name: "编程 Agent" }).getAttribute("title")).toBe(
      "检测本机的 DeepSeek Harness (DSH)、Codex CLI、Antigravity CLI (AGY) 与 Claude Code，设置委派任务",
    );

    // Per-platform row reporting gateway_running: false also extinguishes green dot even if /api/status is still stale running.
    cleanup();
    mocks.statusData = {
      version: "1.0.9",
      gateway_running: true,
      gateway_state: "running",
      gateway_platforms: { feishu: { state: "connected" } },
    };
    mocks.messagingPlatforms = [
      MessagingPlatformInfo.parse({ id: "feishu", name: "Feishu", enabled: true, configured: true, gateway_running: false, state: "connected" }),
    ];
    renderSidebar("/im/feishu");
    expect(screen.queryByTestId("sidebar-im-online-dot-feishu")).toBeNull();
  });
});
