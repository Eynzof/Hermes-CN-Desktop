// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuxiliarySlotEditor } from "@/components/settings/auxiliary-slot-editor";
import { ModelsAuxiliaryRoute } from "./models-auxiliary";

const mocks = vi.hoisted(() => ({
  config: {} as Record<string, unknown>,
  patchConfig: vi.fn(),
}));

vi.mock("@/hooks/use-profiles", () => ({ useActiveProfileName: () => "default" }));
vi.mock("@/hooks/use-config", () => ({
  useConfig: () => ({ data: mocks.config, isLoading: false }),
  usePatchConfig: () => ({ mutateAsync: mocks.patchConfig, isPending: false }),
}));
vi.mock("@/hooks/use-models-hub-meta", () => ({
  useModelsHubMeta: () => ({ sub: "模型设置", counts: {} }),
}));
vi.mock("@/hooks/use-provider-catalog", () => ({
  useProviderCatalog: () => ({
    catalog: {
      providers: [
        {
          id: "deepseek",
          name: "DeepSeek",
          vendor: "DeepSeek",
          region: "cn",
          baseUrl: "https://api.deepseek.com/v1",
          apiMode: "chat_completions",
          transport: "openai_chat",
          apiKeyLabel: "DEEPSEEK_API_KEY",
          defaultModel: "deepseek-v4-flash",
          models: [{ id: "deepseek-v4-flash" }],
        },
      ],
    },
  }),
}));

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  mocks.config = {
    auxiliary: {
      title_generation: {
        provider: "deepseek",
        model: "deepseek-v4-flash",
        base_url: "https://custom.example/v1",
        api_key: "sk-inline-secret",
        extra_body: { temperature: 0.2 },
      },
    },
  };
  mocks.patchConfig.mockReset().mockResolvedValue({ ok: true });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("AuxiliarySlotEditor & ModelsAuxiliaryRoute (T1-9)", () => {
  it("clears inline api_key and extra_body on reset and when saving provider=auto, and preserves saved banner across refetch", async () => {
    const view = render(<AuxiliarySlotEditor taskId="title_generation" />);

    // Reset button explicitly clears api_key and extra_body.
    fireEvent.click(screen.getByRole("button", { name: "改回自动" }));
    await waitFor(() => expect(mocks.patchConfig).toHaveBeenCalledTimes(1));
    expect(mocks.patchConfig).toHaveBeenCalledWith({
      auxiliary: {
        title_generation: {
          provider: "auto",
          model: "",
          base_url: "",
          api_key: "",
          extra_body: {},
          timeout: null,
        },
      },
    });
    expect(await screen.findByText(/✓ 已保存 标题生成 配置/)).toBeTruthy();

    // Simulate post-save config refetch arriving with fresh config object.
    mocks.config = {
      auxiliary: {
        title_generation: { provider: "auto", model: "", base_url: "", api_key: "", extra_body: {} },
      },
    };
    view.rerender(<AuxiliarySlotEditor taskId="title_generation" />);
    // Saved confirmation must NOT vanish on refetch!
    expect(screen.getByText(/✓ 已保存 标题生成 配置/)).toBeTruthy();

    // Switching dropdown back to auto and clicking Save also explicitly clears api_key and extra_body.
    cleanup();
    mocks.patchConfig.mockClear();
    mocks.config = {
      auxiliary: {
        title_generation: {
          provider: "deepseek",
          model: "deepseek-v4-flash",
          api_key: "sk-inline-secret",
          extra_body: { temperature: 0.2 },
        },
      },
    };
    render(<AuxiliarySlotEditor taskId="title_generation" />);
    fireEvent.change(screen.getByLabelText("标题生成服务商"), { target: { value: "auto" } });
    fireEvent.click(screen.getByRole("button", { name: "保存设置" }));
    await waitFor(() => expect(mocks.patchConfig).toHaveBeenCalledTimes(1));
    expect(mocks.patchConfig.mock.calls[0][0].auxiliary.title_generation).toMatchObject({
      provider: "auto",
      model: "",
      base_url: "",
      api_key: "",
      extra_body: {},
    });
  });

  it("hides deprecated web_extract & skills_hub slots and renders reset errors with error alert styling", async () => {
    mocks.patchConfig.mockRejectedValueOnce(new Error("写入配置失败"));

    render(
      <MemoryRouter>
        <ModelsAuxiliaryRoute />
      </MemoryRouter>,
    );

    // Deprecated Core-ignored slots must not appear.
    expect(screen.queryByText(/auxiliary\.web_extract/)).toBeNull();
    expect(screen.queryByText("技能中心")).toBeNull();
    expect(screen.getByText(/后台辅助任务（7 项）/)).toBeTruthy();

    // Reset failure must use role="alert" + feedbackErr styling (not green feedbackOk).
    fireEvent.click(screen.getByRole("button", { name: /全部改回自动/ }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("写入配置失败");
    expect(alert.className).toContain("feedbackErr");
    expect(alert.className).not.toContain("feedbackOk");
  });
});
