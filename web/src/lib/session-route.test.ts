import { describe, expect, it } from "vitest";
import { BUILTIN_PROVIDER_CATALOG } from "./provider-catalog";
import {
  extractRouteFromUpdatedEvent,
  sameRouteProvider,
  sameRouteTarget,
} from "./session-route";

describe("session route updates", () => {
  const existing = {
    model: "current", provider: "local", token: "server-token", revision: 3,
    source: "session_pick", conflict: null,
    pending: { model: "next", provider: "local", token: "pending-token", state: "queued" },
  } as const;

  it("keeps the committed wire token authoritative when clearing a refused pending route", () => {
    const result = extractRouteFromUpdatedEvent({ status: "refused", target_model: "next" }, existing);
    expect(result?.route).toEqual({ ...existing, pending: null });
    expect(result?.fromWireRouteView).toBe(true);
    expect(existing.pending.model).toBe("next");
  });

  it("retains confirmation authority only when reusing the committed wire route", () => {
    const update = { status: "confirmation_required", payload: { model: "next", provider: "local" } };
    const reused = extractRouteFromUpdatedEvent(update, existing);
    expect(reused?.fromWireRouteView).toBe(true);
    expect(reused?.route?.pending?.state).toBe("awaiting_confirm");
    const changed = extractRouteFromUpdatedEvent({ ...update, committed_model: "different" }, existing);
    expect(changed?.route?.model).toBe("different");
    expect(changed?.fromWireRouteView).toBe(false);
    expect(extractRouteFromUpdatedEvent(update, { ...existing, token: "" })?.fromWireRouteView).toBe(false);
  });

  it("does not promote a synthesized fallback or a tokenless route to wire authority", () => {
    expect(extractRouteFromUpdatedEvent({ status: "refused", model: "other" }, existing)?.fromWireRouteView).toBe(false);
    expect(extractRouteFromUpdatedEvent({ status: "refused" }, { ...existing, token: "" })?.fromWireRouteView).toBe(false);
  });
});

describe("sameRouteProvider and sameRouteTarget", () => {
  it("matches bare custom provider names with their canonical custom:<name> route id", () => {
    expect(sameRouteProvider("strata", "custom:strata")).toBe(true);
    expect(sameRouteProvider("custom:strata", "strata")).toBe(true);
    expect(sameRouteProvider("  Strata  ", "CUSTOM:strata")).toBe(true);
    expect(sameRouteProvider("My Relay", "custom:my-relay")).toBe(true);
    expect(sameRouteProvider("strata", "strata")).toBe(true);
    expect(sameRouteProvider("", "")).toBe(true);

    expect(
      sameRouteTarget(
        { model: "qwen", provider: "strata" },
        { model: "qwen", provider: "custom:strata" },
      ),
    ).toBe(true);
    expect(
      sameRouteTarget(
        { model: "qwen", provider: "custom:strata" },
        { model: "qwen", provider: "strata" },
      ),
    ).toBe(true);
  });

  it("rejects mismatched models even when custom provider matches", () => {
    expect(
      sameRouteTarget(
        { model: "qwen-a", provider: "strata" },
        { model: "qwen-b", provider: "custom:strata" },
      ),
    ).toBe(false);
  });

  it.each([
    ["stepfun", "custom:stepfun"],
    ["deepseek", "custom:deepseek"],
    ["DeepSeek", "custom:deepseek"],
    ["openai", "custom:openai"],
    ["openai-api", "custom:openai-api"],
    ["openai-codex", "custom:openai-codex"],
    ["anthropic", "custom:anthropic"],
    ["openrouter", "custom:openrouter"],
    ["nous", "custom:nous"],
    ["moa", "custom:moa"],
    ["auto", "custom:auto"],
    ["copilot", "custom:copilot"],
    ["github-copilot", "custom:github-copilot"],
    ["local", "custom:local"],
    ["ollama", "custom:ollama"],
    ["lmstudio", "custom:lmstudio"],
    ["custom", "custom:custom"],
    ["custom", "custom:strata"],
    ["custom:strata", "custom:other"],
    ["custom:strata", "custom:Strata"],
    ["custom:custom:strata", "strata"],
    ["strata", ""],
    ["strata", "custom:"],
    ["strata", "custom:   "],
    ["", "custom:strata"],
    [undefined, "custom:strata"],
  ] as const)("never equates %s with %s", (provA, provB) => {
    expect(sameRouteProvider(provA, provB)).toBe(false);
    expect(sameRouteProvider(provB, provA)).toBe(false);
    expect(
      sameRouteTarget(
        { model: "qwen", provider: provA },
        { model: "qwen", provider: provB },
      ),
    ).toBe(false);
  });

  it("never equates any built-in catalog provider id with custom:<id>", () => {
    for (const preset of BUILTIN_PROVIDER_CATALOG.providers) {
      expect(sameRouteProvider(preset.id, `custom:${preset.id}`)).toBe(false);
      expect(sameRouteProvider(`custom:${preset.id}`, preset.id)).toBe(false);
    }
  });

  it.each([
    "volcengine",
    "ark",
    "meta-ai",
    "meta",
    "muse",
    "muse-spark",
    "model-api",
    "msl",
    "router",
    "ramp-router",
    "ramp",
    "router.com",
    "open-router",
    "or",
    "alibaba-coding-plan-cn",
    "alibaba-cn",
    "dashscope-cn",
    "alibaba-cloud-cn",
    "dashscope-coding",
    "dashscope-coding-cn",
    "qwen-dashscope",
    "alibaba-token-plan",
    "dashscope-token-plan",
    "alibaba-token-plan-cn",
    "dashscope-token-plan-cn",
    "claude-oauth",
    "ai_gateway",
    "azure-ai-foundry",
    "azure-ai",
    "commandcode-chat",
    "commandcode-anthropic",
    "commandcode-claude",
    "deepseek-chat",
    "mini-max",
    "minimax-oauth-io",
    "nous-portal",
    "nousresearch",
    "codex",
    "openai_codex",
    "opencode_zen",
    "opencode_go",
    "google-vertex",
    "vertex-ai",
    "gcp-vertex",
    "vertexai",
  ] as const)("never equates Core plugin provider id/alias %s with custom:%s", (id) => {
    expect(sameRouteProvider(id, `custom:${id}`)).toBe(false);
    expect(sameRouteProvider(`custom:${id}`, id)).toBe(false);
  });
});
