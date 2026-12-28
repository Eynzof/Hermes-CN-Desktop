// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuxiliarySlotEditor } from "@/components/settings/auxiliary-slot-editor";
import { ModelsAuxiliaryRoute } from "./models-auxiliary";

const mocks = vi.hoisted(() => ({
  config: {} as Record<string, unknown>,
  patchConfig: vi.fn(),
}));

/** Exact replica of Core `hermes_cli/config.py:_deep_merge` (replace_keys={"providers"}). */
function coreDeepMerge(base: Record<string, any>, override: Record<string, any>): Record<string, any> {
  const result: Record<string, any> = { ...base };
  for (const [key, value] of Object.entries(override)) {
    const overDict = Boolean(result[key] && typeof result[key] === "object" && !Array.isArray(result[key]));
    const valIsDict = Boolean(value && typeof value === "object" && !Array.isArray(value));
    if (overDict && valIsDict) {
      result[key] = coreDeepMerge(result[key], value);
    } else if (!(overDict && value === null)) {
      result[key] = value;
    }
  }
  return result;
}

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
        extra_body: { provider: { sort: "price" }, temperature: 0.2 },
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

describe("AuxiliarySlotEditor & ModelsAuxiliaryRoute (T1-9 / P1-7)", () => {
  it("wipes nested extra_body keys through Core _deep_merge on reset and auto-save, and preserves saved banner across refetch", async () => {
    let persisted = structuredClone(mocks.config) as Record<string, any>;
    mocks.patchConfig.mockImplementation(async (patch: Record<string, any>) => {
      persisted = coreDeepMerge(persisted, patch);
      return { ok: true };
    });

    const view = render(<AuxiliarySlotEditor taskId="title_generation" />);

    // Reset button wipes nested extra_body.provider.sort via two-step merge-safe clear.
    fireEvent.click(screen.getByRole("button", { name: "改回自动" }));
    await waitFor(() => expect(mocks.patchConfig).toHaveBeenCalledTimes(2));
    expect(persisted.auxiliary.title_generation).toMatchObject({
      provider: "auto",
      model: "",
      base_url: "",
      api_key: "",
      extra_body: {},
    });
    expect(persisted.auxiliary.title_generation.extra_body).toEqual({});
    expect(await screen.findByText(/✓ 已保存 标题生成 配置/)).toBeTruthy();

    // Simulate post-save config refetch arriving with fresh config object.
    mocks.config = structuredClone(persisted);
    view.rerender(<AuxiliarySlotEditor taskId="title_generation" />);
    // Saved confirmation must NOT vanish on refetch!
    expect(screen.getByText(/✓ 已保存 标题生成 配置/)).toBeTruthy();

    // Switching dropdown back to auto and clicking Save also wipes nested extra_body.provider.sort.
    cleanup();
    mocks.config = {
      auxiliary: {
        title_generation: {
          provider: "deepseek",
          model: "deepseek-v4-flash",
          api_key: "sk-inline-secret",
          extra_body: { provider: { sort: "price" } },
        },
      },
    };
    persisted = structuredClone(mocks.config) as Record<string, any>;
    mocks.patchConfig.mockClear();

    render(<AuxiliarySlotEditor taskId="title_generation" />);
    fireEvent.change(screen.getByLabelText("标题生成服务商"), { target: { value: "auto" } });
    fireEvent.click(screen.getByRole("button", { name: "保存设置" }));
    await waitFor(() => expect(mocks.patchConfig).toHaveBeenCalledTimes(2));
    expect(persisted.auxiliary.title_generation).toMatchObject({
      provider: "auto",
      model: "",
      base_url: "",
      api_key: "",
      extra_body: {},
    });
    expect(persisted.auxiliary.title_generation.extra_body).toEqual({});
  });

  it("batch-resets owned slots wiping nested extra_body keys, hides deprecated slots, and shows reset errors with error alert styling", async () => {
    let persisted = structuredClone(mocks.config) as Record<string, any>;
    mocks.patchConfig.mockImplementation(async (patch: Record<string, any>) => {
      persisted = coreDeepMerge(persisted, patch);
      return { ok: true };
    });

    render(
      <MemoryRouter>
        <ModelsAuxiliaryRoute />
      </MemoryRouter>,
    );

    // Deprecated Core-ignored slots must not appear.
    expect(screen.queryByText(/auxiliary\.web_extract/)).toBeNull();
    expect(screen.queryByText("技能中心")).toBeNull();
    expect(screen.getByText(/后台辅助任务（7 项）/)).toBeTruthy();

    // Batch reset wipes nested extra_body.provider.sort through Core _deep_merge.
    fireEvent.click(screen.getByRole("button", { name: /全部改回自动/ }));
    await waitFor(() => expect(mocks.patchConfig).toHaveBeenCalledTimes(2));
    expect(persisted.auxiliary.title_generation.extra_body).toEqual({});
    expect(persisted.auxiliary.title_generation.api_key).toBe("");

    // Reset failure must use role="alert" + feedbackErr styling (not green feedbackOk).
    mocks.patchConfig.mockRejectedValueOnce(new Error("写入配置失败"));
    fireEvent.click(screen.getByRole("button", { name: /全部改回自动/ }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("写入配置失败");
    expect(alert.className).toContain("feedbackErr");
    expect(alert.className).not.toContain("feedbackOk");
  });

  it("refuses destructive two-step extra_body wipe when removing provider.sort while preserving top_p=0.7, and completes full reset even if sub-tab unmounts mid-flight (P1-5)", async () => {
    mocks.config = {
      auxiliary: {
        title_generation: {
          provider: "deepseek",
          model: "deepseek-v4-flash",
          extra_body: { provider: { sort: "price" }, top_p: 0.7 },
        },
      },
    };
    render(<AuxiliarySlotEditor taskId="title_generation" />);

    // Delete provider.sort while keeping top_p=0.7.
    const extraBodyArea = screen.getByPlaceholderText(/temperature/) as HTMLTextAreaElement;
    fireEvent.change(extraBodyArea, { target: { value: '{"top_p": 0.7}' } });
    fireEvent.click(screen.getByRole("button", { name: "保存设置" }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("原地删除 extra_body 中的部分字段");
    // Must NEVER issue a destructive PUT with extra_body: "" that could wipe top_p on abort/500.
    expect(mocks.patchConfig).not.toHaveBeenCalled();

    // Full reset within the same profile must finish Step 2 ({ extra_body: {} }) even if sub-tab unmounts during Step 1.
    cleanup();
    let resolveStep1!: (val: { ok: boolean }) => void;
    let persisted = structuredClone(mocks.config) as Record<string, any>;
    mocks.patchConfig.mockReset();
    mocks.patchConfig
      .mockImplementationOnce((patch: Record<string, any>) => {
        persisted = coreDeepMerge(persisted, patch);
        return new Promise<{ ok: boolean }>((resolve) => { resolveStep1 = resolve; });
      })
      .mockImplementationOnce(async (patch: Record<string, any>) => {
        persisted = coreDeepMerge(persisted, patch);
        return { ok: true };
      });

    const view = render(<AuxiliarySlotEditor taskId="title_generation" />);
    fireEvent.click(screen.getByRole("button", { name: "改回自动" }));
    await waitFor(() => expect(mocks.patchConfig).toHaveBeenCalledTimes(1));

    // Unmount editor (same-profile sub-tab switch) while Step 1 is pending.
    view.unmount();
    await act(async () => {
      resolveStep1({ ok: true });
      await Promise.resolve();
      await Promise.resolve();
    });

    // Step 2 must still run within the same profile so disk does not stay at extra_body: "".
    await waitFor(() => expect(mocks.patchConfig).toHaveBeenCalledTimes(2));
    expect(persisted.auxiliary.title_generation.extra_body).toEqual({});
  });
});
