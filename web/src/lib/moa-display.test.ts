import { describe, expect, it } from "vitest";
import {
  formatMoaCompactBadge,
  formatMoaPresetLabel,
  formatMoaPresetReasoningSummary,
  formatMoaReferencePosition,
  isMoaProvider,
  isMoaSession,
} from "./moa-display";

describe("moa-display helpers", () => {
  it("recognizes moa provider case-insensitively", () => {
    expect(isMoaProvider("moa")).toBe(true);
    expect(isMoaProvider(" MoA ")).toBe(true);
    expect(isMoaProvider("openai-codex")).toBe(false);
    expect(isMoaProvider(undefined)).toBe(false);
  });

  it("formats 1-based reference positions safely without (0/N) or numerator > denominator", () => {
    expect(formatMoaReferencePosition(1, 1)).toBe("（1/1）");
    expect(formatMoaReferencePosition(1, 2)).toBe("（1/2）");
    expect(formatMoaReferencePosition(2, 2)).toBe("（2/2）");
    expect(formatMoaReferencePosition(0, 2)).toBe("（1/2）");
    expect(formatMoaReferencePosition(3, 2)).toBe("（2/2）");
    expect(formatMoaReferencePosition(undefined, 2)).toBe("");
    expect(formatMoaReferencePosition(1, 0)).toBe("");
  });

  it("formats MoA preset labels and compact sidebar badges", () => {
    expect(formatMoaPresetLabel("default")).toBe("MoA · default");
    expect(formatMoaPresetLabel("moa:Neon x Astra")).toBe("MoA · Neon x Astra");
    expect(formatMoaCompactBadge("default")).toBe("MoA · default");
    expect(formatMoaCompactBadge("Neon x Astra 联合评审超长预设名")).toBe("MoA · Neon x Astra …");
  });

  it("identifies MoA sessions from provider, model_config, preset list, or bare default", () => {
    expect(isMoaSession({ model: "default" })).toBe(true);
    expect(isMoaSession({ model: "review", provider: "moa" })).toBe(true);
    expect(isMoaSession({ model: "review", model_config: '{"model":"review","provider":"moa"}' })).toBe(true);
    expect(isMoaSession({ model: "Neon x Astra" }, new Set(["Neon x Astra"]))).toBe(true);
    expect(isMoaSession({ model: "claude-opus-5-6" }, new Set(["claude-opus-5-6"]))).toBe(false);
    expect(isMoaSession({ model: "gpt-6.3-astra" })).toBe(false);
  });

  it("summarizes preset slot reasoning efforts cleanly", () => {
    expect(
      formatMoaPresetReasoningSummary({
        enabled: true,
        reference_models: [
          { provider: "google-ai-ultra", model: "gemini-4-neon", reasoning_effort: "xhigh" },
          { provider: "openai-codex", model: "gpt-6.3-astra", reasoning_effort: "xhigh" },
          { provider: "deepseek", model: "deepseek-v4-pro", enabled: false },
        ],
        aggregator: { provider: "google-ai-ultra", model: "gemini-4-neon", reasoning_effort: "high" },
      }),
    ).toBe("参考席：gemini-4-neon(xhigh)、gpt-6.3-astra(xhigh) · 汇总席：gemini-4-neon(high)");
  });
});
