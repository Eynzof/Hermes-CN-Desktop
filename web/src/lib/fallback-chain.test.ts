import { describe, expect, it } from "vitest";
import { BUILTIN_PROVIDER_CATALOG, type ProviderPreset } from "./provider-catalog";
import {
  buildFallbackChainPatch,
  readFallbackChain,
  resolveFallbackProviderFields,
  serializeFallbackChain,
} from "./fallback-chain";

describe("fallback-chain helpers (#622)", () => {
  it("merges clean fallback_providers before legacy fallback_model with key_env, deduplicates routes, and only outputs allowlisted fields", () => {
    const chain = readFallbackChain({
      fallback_providers: [
        {
          provider: "openrouter",
          model: "anthropic/claude-sonnet-4",
          key_env: "OPENROUTER_API_KEY",
        },
        { provider: "", model: "broken" },
      ],
      fallback_model: [
        { provider: "openrouter", model: "anthropic/claude-sonnet-4" },
        {
          provider: "deepseek",
          model: "deepseek-v4-pro",
          key_env: "DEEPSEEK_API_KEY",
        },
      ],
    });

    expect(chain).toHaveLength(2);
    expect(chain[0]).toMatchObject({
      provider: "openrouter",
      model: "anthropic/claude-sonnet-4",
      key_env: "OPENROUTER_API_KEY",
    });
    expect(chain[1]).toMatchObject({
      provider: "deepseek",
      model: "deepseek-v4-pro",
      key_env: "DEEPSEEK_API_KEY",
      fromLegacy: true,
    });

    const patch = buildFallbackChainPatch(
      { fallback_model: { provider: "deepseek", model: "deepseek-v4-pro", key_env: "DEEPSEEK_API_KEY" } },
      chain,
    );
    expect(patch).toEqual({
      fallback_providers: [
        {
          provider: "openrouter",
          model: "anthropic/claude-sonnet-4",
          key_env: "OPENROUTER_API_KEY",
        },
        {
          provider: "deepseek",
          model: "deepseek-v4-pro",
          key_env: "DEEPSEEK_API_KEY",
        },
      ],
      fallback_model: [],
    });
    expect(JSON.stringify(patch)).not.toContain("api_key");
    expect(JSON.stringify(patch)).not.toContain("apiKey");
  });

  it("flags and blocks unsafe migration when legacy fallback_model contains extra_body/headers or inline api_key without key_env", () => {
    const nestedSecretConfig = {
      fallback_model: {
        provider: "custom:relay",
        model: "gpt-6.3-astra",
        base_url: "https://relay.example.com/v1",
        api_key: "sk-expanded-top-secret",
        extra_body: { api_key: "sk-expanded-nested-secret" },
        headers: { Authorization: "Bearer sk-header-secret" },
      },
    };
    const chain = readFallbackChain(nestedSecretConfig);
    expect(chain).toHaveLength(1);
    expect(chain[0]?.unsafeMigration).toBe(true);
    expect(JSON.stringify(chain[0])).not.toContain("sk-expanded-top-secret");
    expect(JSON.stringify(chain[0])).not.toContain("sk-expanded-nested-secret");
    expect(JSON.stringify(chain[0])).not.toContain("sk-header-secret");

    // Must block unsafe migration instead of leaking expanded nested secrets or dropping credentials.
    expect(() => buildFallbackChainPatch(nestedSecretConfig, chain)).toThrow(
      /含高级\/旧版凭据字段/,
    );

    // Inline api_key without key_env alone must also be blocked from lossy migration.
    const inlineOnlyConfig = {
      fallback_model: {
        provider: "openrouter",
        model: "google/gemini-2.5-pro",
        api_key: "sk-expanded-from-env-ref",
      },
    };
    const inlineChain = readFallbackChain(inlineOnlyConfig);
    expect(inlineChain[0]?.unsafeMigration).toBe(true);
    expect(() => buildFallbackChainPatch(inlineOnlyConfig, inlineChain)).toThrow(
      /含高级\/旧版凭据字段/,
    );

    // Nested extra_body / headers even WITH key_env must never be copied into fallback_providers.
    const extraOnlyConfig = {
      fallback_model: {
        provider: "custom:relay",
        model: "gpt-6.3-astra",
        key_env: "MY_KEY",
        extra_body: { api_key: "sk-nested-leak" },
      },
    };
    const extraChain = readFallbackChain(extraOnlyConfig);
    expect(extraChain[0]?.unsafeMigration).toBe(true);
    expect(() => serializeFallbackChain(extraChain)).toThrow(/含高级\/旧版凭据字段/);

    // Nested auth object even WITH key_env must also be blocked.
    const authConfig = {
      fallback_model: {
        provider: "custom:relay",
        model: "gpt-6.3-astra",
        key_env: "MY_KEY",
        auth: { token: "sk-auth-leak" },
      },
    };
    const authChain = readFallbackChain(authConfig);
    expect(authChain[0]?.unsafeMigration).toBe(true);
    expect(JSON.stringify(authChain[0])).not.toContain("sk-auth-leak");
    expect(() => buildFallbackChainPatch(authConfig, authChain)).toThrow(/含高级\/旧版凭据字段/);
  });

  it("enforces strict non-secret field allowlist even if unknown fields are present on an item", () => {
    const dirtyItem = {
      id: "fb-1",
      provider: "openrouter",
      model: "openai/gpt-5",
      base_url: "https://openrouter.ai/api/v1",
      api_mode: "chat_completions",
      key_env: "OPENROUTER_API_KEY",
      extra_body: { api_key: "sk-nope" },
      headers: { Authorization: "Bearer nope" },
      api_key: "sk-nope-top",
    } as unknown as Parameters<typeof serializeFallbackChain>[0][number];

    const serialized = serializeFallbackChain([dirtyItem]);
    expect(serialized).toEqual([
      {
        provider: "openrouter",
        model: "openai/gpt-5",
        base_url: "https://openrouter.ai/api/v1",
        api_mode: "chat_completions",
        key_env: "OPENROUTER_API_KEY",
      },
    ]);
    expect(Object.keys(serialized[0]!)).toEqual([
      "provider",
      "model",
      "base_url",
      "api_mode",
      "key_env",
    ]);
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
    expect(
      buildFallbackChainPatch({ fallback_providers: [{ provider: "deepseek", model: "m" }] }, []),
    ).toEqual({
      fallback_providers: [],
    });

    // With legacy fallback_model dict, clearing writes fallback_model: [] so Core _deep_merge replaces it.
    expect(
      buildFallbackChainPatch(
        { fallback_model: { provider: "deepseek", model: "m", key_env: "DEEPSEEK_API_KEY" } },
        [],
      ),
    ).toEqual({
      fallback_providers: [],
      fallback_model: [],
    });
  });
});
