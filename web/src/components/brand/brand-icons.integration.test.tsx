// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ImPlatformTabs } from "@/routes/im-onboarding/platform-tabs";
import { ProfileModelSelect } from "@/components/profiles/profile-model-select";
import { ModelCombobox } from "@/components/settings/model-combobox";
import { getSourceMeta } from "@/lib/source-meta";
import { fetchJSON } from "@/lib/transport";

vi.mock("@/lib/transport", async (original) => ({
  ...(await original<typeof import("@/lib/transport")>()),
  fetchJSON: vi.fn(),
}));

beforeAll(() => {
  class ResizeObserverStub {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  Object.defineProperty(globalThis, "ResizeObserver", {
    configurable: true,
    value: ResizeObserverStub,
  });
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: () => undefined,
  });
});

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

describe("Brand icon UI integrations", () => {
  it("renders official IM platform brand icons in ImPlatformTabs", async () => {
    vi.mocked(fetchJSON).mockResolvedValue({
      platforms: [
        {
          id: "dingtalk",
          name: "DingTalk",
          env_vars: [
            { key: "DINGTALK_CLIENT_ID", required: true },
            { key: "DINGTALK_CLIENT_SECRET", required: true },
            { key: "DINGTALK_DM_POLICY", required: false },
          ],
        },
        {
          id: "wecom",
          name: "WeCom",
          env_vars: [
            { key: "WECOM_BOT_ID", required: true },
            { key: "WECOM_SECRET", required: true },
          ],
        },
        {
          id: "qqbot",
          name: "QQ Bot",
          env_vars: [
            { key: "QQ_APP_ID", required: true },
            { key: "QQ_CLIENT_SECRET", required: true },
            { key: "QQ_DM_POLICY", required: false },
          ],
        },
      ],
    } as never);

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={["/im/feishu"]}>
          <ImPlatformTabs active="feishu" />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await screen.findByRole("tab", { name: "QQ" });
    const platforms = Array.from(container.querySelectorAll("svg[data-im-platform]")).map((el) =>
      el.getAttribute("data-im-platform"),
    );
    expect(platforms).toEqual(["feishu", "weixin", "dingtalk", "wecom", "qq"]);
  });

  it("renders resolved ModelBrandIcon in ProfileModelSelect", () => {
    const { container } = render(
      <ProfileModelSelect
        value="openrouter::anthropic/claude-opus-5-6"
        onChange={() => undefined}
        choices={[
          {
            provider: "openrouter",
            model: "anthropic/claude-opus-5-6",
            label: "OpenRouter · anthropic/claude-opus-5-6",
            key: "openrouter::anthropic/claude-opus-5-6",
          },
        ]}
      />,
    );
    expect(container.querySelector('svg[data-model-brand="claude"]')).not.toBeNull();
  });

  it("renders resolved ModelBrandIcon in ModelCombobox input and option rows", () => {
    const { container } = render(
      <ModelCombobox
        label="模型"
        value="huihui-qwen4-35b-a3b-abliterated-ud-q6_k_xl"
        onChange={() => undefined}
        options={[
          "huihui-qwen4-35b-a3b-abliterated-ud-q6_k_xl",
          "deepseek-v4-flash",
          "gpt-6.3-astra",
        ]}
      />,
    );
    expect(container.querySelector('svg[data-model-brand="qwen"]')).not.toBeNull();

    fireEvent.click(screen.getByRole("combobox", { name: "模型" }));
    const optionBrands = Array.from(
      document.body.querySelectorAll('[role="option"] svg[data-model-brand]'),
    ).map((el) => el.getAttribute("data-model-brand"));
    expect(optionBrands).toEqual(["qwen", "deepseek", "openai"]);
  });

  it("maps weixin, wecom, and qqbot session sources to IM category", () => {
    expect(getSourceMeta("weixin")).toEqual({
      key: "weixin",
      label: "微信",
      group: "im",
      tone: "wechat",
    });
    expect(getSourceMeta("wecom")).toEqual({
      key: "wecom",
      label: "企业微信",
      group: "im",
      tone: "wecom",
    });
    expect(getSourceMeta("qqbot")).toEqual({
      key: "qqbot",
      label: "QQ",
      group: "im",
      tone: "qq",
    });
  });
});
