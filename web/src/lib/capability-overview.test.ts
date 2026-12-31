import { describe, expect, it } from "vitest";
import { buildCapabilities, CAPABILITY_TARGETS, EXTENDED_CAPABILITY_LINKS } from "./capability-overview";

describe("capability-overview targets and status mapping", () => {
  it("routes all 5 core capabilities to dedicated hubs inside 配置", () => {
    expect(CAPABILITY_TARGETS.web.to).toBe("/web");
    expect(CAPABILITY_TARGETS.browser.to).toBe("/browser");
    expect(CAPABILITY_TARGETS.vision.to).toBe("/vision");
    expect(CAPABILITY_TARGETS.memory.to).toBe("/memory");
    expect(CAPABILITY_TARGETS.external.to).toBe("/memconfig");
    expect(EXTENDED_CAPABILITY_LINKS.map((x) => x.to)).toEqual([
      "/image-gen",
      "/voice",
      "/skills",
      "/mcp",
      "/coding-agents",
    ]);
  });

  it("distinguishes Brave search-only (partial) from full search+extract (configured)", () => {
    const partial = buildCapabilities({
      config: { memory: { memory_enabled: true, user_profile_enabled: true }, agent: { image_input_mode: "auto" } },
      model: { model: "deepseek-chat", provider: "deepseek", capabilities: { supports_vision: false } } as any,
      toolsets: [
        { name: "web", enabled: true, tools: [] },
        { name: "browser", enabled: true, tools: [] },
        { name: "vision", enabled: true, configured: false, tools: [] },
        { name: "memory", enabled: true, tools: [] },
      ],
      web: {
        active_search_backend: "brave",
        active_extract_backend: "exa",
        providers: [
          { name: "Brave Search", is_active: true, status: "ready", web_backend: "brave", capabilities: ["search"], badge: "", tag: "", env_vars: [], requires_nous_auth: false },
          { name: "Exa", is_active: false, status: "needs_key", web_backend: "exa", capabilities: ["search", "extract"], badge: "", tag: "", env_vars: [], requires_nous_auth: false },
        ],
      },
      browser: {
        providers: [{ name: "Local Chromium", is_active: true, status: "needs_setup", badge: "", tag: "", env_vars: [], requires_nous_auth: false }],
      },
      providers: { active: "", options: [] } as any,
      supported: ["openviking"],
    });

    expect(partial.find((c) => c.id === "web")).toMatchObject({ state: "partial", detail: "能搜索，缺正文" });
    expect(partial.find((c) => c.id === "browser")).toMatchObject({ state: "missing" });
    expect(partial.find((c) => c.id === "vision")).toMatchObject({ state: "missing" });
    expect(partial.find((c) => c.id === "memory")).toMatchObject({ state: "configured" });
    expect(partial.find((c) => c.id === "external")).toMatchObject({ state: "missing" });
  });

  it("matches brave active_search_backend against brave-free and handles automatic browser fallback", () => {
    const res = buildCapabilities({
      config: { memory: { memory_enabled: true, user_profile_enabled: true }, agent: { image_input_mode: "auto" } },
      model: { model: "deepseek-chat", provider: "deepseek", capabilities: { supports_vision: false } } as any,
      toolsets: [
        { name: "web", enabled: true, configured: true, tools: [] },
        { name: "browser", enabled: true, configured: true, tools: [] },
        { name: "vision", enabled: true, configured: false, tools: [] },
        { name: "memory", enabled: true, configured: true, tools: [] },
      ],
      web: {
        active_search_backend: "brave",
        active_extract_backend: "firecrawl",
        providers: [
          { name: "Brave Search (Free)", is_active: false, status: "ready", web_backend: "brave-free", capabilities: ["search"], badge: "", tag: "", env_vars: [], requires_nous_auth: false },
          { name: "Firecrawl", is_active: false, status: "ready", web_backend: "firecrawl", capabilities: ["search", "extract"], badge: "", tag: "", env_vars: [], requires_nous_auth: false },
        ],
      },
      browser: {
        providers: [
          { name: "Local Browser", is_active: false, status: "needs_setup", badge: "", tag: "", env_vars: [], requires_nous_auth: false },
          { name: "Firecrawl", is_active: false, status: "ready", badge: "", tag: "", env_vars: [], requires_nous_auth: false },
        ],
      },
      providers: { active: "", options: [] } as any,
      supported: ["openviking"],
    });
    expect(res.find((c) => c.id === "web")).toEqual({ id: "web", state: "configured", detail: "搜索与正文已配置" });
    expect(res.find((c) => c.id === "browser")).toEqual({ id: "browser", state: "configured", detail: "Firecrawl（自动）" });
  });

  it("reports built-in memory as missing when both write toggles are off", () => {
    const res = buildCapabilities({
      config: { memory: { memory_enabled: false, user_profile_enabled: false } },
      toolsets: [{ name: "memory", enabled: true, tools: [] }],
      supported: ["openviking"],
    });
    expect(res.find((c) => c.id === "memory")).toEqual({
      id: "memory",
      state: "missing",
      detail: "记忆写入已关闭",
    });
  });

  it("recognizes active ready dynamic wander_memory_core and marks built-in memory as taken over", () => {
    const res = buildCapabilities({
      config: { memory: { memory_enabled: false, user_profile_enabled: false } },
      toolsets: [{ name: "memory", enabled: true, tools: [] }],
      providers: {
        active: "wander_memory_core",
        options: [
          {
            name: "wander_memory_core",
            description: "个人记忆星图",
            available: true,
            configured: true,
            status: "ready",
            missing: false,
          },
        ],
      },
      supported: ["openviking"],
    });
    expect(res.find((c) => c.id === "external")).toEqual({
      id: "external",
      state: "configured",
      detail: "个人记忆星图（Wander Memory）",
    });
    expect(res.find((c) => c.id === "memory")).toEqual({
      id: "memory",
      state: "configured",
      detail: "已由记忆星图接管",
    });
  });

  it("keeps built-in memory as missing when wander_memory_core is unhealthy, unlisted, or memory toolset is disabled", () => {
    const unhealthy = buildCapabilities({
      config: { memory: { memory_enabled: false, user_profile_enabled: false } },
      toolsets: [{ name: "memory", enabled: true, tools: [] }],
      providers: {
        active: "wander_memory_core",
        options: [
          {
            name: "wander_memory_core",
            description: "",
            available: true,
            configured: true,
            status: "error",
            missing: false,
          },
        ],
      },
      supported: ["openviking"],
    });
    expect(unhealthy.find((c) => c.id === "external")).toEqual({
      id: "external",
      state: "missing",
      detail: "检查服务配置",
    });
    expect(unhealthy.find((c) => c.id === "memory")).toEqual({
      id: "memory",
      state: "missing",
      detail: "记忆写入已关闭",
    });

    const missingRow = buildCapabilities({
      config: { memory: { memory_enabled: false, user_profile_enabled: false } },
      toolsets: [{ name: "memory", enabled: true, tools: [] }],
      providers: { active: "wander_memory_core", options: [] },
      supported: ["openviking"],
    });
    expect(missingRow.find((c) => c.id === "external")).toEqual({
      id: "external",
      state: "unknown",
      detail: "桌面暂不支持该后端",
    });
    expect(missingRow.find((c) => c.id === "memory")).toEqual({
      id: "memory",
      state: "missing",
      detail: "记忆写入已关闭",
    });

    const disabledToolset = buildCapabilities({
      config: { memory: { memory_enabled: false, user_profile_enabled: false } },
      toolsets: [{ name: "memory", enabled: false, tools: [] }],
      providers: {
        active: "wander_memory_core",
        options: [
          {
            name: "wander_memory_core",
            description: "",
            available: true,
            configured: true,
            status: "ready",
            missing: false,
          },
        ],
      },
      supported: ["openviking"],
    });
    expect(disabledToolset.find((c) => c.id === "external")).toMatchObject({ state: "configured" });
    expect(disabledToolset.find((c) => c.id === "memory")).toEqual({
      id: "memory",
      state: "missing",
      detail: "记忆写入已关闭",
    });
  });

  it("preserves D-0061 hiding of hindsight on kernels >= 0.23", () => {
    const res = buildCapabilities({
      config: { memory: { memory_enabled: false, user_profile_enabled: false } },
      toolsets: [{ name: "memory", enabled: true, tools: [] }],
      providers: {
        active: "hindsight",
        options: [
          {
            name: "hindsight",
            description: "",
            available: true,
            configured: true,
            status: "ready",
            missing: false,
          },
        ],
      },
      supported: ["openviking"],
    });
    expect(res.find((c) => c.id === "external")).toEqual({
      id: "external",
      state: "unknown",
      detail: "桌面暂不支持该后端",
    });
  });
});
