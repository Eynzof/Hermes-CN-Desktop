// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ModelOptionsResult } from "@hermes/protocol";
import { buildCandidates } from "./goose-composer-model-picker";
import { GooseComposer } from "./goose-composer";

afterEach(cleanup);

const mixedOptions: ModelOptionsResult = {
  provider: "google-ai-ultra",
  model: "gemini-4-neon",
  providers: [
    {
      slug: "google-ai-ultra",
      name: "Google AI Ultra",
      authenticated: true,
      models: ["gemini-4-neon", "gemini-4-hydrogen", "gemini-4-carbon"],
      capabilities: {
        "gemini-4-neon": {
          supports_vision: true,
          supports_audio: true,
          supports_video: true,
          supports_pdf: true,
          supports_tools: true,
          supports_reasoning: true,
          supports_reasoning_control: true,
          open_weights: false,
          context_window: 1_048_576,
        },
      },
    },
    {
      slug: "openai-codex",
      name: "ChatGPT or Codex",
      authenticated: true,
      models: ["gpt-6.3-astra", "gpt-5.4"],
    },
    {
      slug: "deepseek",
      name: "DeepSeek",
      authenticated: true,
      models: ["deepseek-chat", "deepseek-reasoner"],
    },
    {
      slug: "custom:ollama",
      name: "Ollama 本地",
      authenticated: true,
      api_url: "http://127.0.0.1:11434/v1",
      models: ["qwen3-coder:32b"],
    },
    {
      slug: "moa",
      name: "Mixture of Agents",
      authenticated: true,
      source: "virtual",
      models: ["default-council"],
    },
  ],
};

function openMixedPicker() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <GooseComposer
          onSend={vi.fn()}
          modelPicker={{
            selected: { provider: "google-ai-ultra", model: "gemini-4-neon" },
            initialOptions: mixedOptions,
            loadOptions: async () => mixedOptions,
            onSelect: vi.fn(),
          }}
          reasoningPicker={{
            value: "high",
            onSelect: vi.fn(),
          }}
        />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: /模型.*gemini-4-neon/ }));
  return screen.getByRole("dialog");
}

describe("Model Picker redesign (clean grouping, zero capability clutter, compact rows)", () => {
  it("classifies subscription vs API/local vs MoA models cleanly in buildCandidates", () => {
    const buckets = buildCandidates(mixedOptions, []);
    expect(buckets.subscription.map((c) => c.providerSlug)).toEqual([
      "openai-codex",
      "openai-codex",
      "google-ai-ultra",
      "google-ai-ultra",
      "google-ai-ultra",
    ]);
    expect(buckets.apiLocal.map((c) => c.providerSlug)).toEqual([
      "deepseek",
      "deepseek",
      "custom:ollama",
    ]);
    expect(buckets.apiLocal.find((c) => c.providerSlug === "custom:ollama")?.isLocal).toBe(true);
    expect(buckets.moa.map((c) => c.key)).toEqual(["moa:default-council"]);
  });

  it("removes redundant capability filter bar and inline row capability tags completely", () => {
    const dialog = openMixedPicker();

    // Redundant capability filter buttons must be completely gone
    for (const label of [
      "视觉",
      "音频理解",
      "视频理解",
      "可读取 PDF",
      "工具调用",
      "深度推理",
      "可调推理",
      "开源",
      "≥ 128K 上下文",
      "≥ 1M 上下文",
    ]) {
      expect(within(dialog).queryByRole("button", { name: label })).toBeNull();
    }

    // Inline row capability chips (e.g. 1M / 工具 / 推理 / 视觉 / 音频 / 视频) must not clutter rows
    const neonRow = within(dialog).getByRole("option", { name: "切换到 Google AI Ultra 的 gemini-4-neon" });
    expect(neonRow.textContent).not.toContain("可读取 PDF");
    expect(neonRow.textContent).not.toContain("可调推理");
    expect(neonRow.textContent).not.toContain("工具");
  });

  it("renders separate 订阅模型, API / 本地模型, and MoA 多模型协作 sections and supports group tab switching", () => {
    const dialog = openMixedPicker();

    const subGroup = within(dialog).getByRole("group", { name: "订阅模型" });
    expect(within(subGroup).getByRole("option", { name: "切换到 Google AI Ultra 的 gemini-4-neon" })).toBeTruthy();
    expect(within(subGroup).getByRole("option", { name: "切换到 ChatGPT or Codex 的 gpt-6.3-astra" })).toBeTruthy();

    const apiGroup = within(dialog).getByRole("group", { name: "API / 本地模型" });
    expect(within(apiGroup).getByRole("option", { name: "切换到 DeepSeek 的 deepseek-chat" })).toBeTruthy();
    expect(within(apiGroup).getByRole("option", { name: "切换到 Ollama 本地 的 qwen3-coder:32b" })).toBeTruthy();

    const moaGroup = within(dialog).getByRole("group", { name: "MoA 多模型协作" });
    expect(within(moaGroup).getByRole("option", { name: "切换到 Mixture of Agents 的 default-council" })).toBeTruthy();

    // Reasoning depth control stays intact
    expect(within(dialog).getByRole("radiogroup", { name: "思考深度" })).toBeTruthy();

    // Switch top group tab to 订阅模型 only
    const groupTabs = within(dialog).getByLabelText("模型分组");
    fireEvent.click(within(groupTabs).getByRole("button", { name: /订阅模型/ }));
    expect(within(dialog).getByRole("group", { name: "订阅模型" })).toBeTruthy();
    expect(within(dialog).queryByRole("group", { name: "API / 本地模型" })).toBeNull();
    expect(within(dialog).queryByRole("group", { name: "MoA 多模型协作" })).toBeNull();

    // Switch to API / 本地
    fireEvent.click(within(groupTabs).getByRole("button", { name: /API \/ 本地/ }));
    expect(within(dialog).getByRole("group", { name: "API / 本地模型" })).toBeTruthy();
    expect(within(dialog).queryByRole("group", { name: "订阅模型" })).toBeNull();
  });
});
