import { describe, expect, it } from "vitest";
import { BUILTIN_PROVIDER_CATALOG, type ProviderPreset } from "./provider-catalog";
import {
  buildFallbackChainPatch,
  readFallbackChain,
  resolveFallbackProviderFields,
  serializeFallbackChain,
} from "./fallback-chain";

describe("fallback-chain helpers (#622)", () => {
  it("merges fallback_providers before legacy fallback_model, deduplicates routes, and strips plaintext api_key", () => {
    const chain = readFallbackChain({
      fallback_providers: [
        { provider: "openrouter", model: "anthropic/claude-sonnet-4", api_key: "sk-secret-1" },
        { provider: "", model: "broken" },
      ],
      fallback_model: [
        { provider: "openrouter", model: "anthropic/claude-sonnet-4" },
        {
          provider: "deepseek",
          model: "deepseek-v4-pro",
          apiKey: "sk-secret-2",
          reasoning_effort: "high",
        },
      ],
    });

    expect(chain).toHaveLength(2);
    expect(chain[0]).toMatchObject({
      provider: "openrouter",
      model: "anthropic/claude-sonnet-4",
      strippedInlineSecret: true,
    });
    expect(chain[1]).toMatchObject({
      provider: "deepseek",
      model: "deepseek-v4-pro",
      fromLegacy: true,
      strippedInlineSecret: true,
      extra: { reasoning_effort: "high" },
    });

    const patch = buildFallbackChainPatch(
      { fallback_model: { provider: "deepseek", model: "deepseek-v4-pro" } },
      chain,
    );
    expect(patch).toEqual({
      fallback_providers: [
        { provider: "openrouter", model: "anthropic/claude-sonnet-4" },
        { provider: "deepseek", model: "deepseek-v4-pro", reasoning_effort: "high" },
      ],
      fallback_model: [],
    });
    expect(JSON.stringify(patch)).not.toContain("sk-secret");
    expect(JSON.stringify(patch)).not.toContain("api_key");
    expect(JSON.stringify(patch)).not.toContain("apiKey");
  });

  it("resolves custom provider metadata using key_env and never inline api_key", () => {
    const custom: ProviderPreset = {
      id: "custom:my-relay",
      name: "My Relay",
      vendor: "自定义",
      region: "cn",
      baseUrl: "https://relay.example.com/v1",
      apiMode: "codex_responses",
      transport: "codex_responses",
      apiKeyLabel: "API Key",
      defaultModel: "gpt-6.3-astra",
      models: [{ id: "gpt-6.3-astra", supportsTools: true }],
      isCustom: true,
    };
    const config = {
      providers: {
        "custom:my-relay": {
          base_url: "https://relay.example.com/v1",
          api_mode: "codex_responses",
          key_env: "HERMES_CUSTOM_MY_RELAY_API_KEY",
          api_key: "sk-must-not-copy",
        },
      },
    };

    const resolved = resolveFallbackProviderFields("custom:my-relay", config, [
      ...BUILTIN_PROVIDER_CATALOG.providers,
      custom,
    ]);
    expect(resolved).toEqual({
      provider: "custom:my-relay",
      base_url: "https://relay.example.com/v1",
      api_mode: "codex_responses",
      key_env: "HERMES_CUSTOM_MY_RELAY_API_KEY",
    });
    expect(JSON.stringify(resolved)).not.toContain("sk-must-not-copy");
  });

  it("rejects empty provider/model and duplicate entries, and supports clearing chain cleanly", () => {
    expect(() =>
      serializeFallbackChain([{ id: "1", provider: "openrouter", model: "  " }]),
    ).toThrow(/缺少模型 ID/);

    expect(() =>
      serializeFallbackChain([
        { id: "1", provider: "openrouter", model: "a" },
        { id: "2", provider: "openrouter", model: "A" },
      ]),
    ).toThrow(/重复项/);

    // Without legacy fallback_model, clearing only writes fallback_providers: [].
    expect(buildFallbackChainPatch({ fallback_providers: [{ provider: "deepseek", model: "m" }] }, [])).toEqual({
      fallback_providers: [],
    });

    // With legacy fallback_model dict, clearing writes fallback_model: [] so Core _deep_merge replaces it.
    expect(buildFallbackChainPatch({ fallback_model: { provider: "deepseek", model: "m" } }, [])).toEqual({
      fallback_providers: [],
      fallback_model: [],
    });
  });
});
