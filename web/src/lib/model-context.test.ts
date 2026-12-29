import { describe, expect, it } from "vitest";
import { resolveModelContextWindow } from "./model-context";

describe("resolveModelContextWindow", () => {
  it("reads per-model context from custom provider config", () => {
    const config = {
      custom_providers: [
        {
          name: "Cp.compshare.cn",
          models: {
            "glm-5.1": { context_length: 200_000 },
            "deepseek-v4-flash": { context_length: 1_000_000 },
          },
        },
      ],
      model_context_length: 1_000_000,
    };

    expect(resolveModelContextWindow(config, {
      provider: "custom:cp.compshare.cn",
      providerName: "Cp.compshare.cn",
      model: "glm-5.1",
    })).toBe(200_000);
  });

  it("does not use global model_context_length as a per-model value", () => {
    expect(resolveModelContextWindow(
      { model_context_length: 1_000_000 },
      { provider: "unknown", model: "unknown-model" },
    )).toBeUndefined();
  });

  it("matches configured providers by canonical provider id", () => {
    const config = {
      providers: {
        "cp.compshare.cn": {
          models: {
            "deepseek-ai/DeepSeek-V3.2": { context_length: 128_000 },
          },
        },
      },
    };

    expect(resolveModelContextWindow(config, {
      provider: "cp.compshare.cn",
      model: "deepseek-ai/DeepSeek-V3.2",
    })).toBe(128_000);
  });

  it("falls back to the built-in MiniMax-M3 and MiniMax-M4 catalog context", () => {
    expect(resolveModelContextWindow(undefined, {
      provider: "minimax-cn",
      model: "MiniMax-M3",
    })).toBe(1_000_000);
    expect(resolveModelContextWindow(undefined, {
      provider: "minimax-cn",
      model: "MiniMax-M4",
    })).toBe(1_000_000);
  });

  it("resolves canonical and legacy DeepSeek IDs plus Kimi K3 models to exact 1_048_576 context", () => {
    for (const model of ["deepseek-flash", "deepseek-v4-flash", "deepseek-v4.1-flash", "deepseek-v4-pro"]) {
      expect(resolveModelContextWindow(undefined, {
        provider: "deepseek",
        model,
      })).toBe(1_048_576);
    }
    for (const model of ["kimi-k3.2-flash", "kimi-k3.1-pro", "kimi-k3.1-pro-highspeed", "kimi-k3"]) {
      expect(resolveModelContextWindow(undefined, {
        provider: "kimi-for-coding",
        model,
      })).toBe(1_048_576);
    }
  });

  it("retains built-in context fallback for retired or plan-excluded legacy selections and ignores prototype keys", () => {
    expect(resolveModelContextWindow(undefined, { provider: "alibaba", model: "qwen3-coder-plus" })).toBe(1_000_000);
    expect(resolveModelContextWindow(undefined, { provider: "alibaba", model: "qwen3-max" })).toBe(262_144);
    expect(resolveModelContextWindow(undefined, { provider: "alibaba-coding-cn", model: "qwen3.8-max" })).toBe(1_000_000);
    expect(resolveModelContextWindow(undefined, { provider: "alibaba-coding-cn", model: "qwen3.8-flash" })).toBe(1_000_000);
    expect(resolveModelContextWindow(undefined, { provider: "alibaba-coding-cn", model: "qwen3-coder-plus" })).toBe(1_000_000);
    for (const model of ["gpt-6.3-astra", "gpt-6.2-astra", "gpt-6.2-sol", "gpt-6.1-terra", "gpt-5.6-sol"]) {
      expect(resolveModelContextWindow(undefined, { provider: "ccsub", model })).toBe(1_050_000);
    }
    expect(resolveModelContextWindow(undefined, { provider: "opencode-go", model: "glm-5.2" })).toBe(204_800);
    expect(resolveModelContextWindow(undefined, { provider: "opencode-go", model: "glm-5.1" })).toBe(204_800);
    expect(resolveModelContextWindow(undefined, { provider: "opencode-go", model: "kimi-k2.7-code" })).toBe(262_144);
    expect(resolveModelContextWindow(undefined, { provider: "opencode-go", model: "mimo-v2.5-pro" })).toBe(1_048_576);
    expect(resolveModelContextWindow(undefined, { provider: "kimi-for-coding", model: "kimi-k2-0905-preview" })).toBe(262_144);
    expect(resolveModelContextWindow(undefined, { provider: "kimi-for-coding", model: "moonshot-v1-128k" })).toBe(131_072);
    expect(resolveModelContextWindow(undefined, { provider: "minimax-cn", model: "MiniMax-M4-Highspeed" })).toBe(1_000_000);
    expect(resolveModelContextWindow(undefined, { provider: "zai-coding-cn", model: "glm-5.3-flashx" })).toBe(1_000_000);

    for (const protoKey of ["constructor", "toString", "__proto__", "valueOf"]) {
      expect(resolveModelContextWindow(undefined, { provider: "deepseek", model: protoKey })).toBeUndefined();
      expect(resolveModelContextWindow(undefined, { provider: "alibaba", model: protoKey })).toBeUndefined();
      expect(resolveModelContextWindow(undefined, { provider: protoKey, model: protoKey })).toBeUndefined();
    }
  });
});
