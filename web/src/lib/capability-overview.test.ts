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
});
