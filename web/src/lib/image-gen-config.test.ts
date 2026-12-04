import { describe, expect, it } from "vitest";
import {
  buildImageGenUpdate,
  describeImageGen,
  imageGenModelOptions,
  imageGenStateFromConfig,
  normalizeCustomProviderRef,
  pickImageModelIds,
  RELAY_IMAGE_MODEL_SUGGESTIONS,
} from "./image-gen-config";

const relayConfig = {
  model: { provider: "custom:my-relay", default: "gpt-5.6-sol" },
  providers: { "my-relay": { name: "My Relay", base_url: "https://relay.example/v1", api_key: "k", api_mode: "codex_responses" } },
};

describe("imageGenStateFromConfig", () => {
  it("treats a missing or empty provider as off", () => {
    expect(imageGenStateFromConfig({})).toEqual({ backend: "off", model: "" });
    expect(imageGenStateFromConfig({ image_gen: { provider: "" } })).toEqual({ backend: "off", model: "" });
  });

  it("reads a relay reference and its model", () => {
    const config = { image_gen: { provider: "openai", openai: { provider: "custom:My Relay", model: "gpt-image-2.5-flare" } } };
    expect(imageGenStateFromConfig(config)).toEqual({ backend: "custom:my-relay", model: "gpt-image-2.5-flare" });
  });

  it("reads a bare provider name as the same custom id", () => {
    const config = { image_gen: { provider: "openai", openai: { provider: "my-relay" } } };
    expect(imageGenStateFromConfig(config).backend).toBe("custom:my-relay");
  });

  it("shows the official API when no relay is named or an explicit base_url wins", () => {
    expect(imageGenStateFromConfig({ image_gen: { provider: "openai" } }).backend).toBe("openai");
    const handWritten = { image_gen: { provider: "openai", openai: { provider: "my-relay", base_url: "https://x/v1" } } };
    expect(imageGenStateFromConfig(handWritten).backend).toBe("openai");
  });

  it("keeps backends managed elsewhere as read-only", () => {
    expect(imageGenStateFromConfig({ image_gen: { provider: "fal", model: "fal-ai/flux" } }))
      .toEqual({ backend: "other:fal", model: "fal-ai/flux" });
  });
});

describe("buildImageGenUpdate", () => {
  it("points the OpenAI backend at the relay and clears overrides that would win over it", () => {
    const config = {
      ...relayConfig,
      image_gen: { provider: "", model: "fal-ai/x", openai: { base_url: "https://old/v1", key_env: "OLD_KEY" } },
    };
    const next = buildImageGenUpdate(config, { backend: "custom:my-relay", model: " gpt-image-2 " });
    expect(next.image_gen).toEqual({
      provider: "openai",
      model: "fal-ai/x",
      openai: { provider: "custom:my-relay", base_url: "", key_env: "", model: "gpt-image-2" },
    });
    expect(next.providers).toBe(config.providers);
    expect(imageGenStateFromConfig(next)).toEqual({ backend: "custom:my-relay", model: "gpt-image-2" });
  });

  it("switches to the official API without leaving the relay named", () => {
    const config = { image_gen: { provider: "openai", openai: { provider: "custom:my-relay", model: "x" } } };
    const next = buildImageGenUpdate(config, { backend: "openai", model: "" });
    expect(next.image_gen.openai).toEqual({ provider: "", model: "" });
    expect(imageGenStateFromConfig(next)).toEqual({ backend: "openai", model: "" });
  });

  it("turns image generation off with an empty string, since the backend deep-merges", () => {
    const next = buildImageGenUpdate({ image_gen: { provider: "openai", openai: { model: "x" } } }, { backend: "off", model: "" });
    expect(next.image_gen.provider).toBe("");
    expect(imageGenStateFromConfig(next).backend).toBe("off");
  });

  it("never rewrites a backend managed elsewhere", () => {
    const config = { image_gen: { provider: "krea" } };
    expect(buildImageGenUpdate(config, { backend: "other:krea", model: "y" })).toBe(config);
  });
});

describe("helpers", () => {
  it("normalizes custom references like Core", () => {
    expect(normalizeCustomProviderRef("My Relay")).toBe("custom:my-relay");
    expect(normalizeCustomProviderRef("custom:abc")).toBe("custom:abc");
    expect(normalizeCustomProviderRef("  ")).toBe("");
  });

  it("picks image models from a relay listing", () => {
    expect(pickImageModelIds(["gpt-5.6-sol", "gpt-image-2", "dall-e-3", "flux-pro", "deepseek-chat"]))
      .toEqual(["gpt-image-2", "dall-e-3", "flux-pro"]);
  });

  it("offers discovered ids first, then suggestions, then the saved value", () => {
    const options = imageGenModelOptions("custom:r", ["gpt-image-9"], "my-model");
    expect(options[0]).toBe("gpt-image-9");
    expect(options).toEqual(expect.arrayContaining([...RELAY_IMAGE_MODEL_SUGGESTIONS, "my-model"]));
    expect(imageGenModelOptions("openai", [], "")).toContain("gpt-image-2-medium");
  });

  it("describes the current choice", () => {
    const name = (id: string) => (id === "custom:my-relay" ? "My Relay" : undefined);
    expect(describeImageGen({ backend: "off", model: "" }, name)).toBe("未启用");
    expect(describeImageGen({ backend: "custom:my-relay", model: "gpt-image-2" }, name)).toBe("My Relay · gpt-image-2");
    expect(describeImageGen({ backend: "other:fal", model: "" }, name)).toBe("FAL");
  });
});
