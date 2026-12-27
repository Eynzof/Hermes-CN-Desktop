import { describe, expect, it } from "vitest";
import { CN_BACKEND_PROVIDER_SLUGS, MODEL_OPTIONS_SLUG_FILTER } from "./cn-provider-slugs";
import { BUILTIN_PROVIDER_CATALOG } from "./provider-catalog";

describe("CN backend provider slug filter", () => {
  it("includes the OpenCode Go subscription in model.options", () => {
    expect(CN_BACKEND_PROVIDER_SLUGS).toContain("opencode-go");
  });

  it("keeps official direct providers and excludes deprecated or relay-only defaults", () => {
    expect(CN_BACKEND_PROVIDER_SLUGS).toContain("stepfun");
    expect(CN_BACKEND_PROVIDER_SLUGS).toContain("xiaomi");
    expect(CN_BACKEND_PROVIDER_SLUGS).toContain("nous");
    expect(CN_BACKEND_PROVIDER_SLUGS).toContain("openai-codex");
    expect(CN_BACKEND_PROVIDER_SLUGS).toContain("openrouter");
    expect(CN_BACKEND_PROVIDER_SLUGS).not.toContain("qwen-oauth");
    expect(CN_BACKEND_PROVIDER_SLUGS).not.toContain("tencent-tokenhub");
  });

  it("lists every subscription login the settings page offers", () => {
    // Desktop OAuth cards a CN user can sign in to; each must reach model.options.
    for (const slug of [
      "google-ai-ultra",
      "openai-codex",
      "xai-oauth",
      "minimax-oauth",
      "nous",
      "anthropic",
    ]) {
      expect(CN_BACKEND_PROVIDER_SLUGS).toContain(slug);
      expect(MODEL_OPTIONS_SLUG_FILTER).toContain(slug);
    }
  });

  it("passes every catalog provider through model.options", () => {
    // Catalog IDs that are also Core canonical slugs (gemini, xai, openai-api,
    // nvidia) come back as canonical rows and were silently dropped.
    for (const provider of BUILTIN_PROVIDER_CATALOG.providers) {
      expect(MODEL_OPTIONS_SLUG_FILTER).toContain(provider.id);
    }
    for (const slug of ["gemini", "xai", "xai-oauth", "openai-api", "nvidia"]) {
      expect(MODEL_OPTIONS_SLUG_FILTER).toContain(slug);
    }
    expect(MODEL_OPTIONS_SLUG_FILTER).not.toContain("copilot");
    expect(new Set(MODEL_OPTIONS_SLUG_FILTER).size).toBe(MODEL_OPTIONS_SLUG_FILTER.length);
  });
});
