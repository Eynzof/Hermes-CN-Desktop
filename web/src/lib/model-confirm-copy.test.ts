import { describe, expect, it } from "vitest";
import { formatModelConfirmDialog } from "./model-confirm-copy";

describe("formatModelConfirmDialog", () => {
  it("formats structured cost warning from Core P-231", () => {
    const copy = formatModelConfirmDialog(
      {
        confirm_required: true,
        confirm_message: "!!! EXPENSIVE MODEL WARNING !!!",
        confirm_warnings: [
          {
            kind: "cost",
            model: "openai/gpt-5.5-pro",
            details: {
              input_cost_per_million: "30.00",
              output_cost_per_million: "150.00",
              input_threshold: "20",
              output_threshold: "100",
              source: "models.dev",
              suggested_model: "openai/gpt-5.5",
            },
          },
        ],
      },
      "openai/gpt-5.5-pro",
    );
    expect(copy.title).toBe("确认使用高价模型");
    expect(copy.body).toContain("$30.00 / 百万 Token");
    expect(copy.body).toContain("$150.00 / 百万 Token");
    expect(copy.body).toContain("openai/gpt-5.5");
  });

  it("formats structured context_cache and data_policy warnings", () => {
    const cacheCopy = formatModelConfirmDialog(
      {
        confirm_required: true,
        warnings: [
          {
            kind: "context_cache",
            model: "claude-opus-5-5",
            details: { context_tokens: 128000, threshold: 100000 },
          },
        ],
      },
      "claude-opus-5-5",
    );
    expect(cacheCopy.title).toBe("确认切换模型");
    expect(cacheCopy.body).toContain("128,000 Token");
    expect(cacheCopy.body).toContain("提示词缓存");

    const policyCopy = formatModelConfirmDialog(
      {
        confirm_required: true,
        warnings: [
          {
            kind: "data_policy",
            model: "llama-4-contributor",
            details: { policy_kind: "meta_contributor", docs_url: "https://dev.meta.ai/docs/pricing-rate-limits/" },
          },
        ],
      },
      "llama-4-contributor",
    );
    expect(policyCopy.title).toBe("确认使用数据训练档位");
    expect(policyCopy.body).toContain("训练后续模型");
    expect(policyCopy.body).toContain("-contributor");
  });

  it("falls back to translating cn.18 English banners when structured warnings are absent", () => {
    const legacy = formatModelConfirmDialog(
      {
        confirm_required: true,
        confirm_message: [
          "!!! EXPENSIVE MODEL WARNING !!!",
          "",
          "openai/gpt-5.5-pro has known pricing above Hermes' safety threshold.",
          "Input tokens: $30.00/M",
          "Output tokens: $150.00/M",
          "Threshold: more than $20/M input tokens or more than $100/M output tokens.",
          "Pricing source: models.dev.",
          "did you mean to select openai/gpt-5.5?",
          "Confirm only if you intend to use this model.",
        ].join("\n"),
      },
      "openai/gpt-5.5-pro",
    );
    expect(legacy.title).toBe("确认使用高价模型");
    expect(legacy.body).toContain("$30.00 / 百万 Token");
    expect(legacy.body).toContain("openai/gpt-5.5");
  });

  it("preserves custom or already-Chinese confirmation text verbatim", () => {
    const custom = formatModelConfirmDialog(
      { confirm_required: true, confirm_message: "确认切换到 MoA 昂贵模型组合？" },
      "moa",
    );
    expect(custom).toEqual({
      title: "确认使用所选模型",
      body: "确认切换到 MoA 昂贵模型组合？",
    });
  });
});
