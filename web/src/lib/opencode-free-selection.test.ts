import { describe, expect, it } from "vitest";
import type { ModelOptionsResult } from "@hermes/protocol";
import { CN_BACKEND_PROVIDER_SLUGS } from "./cn-provider-slugs";
import { freeSelectionProblem } from "./opencode-free-selection";

const model = "laguna-s-2.1-free";
const available: ModelOptionsResult = {
  provider: "opencode-free", model,
  providers: [{ slug: "opencode-free", authenticated: true, models: [model] }],
};

describe("OpenCode Free selections", () => {
  it("keeps advertised legacy accounts and their aliases available", () => {
    expect(CN_BACKEND_PROVIDER_SLUGS).toContain("opencode-free");
    expect(freeSelectionProblem("opencode-free", model, available)).toBeNull();
    expect(freeSelectionProblem("free", model, available)).toBeNull();
    expect(freeSelectionProblem("opencode_free", model, available)).toBeNull();
  });

  it("checks the live inventory before offering a saved legacy service", () => {
    expect(freeSelectionProblem("free", model, null)).toContain("正在确认");
    expect(freeSelectionProblem("free", model, { providers: [] })).toContain("没有提供");
    expect(freeSelectionProblem("free", model, { providers: [{ slug: "opencode-free", authenticated: false }] })).toContain("没有提供");
  });

  it("blocks a prefixed model on a different paid account, including with a cold catalog", () => {
    for (const options of [null, available]) {
      expect(freeSelectionProblem("deepseek", "opencode-free/" + model, options)).toContain("与当前服务商不一致");
    }
  });

  it("preserves the free namespace owned by a selected service", () => {
    for (const provider of ["custom:mygw", "openrouter", "deepseek"]) {
      expect(freeSelectionProblem(provider, "free/gpt-oss", available)).toBeNull();
    }
    expect(freeSelectionProblem(undefined, "free/gpt-oss", available)).toContain("不一致");
    expect(freeSelectionProblem("free", "gpt-oss", { providers: [] })).toContain("没有提供");
  });

  it("accepts a user's own same-name route and ordinary namespaced models", () => {
    const custom = { providers: [{slug: "custom:opencode-free", is_user_defined: true, models: [model]}] };
    expect(freeSelectionProblem("custom:opencode-free", model, custom)).toBeNull();
    expect(freeSelectionProblem("opencode-free", model, custom)).toBeNull();
    expect(freeSelectionProblem("openrouter", "anthropic/claude-example", available)).toBeNull();
    expect(freeSelectionProblem("deepseek", "deepseek-v4-flash", available)).toBeNull();
  });
});
