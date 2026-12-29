import { describe, expect, it } from "vitest";
import type { MoaPresetConfig } from "@hermes/protocol";
import {
  areMoaPresetsEqual,
  buildPresetFromTemplate,
  formatMoaAdvancedSummary,
  parseMoaFanout,
  serializeMoaFanout,
  validateMoaPresetName,
  validateMoaPresetSlots,
} from "./moa-config-utils";
import { parseMoaSlotLabel } from "./moa-display";

describe("validateMoaPresetName", () => {
  const existing = ["default", "Neon × Astra 联合评审"];

  it("accepts Chinese, letters, digits, symbols and single spaces", () => {
    expect(validateMoaPresetName("Astra 顾问 + Neon 执行", existing)).toEqual({
      valid: true,
      normalized: "Astra 顾问 + Neon 执行",
    });
    expect(validateMoaPresetName("review-v2_fast", existing)).toEqual({
      valid: true,
      normalized: "review-v2_fast",
    });
  });

  it("rejects empty strings, control chars, consecutive whitespace, reserved reset, and -- flags", () => {
    expect(validateMoaPresetName("   ", existing).valid).toBe(false);
    expect(validateMoaPresetName("Neon  x  Astra", existing).valid).toBe(false);
    expect(validateMoaPresetName("Neon\tAstra", existing).valid).toBe(false);
    expect(validateMoaPresetName("bad\u0007name", existing).valid).toBe(false);
    expect(validateMoaPresetName("reset", existing).valid).toBe(false);
    expect(validateMoaPresetName("RESET", existing).valid).toBe(false);
    expect(validateMoaPresetName("review --once", existing).valid).toBe(false);
    expect(validateMoaPresetName("--provider foo", existing).valid).toBe(false);
  });

  it("rejects duplicate names unless renaming to self", () => {
    expect(validateMoaPresetName("default", existing).valid).toBe(false);
    expect(validateMoaPresetName("default", existing, { currentName: "default" }).valid).toBe(true);
  });
});

describe("buildPresetFromTemplate", () => {
  it("builds 2+1 and 1+1 templates from authenticated candidates prioritizing distinct providers", () => {
    const candidates = [
      { providerSlug: "google-ai-ultra", model: "gemini-4-neon" },
      { providerSlug: "google-ai-ultra", model: "gemini-3-flash" },
      { providerSlug: "openai-codex", model: "gpt-6.3-astra" },
    ];

    const dual = buildPresetFromTemplate("dual-review", candidates);
    expect(dual.reference_models).toHaveLength(2);
    expect(dual.reference_models[0]).toMatchObject({
      provider: "google-ai-ultra",
      model: "gemini-4-neon",
      enabled: true,
    });
    expect(dual.reference_models[1]).toMatchObject({
      provider: "openai-codex",
      model: "gpt-6.3-astra",
      enabled: true,
    });
    expect(dual.aggregator).toMatchObject({
      provider: "google-ai-ultra",
      model: "gemini-4-neon",
    });

    const advisor = buildPresetFromTemplate("advisor-executor", candidates);
    expect(advisor.reference_models).toHaveLength(1);
    expect(advisor.reference_models[0]).toMatchObject({
      provider: "openai-codex",
      model: "gpt-6.3-astra",
    });
    expect(advisor.aggregator).toMatchObject({
      provider: "google-ai-ultra",
      model: "gemini-4-neon",
    });
  });
});

describe("fanout & preset slot validation", () => {
  it("parses and serializes fanout modes", () => {
    expect(parseMoaFanout("user_turn")).toEqual({ mode: "user_turn", everyN: 2 });
    expect(parseMoaFanout("per_iteration")).toEqual({ mode: "per_iteration", everyN: 2 });
    expect(parseMoaFanout("every_n:4")).toEqual({ mode: "every_n", everyN: 4 });
    expect(serializeMoaFanout("every_n", 3)).toBe("every_n:3");
    expect(serializeMoaFanout("user_turn", 5)).toBe("user_turn");
  });

  it("validates incomplete or recursive moa slots", () => {
    const preset: MoaPresetConfig = {
      enabled: true,
      reference_models: [{ provider: "openai-codex", model: "" }],
      aggregator: { provider: "google-ai-ultra", model: "gemini-4-neon" },
    };
    expect(validateMoaPresetSlots(preset)).toContain("参考席 1");

    const recursive: MoaPresetConfig = {
      enabled: true,
      reference_models: [{ provider: "moa", model: "default" }],
      aggregator: { provider: "google-ai-ultra", model: "gemini-4-neon" },
    };
    expect(validateMoaPresetSlots(recursive)).toContain("MoA 自身");
  });

  it("compares presets and formats advanced summaries", () => {
    const base: MoaPresetConfig = {
      enabled: true,
      reference_models: [{ provider: "openai-codex", model: "gpt-6.3-astra", reasoning_effort: "xhigh" }],
      aggregator: { provider: "google-ai-ultra", model: "gemini-4-neon", reasoning_effort: "xhigh" },
      fanout: "user_turn",
      reference_timeout: 300,
      degraded_reference_policy: "silent",
      reference_temperature: 0.2,
      aggregator_temperature: 0.4,
    };
    expect(areMoaPresetsEqual(base, { ...base })).toBe(true);
    expect(areMoaPresetsEqual(base, { ...base, fanout: "per_iteration" })).toBe(false);
    expect(formatMoaAdvancedSummary(base)).toContain("300s");
    expect(formatMoaAdvancedSummary(base)).toContain("静默降级");
    expect(formatMoaAdvancedSummary(base)).toContain("每轮用户消息");
    expect(formatMoaAdvancedSummary(base)).toContain("0.2");
  });

  it("parses provider:model labels including custom providers", () => {
    expect(parseMoaSlotLabel("openai-codex:gpt-6.3-astra")).toEqual({
      provider: "openai-codex",
      model: "gpt-6.3-astra",
      displayModel: "gpt-6.3-astra",
    });
    expect(parseMoaSlotLabel("custom:local-vllm:qwen/qwen3-coder")).toEqual({
      provider: "custom:local-vllm",
      model: "qwen/qwen3-coder",
      displayModel: "qwen3-coder",
    });
    expect(
      parseMoaSlotLabel("legacy", "google-ai-ultra", "gemini-4-neon"),
    ).toEqual({
      provider: "google-ai-ultra",
      model: "gemini-4-neon",
      displayModel: "gemini-4-neon",
    });
  });
});
