// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createStore, Provider as JotaiProvider } from "jotai";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EnvVarInfo } from "@hermes/protocol";
import { BUILTIN_PROVIDER_CATALOG } from "@/lib/provider-catalog";
import { ConfirmProvider } from "@/lib/use-confirm";
import { ModelsSection } from "./settings-models-section";

const mocks = vi.hoisted(() => ({
  config: {} as Record<string, unknown>,
  rawConfig: undefined as Record<string, unknown> | undefined,
  rawConfigError: false,
  envVars: {} as Record<string, EnvVarInfo>,
  modelInfo: { model: "deepseek-v4-flash", provider: "deepseek", effective_context_length: 128_000 },
  saveConfigMutate: vi.fn(),
  saveConfigMutateAsync: vi.fn(),
  setEnvMutateAsync: vi.fn(),
  revealEnv: vi.fn(),
  deleteEnv: vi.fn(),
  listModels: vi.fn(),
  probeProvider: vi.fn(),
  fetchJSON: vi.fn(),
}));

vi.mock("@/hooks/use-config", () => ({
  useConfig: () => ({ data: mocks.config, isLoading: false, isError: false, refetch: vi.fn() }),
  useModelInfo: () => ({ data: mocks.modelInfo, isLoading: false, isError: false }),
  useSaveConfig: () => ({
    mutate: mocks.saveConfigMutate,
    mutateAsync: mocks.saveConfigMutateAsync,
    isPending: false,
  }),
}));

vi.mock("@/hooks/use-env", () => ({
  useEnvVars: () => ({ data: mocks.envVars, isLoading: false, isError: false, refetch: vi.fn() }),
  useSetEnv: () => ({ mutate: vi.fn(), mutateAsync: mocks.setEnvMutateAsync }),
  useDeleteEnv: () => ({ mutate: vi.fn(), mutateAsync: mocks.deleteEnv }),
  useRevealEnv: () => ({ mutateAsync: mocks.revealEnv }),
}));

vi.mock("@/hooks/use-gateway", () => ({
  useGateway: () => ({
    probeProvider: mocks.probeProvider,
    listProviderModels: mocks.listModels,
    setRuntimeModel: vi.fn(),
    getModelOptions: vi.fn(),
  }),
}));

vi.mock("@/hooks/use-provider-catalog", () => ({
  useProviderCatalog: () => ({ catalog: BUILTIN_PROVIDER_CATALOG, message: "", refresh: vi.fn() }),
}));

vi.mock("@/hooks/use-oauth-providers", () => ({
  useOAuthProviders: () => ({ data: [], isLoading: false }),
  useDisconnectOAuth: () => ({}),
}));

vi.mock("@/hooks/use-moa-config", () => ({ useMoaConfig: () => ({}) }));
vi.mock("@/components/onboarding/local-discovery-card", () => ({ LocalDiscoveryCard: () => null }));
vi.mock("./settings-oauth-section", () => ({ OAuthProvidersSection: () => null }));

vi.mock("@/lib/transport", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/transport")>()),
  fetchJSON: (...args: unknown[]) => mocks.fetchJSON(...args),
}));

function makeEnv(redacted = "sk-***1234"): EnvVarInfo {
  return {
    is_set: true,
    redacted_value: redacted,
    description: "",
    url: null,
    category: "provider",
    is_password: true,
    tools: [],
    advanced: false,
  };
}

function renderModels() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <JotaiProvider store={createStore()}>
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/models"]}>
          <ConfirmProvider>
            <ModelsSection />
          </ConfirmProvider>
        </MemoryRouter>
      </QueryClientProvider>
    </JotaiProvider>,
  );
}

beforeEach(() => {
  (globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  mocks.config = {
    model: { provider: "deepseek", default: "deepseek-v4-flash" },
    providers: {
      "custom:relay": {
        name: "主力中转",
        base_url: "https://relay.example.com/v1",
        api_mode: "chat_completions",
        key_env: "HERMES_CUSTOM_RELAY_API_KEY",
        model: "gpt-5.4",
      },
    },
    unrelated_flag: true,
  };
  mocks.rawConfig = undefined;
  mocks.rawConfigError = false;
  mocks.envVars = {
    DEEPSEEK_API_KEY: makeEnv(),
    OPENROUTER_API_KEY: makeEnv(),
    HERMES_CUSTOM_RELAY_API_KEY: makeEnv(),
  };
  mocks.saveConfigMutate.mockReset();
  mocks.saveConfigMutateAsync.mockReset().mockResolvedValue({ ok: true });
  mocks.fetchJSON.mockReset().mockImplementation(async (url: string) => {
    if (typeof url === "string" && url.includes("include_defaults=false")) {
      if (mocks.rawConfigError) throw new Error("raw config unavailable");
      return mocks.rawConfig ?? mocks.config;
    }
    return {};
  });
});

afterEach(() => {
  cleanup();
});

describe("ModelsSection fallback model chain (#622)", () => {
  it("reads unexpanded /api/config?include_defaults=false and adds, reorders, edits, and saves fallback_providers cleanly", async () => {
    renderModels();
    await waitFor(() =>
      expect(mocks.fetchJSON).toHaveBeenCalledWith(
        expect.stringContaining("/api/config?include_defaults=false"),
        expect.anything(),
        expect.anything(),
      ),
    );
    const section = screen.getByTestId("fallback-chain-section");
    const addBtn = within(section).getByRole("button", { name: "添加回退项" }) as HTMLButtonElement;
    await waitFor(() => expect(addBtn.disabled).toBe(false));

    fireEvent.click(addBtn);
    fireEvent.click(addBtn);

    const rows = within(section).getAllByTestId("fallback-chain-row");
    expect(rows).toHaveLength(2);

    fireEvent.change(within(rows[0]).getByLabelText("回退服务商 1"), {
      target: { value: "openrouter" },
    });
    fireEvent.change(within(rows[0]).getByLabelText("回退模型 1"), {
      target: { value: "anthropic/claude-sonnet-4" },
    });

    fireEvent.change(within(rows[1]).getByLabelText("回退服务商 2"), {
      target: { value: "custom:relay" },
    });
    fireEvent.change(within(rows[1]).getByLabelText("回退模型 2"), {
      target: { value: "gpt-5.4" },
    });

    fireEvent.click(within(rows[1]).getByRole("button", { name: "上移第 2 项" }));
    fireEvent.click(within(section).getByRole("button", { name: "保存回退链" }));

    await waitFor(() => expect(mocks.saveConfigMutateAsync).toHaveBeenCalledTimes(1));
    const patch = mocks.saveConfigMutateAsync.mock.calls[0][0] as Record<string, unknown>;
    expect(patch.unrelated_flag).toBeUndefined();
    expect(patch.providers).toBeUndefined();
    expect(patch.fallback_providers).toEqual([
      {
        provider: "custom:relay",
        model: "gpt-5.4",
        base_url: "https://relay.example.com/v1",
        api_mode: "chat_completions",
        key_env: "HERMES_CUSTOM_RELAY_API_KEY",
      },
      {
        provider: "openrouter",
        model: "anthropic/claude-sonnet-4",
      },
    ]);
    expect(JSON.stringify(patch)).not.toContain("api_key");
    expect(JSON.stringify(patch)).not.toContain("apiKey");
  });

  it("redacts credential-bearing base_url from unexpanded config and blocks migration save (P1-2)", async () => {
    mocks.config = {
      model: { provider: "deepseek", default: "deepseek-v4-flash" },
      fallback_model: {
        provider: "custom:relay",
        model: "gpt-6.3-astra",
        base_url: "https://relay.invalid/v1?api_key=sk-expanded-url-sentinel",
        key_env: "HERMES_CUSTOM_RELAY_API_KEY",
      },
    };
    mocks.rawConfig = {
      model: { provider: "deepseek", default: "deepseek-v4-flash" },
      fallback_model: {
        provider: "custom:relay",
        model: "gpt-6.3-astra",
        base_url: "https://relay.invalid/v1?api_key=${URL_SECRET_ENV}",
        key_env: "HERMES_CUSTOM_RELAY_API_KEY",
      },
    };

    renderModels();
    const section = screen.getByTestId("fallback-chain-section");
    await waitFor(() =>
      expect(within(section).getAllByText(/含高级\/旧版凭据字段/).length).toBeGreaterThan(0),
    );

    // Neither the expanded sentinel nor the raw template name may appear unredacted in DOM.
    expect(section.textContent).not.toContain("sk-expanded-url-sentinel");
    expect(section.textContent).not.toContain("URL_SECRET_ENV");
    expect(section.textContent).toContain("https://relay.invalid/v1?***");

    const saveBtn = within(section).getByRole("button", { name: "保存回退链" }) as HTMLButtonElement;
    expect(saveBtn.disabled).toBe(true);
    fireEvent.click(saveBtn);
    expect(mocks.saveConfigMutateAsync).not.toHaveBeenCalled();
  });

  it("blocks mismatched inline api_key (${A}) vs key_env (B), while allowing strictly equivalent ${A} + key_env A (P1-3)", async () => {
    mocks.config = {
      model: { provider: "deepseek", default: "deepseek-v4-flash" },
      fallback_model: {
        provider: "openrouter",
        model: "google/gemini-2.5-pro",
        api_key: "sk-expanded-a",
        key_env: "KEY_B",
      },
    };
    mocks.rawConfig = {
      model: { provider: "deepseek", default: "deepseek-v4-flash" },
      fallback_model: {
        provider: "openrouter",
        model: "google/gemini-2.5-pro",
        api_key: "${KEY_A}",
        key_env: "KEY_B",
      },
    };

    const view = renderModels();
    const section = screen.getByTestId("fallback-chain-section");
    await waitFor(() =>
      expect(within(section).getAllByText(/含高级\/旧版凭据字段/).length).toBeGreaterThan(0),
    );
    const saveBtn = within(section).getByRole("button", { name: "保存回退链" }) as HTMLButtonElement;
    expect(saveBtn.disabled).toBe(true);
    fireEvent.click(saveBtn);
    expect(mocks.saveConfigMutateAsync).not.toHaveBeenCalled();
    view.unmount();

    // Now test strictly equivalent raw `${OPENROUTER_API_KEY}` with `key_env: "OPENROUTER_API_KEY"`.
    mocks.config = {
      model: { provider: "deepseek", default: "deepseek-v4-flash" },
      fallback_model: {
        provider: "openrouter",
        model: "google/gemini-2.5-pro",
        api_key: "sk-expanded-or",
        key_env: "OPENROUTER_API_KEY",
      },
    };
    mocks.rawConfig = {
      model: { provider: "deepseek", default: "deepseek-v4-flash" },
      fallback_model: {
        provider: "openrouter",
        model: "google/gemini-2.5-pro",
        api_key: "${OPENROUTER_API_KEY}",
        key_env: "OPENROUTER_API_KEY",
      },
    };

    renderModels();
    const section2 = screen.getByTestId("fallback-chain-section");
    await waitFor(() =>
      expect((within(section2).getByRole("button", { name: "保存回退链" }) as HTMLButtonElement).disabled).toBe(false),
    );
    expect(within(section2).queryByText(/含高级\/旧版凭据字段/)).toBeNull();
    fireEvent.click(within(section2).getByRole("button", { name: "保存回退链" }));
    await waitFor(() => expect(mocks.saveConfigMutateAsync).toHaveBeenCalledTimes(1));
    expect(mocks.saveConfigMutateAsync.mock.calls[0][0]).toEqual({
      fallback_providers: [
        {
          provider: "openrouter",
          model: "google/gemini-2.5-pro",
          key_env: "OPENROUTER_API_KEY",
        },
      ],
      fallback_model: [],
    });
  });

  it("blocks migration when a duplicate legacy fallback_model carries unsafe fields alongside a clean fallback_providers row (P2-1)", async () => {
    mocks.config = {
      model: { provider: "deepseek", default: "deepseek-v4-flash" },
      fallback_providers: [
        {
          provider: "openrouter",
          model: "google/gemini-2.5-pro",
          key_env: "OPENROUTER_API_KEY",
        },
      ],
      fallback_model: {
        provider: "openrouter",
        model: "google/gemini-2.5-pro",
        api_key: "sk-legacy-expanded",
        extra_body: { api_key: "sk-nested-expanded" },
      },
    };
    mocks.rawConfig = {
      model: { provider: "deepseek", default: "deepseek-v4-flash" },
      fallback_providers: [
        {
          provider: "openrouter",
          model: "google/gemini-2.5-pro",
          key_env: "OPENROUTER_API_KEY",
        },
      ],
      fallback_model: {
        provider: "openrouter",
        model: "google/gemini-2.5-pro",
        api_key: "${LEGACY_KEY}",
        extra_body: { api_key: "${NESTED_KEY}" },
      },
    };

    renderModels();
    const section = screen.getByTestId("fallback-chain-section");
    await waitFor(() =>
      expect(within(section).getAllByText(/含高级\/旧版凭据字段/).length).toBeGreaterThan(0),
    );
    const saveBtn = within(section).getByRole("button", { name: "保存回退链" }) as HTMLButtonElement;
    expect(saveBtn.disabled).toBe(true);
    fireEvent.click(saveBtn);
    expect(mocks.saveConfigMutateAsync).not.toHaveBeenCalled();
  });

  it("fails closed when unexpanded raw config cannot be fetched for existing legacy fallback_model", async () => {
    mocks.rawConfigError = true;
    mocks.config = {
      model: { provider: "deepseek", default: "deepseek-v4-flash" },
      fallback_model: {
        provider: "openrouter",
        model: "google/gemini-2.5-pro",
        key_env: "OPENROUTER_API_KEY",
      },
    };

    renderModels();
    const section = screen.getByTestId("fallback-chain-section");
    await waitFor(() => expect(within(section).getByText(/无法读取未展开的原始配置/)).toBeTruthy());
    const saveBtn = within(section).getByRole("button", { name: "保存回退链" }) as HTMLButtonElement;
    expect(saveBtn.disabled).toBe(true);
    fireEvent.click(saveBtn);
    expect(mocks.saveConfigMutateAsync).not.toHaveBeenCalled();
  });
});
