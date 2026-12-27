import { describe, expect, it } from "vitest";
import { ToolsetConfig } from "@hermes/protocol";
import { buildCapabilities, type CapabilityId, type CapabilitySources } from "./capability-overview";

const enabled = (name: string) => ({ name, enabled: true, configured: true, tools: [] });
const tools = [enabled("web"), enabled("browser"), enabled("memory"), enabled("vision")];
const brave = {
  name: "Brave Search", web_backend: "brave-free", capabilities: ["search"], is_active: true, status: "ready",
};
const exa = {
  name: "Exa", web_backend: "exa", capabilities: ["search", "extract"], is_active: false, status: "ready",
};
const web = {
  providers: [brave, exa],
  active_search_backend: "brave-free",
  active_extract_backend: "brave-free",
};
const model = { model: "example", provider: "custom", effective_context_length: 0 };

function state(id: CapabilityId, overrides: Partial<CapabilitySources>) {
  return buildCapabilities({ supported: ["openviking"], toolsets: tools, ...overrides })
    .find((item) => item.id === id)?.state;
}

describe("capability overview", () => {
  it("counts search and extraction only once and ignores unrelated ready providers", () => {
    const nodes = buildCapabilities({ supported: [], toolsets: tools, web });
    expect(nodes.map((item) => item.id)).toEqual(["web", "browser", "vision", "memory", "external"]);
    expect(nodes[0]).toMatchObject({ state: "partial", detail: "能搜索，缺正文" });
    expect(state("web", { web: { ...web, active_extract_backend: "exa" } })).toBe("configured");
    expect(state("web", { web, toolsets: [{ ...enabled("web"), enabled: false }] })).toBe("missing");
  });

  it("does not treat a managed backend as a saved personal account", () => {
    const providers = [{ ...exa, managed_nous_feature: "web" }];
    const route = { providers, active_search_backend: "exa", active_extract_backend: "exa" };
    expect(state("web", { web: route })).toBe("unknown");
    expect(state("web", { web: { ...route, search_via_nous: true } })).toBe("partial");
  });

  it("keeps provider secrets out of the parsed result", () => {
    const parsed = ToolsetConfig.parse({ providers: [{ ...brave, env_vars: [{ key: "test" }] }] });
    expect(parsed.providers[0]).toEqual(brave);
  });

  it("does not assume an enabled browser is installed", () => {
    const local = { name: "Local Browser", is_active: true, status: "needs_setup" };
    expect(state("browser", { browser: { providers: [local, exa] } })).toBe("missing");
    expect(state("browser", { browser: { providers: [{ ...local, status: "ready" }] } })).toBe("configured");
    expect(state("browser", {})).toBe("unknown");
  });

  it("honours forced native and text modes independently of the provider brand", () => {
    const native = { ...model, capabilities: { supports_vision: true } };
    const text = { ...model, capabilities: { supports_vision: false } };
    expect(state("vision", { config: {}, model: native, toolsets: [] })).toBe("configured");
    expect(state("vision", { config: {}, model: text })).toBe("configured");
    expect(state("vision", { config: { agent: { image_input_mode: "native" } }, model: text })).toBe("missing");
    expect(state("vision", {
      config: { agent: { image_input_mode: "text" } }, model: native,
      toolsets: [{ ...enabled("vision"), configured: false }],
    })).toBe("missing");
    expect(state("vision", { config: {}, model, toolsets: [] })).toBe("unknown");
  });

  it("keeps builtin memory separate from a selected and ready external provider", () => {
    const config = { memory: { memory_enabled: true, user_profile_enabled: true } };
    const options = [{
      name: "openviking" as const, status: "ready", configured: true, available: true, missing: false, description: "",
    }];
    const providers = { active: "openviking", options };
    expect(state("memory", { config })).toBe("configured");
    expect(state("external", { config, providers: { active: "", options } })).toBe("missing");
    expect(state("external", { providers })).toBe("configured");
    expect(state("external", { providers, supported: [] })).toBe("unknown");
    expect(state("external", { providers: { ...providers, options: [{ ...options[0], missing: true }] } })).toBe("missing");
    expect(state("memory", { config: { memory: { memory_enabled: true, user_profile_enabled: false } } })).toBe("partial");
  });

  it("reports missing API responses as unknown instead of an empty profile", () => {
    expect(buildCapabilities({ supported: [] }).every((item) => item.state === "unknown")).toBe(true);
  });
});
