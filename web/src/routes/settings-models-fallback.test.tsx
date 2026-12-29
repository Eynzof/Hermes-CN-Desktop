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
  mocks.envVars = {
    DEEPSEEK_API_KEY: makeEnv(),
    OPENROUTER_API_KEY: makeEnv(),
    HERMES_CUSTOM_RELAY_API_KEY: makeEnv(),
  };
  mocks.saveConfigMutate.mockReset();
  mocks.saveConfigMutateAsync.mockReset().mockResolvedValue({ ok: true });
});

afterEach(() => {
  cleanup();
});

describe("ModelsSection fallback model chain (#622)", () => {
  it("adds, reorders, edits, and saves fallback_providers without writing plaintext api_key or touching unrelated config", async () => {
    renderModels();
    const section = screen.getByTestId("fallback-chain-section");

    fireEvent.click(within(section).getByRole("button", { name: "添加回退项" }));
    fireEvent.click(within(section).getByRole("button", { name: "添加回退项" }));

    const rows = within(section).getAllByTestId("fallback-chain-row");
    expect(rows).toHaveLength(2);

    // Configure row 1: openrouter / anthropic/claude-sonnet-4
    fireEvent.change(within(rows[0]).getByLabelText("回退服务商 1"), {
      target: { value: "openrouter" },
    });
    fireEvent.change(within(rows[0]).getByLabelText("回退模型 1"), {
      target: { value: "anthropic/claude-sonnet-4" },
    });

    // Configure row 2: custom:relay / gpt-5.4
    fireEvent.change(within(rows[1]).getByLabelText("回退服务商 2"), {
      target: { value: "custom:relay" },
    });
    fireEvent.change(within(rows[1]).getByLabelText("回退模型 2"), {
      target: { value: "gpt-5.4" },
    });

    // Move row 2 up to first position.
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
    // Zero plaintext secret contract (#1000).
    expect(JSON.stringify(patch)).not.toContain("api_key");
    expect(JSON.stringify(patch)).not.toContain("apiKey");
  });

  it("blocks unsafe migration of legacy fallback_model with extra_body.api_key or inline api_key without key_env", async () => {
    mocks.config = {
      model: { provider: "deepseek", default: "deepseek-v4-flash" },
      fallback_model: {
        provider: "openrouter",
        model: "google/gemini-2.5-pro",
        api_key: "sk-leaked-inline-secret",
        extra_body: { api_key: "sk-leaked-nested-secret" },
      },
    };

    renderModels();
    const section = screen.getByTestId("fallback-chain-section");
    const rows = within(section).getAllByTestId("fallback-chain-row");
    expect(rows).toHaveLength(1);

    // Must clearly mark the unsafe legacy entry and advise editing config.yaml or re-adding.
    expect(within(section).getAllByText(/含高级\/旧版凭据字段/).length).toBeGreaterThan(0);
    expect(within(section).getAllByText(/config\.yaml/).length).toBeGreaterThan(0);

    // Attempting to save while unsafe entry remains must NOT submit PUT /api/config.
    const saveBtn = within(section).getByRole("button", { name: "保存回退链" }) as HTMLButtonElement;
    fireEvent.click(saveBtn);
    expect(mocks.saveConfigMutateAsync).not.toHaveBeenCalled();

    // Once user explicitly removes the unsafe legacy row, clearing both keys succeeds without leaking secrets.
    fireEvent.click(within(rows[0]).getByRole("button", { name: "删除第 1 项" }));
    fireEvent.click(within(section).getByRole("button", { name: "保存回退链" }));

    await waitFor(() => expect(mocks.saveConfigMutateAsync).toHaveBeenCalledTimes(1));
    const patch = mocks.saveConfigMutateAsync.mock.calls[0][0] as Record<string, unknown>;
    expect(patch).toEqual({
      fallback_providers: [],
      fallback_model: [],
    });
    expect(JSON.stringify(patch)).not.toContain("sk-leaked");
    expect(JSON.stringify(patch)).not.toContain("extra_body");
  });

  it("migrates ordinary legacy fallback_model with key_env cleanly to fallback_providers", async () => {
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
    expect(within(section).queryByText(/含高级\/旧版凭据字段/)).toBeNull();

    fireEvent.click(within(section).getByRole("button", { name: "保存回退链" }));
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
});
