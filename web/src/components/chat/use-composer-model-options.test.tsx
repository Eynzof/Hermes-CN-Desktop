// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ModelOptionsResult } from "@hermes/protocol";
import { useComposerModelOptions } from "./use-composer-model-options";

afterEach(() => {
  cleanup();
});

describe("useComposerModelOptions cross-profile scope isolation (H192)", () => {
  it("resets cached options and reloads when scopeKey (ownerProfile) changes even while initialOptions stays null", async () => {
    const chiefCatalog: ModelOptionsResult = {
      current_model: "claude-sonnet-4-6",
      current_provider: "anthropic",
      providers: [
        { slug: "anthropic", name: "Anthropic", models: ["claude-sonnet-4-6"], authenticated: true },
      ],
    };
    const cfoCatalog: ModelOptionsResult = {
      current_model: "qwen3:32b",
      current_provider: "custom:strata",
      providers: [
        { slug: "custom:strata", name: "Strata", models: ["qwen3:32b"], authenticated: true },
      ],
    };

    const loadChief = vi.fn(async () => chiefCatalog);
    const loadCfo = vi.fn(async () => cfoCatalog);

    const { result, rerender } = renderHook(
      ({ scopeKey, loadOptions }: { scopeKey: string; loadOptions: () => Promise<ModelOptionsResult> }) =>
        useComposerModelOptions({
          initialOptions: null,
          loadOptions,
          disabled: false,
          pickerOpen: false,
          scopeKey,
        }),
      { initialProps: { scopeKey: "chief", loadOptions: loadChief } },
    );

    await act(async () => {
      await result.current.loadModelOptions();
    });
    expect(result.current.modelOptions?.current_model).toBe("claude-sonnet-4-6");

    // Switch ownerProfile from chief -> cfo while initialOptions remains null === null.
    rerender({ scopeKey: "cfo", loadOptions: loadCfo });
    // Cached chief options MUST be cleared immediately on scope switch.
    expect(result.current.modelOptions).toBeNull();

    await act(async () => {
      await result.current.loadModelOptions();
    });
    expect(loadCfo).toHaveBeenCalledTimes(1);
    expect(result.current.modelOptions?.current_model).toBe("qwen3:32b");
    expect(result.current.modelOptions?.providers?.[0]?.slug).toBe("custom:strata");
  });
});
