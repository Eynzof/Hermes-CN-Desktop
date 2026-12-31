// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ImageGenRoute } from "./image-gen";

const mocks = vi.hoisted(() => ({
  config: {} as Record<string, unknown>,
  providers: [] as Array<Record<string, unknown>>,
  refetchToolset: vi.fn(),
  toolsetFetching: false,
  modelsFetching: false,
  selectProvider: vi.fn(),
  selectModel: vi.fn(),
  patchConfig: vi.fn(),
}));

vi.mock("@/hooks/use-profiles", () => ({ useActiveProfileName: () => "default" }));
vi.mock("@/hooks/use-config", () => ({
  useConfig: () => ({ data: mocks.config, isLoading: false }),
  usePatchConfig: () => ({ mutateAsync: mocks.patchConfig, isPending: false }),
  useSaveConfig: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/use-env", () => ({
  useEnvVars: () => ({ data: {} }),
  useRevealEnv: () => ({ mutateAsync: vi.fn() }),
  useSetEnv: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useDeleteEnv: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/use-provider-catalog", () => ({
  useProviderCatalog: () => ({ catalog: { providers: [] } }),
}));
vi.mock("@/hooks/use-gateway", () => ({
  useGateway: () => ({ listProviderModels: vi.fn() }),
}));
vi.mock("@/hooks/use-toolset-config", () => ({
  useToolsetConfig: () => ({
    data: { name: "image_gen", has_category: true, providers: mocks.providers },
    isLoading: false,
    isFetching: mocks.toolsetFetching,
    isError: false,
    refetch: mocks.refetchToolset,
  }),
  useToolsetModels: (_name: string, provider: string | undefined, enabled: boolean) => ({
    data: enabled && provider
      ? {
          name: "image_gen",
          has_models: true,
          current: null,
          default: "fal-ai/flux-2",
          models: [{ id: "fal-ai/flux-2", display: "FLUX 2", strengths: "sharp", price: "$0.02", speed: "fast" }],
        }
      : undefined,
    isLoading: false,
    isFetching: mocks.modelsFetching,
  }),
  useSelectToolsetProvider: () => ({ mutateAsync: mocks.selectProvider, isPending: false }),
  useSelectToolsetModel: () => ({ mutateAsync: mocks.selectModel, isPending: false }),
  useSaveToolsetEnv: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

beforeEach(() => {
  mocks.config = {};
  mocks.providers = [
    { name: "FAL.ai", badge: "Paid", tag: "", env_vars: [{ key: "FAL_KEY", is_set: false }], is_active: false, status: "needs_key" },
    { name: "Krea", badge: "Paid", tag: "", env_vars: [{ key: "KREA_API_KEY", is_set: false }], is_active: false, status: "needs_key" },
  ];
  mocks.toolsetFetching = false;
  mocks.modelsFetching = false;
  mocks.refetchToolset.mockReset().mockResolvedValue({});
  mocks.selectProvider.mockReset().mockResolvedValue({ ok: true });
  mocks.selectModel.mockReset().mockResolvedValue({ ok: true });
  mocks.patchConfig.mockReset().mockResolvedValue({ ok: true });
  window.__HERMES_RUNTIME__ = { platform: "tauri", backendReady: true, currentProfile: "default" };
});

afterEach(() => {
  cleanup();
  delete window.__HERMES_RUNTIME__;
  vi.clearAllMocks();
});

describe("ImageGenRoute specialized backend activation (T1-7)", () => {
  it("does not falsely highlight specializedProviders[0] when no specialized backend is active", () => {
    render(
      <MemoryRouter>
        <ImageGenRoute />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole("button", { name: /专业生图服务/ }));

    const falBtn = screen.getByTitle("FAL.ai").closest("button")!;
    const kreaBtn = screen.getByTitle("Krea").closest("button")!;
    expect(falBtn.getAttribute("data-active")).toBeNull();
    expect(kreaBtn.getAttribute("data-active")).toBeNull();
    expect(screen.getByText(/尚未启用任何专业生图后端/)).toBeTruthy();
    // Model catalog must not be exposed before a backend is explicitly activated.
    expect(screen.queryByText(/模型目录/)).toBeNull();
  });

  it("activates provider on click and only highlights the genuinely active backend", async () => {
    mocks.config = { image_gen: { provider: "fal" } };
    mocks.providers[0].is_active = true;

    render(
      <MemoryRouter>
        <ImageGenRoute />
      </MemoryRouter>,
    );

    const falBtn = screen.getByTitle("FAL.ai").closest("button")!;
    const kreaBtn = screen.getByTitle("Krea").closest("button")!;
    expect(falBtn.getAttribute("data-active")).toBe("true");
    expect(kreaBtn.getAttribute("data-active")).toBeNull();
    expect(screen.getByText("FAL API Key")).toBeTruthy();
    expect(screen.getByText("快速")).toBeTruthy();
    expect(screen.getByText(/锐利清晰/)).toBeTruthy();

    fireEvent.click(screen.getByTitle("fal-ai/flux-2").closest("button")!);
    await waitFor(() =>
      expect(mocks.selectModel).toHaveBeenCalledWith({ model: "fal-ai/flux-2", provider: "FAL.ai" }),
    );
  });

  it("locks provider and model controls while switching FAL -> Krea until provider save and catalog refetch settle (P1-6)", async () => {
    mocks.config = { image_gen: { provider: "fal" } };
    mocks.providers[0].is_active = true;

    let resolveProviderSwitch!: (val: { ok: boolean }) => void;
    let resolveRefetch!: (val: unknown) => void;
    mocks.selectProvider.mockImplementationOnce(
      () => new Promise<{ ok: boolean }>((resolve) => { resolveProviderSwitch = resolve; }),
    );
    mocks.refetchToolset.mockImplementationOnce(
      () => new Promise((resolve) => { resolveRefetch = resolve; }),
    );

    render(
      <MemoryRouter>
        <ImageGenRoute />
      </MemoryRouter>,
    );

    const kreaBtn = screen.getByTitle("Krea").closest("button") as HTMLButtonElement;
    const falBtn = screen.getByTitle("FAL.ai").closest("button") as HTMLButtonElement;
    expect(screen.getByTitle("fal-ai/flux-2")).toBeTruthy();

    // Start switching from FAL -> Krea.
    fireEvent.click(kreaBtn);
    await waitFor(() => expect(mocks.selectProvider).toHaveBeenCalledWith({ provider: "Krea" }));

    // While selectProvider is pending, provider buttons are locked and stale FAL model catalog is hidden/blocked.
    expect(kreaBtn.disabled).toBe(true);
    expect(falBtn.disabled).toBe(true);
    expect(screen.queryByTitle("fal-ai/flux-2")).toBeNull();
    expect(mocks.selectModel).not.toHaveBeenCalled();

    // Even after selectProvider resolves, controls remain locked until imageToolset.refetch() settles!
    await act(async () => {
      resolveProviderSwitch({ ok: true });
      await Promise.resolve();
    });
    expect(kreaBtn.disabled).toBe(true);
    expect(mocks.selectModel).not.toHaveBeenCalled();

    // Once refetch finishes, controls unlock cleanly.
    await act(async () => {
      resolveRefetch({});
      await Promise.resolve();
    });
    await waitFor(() => expect(kreaBtn.disabled).toBe(false));
  });
});
