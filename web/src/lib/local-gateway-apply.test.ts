import { describe, expect, it } from "vitest";
import type { DiscoveredEnvKey, DiscoveredLocalGateway } from "@hermes/protocol";
import { BUILTIN_PROVIDER_CATALOG } from "@/lib/provider-catalog";
import {
  buildEnvKeyConfigUpdate,
  buildLocalGatewayConfigUpdate,
  resolveEnvKeyTargetPreset,
} from "./local-gateway-apply";

describe("buildLocalGatewayConfigUpdate", () => {
  it("将 Magpie 多协议路由拆分为多条自定义服务商并保留上下文元数据", () => {
    const magpie: DiscoveredLocalGateway = {
      id: "magpie",
      kind: "magpie",
      label: "Magpie 本机网关",
      version: "0.1.7576",
      baseUrl: "http://127.0.0.1:3425",
      status: "ready",
      detail: "发现 3 个模型，按协议拆分为 3 组路由",
      oneClickSupported: true,
      routes: [
        {
          providerId: "custom:magpie-anthropic",
          label: "Magpie (Anthropic)",
          baseUrl: "http://127.0.0.1:3425",
          apiMode: "anthropic_messages",
          models: [{ id: "claude/claude-sonnet-5", contextLength: 200_000 }],
        },
        {
          providerId: "custom:magpie-responses",
          label: "Magpie (Responses)",
          baseUrl: "http://127.0.0.1:3425/v1",
          apiMode: "codex_responses",
          models: [{ id: "codex/gpt-5.4", contextLength: 272_000 }],
        },
        {
          providerId: "custom:magpie-chat",
          label: "Magpie (OpenAI)",
          baseUrl: "http://127.0.0.1:3425/v1",
          apiMode: "chat_completions",
          models: [{ id: "gemini/gemini-2.5-pro", contextLength: 1_048_576 }],
        },
      ],
    };

    expect(() => buildLocalGatewayConfigUpdate({}, magpie, BUILTIN_PROVIDER_CATALOG.providers, undefined))
      .toThrow(/环境变量/);
    const plan = buildLocalGatewayConfigUpdate({}, magpie, BUILTIN_PROVIDER_CATALOG.providers, {});
    expect(plan).not.toBeNull();
    expect(plan!.routeCount).toBe(3);
    expect(plan!.primaryProviderId).toBe("custom:magpie-anthropic");
    expect(plan!.primaryModel).toBe("claude/claude-sonnet-5");

    const providers = (plan!.nextConfig.providers ?? {}) as Record<string, Record<string, unknown>>;
    expect(providers["custom:magpie-anthropic"]?.api_mode).toBe("anthropic_messages");
    expect(providers["custom:magpie-anthropic"]?.base_url).toBe("http://127.0.0.1:3425");
    const key = providers["custom:magpie-anthropic"]?.key_env;
    expect(key).toBe("HERMES_CUSTOM_MAGPIE_ANTHROPIC_API_KEY");
    expect(plan!.envUpdates).toContainEqual({ key, value: "magpie-local" });
    expect(JSON.stringify(plan!.nextConfig)).not.toContain("magpie-local");
    expect(providers["custom:magpie-responses"]?.api_mode).toBe("codex_responses");
    expect(providers["custom:magpie-responses"]?.base_url).toBe("http://127.0.0.1:3425/v1");
    expect(providers["custom:magpie-chat"]?.api_mode).toBe("chat_completions");

    const model = (plan!.nextConfig.model ?? {}) as Record<string, unknown>;
    expect(model.provider).toBe("custom:magpie-anthropic");
    expect(model.default).toBe("claude/claude-sonnet-5");
    expect(plan!.nextConfig.model_context_length).toBe(200_000);
  });

  it.each(["api_key", "apiKey"])("保留已保存的自定义 %s，不覆盖用户原值", field => {
    const existingConfig = {
      providers: {
        "custom:magpie-anthropic": {
          name: "Magpie (Anthropic)",
          base_url: "http://127.0.0.1:3425",
          [field]: "user-custom-local-token",
        },
      },
    };
    const magpie: DiscoveredLocalGateway = {
      id: "magpie",
      kind: "magpie",
      label: "Magpie 本机网关",
      baseUrl: "http://127.0.0.1:3425",
      status: "ready",
      detail: "发现 1 个模型",
      oneClickSupported: true,
      routes: [
        {
          providerId: "custom:magpie-anthropic",
          label: "Magpie (Anthropic)",
          baseUrl: "http://127.0.0.1:3425",
          apiMode: "anthropic_messages",
          models: [{ id: "claude/claude-sonnet-5", contextLength: 200_000 }],
        },
      ],
    };

    const plan = buildLocalGatewayConfigUpdate(
      existingConfig,
      magpie,
      BUILTIN_PROVIDER_CATALOG.providers,
      {},
    );
    const providers = (plan!.nextConfig.providers ?? {}) as Record<string, Record<string, unknown>>;
    const key = providers["custom:magpie-anthropic"]?.key_env;
    expect(key).toBe("HERMES_CUSTOM_MAGPIE_ANTHROPIC_API_KEY");
    expect(plan!.envUpdates).toContainEqual({ key, value: "user-custom-local-token" });
    expect(JSON.stringify(plan!.nextConfig)).not.toContain("user-custom-local-token");
  });

  it("没有可用模型路由时返回 null（例如 Ollama 上下文不足或 CC Switch 未启动）", () => {
    const emptyGateway: DiscoveredLocalGateway = {
      id: "ollama",
      kind: "ollama",
      label: "Ollama 本机服务",
      baseUrl: "http://127.0.0.1:11434/v1",
      status: "context_too_small",
      detail: "模型上下文窗口均小于 64,000",
      oneClickSupported: false,
      routes: [],
    };
    expect(
      buildLocalGatewayConfigUpdate({}, emptyGateway, BUILTIN_PROVIDER_CATALOG.providers),
    ).toBeNull();
  });
});

describe("resolveEnvKeyTargetPreset & buildEnvKeyConfigUpdate", () => {
  it("将白名单环境变量映射到对应的内置服务商预设并构建配置更新", () => {
    const envKey: DiscoveredEnvKey = {
      envVar: "GEMINI_API_KEY",
      providerId: "gemini",
      providerLabel: "Google Gemini",
    };
    const preset = resolveEnvKeyTargetPreset(envKey, BUILTIN_PROVIDER_CATALOG.providers);
    expect(preset?.id).toBe("gemini");

    const plan = buildEnvKeyConfigUpdate({}, preset!, "test-env-key-123", BUILTIN_PROVIDER_CATALOG.providers, {});
    expect(plan.providerId).toBe("gemini");
    expect(plan.envKeyToWrite).toBe("GEMINI_API_KEY");
    const model = (plan.nextConfig.model ?? {}) as Record<string, unknown>;
    expect(model.provider).toBe("gemini");
    expect(model.default).toBe(preset!.defaultModel);
  });
});
