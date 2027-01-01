// @vitest-environment jsdom

import { createRef } from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  CODING_AGENT_BRAND_IDS,
  CodingAgentBrandIcon,
  IM_PLATFORM_IDS,
  ImPlatformIcon,
  MODEL_BRAND_IDS,
  ModelBrandIcon,
  ModelFamilyIcon,
  resolveCodingAgentBrand,
  resolveImPlatform,
  resolveModelBrand,
} from "../index";

afterEach(cleanup);

describe("resolveModelBrand", () => {
  it("recognizes prefixed, quantized, and vendor-namespaced real-world model IDs", () => {
    expect(
      resolveModelBrand({ model: "huihui-qwen4-35b-a3b-abliterated-ud-q6_k_xl" }),
    ).toBe("qwen");
    expect(resolveModelBrand({ model: "anthropic/claude-opus-5-6" })).toBe("claude");
    expect(resolveModelBrand({ model: "claude-sonnet-4-5-20250929" })).toBe("claude");
    expect(resolveModelBrand({ model: "gemini-4-neon" })).toBe("gemini");
    expect(resolveModelBrand({ model: "google/gemini-2.5-pro-preview" })).toBe("gemini");
    expect(resolveModelBrand({ model: "gemma-3-27b-it" })).toBe("gemini");
    expect(resolveModelBrand({ model: "gpt-6.3-astra" })).toBe("openai");
    expect(resolveModelBrand({ model: "openai/gpt-4o-mini" })).toBe("openai");
    expect(resolveModelBrand({ model: "o1-preview" })).toBe("openai");
    expect(resolveModelBrand({ model: "o3-mini-high" })).toBe("openai");
    expect(resolveModelBrand({ model: "o4-mini" })).toBe("openai");
    expect(resolveModelBrand({ model: "deepseek-v4-flash" })).toBe("deepseek");
    expect(resolveModelBrand({ model: "deepseek-ai/DeepSeek-R1-Distill-Qwen-32B" })).toBe("deepseek");
    expect(resolveModelBrand({ model: "qwen3-coder-plus" })).toBe("qwen");
    expect(resolveModelBrand({ model: "qwq-32b-preview" })).toBe("qwen");
    expect(resolveModelBrand({ model: "grok-3-mini" })).toBe("grok");
    expect(resolveModelBrand({ model: "x-ai/grok-4" })).toBe("grok");
    expect(resolveModelBrand({ model: "glm-5" })).toBe("glm");
    expect(resolveModelBrand({ model: "glm-4.5-air" })).toBe("glm");
    expect(resolveModelBrand({ model: "chatglm3-6b" })).toBe("glm");
    expect(resolveModelBrand({ model: "kimi-k2" })).toBe("kimi");
    expect(resolveModelBrand({ model: "moonshot-v1-128k" })).toBe("kimi");
    expect(resolveModelBrand({ model: "minimax-m2" })).toBe("minimax");
    expect(resolveModelBrand({ model: "MiniMax-M1-80k" })).toBe("minimax");
    expect(resolveModelBrand({ model: "abab6.5s-chat" })).toBe("minimax");
    expect(resolveModelBrand({ model: "doubao-1.5-pro-32k" })).toBe("doubao");
    expect(resolveModelBrand({ model: "doubao-seed-1-6" })).toBe("doubao");
    expect(resolveModelBrand({ model: "meta-llama/Llama-3.3-70B-Instruct" })).toBe("meta");
    expect(resolveModelBrand({ model: "codellama-34b-instruct" })).toBe("meta");
    expect(resolveModelBrand({ model: "mistral-large-latest" })).toBe("mistral");
    expect(resolveModelBrand({ model: "codestral-2501" })).toBe("mistral");
    expect(resolveModelBrand({ model: "mixtral-8x22b-instruct" })).toBe("mistral");
  });

  it("prioritizes recognized model family over relay or local providers", () => {
    expect(
      resolveModelBrand({
        model: "anthropic/claude-opus-5-6",
        provider: "openrouter",
      }),
    ).toBe("claude");
    expect(
      resolveModelBrand({
        model: "huihui-qwen4-35b-a3b-abliterated-ud-q6_k_xl",
        provider: "ollama",
        baseUrl: "http://127.0.0.1:11434/v1",
      }),
    ).toBe("qwen");
    expect(
      resolveModelBrand({
        model: "ollama/deepseek-r1:32b",
        provider: "local",
      }),
    ).toBe("deepseek");
  });

  it("falls back to provider and baseUrl for opaque endpoint IDs and local deployments", () => {
    expect(
      resolveModelBrand({
        model: "my-custom-finetune",
        baseUrl: "http://127.0.0.1:11434/v1",
      }),
    ).toBe("local");
    expect(
      resolveModelBrand({
        model: "custom-model",
        baseUrl: "http://localhost:1234/v1",
      }),
    ).toBe("local");
    expect(
      resolveModelBrand({
        model: "my-private-weights",
        provider: "vllm",
      }),
    ).toBe("local");
    expect(
      resolveModelBrand({
        model: "my-private-weights",
        provider: "ollama",
      }),
    ).toBe("local");
    expect(
      resolveModelBrand({
        model: "llama.cpp-default",
      }),
    ).toBe("local");
    expect(
      resolveModelBrand({
        model: "ep-20250201123456-abcde",
        provider: "volcengine-ark",
      }),
    ).toBe("doubao");
    expect(
      resolveModelBrand({
        model: "custom-coding",
        provider: "zai-coding-cn",
      }),
    ).toBe("glm");
    expect(
      resolveModelBrand({
        model: "custom-model",
        baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
      }),
    ).toBe("qwen");
  });

  it("avoids false positives on numeric tokens and ollama vs llama", () => {
    expect(resolveModelBrand({ model: "ollama-default" })).toBe("local");
    expect(resolveModelBrand({ model: "foo1-bar3-baz4" })).toBe("unknown");
    expect(resolveModelBrand({ model: "custom-relay-model", provider: "openrouter" })).toBe("unknown");
    expect(resolveModelBrand({})).toBe("unknown");
    expect(resolveModelBrand(null)).toBe("unknown");
  });

  it("supports both positional (model, provider, baseUrl) and object call signatures", () => {
    expect(resolveModelBrand("claude-opus-5-6", "openrouter")).toBe("claude");
    expect(resolveModelBrand("ep-12345", "volcengine-ark")).toBe("doubao");
    expect(resolveModelBrand("unknown-gguf", undefined, "http://127.0.0.1:11434/v1")).toBe("local");
    expect(resolveModelBrand(undefined, "kimi-for-coding")).toBe("kimi");
  });
});

describe("resolveImPlatform", () => {
  it("normalizes canonical platform IDs and common aliases", () => {
    expect(resolveImPlatform("feishu")).toBe("feishu");
    expect(resolveImPlatform("lark")).toBe("feishu");
    expect(resolveImPlatform("weixin")).toBe("weixin");
    expect(resolveImPlatform("wechat")).toBe("weixin");
    expect(resolveImPlatform("wecom")).toBe("wecom");
    expect(resolveImPlatform("dingtalk")).toBe("dingtalk");
    expect(resolveImPlatform("qq")).toBe("qq");
    expect(resolveImPlatform("qqbot")).toBe("qq");
    expect(resolveImPlatform("telegram")).toBe("telegram");
    expect(resolveImPlatform("tg")).toBe("telegram");
    expect(resolveImPlatform("discord")).toBe("discord");
    expect(resolveImPlatform("slack")).toBe("slack");
    expect(resolveImPlatform("unknown-channel")).toBeNull();
  });
});

describe("ModelBrandIcon", () => {
  it("exports ModelFamilyIcon as a direct alias of ModelBrandIcon", () => {
    expect(ModelFamilyIcon).toBe(ModelBrandIcon);
  });

  it("renders all model brands cleanly on 24x24 viewBox without filters or decorative titles", () => {
    for (const brand of MODEL_BRAND_IDS) {
      for (const variant of ["color", "mono"] as const) {
        const { container, unmount } = render(
          <ModelBrandIcon brand={brand} variant={variant} size={16} />,
        );
        const svg = container.querySelector("svg");
        expect(svg).not.toBeNull();
        expect(svg?.getAttribute("viewBox")).toBe("0 0 24 24");
        expect(svg?.getAttribute("width")).toBe("16");
        expect(svg?.getAttribute("height")).toBe("16");
        expect(svg?.getAttribute("data-model-brand")).toBe(brand);
        expect(svg?.getAttribute("aria-hidden")).toBe("true");
        expect(svg?.querySelector("filter")).toBeNull();
        expect(svg?.querySelector("title")).toBeNull();
        expect(svg?.textContent).toBe("");
        if (brand === "unknown") {
          expect(svg?.getAttribute("data-hermes-icon")).toBe("ai-model");
        }
        unmount();
      }
    }
  });

  it("assigns unique gradient IDs across multiple Gemini and MiniMax instances", () => {
    const { container } = render(
      <>
        <ModelBrandIcon brand="gemini" />
        <ModelBrandIcon brand="gemini" />
        <ModelBrandIcon brand="minimax" />
        <ModelBrandIcon brand="minimax" />
      </>,
    );
    const ids = Array.from(container.querySelectorAll("linearGradient")).map((el) => el.id);
    expect(ids.length).toBeGreaterThanOrEqual(8);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("forwards refs and supports accessible labels", () => {
    const ref = createRef<SVGSVGElement>();
    const { container } = render(
      <ModelBrandIcon
        ref={ref}
        model="anthropic/claude-opus-5-6"
        size={20}
        aria-label="Claude 模型"
      />,
    );
    const svg = container.querySelector("svg");
    expect(ref.current).toBe(svg);
    expect(svg?.getAttribute("data-model-brand")).toBe("claude");
    expect(svg?.getAttribute("role")).toBe("img");
    expect(svg?.getAttribute("aria-hidden")).toBeNull();
    expect(svg?.getAttribute("aria-label")).toBe("Claude 模型");
  });
});

describe("ImPlatformIcon", () => {
  it("renders all 8 IM platforms in both color and mono variants without filters or titles", () => {
    for (const platform of IM_PLATFORM_IDS) {
      for (const variant of ["color", "mono"] as const) {
        const { container, unmount } = render(
          <ImPlatformIcon platform={platform} variant={variant} size={16} />,
        );
        const svg = container.querySelector("svg");
        expect(svg).not.toBeNull();
        expect(svg?.getAttribute("viewBox")).toBe("0 0 24 24");
        expect(svg?.getAttribute("width")).toBe("16");
        expect(svg?.getAttribute("height")).toBe("16");
        expect(svg?.getAttribute("data-im-platform")).toBe(platform);
        expect(svg?.getAttribute("data-brand-variant")).toBe(variant);
        expect(svg?.getAttribute("aria-hidden")).toBe("true");
        expect(svg?.querySelector("filter")).toBeNull();
        expect(svg?.querySelector("title")).toBeNull();
        expect(svg?.textContent).toBe("");
        unmount();
      }
    }
  });

  it("normalizes aliases and falls back to ImChatBubbleIcon for unknown platforms", () => {
    const { container: lark } = render(<ImPlatformIcon platform="lark" />);
    expect(lark.querySelector("svg")?.getAttribute("data-im-platform")).toBe("feishu");

    const { container: qqbot } = render(<ImPlatformIcon platform="qqbot" />);
    expect(qqbot.querySelector("svg")?.getAttribute("data-im-platform")).toBe("qq");

    const { container: fallback } = render(<ImPlatformIcon platform="custom-webhook" />);
    expect(fallback.querySelector("svg")?.getAttribute("data-hermes-icon")).toBe("im-chat-bubble");
  });
});

describe("resolveCodingAgentBrand", () => {
  it("normalizes all 15 canonical brand IDs and common agent ID aliases", () => {
    expect(CODING_AGENT_BRAND_IDS).toHaveLength(15);
    expect(resolveCodingAgentBrand("dsh")).toBe("deepseek");
    expect(resolveCodingAgentBrand("codex")).toBe("openai");
    expect(resolveCodingAgentBrand("agy")).toBe("antigravity");
    expect(resolveCodingAgentBrand("antigravity-cli")).toBe("antigravity");
    expect(resolveCodingAgentBrand("claude-code")).toBe("claude");
    expect(resolveCodingAgentBrand("gemini-cli")).toBe("gemini");
    expect(resolveCodingAgentBrand("opencode")).toBe("opencode");
    expect(resolveCodingAgentBrand("pi")).toBe("pi");
    expect(resolveCodingAgentBrand("zcode")).toBe("zcode");
    expect(resolveCodingAgentBrand("glm")).toBe("zcode");
    expect(resolveCodingAgentBrand("qwen-code")).toBe("qwen");
    expect(resolveCodingAgentBrand("kimi-code")).toBe("kimi");
    expect(resolveCodingAgentBrand("qodercli")).toBe("qoder");
    expect(resolveCodingAgentBrand("codebuddy")).toBe("codebuddy");
    expect(resolveCodingAgentBrand("traecli")).toBe("trae");
    expect(resolveCodingAgentBrand("mcode")).toBe("minimax");
    expect(resolveCodingAgentBrand("cursor-agent")).toBe("cursor");
    expect(resolveCodingAgentBrand("unknown-future-cli")).toBeNull();
  });
});

describe("CodingAgentBrandIcon", () => {
  it("renders all 15 brands cleanly on 24x24 viewBox without filters, titles, or opaque backgrounds", () => {
    for (const brand of CODING_AGENT_BRAND_IDS) {
      for (const variant of ["color", "mono"] as const) {
        const { container, unmount } = render(
          <CodingAgentBrandIcon brand={brand} variant={variant} size={20} />,
        );
        const svg = container.querySelector("svg");
        expect(svg).not.toBeNull();
        expect(svg?.getAttribute("viewBox")).toBe("0 0 24 24");
        expect(svg?.getAttribute("width")).toBe("20");
        expect(svg?.getAttribute("height")).toBe("20");
        expect(svg?.getAttribute("data-coding-agent-brand")).toBe(brand);
        expect(svg?.getAttribute("data-brand-variant")).toBe(variant);
        expect(svg?.getAttribute("aria-hidden")).toBe("true");
        expect(svg?.querySelector("filter")).toBeNull();
        expect(svg?.querySelector("title")).toBeNull();
        expect(svg?.textContent).toBe("");
        unmount();
      }
    }
  });

  it("assigns unique gradient IDs across repeated Antigravity and CodeBuddy instances", () => {
    const { container } = render(
      <>
        <CodingAgentBrandIcon brand="antigravity" />
        <CodingAgentBrandIcon brand="antigravity" />
        <CodingAgentBrandIcon brand="codebuddy" />
        <CodingAgentBrandIcon brand="codebuddy" />
      </>,
    );
    const ids = Array.from(container.querySelectorAll("linearGradient")).map((el) => el.id);
    expect(ids.length).toBeGreaterThanOrEqual(4);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("falls back to AiTerminalIcon for unknown brands and forwards ref/aria-label", () => {
    const ref = createRef<SVGSVGElement>();
    const { container: fallback } = render(
      <CodingAgentBrandIcon ref={ref} brand="future-custom-cli" size={20} aria-label="自定义 CLI" />,
    );
    const svg = fallback.querySelector("svg");
    expect(ref.current).toBe(svg);
    expect(svg?.getAttribute("data-hermes-icon")).toBe("ai-terminal");
    expect(svg?.getAttribute("data-coding-agent-brand")).toBe("unknown");
    expect(svg?.getAttribute("aria-label")).toBe("自定义 CLI");
  });
});
