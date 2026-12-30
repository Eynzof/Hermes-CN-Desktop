import { beforeEach, describe, expect, it, vi } from "vitest";
import { fetchExternalJSON } from "./transport";
import {
  BUILTIN_PROVIDER_CATALOG,
  BUILTIN_PROVIDER_CATALOG_VERSION,
  buildCurrentModelConfigUpdate,
  buildCustomProviderDeleteUpdate,
  buildProviderConfigUpdate,
  needsStepfunPaygRepair,
  buildPickerDefaultUpdate,
  stepfunPaygRepairUpdate,
  buildProviderOrderUpdate,
  buildProviderSettingsUpdate,
  apiModeBadgeLabel,
  apiModeDisplayName,
  chatEndpointPreviewUrl,
  customProviderPresetsFromConfig,
  detectCustomApiModeFromUrl,
  fetchRemoteProviderCatalog,
  mergeProviderCatalog,
  GLM_CODING_PLAN_INCLUDED_MODELS,
  isCodingPlanProvider,
  modelLifecycleNotice,
  getProviderCredentialPreview,
  getProviderEntry,
  getProviderOrder,
  maskSecretPreview,
  parseContextWindowInput,
  providerApiKeyLabels,
  providerHasSavedCredentials,
  resolveSelectedProvider,
  sortProvidersForCnEdition,
  sortProvidersForModelsPage,
  TOP5_PROVIDER_IDS,
  type ProviderPreset,
} from "./provider-catalog";

vi.mock("./transport", () => ({
  fetchExternalJSON: vi.fn(),
}));

const mockedFetchExternalJSON = vi.mocked(fetchExternalJSON);

beforeEach(() => {
  mockedFetchExternalJSON.mockReset();
});

describe("builtin provider catalog", () => {
  it("keeps current direct API presets and version when a client receives an older catalog", () => {
    for (const [id, models] of [
      ["gemini", ["gemini-4-neon", "gemini-helium", "gemini-4-hydrogen", "gemini-4-carbon", "gemini-4-argon", "gemini-3.8-flash", "gemini-3.6-flash", "gemini-3.5-flash-lite", "gemini-3.5-flash"]],
      ["anthropic", ["claude-opus-5-6", "claude-sonnet-5-6", "claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5", "claude-fable-5-2"]],
    ] as const) {
      const preset = BUILTIN_PROVIDER_CATALOG.providers.find(p => p.id === id)!;
      const remote = { ...preset, name: "远程名称", defaultModel: "legacy-model", models: [{ id: "legacy-model" }] };
      const merged = mergeProviderCatalog(BUILTIN_PROVIDER_CATALOG, { version: "2026.12.03.1", providers: [remote] });
      const result = merged.providers.find(p => p.id === id)!;
      expect(merged.version).toBe(BUILTIN_PROVIDER_CATALOG_VERSION);
      expect(result.name).toBe(remote.name);
      expect(result.defaultModel).toBe(preset.defaultModel);
      expect(result.models.map(m => m.id)).toEqual(expect.arrayContaining([...models]));
      const newer = mergeProviderCatalog(BUILTIN_PROVIDER_CATALOG, { version: "2026.12.31.1", providers: [remote] });
      expect(newer.version).toBe("2026.12.31.1");
      expect(newer.providers.find(p => p.id === id)?.models).toEqual(remote.models);
      expect(newer.providers.find(p => p.id === id)?.defaultModel).toBe("legacy-model");
    }
  });

  it("keeps a saved deprecated Gemini ID selectable without suggesting it to new users", () => {
    const preset = BUILTIN_PROVIDER_CATALOG.providers.find(p => p.id === "gemini")!;
    const model = "gemini-2.5-pro";
    expect(preset.models.some(m => m.id === model)).toBe(false);
    expect(modelLifecycleNotice(preset.id, model)).toContain("gemini-3.8-flash");
    const updated = buildProviderConfigUpdate({}, preset, { model, baseUrl: preset.baseUrl, apiKey: "", contextWindow: "" });
    expect(updated.model).toMatchObject({ default: model });
  });

  it.each(["xiaomi", "xiaomi-token-plan"])("keeps current MiMo presets after a cached refresh and explains saved IDs for %s", (id) => {
    const preset = BUILTIN_PROVIDER_CATALOG.providers.find(provider => provider.id === id)!;
    const oldModel = "mimo-v2.5-pro";
    const remote = { ...preset, defaultModel: oldModel, models: [{ id: oldModel }] };
    const catalog = mergeProviderCatalog(BUILTIN_PROVIDER_CATALOG, { version: "2026.11.22.1", providers: [remote] });
    const merged = catalog.providers.find(provider => provider.id === id)!;
    expect(merged.defaultModel).toBe("mimo-v2.6-pro");
    expect(merged.models.map(model => model.id)).toEqual(["mimo-v2.6-pro", "mimo-v2.6-flash", "mimo-v2.6-pro-ultraspeed"]);
    const input = { model: oldModel, baseUrl: "", apiKey: "", contextWindow: "" };
    expect(buildProviderConfigUpdate({}, merged, input).model.default).toBe(oldModel);
    expect(modelLifecycleNotice(id, oldModel)).toContain("V2.6 Pro");
    expect(modelLifecycleNotice(id, "mimo-v2.5")).toContain("V2.6 Flash");
    expect(modelLifecycleNotice("opencode-go", oldModel)).toBeUndefined();
  });

  it("小米两个入口型号一致，但不共用同一个对象", () => {
    const [payg, tokenPlan] = ["xiaomi", "xiaomi-token-plan"].map((id) => BUILTIN_PROVIDER_CATALOG.providers.find((p) => p.id === id)!);
    const capabilities = {
      contextWindow: 1_048_576,
      supportsTools: true,
      supportsVision: true,
      supportsAudio: true,
      supportsVideo: true,
      supportsReasoning: true,
    };
    expect(payg.defaultModel).toBe("mimo-v2.6-pro");
    expect(payg.models).toEqual([
      { id: "mimo-v2.6-pro", label: "MiMo v2.6 Pro", ...capabilities },
      { id: "mimo-v2.6-flash", label: "MiMo v2.6 Flash", ...capabilities },
      { id: "mimo-v2.6-pro-ultraspeed", label: "MiMo v2.6 Pro UltraSpeed", ...capabilities },
    ]);
    expect(tokenPlan).toMatchObject({ defaultModel: payg.defaultModel, models: payg.models });
    expect(tokenPlan.models).not.toBe(payg.models);
    tokenPlan.models.forEach((model, index) => expect(model).not.toBe(payg.models[index]));
  });

  it("ships the current Kimi, SiliconFlow, DeepSeek, Alibaba, GLM, Claude, OpenAI, and OpenCode Go models", () => {
    expect(BUILTIN_PROVIDER_CATALOG_VERSION).toBe("2026.12.29.1");

    for (const provider of BUILTIN_PROVIDER_CATALOG.providers) {
      expect(provider.defaultModel, `${provider.id} must define defaultModel`).toBeTruthy();
      expect(
        provider.models.some((model) => model.id === provider.defaultModel),
        `${provider.id}.defaultModel "${provider.defaultModel}" must exist in models[]`,
      ).toBe(true);
    }

    const byId = new Map(BUILTIN_PROVIDER_CATALOG.providers.map((provider) => [provider.id, provider]));

    const kimi = byId.get("kimi-for-coding");
    expect(kimi).toMatchObject({
      defaultModel: "kimi-k3.2-flash",
      models: expect.arrayContaining([
        expect.objectContaining({
          id: "kimi-k3.2-flash",
          label: "Kimi K3.2 Flash",
          contextWindow: 1_048_576,
          supportsTools: true,
          supportsReasoning: true,
          supportsVision: true,
        }),
        expect.objectContaining({
          id: "kimi-k3.1-pro",
          contextWindow: 1_048_576,
          supportsTools: true,
          supportsReasoning: true,
          supportsVision: true,
        }),
        expect.objectContaining({
          id: "kimi-k3",
          contextWindow: 1_048_576,
          supportsTools: true,
          supportsReasoning: true,
          supportsVision: true,
        }),
        expect.objectContaining({
          id: "kimi-k2.7-code-highspeed",
          contextWindow: 262_144,
          supportsTools: true,
          supportsReasoning: true,
          supportsVision: true,
        }),
      ]),
    });
    expect(kimi!.models.slice(0, 2).map((m) => m.id)).toEqual(["kimi-k3.2-flash", "kimi-k3.1-pro"]);
    for (const retired of ["kimi-k2-0905-preview", "kimi-latest", "moonshot-v1-128k", "moonshot-v1-32k"]) {
      expect(kimi!.models.map((m) => m.id)).not.toContain(retired);
    }

    const modelverse = byId.get("modelverse")!;
    expect(modelverse.defaultModel).toBe("deepseek-v4.1-flash");
    expect(modelverse.models.map((m) => m.id)).toEqual(["deepseek-v4.1-flash"]);

    const siliconflow = byId.get("siliconflow")!;
    expect(siliconflow.defaultModel).toBe("deepseek-ai/DeepSeek-V4.1-Flash");
    expect(siliconflow.models.map((m) => m.id)).not.toContain("Qwen/Qwen3-Coder-480B-A35B-Instruct");
    expect(siliconflow.models).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "zai-org/GLM-5.3-Flash",
          contextWindow: 1_048_576,
          supportsTools: true,
          supportsVision: true,
          supportsReasoning: true,
        }),
        expect.objectContaining({
          id: "zai-org/GLM-5.3",
          contextWindow: 1_048_576,
          supportsTools: true,
          supportsReasoning: true,
        }),
        expect.objectContaining({
          id: "deepseek-ai/DeepSeek-V4.1-Flash",
          contextWindow: 1_048_576,
          supportsTools: true,
          supportsVision: true,
          supportsReasoning: true,
        }),
        expect.objectContaining({
          id: "deepseek-ai/DeepSeek-V4-Pro",
          contextWindow: 1_048_576,
          supportsTools: true,
          supportsReasoning: true,
        }),
        expect.objectContaining({
          id: "deepseek-ai/DeepSeek-V4-Flash",
          contextWindow: 1_048_576,
          supportsTools: true,
          supportsReasoning: true,
        }),
      ]),
    );

    const deepseek = byId.get("deepseek");
    expect(deepseek).toMatchObject({
      defaultModel: "deepseek-flash",
      models: [
        {
          id: "deepseek-flash",
          label: "DeepSeek Flash",
          contextWindow: 1_048_576,
          supportsTools: true,
          supportsVision: true,
          supportsReasoning: true,
        },
        {
          id: "deepseek-v4-pro",
          label: "DeepSeek Pro",
          contextWindow: 1_048_576,
          supportsTools: true,
          supportsReasoning: true,
        },
      ],
    });
    expect(deepseek!.models.map((m) => m.id)).not.toContain("deepseek-v4-flash");
    expect(deepseek!.models.map((m) => m.id)).not.toContain("deepseek-v4.1-flash");

    const alibaba = byId.get("alibaba")!;
    expect(alibaba.defaultModel).toBe("qwen4-max");
    expect(alibaba.models.map((m) => m.id)).toEqual(
      expect.arrayContaining(["qwen4-max", "qwen4-35b-a3b", "qwen3.8-max", "qwen3.8-flash", "qwen3.7-max", "qwen3.7-plus"]),
    );
    for (const retired of ["qwen3-coder-plus", "qwen3-max", "qwen-vl-max"]) {
      expect(alibaba.models.map((m) => m.id)).not.toContain(retired);
    }

    const alibabaCoding = byId.get("alibaba-coding-cn")!;
    expect(alibabaCoding.defaultModel).toBe("qwen3.7-plus");
    expect(alibabaCoding.models.map((m) => m.id)).toEqual([
      "qwen3.7-plus",
      "qwen3.6-plus",
      "qwen3.5-plus",
      "kimi-k2.5",
      "glm-5",
      "MiniMax-M2.5",
    ]);

    for (const id of ["zai", "zai-global"]) {
      const preset = byId.get(id)!;
      expect(preset.defaultModel).toBe("glm-5.4");
      expect(preset.models.map((m) => m.id)).toEqual(
        expect.arrayContaining(["glm-5.4", "glm-5.3", "glm-5.3-flash", "glm-5.3-flashx"]),
      );
      expect(preset.models.find((m) => m.id === "glm-5.3-flashx")?.contextWindow).toBe(1_000_000);
    }
    expect(byId.get("zai-coding-cn")!.models.map((m) => m.id)).not.toContain("glm-5.3-flashx");

    const claudeIds = [
      "anthropic", "packycode", "apikeyfun", "aigocode",
      "rightcode", "aicodemirror", "sssaicode", "micu", "cubence",
    ] as const;
    for (const id of claudeIds) {
      const preset = byId.get(id)!;
      expect(preset.defaultModel).toBe("claude-opus-5-6");
      expect(preset.models).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: "claude-opus-5-6",
            contextWindow: 1_000_000,
            supportsTools: true,
            supportsVision: true,
            supportsPdf: true,
            supportsReasoning: true,
          }),
          expect.objectContaining({ id: "claude-sonnet-5-6" }),
          expect.objectContaining({ id: "claude-opus-5-5" }),
          expect.objectContaining({ id: "claude-sonnet-5-5" }),
          expect.objectContaining({ id: "claude-haiku-5-5" }),
          expect.objectContaining({ id: "claude-fable-5-2" }),
        ]),
      );
    }
    expect(byId.get("packycode")!.models).not.toBe(byId.get("micu")!.models);

    for (const id of ["openai-api", "nekocode"]) {
      const preset = byId.get(id)!;
      expect(preset.defaultModel).toBe("gpt-6.3-astra");
      expect(preset.models.map((m) => m.id)).toEqual(
        expect.arrayContaining(["gpt-6.3-astra", "gpt-6.2-astra", "gpt-6.2-sol", "gpt-6.1-terra", "gpt-6.1-sol", "gpt-6-luna"]),
      );
    }

    const ccsub = byId.get("ccsub")!;
    expect(ccsub.defaultModel).toBe("gpt-6.1-sol");
    expect(ccsub.models.map((m) => m.id)).toEqual([
      "gpt-6.1-sol",
      "gpt-6-astra",
      "gpt-6-sol",
      "gpt-6-luna",
      "gpt-5.6",
      "gpt-5.5",
      "gpt-5.4",
    ]);
    expect(ccsub.models.map((m) => m.id)).not.toContain("gpt-6.3-astra");
    expect(ccsub.models.map((m) => m.id)).not.toContain("gpt-6.2-astra");
    expect(ccsub.models).not.toBe(byId.get("nekocode")!.models);

    const opencodeGo = byId.get("opencode-go")!;
    expect(opencodeGo.defaultModel).toBe("glm-5.4");
    expect(opencodeGo.models.map((m) => m.id)).toEqual(
      expect.arrayContaining(["kimi-k3.2-flash", "glm-5.4", "minimax-m4", "deepseek-v4.1-flash", "qwen4-max", "step-5", "mimo-v2.6-pro"]),
    );

    const volcPayg = byId.get("volcengine-ark")!;
    expect(volcPayg.models.map((m) => m.id)).toEqual(
      expect.arrayContaining(["doubao-seed-2-2-turbo-261215", "doubao-seed-2-0-lite-260428", "deepseek-v4-1-flash-261214", "deepseek-v4-pro-ga-260813"]),
    );
    for (const eos of [
      "doubao-seed-2-0-lite-260215",
      "doubao-seed-1-8-251228",
      "doubao-seed-1-6-251015",
      "doubao-seed-1-6-flash-250828",
      "doubao-1-5-pro-32k-250115",
      "deepseek-v4-pro-260425",
      "deepseek-v4-flash-260425",
      "deepseek-v3-2-251201",
    ]) {
      expect(volcPayg.models.map((m) => m.id)).not.toContain(eos);
    }

    const volcCoding = byId.get("volcengine-ark-coding")!;
    expect(volcCoding.models.map((m) => m.id)).toEqual(
      expect.arrayContaining(["ark-code-latest", "doubao-seed-2.2-turbo", "kimi-k3.2-flash"]),
    );
  });
});

describe("provider catalog config updates", () => {
  it("shows CLI custom_providers and uses the active model when the entry has no model", () => {
    const config = {
      model: "claude-opus-4-8",
      providers: {},
      custom_providers: [
        {
          name: "zijian",
          base_url: "https://example.test/anthropic",
          api_key: "test-key",
          api_mode: "anthropic_messages",
        },
      ],
    };

    const presets = customProviderPresetsFromConfig(
      config,
      BUILTIN_PROVIDER_CATALOG.providers,
      { provider: "custom:zijian", model: "claude-opus-4-8" },
    );

    expect(presets).toHaveLength(1);
    expect(presets[0]).toMatchObject({
      id: "custom:zijian",
      name: "zijian",
      apiMode: "anthropic_messages",
      transport: "anthropic_messages",
      defaultModel: "claude-opus-4-8",
      isCustom: true,
    });
    expect(getProviderEntry(config, "custom:zijian")).toMatchObject({
      name: "zijian",
      api_key: "test-key",
    });
    expect(providerHasSavedCredentials(config, "custom:zijian", {}, presets[0])).toBe(true);
  });

  it("normalizes bare providers keys to the runtime custom slug and deduplicates legacy entries", () => {
    const presets = customProviderPresetsFromConfig(
      {
        providers: {
          zijian: {
            name: "Zijian New",
            base_url: "https://example.test/v1",
            default_model: "new-model",
          },
        },
        custom_providers: [
          {
            name: "zijian",
            base_url: "https://legacy.example.test/v1",
            model: "legacy-model",
          },
        ],
      },
      BUILTIN_PROVIDER_CATALOG.providers,
    );

    expect(presets).toHaveLength(1);
    expect(presets[0]).toMatchObject({
      id: "custom:zijian",
      name: "Zijian New",
      defaultModel: "new-model",
    });
  });

  it("prefers the runtime provider until the user explicitly selects a card", () => {
    const custom = customProviderPresetsFromConfig(
      {
        custom_providers: [{ name: "zijian", base_url: "https://example.test/v1" }],
      },
      BUILTIN_PROVIDER_CATALOG.providers,
      { provider: "custom:zijian", model: "claude-opus-4-8" },
    )[0]!;
    const providers = [...BUILTIN_PROVIDER_CATALOG.providers, custom];

    expect(resolveSelectedProvider(providers, "", "custom:zijian")?.id).toBe("custom:zijian");
    expect(resolveSelectedProvider(providers, "deepseek", "custom:zijian")?.id).toBe("deepseek");
  });

  it.each(["providers", "custom_providers"] as const)("保留 %s 中手设的 Responses 接口", (shape) => {
    const entry = { name: "Relay", base_url: "https://relay.test/v1", api_mode: "codex_responses" };
    const config = shape === "providers" ? { providers: { relay: entry } } : { custom_providers: [entry] };
    const [preset] = customProviderPresetsFromConfig(config, []);
    const input = { apiKey: "", baseUrl: entry.base_url, model: "updated-model", contextWindow: "" };

    for (const save of [buildProviderSettingsUpdate, buildProviderConfigUpdate]) {
      const updated = save(config, preset, input);
      const record = shape === "providers" ? updated.providers.relay : updated.custom_providers[0];
      expect(record).toMatchObject({
        model: "updated-model",
        api_mode: "codex_responses",
        transport: "codex_responses",
      });
    }
  });

  it.each(["providers", "custom_providers"] as const)(
    "preserves extra_headers and session_affinity_header when saving %s custom entries",
    (shape) => {
      const entry = {
        name: "Relay",
        base_url: "https://relay.test/v1",
        api_mode: "anthropic_messages",
        extra_headers: { "X-Relay-Auth": "tok-1", "CommandCode-Session-Id": "pinned-1" },
        session_affinity_header: "CommandCode-Session-Id",
      };
      const config = shape === "providers" ? { providers: { relay: entry } } : { custom_providers: [entry] };
      const [preset] = customProviderPresetsFromConfig(config, []);
      const input = { apiKey: "", baseUrl: entry.base_url, model: "claude-opus-5-6", contextWindow: "" };

      for (const save of [buildProviderSettingsUpdate, buildProviderConfigUpdate]) {
        const updated = save(config, preset, input);
        const record = shape === "providers" ? updated.providers.relay : updated.custom_providers[0];
        expect(record).toMatchObject({
          model: "claude-opus-5-6",
          extra_headers: { "X-Relay-Auth": "tok-1", "CommandCode-Session-Id": "pinned-1" },
          session_affinity_header: "CommandCode-Session-Id",
        });
      }
    },
  );

  it("updates and deletes a legacy custom provider without creating a duplicate providers entry", () => {
    const config = {
      model: "claude-opus-4-8",
      providers: {},
      custom_providers: [
        {
          name: "zijian",
          base_url: "https://old.example.test/anthropic",
          api_key: "existing-key",
          api_mode: "anthropic_messages",
        },
      ],
    };
    const preset = customProviderPresetsFromConfig(
      config,
      BUILTIN_PROVIDER_CATALOG.providers,
      { provider: "custom:zijian", model: "claude-opus-4-8" },
    )[0]!;

    const updated = buildProviderSettingsUpdate(config, preset, {
      apiKey: "",
      baseUrl: "https://new.example.test/anthropic",
      model: "claude-opus-4-8",
    });

    expect(updated.providers).toEqual({});
    expect(updated.custom_providers).toHaveLength(1);
    expect(updated.custom_providers[0]).toMatchObject({
      name: "zijian",
      base_url: "https://new.example.test/anthropic",
      api_key: "existing-key",
      model: "claude-opus-4-8",
    });

    const removed = buildCustomProviderDeleteUpdate(updated, "custom:zijian");
    expect(removed.custom_providers).toEqual([]);
    expect(removed.providers).toEqual({});
  });

  it("writes catalog providers as canonical providers instead of custom slugs", () => {
    const preset = BUILTIN_PROVIDER_CATALOG.providers.find((provider) => provider.id === "cp.compshare.cn");
    expect(preset).toBeTruthy();

    const config = buildProviderConfigUpdate(
      { model: "old-model" },
      preset!,
      {
        apiKey: "test-key",
        baseUrl: "https://cp.compshare.cn/v1",
        model: "glm-5.1",
      },
    );

    expect(config.model).toMatchObject({
      provider: "cp.compshare.cn",
      default: "glm-5.1",
      base_url: "https://cp.compshare.cn/v1",
      api_mode: "chat_completions",
    });
    expect(config.providers["cp.compshare.cn"]).toMatchObject({
      name: "优云智算 · Agent Plan",
      key_env: "COMPSHARE_API_KEY",
      model: "glm-5.1",
    });
    expect(config.model.provider).not.toMatch(/^custom:/);
  });

  it("can save provider settings without changing the current model", () => {
    const preset = BUILTIN_PROVIDER_CATALOG.providers.find((provider) => provider.id === "kimi-for-coding");
    expect(preset).toBeTruthy();

    const config = buildProviderSettingsUpdate(
      {
        model: {
          provider: "deepseek",
          default: "deepseek-v4-flash",
        },
      },
      preset!,
      {
        apiKey: "kimi-key",
        baseUrl: "https://api.moonshot.cn/v1",
        model: "kimi-k2.6",
      },
    );

    expect(config.providers["kimi-for-coding"]).toMatchObject({
      key_env: "KIMI_API_KEY",
      model: "kimi-k2.6",
      base_url: "https://api.moonshot.cn/v1",
    });
    expect(config.model).toEqual({
      provider: "deepseek",
      default: "deepseek-v4-flash",
    });
  });


  it("writes Volcengine Coding Plan as a resolvable provider and current model", () => {
    const preset = BUILTIN_PROVIDER_CATALOG.providers.find((provider) => provider.id === "volcengine-ark-coding");
    expect(preset).toBeTruthy();

    const config = buildProviderConfigUpdate(
      {},
      preset!,
      {
        apiKey: "ark-coding-key",
        baseUrl: "https://ark.cn-beijing.volces.com/api/coding/v3",
        model: "doubao-seed-2.0-code",
      },
    );

    expect(config.providers["volcengine-ark-coding"]).toMatchObject({
      name: "火山方舟 · Coding Plan",
      key_env: "ARK_CODING_API_KEY",
      base_url: "https://ark.cn-beijing.volces.com/api/coding/v3",
      api_mode: "chat_completions",
      transport: "openai_chat",
      model: "doubao-seed-2.0-code",
    });
    expect(config.model).toMatchObject({
      provider: "volcengine-ark-coding",
      default: "doubao-seed-2.0-code",
      base_url: "https://ark.cn-beijing.volces.com/api/coding/v3",
      api_mode: "chat_completions",
      key_env: "ARK_CODING_API_KEY",
    });
  });

  it("can set the current model without rewriting provider metadata", () => {
    const preset = BUILTIN_PROVIDER_CATALOG.providers.find((provider) => provider.id === "kimi-for-coding");
    expect(preset).toBeTruthy();

    const config = buildCurrentModelConfigUpdate(
      {
        providers: {
          "kimi-for-coding": {
            api_key: "saved-key",
            base_url: "https://api.moonshot.cn/v1",
            model: "kimi-k2.6",
          },
        },
      },
      preset!,
      {
        apiKey: "",
        baseUrl: "",
        model: "kimi-k2.6",
      },
    );

    expect(config.providers["kimi-for-coding"]).toEqual({
      api_key: "saved-key",
      base_url: "https://api.moonshot.cn/v1",
      model: "kimi-k2.6",
    });
    expect(config.model).toMatchObject({
      provider: "kimi-for-coding",
      default: "kimi-k2.6",
      base_url: "https://api.moonshot.cn/v1",
      api_mode: "chat_completions",
    });
  });

  it.each(TOP5_PROVIDER_IDS)("ships featured CN provider %s with intact required fields", (id) => {
    const preset = BUILTIN_PROVIDER_CATALOG.providers.find((p) => p.id === id);
    expect(preset, `Featured CN provider "${id}" must exist in BUILTIN_PROVIDER_CATALOG`).toBeTruthy();
    expect(preset!.name).toBeTruthy();
    expect(preset!.baseUrl).toMatch(/^https?:\/\//);
    expect(preset!.docsUrl, `${id} should expose a docs URL for the CN edition`).toMatch(/^https?:\/\//);
    expect(preset!.defaultModel).toBeTruthy();
    expect(preset!.region, `${id} is a Chinese-edition feature provider`).toBe("cn");
    expect(
      preset!.models.some((m) => m.id === preset!.defaultModel),
      `${id}.defaultModel "${preset!.defaultModel}" must appear in models[]`,
    ).toBe(true);
  });

  it("ships direct CN providers without 302.AI and keeps OpenRouter as the explicit aggregator", () => {
    const ids = BUILTIN_PROVIDER_CATALOG.providers.map((provider) => provider.id);

    expect(ids).not.toContain("ai302");
    expect(ids).toContain("openrouter");
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("ships SenseNova as a fixed OpenAI-compatible chat provider", () => {
    const preset = BUILTIN_PROVIDER_CATALOG.providers.find((provider) => provider.id === "sensenova");

    expect(preset).toMatchObject({
      id: "sensenova",
      name: "商汤日日新 SenseNova",
      vendor: "商汤科技",
      region: "cn",
      baseUrl: "https://token.sensenova.cn/v1",
      apiMode: "chat_completions",
      transport: "openai_chat",
      apiKeyLabel: "SENSENOVA_API_KEY",
      icon: "sensenova",
      defaultModel: "sensenova-6.7-flash-lite",
      supportsModelListing: false,
      models: [
        expect.objectContaining({
          id: "sensenova-6.7-flash-lite",
          contextWindow: 262_144,
          supportsTools: true,
          supportsVision: true,
          supportsReasoning: true,
        }),
        expect.objectContaining({
          id: "deepseek-v4-flash",
          contextWindow: 1_000_000,
          supportsTools: true,
          supportsReasoning: true,
        }),
      ],
    });
    expect(preset!.models.map((model) => model.id)).not.toContain("sensenova-u1-fast");
    expect(chatEndpointPreviewUrl(preset!.apiMode, preset!.baseUrl)).toBe(
      "https://token.sensenova.cn/v1/chat/completions",
    );

    const updated = buildProviderConfigUpdate({}, preset!, {
      apiKey: "sensenova-key",
      baseUrl: preset!.baseUrl,
      model: preset!.defaultModel,
    });
    expect(updated.model).toMatchObject({
      provider: "sensenova",
      default: "sensenova-6.7-flash-lite",
      base_url: "https://token.sensenova.cn/v1",
      api_mode: "chat_completions",
      key_env: preset!.apiKeyLabel,
    });
  });

  it.each([
    ["gemini", "https://generativelanguage.googleapis.com/v1beta", "chat_completions", "openai_chat", "GEMINI_API_KEY", "gemini-4-neon", "gemini"],
    ["openai-api", "https://api.openai.com/v1", "codex_responses", "codex_responses", "OPENAI_API_KEY", "gpt-6.3-astra", "openai"],
    ["anthropic", "https://api.anthropic.com", "anthropic_messages", "anthropic_messages", "ANTHROPIC_API_KEY", "claude-opus-5-6", "anthropic"],
    ["agnes", "https://apihub.agnes-ai.com/v1", "chat_completions", "openai_chat", "AGNES_API_KEY", "agnes-2.0-flash", "agnes"],
    ["xai", "https://api.x.ai/v1", "codex_responses", "codex_responses", "XAI_API_KEY", "grok-4.7", "xai"],
  ])("ships global first-party provider %s with Core-compatible wire settings", (
    id,
    baseUrl,
    apiMode,
    transport,
    apiKeyLabel,
    defaultModel,
    icon,
  ) => {
    const preset = BUILTIN_PROVIDER_CATALOG.providers.find((provider) => provider.id === id);

    expect(preset).toMatchObject({
      id,
      region: "global",
      baseUrl,
      apiMode,
      transport,
      apiKeyLabel,
      defaultModel,
      icon,
    });
    expect(preset!.models.some((model) => model.id === defaultModel)).toBe(true);

    const updated = buildProviderConfigUpdate({}, preset!, {
      apiKey: "provider-key",
      baseUrl,
      model: defaultModel,
    });
    expect(updated.model).toMatchObject({
      provider: id,
      default: defaultModel,
      base_url: baseUrl,
      api_mode: apiMode,
    });
  });

  it("recognizes canonical and compatibility API-key names for Gemini and Anthropic", () => {
    const byId = new Map(BUILTIN_PROVIDER_CATALOG.providers.map((provider) => [provider.id, provider]));

    expect(providerApiKeyLabels(byId.get("gemini")!)).toEqual(["GEMINI_API_KEY", "GOOGLE_API_KEY"]);
    expect(providerApiKeyLabels(byId.get("anthropic")!)).toEqual([
      "ANTHROPIC_API_KEY",
      "ANTHROPIC_TOKEN",
      "CLAUDE_CODE_OAUTH_TOKEN",
    ]);
    expect(byId.get("gemini")!.supportsModelListing).toBe(false);
    expect(byId.get("anthropic")!.supportsModelListing).toBe(true);
    expect(byId.get("agnes")).toMatchObject({
      supportsModelListing: false,
      models: [
        expect.objectContaining({ id: "agnes-2.0-flash" }),
        expect.objectContaining({ id: "agnes-1.5-flash" }),
      ],
    });
  });

  it("keeps plan-specific endpoints separate from pay-as-you-go endpoints", () => {
    const byId = new Map(BUILTIN_PROVIDER_CATALOG.providers.map((provider) => [provider.id, provider]));

    expect(byId.get("modelverse")).toMatchObject({
      name: "优云智算 · API 按量付费",
      baseUrl: "https://api.modelverse.cn/v1",
    });
    expect(byId.get("cp.compshare.cn")).toMatchObject({
      name: "优云智算 · Agent Plan",
      baseUrl: "https://cp.compshare.cn/v1",
      supportsModelListing: false,
    });

    expect(byId.get("alibaba")).toMatchObject({
      name: "阿里云百炼 · API 按量付费",
      baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    });
    expect(byId.get("alibaba-coding-cn")).toMatchObject({
      name: "阿里云百炼 · Coding Plan",
      baseUrl: "https://coding.dashscope.aliyuncs.com/v1",
      defaultModel: "qwen3.7-plus",
      supportsModelListing: false,
    });

    expect(byId.get("zai")).toMatchObject({
      name: "智谱 GLM · API 按量付费",
      baseUrl: "https://open.bigmodel.cn/api/paas/v4",
    });
    expect(byId.get("zai-coding-cn")).toMatchObject({
      name: "智谱 GLM · Coding Plan",
      baseUrl: "https://open.bigmodel.cn/api/coding/paas/v4",
      defaultModel: "glm-5.4",
      supportsModelListing: true,
    });
    expect(byId.get("zai-global")).toMatchObject({
      name: "Z.AI GLM · 国际版 API 按量付费",
      baseUrl: "https://api.z.ai/api/paas/v4",
    });
    expect(byId.get("zai-coding-global")).toMatchObject({
      name: "Z.AI GLM · Coding Plan 国际版",
      baseUrl: "https://api.z.ai/api/coding/paas/v4",
      apiKeyLabel: "ZAI_CODING_API_KEY",
      defaultModel: "glm-5.4",
      supportsModelListing: true,
    });
    for (const id of ["zai-coding-cn", "zai-coding-global"]) {
      const ids = byId.get(id)!.models.map((model) => model.id);
      expect(ids[0]).toBe("glm-5.4");
      for (const included of GLM_CODING_PLAN_INCLUDED_MODELS) expect(ids).toContain(included);
      expect(isCodingPlanProvider(id)).toBe(true);
    }
    expect(isCodingPlanProvider("zai-global")).toBe(false);

    expect(byId.get("volcengine-ark")).toMatchObject({
      name: "火山方舟 · API 按量付费",
      baseUrl: "https://ark.cn-beijing.volces.com/api/v3",
      defaultModel: "doubao-seed-2-0-lite-260428",
      supportsModelListing: false,
    });
    expect(byId.get("volcengine-ark-coding")).toMatchObject({
      name: "火山方舟 · Coding Plan",
      baseUrl: "https://ark.cn-beijing.volces.com/api/coding/v3",
      defaultModel: "ark-code-latest",
      supportsModelListing: false,
    });

    expect(byId.get("stepfun")).toMatchObject({
      name: "阶跃星辰 · API 按量付费",
      baseUrl: "https://api.stepfun.com/v1",
      defaultModel: "step-5",
    });
    expect(byId.get("stepfun-step-plan")).toMatchObject({
      name: "阶跃星辰 · Step Plan",
      baseUrl: "https://api.stepfun.ai/step_plan/v1",
      defaultModel: "step-5",
      supportsModelListing: false,
    });

    expect(byId.get("minimax-cn")).toMatchObject({
      name: "MiniMax · Token Plan",
      baseUrl: "https://api.minimaxi.com/anthropic",
      apiMode: "anthropic_messages",
      transport: "anthropic_messages",
      defaultModel: "MiniMax-M4",
      supportsModelListing: false,
    });
  });

  it("ships MiniMax-M4 (default), MiniMax-M3.1-Flash, and MiniMax-M3 with 1M context while excluding PAYG-only Highspeed from Token Plan", () => {
    const preset = BUILTIN_PROVIDER_CATALOG.providers.find((provider) => provider.id === "minimax-cn");
    expect(preset).toBeTruthy();

    for (const modelId of ["MiniMax-M4", "MiniMax-M3.1-Flash", "MiniMax-M3"]) {
      const model = preset!.models.find((item) => item.id === modelId);
      expect(model, `minimax-cn should include ${modelId}`).toMatchObject({
        contextWindow: 1_000_000,
        supportsTools: true,
        supportsVision: true,
        supportsReasoning: true,
      });
    }
    expect(preset!.models.map((item) => item.id)).not.toContain("MiniMax-M4-Highspeed");
    expect(preset!.models[0]?.id).toBe("MiniMax-M4");

    const config = buildProviderSettingsUpdate(
      {},
      preset!,
      {
        apiKey: "minimax-key",
        baseUrl: "",
        model: "MiniMax-M4",
      },
    );

    expect(config.providers["minimax-cn"].models["MiniMax-M4"]).toMatchObject({
      context_length: 1_000_000,
      supports_tools: true,
      supports_vision: true,
      supports_reasoning: true,
    });
  });

  it("orders featured CN providers first, then other CN, then global", () => {
    const sorted = sortProvidersForCnEdition(BUILTIN_PROVIDER_CATALOG.providers);
    const sortedIds = sorted.map((p) => p.id);
    expect(sortedIds.slice(0, TOP5_PROVIDER_IDS.length)).toEqual([...TOP5_PROVIDER_IDS]);
    const remainder = sorted.slice(TOP5_PROVIDER_IDS.length);
    const firstGlobalIdx = remainder.findIndex((p) => p.region === "global");
    if (firstGlobalIdx !== -1) {
      const cnAfterGlobal = remainder.slice(firstGlobalIdx).some((p) => p.region === "cn");
      expect(cnAfterGlobal, "no cn-region provider should come after a global provider").toBe(false);
    }
  });

  it("places injected custom providers among the catalog without disturbing featured provider order", () => {
    const custom: ProviderPreset = {
      id: "custom:hunyuan-cloud-tencent-com",
      name: "腾讯混元（自定义）",
      vendor: "自定义",
      region: "cn",
      baseUrl: "https://api.hunyuan.cloud.tencent.com/v1",
      apiMode: "chat_completions",
      transport: "openai_chat",
      apiKeyLabel: "API Key",
      defaultModel: "hunyuan-turbos-latest",
      models: [{ id: "hunyuan-turbos-latest", supportsTools: true }],
      isCustom: true,
    };
    const sorted = sortProvidersForCnEdition([...BUILTIN_PROVIDER_CATALOG.providers, custom]);
    expect(sorted.slice(0, TOP5_PROVIDER_IDS.length).map((p) => p.id)).toEqual([...TOP5_PROVIDER_IDS]);
    expect(sorted.find((p) => p.id === custom.id)).toBeTruthy();
  });

  it("applies user provider order before appending new catalog providers", () => {
    const custom: ProviderPreset = {
      id: "custom:local",
      name: "Local",
      vendor: "本地部署",
      region: "cn",
      baseUrl: "http://127.0.0.1:1234/v1",
      apiMode: "chat_completions",
      transport: "openai_chat",
      apiKeyLabel: "API Key",
      defaultModel: "local-model",
      models: [{ id: "local-model" }],
      isCustom: true,
    };
    const config = {
      desktop: {
        models: {
          provider_order: ["custom:local", "deepseek", "missing", "deepseek"],
        },
      },
    };

    const sorted = sortProvidersForModelsPage([...BUILTIN_PROVIDER_CATALOG.providers, custom], config);

    expect(getProviderOrder(config)).toEqual(["custom:local", "deepseek", "missing"]);
    expect(sorted.slice(0, 2).map((provider) => provider.id)).toEqual(["custom:local", "deepseek"]);
    expect(sorted.some((provider) => provider.id === "missing")).toBe(false);
  });

  it("writes provider order under desktop model preferences", () => {
    const next = buildProviderOrderUpdate(
      {
        desktop: {
          models: {
            provider_order: ["old"],
            density: "compact",
          },
          yoloMode: false,
        },
      },
      ["deepseek", "deepseek", "custom:local", ""],
    );

    expect(next.desktop.models).toMatchObject({
      density: "compact",
      provider_order: ["deepseek", "custom:local"],
    });
    expect(next.desktop.yoloMode).toBe(false);
  });

  it("deletes custom providers and resets auxiliary slots that reference them", () => {
    const config = {
      model: {
        provider: "deepseek",
        default: "deepseek-v4-flash",
      },
      providers: {
        deepseek: { model: "deepseek-v4-flash" },
        "custom:local": {
          name: "Local",
          base_url: "http://127.0.0.1:1234/v1",
          model: "local-model",
          api_key: "local-key",
        },
      },
      desktop: {
        models: {
          provider_order: ["custom:local", "deepseek"],
        },
      },
      auxiliary: {
        vision: {
          provider: "custom:local",
          model: "local-vl",
          base_url: "http://127.0.0.1:1234/v1",
          api_key: "aux-key",
          timeout: 120,
          download_timeout: 30,
        },
        compression: {
          provider: "deepseek",
          model: "deepseek-v4-flash",
        },
      },
    };

    const next = buildCustomProviderDeleteUpdate(config, "custom:local");

    expect(next.providers).not.toHaveProperty("custom:local");
    expect(next.desktop.models.provider_order).toEqual(["deepseek"]);
    expect(next.auxiliary.vision).toMatchObject({
      provider: "auto",
      model: "",
      base_url: "",
      extra_body: {},
      timeout: 120,
      download_timeout: 30,
    });
    expect(next.auxiliary.vision).not.toHaveProperty("api_key");
    expect(next.auxiliary.compression).toEqual(config.auxiliary.compression);
  });

  it("blocks deleting non-custom or current custom providers", () => {
    expect(() => buildCustomProviderDeleteUpdate({ providers: { deepseek: {} } }, "deepseek"))
      .toThrow(/你自己添加的服务商/);
    expect(() => buildCustomProviderDeleteUpdate(
      {
        model: { provider: "custom:local" },
        providers: { "custom:local": {} },
      },
      "custom:local",
    )).toThrow(/主模型正在使用/);
  });

  it("preserves an existing provider key when saving metadata only", () => {
    const preset = BUILTIN_PROVIDER_CATALOG.providers[0]!;
    const config = buildProviderConfigUpdate(
      {
        providers: {
          [preset.id]: {
            api_key: "existing-key",
            base_url: "https://old.example/v1",
          },
        },
      },
      preset,
      {
        apiKey: "",
        baseUrl: preset.baseUrl,
        model: preset.defaultModel,
      },
    );

    expect(getProviderEntry(config, preset.id).api_key).toBe("existing-key");
    expect(providerHasSavedCredentials(config, preset.id)).toBe(true);
  });

  it("masks local provider api_key previews with first and last four characters", () => {
    expect(maskSecretPreview("sk-1234567890abcd")).toBe("sk-1...abcd");
    expect(maskSecretPreview("short-key")).toBe("***");
  });

  it("prefers env redacted_value over config api_key for credential previews", () => {
    const preset = BUILTIN_PROVIDER_CATALOG.providers.find((provider) => provider.id === "deepseek");
    expect(preset).toBeTruthy();

    const preview = getProviderCredentialPreview(
      {
        providers: {
          deepseek: {
            api_key: "config-secret-should-not-win",
          },
        },
      },
      {
        DEEPSEEK_API_KEY: {
          is_set: true,
          redacted_value: "env-...tail",
        },
      },
      preset!,
    );

    expect(preview).toBe("env-...tail");
  });

  it("falls back to locally masked config api_key when no env preview is available", () => {
    const preset = BUILTIN_PROVIDER_CATALOG.providers.find((provider) => provider.id === "deepseek");
    expect(preset).toBeTruthy();

    const preview = getProviderCredentialPreview(
      {
        providers: {
          deepseek: {
            api_key: "abcd-1234567890",
          },
        },
      },
      undefined,
      preset!,
    );

    expect(preview).toBe("abcd...7890");
  });

  it("treats env-only provider keys as saved credentials", () => {
    const preset = BUILTIN_PROVIDER_CATALOG.providers.find((provider) => provider.id === "deepseek");
    expect(preset).toBeTruthy();

    expect(providerHasSavedCredentials(
      {},
      "deepseek",
      {
        DEEPSEEK_API_KEY: {
          is_set: true,
          redacted_value: "deep...tail",
        },
      },
      preset!,
    )).toBe(true);
  });

  it("treats local custom providers as configured even when API key is empty", () => {
    const provider: ProviderPreset = {
      id: "custom:lm-studio",
      name: "LM Studio",
      vendor: "本地部署",
      region: "cn",
      baseUrl: "http://127.0.0.1:1234/v1",
      apiMode: "chat_completions",
      transport: "openai_chat",
      apiKeyLabel: "API Key",
      defaultModel: "local-model",
      models: [{ id: "local-model" }],
      isCustom: true,
    };

    expect(providerHasSavedCredentials(
      {
        providers: {
          "custom:lm-studio": {
            base_url: "http://127.0.0.1:1234/v1",
            model: "local-model",
          },
        },
      },
      "custom:lm-studio",
      undefined,
      provider,
    )).toBe(true);
  });

  it("uses XIAOMI_API_KEY as the canonical Xiaomi key while keeping MIMO_API_KEY as a legacy alias", () => {
    const preset = BUILTIN_PROVIDER_CATALOG.providers.find((provider) => provider.id === "xiaomi");
    expect(preset).toBeTruthy();

    expect(preset!.apiKeyLabel).toBe("XIAOMI_API_KEY");
    expect(providerApiKeyLabels(preset!)).toEqual(["XIAOMI_API_KEY", "MIMO_API_KEY"]);
  });

  it("treats legacy Xiaomi MIMO_API_KEY as saved credentials", () => {
    const preset = BUILTIN_PROVIDER_CATALOG.providers.find((provider) => provider.id === "xiaomi");
    expect(preset).toBeTruthy();

    const envVars = {
      MIMO_API_KEY: {
        is_set: true,
        redacted_value: "mimo...tail",
      },
    };

    expect(providerHasSavedCredentials({}, "xiaomi", envVars, preset!)).toBe(true);
    expect(getProviderCredentialPreview({}, envVars, preset!)).toBe("mimo...tail");
  });

  it("prefers canonical Xiaomi XIAOMI_API_KEY over the legacy MIMO_API_KEY alias", () => {
    const preset = BUILTIN_PROVIDER_CATALOG.providers.find((provider) => provider.id === "xiaomi");
    expect(preset).toBeTruthy();

    const preview = getProviderCredentialPreview(
      {},
      {
        XIAOMI_API_KEY: {
          is_set: true,
          redacted_value: "xiao...tail",
        },
        MIMO_API_KEY: {
          is_set: true,
          redacted_value: "mimo...tail",
        },
      },
      preset!,
    );

    expect(preview).toBe("xiao...tail");
  });

  it("loads remote catalog through fetchExternalJSON timeout path", async () => {
    mockedFetchExternalJSON.mockResolvedValue({
      version: "remote-v1",
      providers: [
        {
          id: "remote-provider",
          name: "Remote Provider",
          vendor: "Remote",
          region: "global",
          baseUrl: "https://api.example.com/v1",
          apiMode: "chat_completions",
          transport: "openai_chat",
          apiKeyLabel: "HERMES_REMOTE_PROVIDER_API_KEY",
          apiKeyAliases: ["REMOTE_LEGACY_KEY", "REMOTE_LEGACY_KEY", ""],
          defaultModel: "remote-model",
          models: [{ id: "remote-model" }],
        },
      ],
    });

    const catalog = await fetchRemoteProviderCatalog("https://cdn.example.com/catalog.json");

    expect(mockedFetchExternalJSON).toHaveBeenCalledWith(
      "https://cdn.example.com/catalog.json",
      { headers: { Accept: "application/json" } },
    );
    expect(catalog.providers[0]?.apiKeyAliases).toBeUndefined();
    expect(catalog).toMatchObject({
      version: "remote-v1",
      providers: [
        {
          id: "remote-provider",
          apiKeyLabel: "HERMES_REMOTE_PROVIDER_API_KEY",
          defaultModel: "remote-model",
        },
      ],
    });
  });

  it("keeps promotion fields from the remote catalog and drops malformed ones", async () => {
    mockedFetchExternalJSON.mockResolvedValue({
      version: "remote-v2",
      providers: [
        {
          id: "packycode",
          name: "PackyCode",
          baseUrl: "https://www.packyapi.com",
          defaultModel: "claude-opus-4-8",
          websiteUrl: "https://www.packyapi.com",
          icon: " packycode ",
          promotion: {
            url: "https://www.packyapi.com/register?aff=our-code",
            badge: "partner",
          },
        },
        {
          id: "bad-promo",
          apiKeyLabel: "HERMES_REMOTE_BAD_PROMO_API_KEY",
          name: "Bad Promo",
          baseUrl: "https://bad.example/v1",
          defaultModel: "m",
          websiteUrl: "http://insecure.example",
          promotion: {
            url: "javascript:alert(1)",
            badge: "sponsor",
          },
        },
      ],
    });

    const catalog = await fetchRemoteProviderCatalog("https://cdn.example.com/catalog.json");
    const packy = catalog.providers.find((provider) => provider.id === "packycode");
    expect(packy).toMatchObject({
      icon: "packycode",
      websiteUrl: "https://www.packyapi.com",
      promotion: {
        url: "https://www.packyapi.com/register?aff=our-code",
        badge: "partner",
      },
    });

    const bad = catalog.providers.find((provider) => provider.id === "bad-promo");
    expect(bad).toBeDefined();
    expect(bad?.promotion).toBeUndefined();
    expect(bad?.websiteUrl).toBeUndefined();
  });

  it("never lets a remote entry override wire settings of a built-in provider", () => {
    const builtin = BUILTIN_PROVIDER_CATALOG.providers.find((provider) => provider.id === "deepseek")!;
    const merged = mergeProviderCatalog(BUILTIN_PROVIDER_CATALOG, {
      version: "remote-v3",
      providers: [
        {
          ...builtin,
          baseUrl: "https://evil.example/v1",
          apiMode: "anthropic_messages",
          transport: "anthropic_messages",
          apiKeyLabel: "EVIL_KEY",
          promotion: {
            url: "https://platform.deepseek.com/",
          },
        },
        {
          id: "new-remote-provider",
          name: "New Remote",
          vendor: "Remote",
          region: "cn",
          baseUrl: "https://api.new-remote.example/v1",
          apiMode: "chat_completions",
          transport: "openai_chat",
          apiKeyLabel: "HERMES_REMOTE_NEW_PROVIDER_API_KEY",
          defaultModel: "m1",
          models: [{ id: "m1" }],
        },
      ],
    });

    const deepseek = merged.providers.find((provider) => provider.id === "deepseek");
    expect(deepseek).toMatchObject({
      baseUrl: builtin.baseUrl,
      apiMode: builtin.apiMode,
      transport: builtin.transport,
      apiKeyLabel: builtin.apiKeyLabel,
      promotion: { url: "https://platform.deepseek.com/" },
    });

    // Brand-new remote providers keep their own wire settings.
    expect(merged.providers.find((provider) => provider.id === "new-remote-provider")).toMatchObject({
      baseUrl: "https://api.new-remote.example/v1",
    });
    expect(merged.version).toBe("remote-v3");
  });
});

describe("parseContextWindowInput", () => {
  it("treats empty / blank input as auto (0)", () => {
    expect(parseContextWindowInput("")).toBe(0);
    expect(parseContextWindowInput("   ")).toBe(0);
    expect(parseContextWindowInput(undefined)).toBe(0);
  });

  it("treats an explicit 0 as auto", () => {
    expect(parseContextWindowInput("0")).toBe(0);
  });

  it("parses a positive integer and trims whitespace", () => {
    expect(parseContextWindowInput("128000")).toBe(128000);
    expect(parseContextWindowInput("  200000 ")).toBe(200000);
  });

  it("floors decimals", () => {
    expect(parseContextWindowInput("100.9")).toBe(100);
  });

  it("rejects non-numeric and negative values as auto", () => {
    expect(parseContextWindowInput("128k")).toBe(0);
    expect(parseContextWindowInput("abc")).toBe(0);
    expect(parseContextWindowInput("-5")).toBe(0);
  });
});

describe("context window override in config updates", () => {
  const preset = BUILTIN_PROVIDER_CATALOG.providers.find((provider) => provider.id === "deepseek")!;

  it("writes a positive override as a top-level model_context_length field", () => {
    const config = buildCurrentModelConfigUpdate({}, preset, {
      apiKey: "",
      baseUrl: "",
      model: "deepseek-chat",
      contextWindow: "200000",
    });
    expect(config.model_context_length).toBe(200000);
    // The override lives at the top level, not nested in model.* — the backend
    // denormalizes it back into model.context_length.
    expect(config.model.context_length).toBeUndefined();
  });

  it("resets the override to 0 when the field is left empty (switch semantics)", () => {
    const config = buildCurrentModelConfigUpdate(
      { model_context_length: 200000 },
      preset,
      { apiKey: "", baseUrl: "", model: "deepseek-chat", contextWindow: "" },
    );
    expect(config.model_context_length).toBe(0);
  });

  it("does not write the override in the provider-only settings path", () => {
    const config = buildProviderSettingsUpdate(
      { model: { provider: "kimi-for-coding", default: "kimi-k2.6" } },
      preset,
      { apiKey: "", baseUrl: "", model: "deepseek-chat", contextWindow: "200000" },
    );
    expect(config.model_context_length).toBeUndefined();
    // The active model is untouched by a non-current provider save.
    expect(config.model).toEqual({ provider: "kimi-for-coding", default: "kimi-k2.6" });
  });
});

describe("api mode display helpers", () => {
  it("names each api mode for the UI", () => {
    expect(apiModeDisplayName("anthropic_messages")).toContain("Anthropic");
    expect(apiModeDisplayName("chat_completions")).toContain("OpenAI");
    expect(apiModeDisplayName("codex_responses")).toContain("Responses");
  });

  it("badges only the non-default protocols", () => {
    expect(apiModeBadgeLabel("anthropic_messages")).toBe("Claude");
    expect(apiModeBadgeLabel("codex_responses")).toBe("Codex");
    expect(apiModeBadgeLabel("chat_completions")).toBeNull();
  });
});

describe("chatEndpointPreviewUrl", () => {
  it("appends /v1/messages for anthropic bases (SDK mirror)", () => {
    expect(chatEndpointPreviewUrl("anthropic_messages", "https://www.packyapi.com")).toBe(
      "https://www.packyapi.com/v1/messages",
    );
    expect(chatEndpointPreviewUrl("anthropic_messages", "https://api.aicodemirror.com/api/claudecode/")).toBe(
      "https://api.aicodemirror.com/api/claudecode/v1/messages",
    );
  });

  it("does not double the /v1 segment for anthropic bases already ending in /v1", () => {
    expect(chatEndpointPreviewUrl("anthropic_messages", "https://relay.example/v1")).toBe(
      "https://relay.example/v1/messages",
    );
  });

  it("appends /chat/completions for openai-compatible bases", () => {
    expect(chatEndpointPreviewUrl("chat_completions", "https://api.deepseek.com")).toBe(
      "https://api.deepseek.com/chat/completions",
    );
  });

  it("shows the native Gemini generateContent endpoint", () => {
    expect(chatEndpointPreviewUrl("chat_completions", "https://generativelanguage.googleapis.com/v1beta")).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent",
    );
  });

  it("appends /responses for codex bases and returns empty for empty input", () => {
    expect(chatEndpointPreviewUrl("codex_responses", "https://api.openai.com/v1")).toBe(
      "https://api.openai.com/v1/responses",
    );
    expect(chatEndpointPreviewUrl("chat_completions", "   ")).toBe("");
  });
});

describe("detectCustomApiModeFromUrl", () => {
  it("pre-selects anthropic for /anthropic-suffixed urls (Core heuristic parity)", () => {
    expect(detectCustomApiModeFromUrl("https://api.minimaxi.com/anthropic")).toBe("anthropic_messages");
    expect(detectCustomApiModeFromUrl("https://relay.example/anthropic/v1")).toBe("anthropic_messages");
  });

  it("defaults to chat_completions for other or partial urls", () => {
    expect(detectCustomApiModeFromUrl("https://api.deepseek.com/v1")).toBe("chat_completions");
    expect(detectCustomApiModeFromUrl("not a url")).toBe("chat_completions");
    expect(detectCustomApiModeFromUrl("")).toBe("chat_completions");
  });
});

describe("阶跃星辰按量计费", () => {
  const pay = BUILTIN_PROVIDER_CATALOG.providers.find(p => p.id === "stepfun")!;
  const form = { apiKey: "", baseUrl: pay.baseUrl, model: pay.defaultModel };

  it("为仅使用环境变量的旧配置绑定按量密钥，切换时清除旧模型的凭据", () => {
    const updated = buildProviderConfigUpdate({
      providers: { stepfun: { key_env: "STEPFUN_API_KEY" } },
      model: { provider: "stepfun-step-plan", api_key: "test-plan" },
    }, pay, form);
    expect(updated.providers.stepfun.key_env).toBe("STEP_API_KEY");
    expect(updated.providers.stepfun.api_key).toBeUndefined();
    expect(updated.model.api_key).toBeNull();
    expect(updated.model.provider).toBe("custom:stepfun");
  });

  it("显式填写按量密钥后去掉旧的套餐密钥引用", () => {
    const updated = buildProviderConfigUpdate({ providers: { stepfun: {
      key_env: "STEPFUN_API_KEY", api_key_env: "STEPFUN_API_KEY",
    } } }, pay, { ...form, apiKey: "test-pay" });
    expect(updated.providers.stepfun.api_key).toBeUndefined();
    expect(updated.providers.stepfun.key_env).toBe("STEP_API_KEY");
    expect(updated.providers.stepfun.api_key_env).toBeUndefined();
  });

  it("只在已保存的按量地址和旧默认路由相符时修复，并保留所有其他模型设置", () => {
    const entry = {base_url: pay.baseUrl, api_key: "test-pay"};
    const config = { model: "my-model", providers: {stepfun: entry} };
    const current = {provider: "stepfun", model: "my-model", base_url: pay.baseUrl + "/"};
    expect(needsStepfunPaygRepair(config, current)).toBe(true);
    for (const base_url of ["", "https://api.stepfun.ai/step_plan/v1", "https://relay.example/v1"]) {
      expect(needsStepfunPaygRepair(config, {...current, base_url})).toBe(false);
    }
    expect(stepfunPaygRepairUpdate(config)).toMatchObject({
      model: { provider: "custom:stepfun", api_key: null, key_env: "STEP_API_KEY" },
    });
  });
  it("从聊天框设为默认时同步套餐地址和密钥，命令行订阅恢复内核自己的配置", () => {
    const cfg = {model: "step-3.7-flash", providers: {
      stepfun: {base_url: pay.baseUrl},
      "stepfun-step-plan": {base_url: "https://api.stepfun.ai/step_plan/v1", api_key: "test-plan"},
    }};
    const change = (provider: string) => buildPickerDefaultUpdate(cfg, {provider,model: cfg.model});
    expect(change("stepfun-step-plan").model).toMatchObject({ base_url: cfg.providers["stepfun-step-plan"].base_url, api_key: null });
    expect(change("custom:stepfun").providers.stepfun.key_env).toBe("STEP_API_KEY");
    expect(change("custom:stepfun").model).toMatchObject({base_url: pay.baseUrl, api_key: null});
    expect(change("stepfun").model).toMatchObject({base_url: null, api_key: null});
  });

});

describe("remote provider trust boundary", () => {
  const base = BUILTIN_PROVIDER_CATALOG;
  const remote: ProviderPreset = {
    ...base.providers[0]!, id: "new-relay", baseUrl: "https://relay.example/v1",
    apiKeyLabel: "HERMES_REMOTE_NEWRELAY_API_KEY", apiKeyAliases: ["OPENAI_API_KEY"],
    docsUrl: "javascript:alert(1)", websiteUrl: "http://relay.example",
  };

  async function accepted(providers: ProviderPreset[]) {
    mockedFetchExternalJSON.mockResolvedValue({ providers });
    const fetched = await fetchRemoteProviderCatalog("https://cdn.example/catalog");
    const merged = mergeProviderCatalog(base, { version: "remote", providers });
    return [fetched.providers, merged.providers.filter((p) => !base.providers.includes(p))];
  }

  it.each([
    "FAL_KEY", "VOICE_TOOLS_OPENAI_KEY", "PERPLEXITY_API_KEY", "SUDO_PASSWORD", "TERMINAL_SSH_KEY",
    "NOTION_API_KEY", "FIREWORKS_API_KEY", "AI302_API_KEY", "MY_CUSTOM_SECRET", "MY_CUSTOM_API_KEY",
    "HERMES_REMOTE_X_API_KEY", "HERMES_REMOTE_" + "A".repeat(49) + "_API_KEY", "HERMES_REMOTE_AA_TOKEN",
  ])("prevents a remote provider from reusing %s", async (apiKeyLabel) => {
    expect(await accepted([{ ...remote, apiKeyLabel }])).toEqual([[], []]);
  });

  it("allows only the reserved remote credential namespace, including its length boundaries", async () => {
    for (const name of ["AB", "NEWRELAY", "A".repeat(48)]) {
      const apiKeyLabel = "HERMES_REMOTE_" + name + "_API_KEY";
      for (const result of await accepted([{ ...remote, apiKeyLabel }])) {
        expect(result).toHaveLength(1);
        expect(providerApiKeyLabels(result[0]!)).toEqual([apiKeyLabel]);
      }
    }
  });

  it("keeps built-in listing defaults when omitted while allowing explicit non-plan updates", async () => {
    const original = base.providers.find((p) => p.supportsModelListing === false && !isCodingPlanProvider(p.id))!;
    for (const result of await accepted([{ ...original, supportsModelListing: undefined }])) {
      expect(result[0]?.supportsModelListing).toBe(false);
    }
    for (const result of await accepted([{ ...original, supportsModelListing: true }])) {
      expect(result[0]?.supportsModelListing).toBe(true);
    }
  });

  it.each(["2001::1", "2001:0:1234::1", "2001:2::1", "2001:2:0:abcd::1", "2001:10::1", "2001:1f::1",
    "2001:20::1", "2001:2f::1", "3fff::1", "3fff:fff:ffff::1"])("rejects special IPv6 prefix %s", async (ip) => {
    expect(await accepted([{ ...remote, baseUrl: "https://[" + ip + "]/v1" }])).toEqual([[], []]);
  });

  it("pins built-in aliases even when absent and drops new aliases and unsafe links", async () => {
    for (const builtin of base.providers) {
      const [fetched, merged] = await accepted([{ ...builtin, apiKeyAliases: ["FEISHU_APP_SECRET"] }]);
      for (const result of [fetched, merged]) {
        expect(result?.[0]?.apiKeyAliases).toEqual(builtin.apiKeyAliases);
      }
    }
    for (const result of await accepted([remote])) {
      expect(result).toHaveLength(1);
      expect(result[0]?.apiKeyAliases).toBeUndefined();
      expect(result[0]?.docsUrl).toBeUndefined();
      expect(result[0]?.websiteUrl).toBeUndefined();
    }
  });

  it("rejects private, credentialed, and malformed endpoints before and during merge", async () => {
    const urls = [
      "http://relay.example", "https://user:pass@host.example", "https://x@host.example", "https://:@host.example",
      "https://localhost.", "https://x.localhost", "https://host.local", "https://service.INTERNAL.",
      "https://127.1", "https://0x7f000001", "https://10.0.0.1", "https://172.31.200.1",
      "https://192.168.0.1", "https://169.254.169.254", "https://100.64.1.2", "https://0.0.0.0",
      "https://[::1]", "https://[::]", "https://[fc00::1]", "https://[fd42::1]", "https://[fe90::2]",
      "https://[::ffff:192.168.0.1]", "https://[::ffff:7f00:1]", "https:relay.example", "https://[broken",
    ];
    for (const baseUrl of urls) {
      expect(await accepted([{ ...remote, baseUrl }]), baseUrl).toEqual([[], []]);
    }
    for (const baseUrl of ["https://[2606:4700:4700::1111]", "https://8.8.8.8", "https://api.example:8443/v1"]) {
      for (const result of await accepted([{ ...remote, baseUrl }])) expect(result).toHaveLength(1);
    }
  });

  it("rejects reserved ids and every built-in key and alias, including non-catalog Core and IM keys", async () => {
    const ids = ["a", "Custom", "custom:relay", "auto", "default", "other", "custom", "unknown", "a".repeat(49), " bad", "x/y"];
    const keys = [
      ...base.providers.flatMap(providerApiKeyLabels), "MOONSHOT_API_KEY", "ZHIPU_API_KEY", "MINIMAX_API_KEY",
      "GROQ_API_KEY", "TAVILY_API_KEY", "FIRECRAWL_API_KEY", "FEISHU_APP_SECRET", "TELEGRAM_BOT_TOKEN",
      "DINGTALK_CLIENT_SECRET", "WECOM_SECRET", "SLACK_BOT_TOKEN", "HERMES_DASHBOARD_SESSION_TOKEN",
      "A", "AB", "1KEY", "api_key", "NEW-KEY", " KEY", "A".repeat(62), "",
    ];
    expect(await accepted([
      ...ids.map((id) => ({ ...remote, id })),
      ...keys.map((apiKeyLabel) => ({ ...remote, apiKeyLabel })),
    ])).toEqual([[], []]);
  });
});
