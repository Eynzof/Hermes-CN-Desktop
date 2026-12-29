// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useEffect, useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BUILTIN_PROVIDER_CATALOG, type ProviderCatalog } from "@/lib/provider-catalog";
import { StepModelSetup } from "./step-model-setup";

const mocks = vi.hoisted(() => ({
  catalog: undefined as ProviderCatalog | undefined,
  catalogListeners: new Set<(next: ProviderCatalog) => void>(),
  config: {} as Record<string, unknown>,
  envVars: {} as Record<string, { is_set: boolean; redacted_value?: string }>,
  modelInfo: { model: "", provider: "", effective_context_length: 0 },
  saveConfig: vi.fn().mockResolvedValue({ ok: true }),
  setEnv: vi.fn().mockResolvedValue({ ok: true }),
  revealEnv: vi.fn().mockResolvedValue({ value: "" }),
  probeProvider: vi.fn(),
  setRuntimeModel: vi.fn().mockResolvedValue({ ok: true }),
  probeChatCompletions: vi.fn(),
  probeAnthropic: vi.fn(),
  probeResponses: vi.fn(),
  probeGemini: vi.fn(),
  syncDefaultModel: vi.fn().mockResolvedValue({ syncedProfiles: [], skippedEnvKeys: [] }),
}));

vi.mock("@/hooks/use-provider-catalog", () => ({
  useProviderCatalog: () => {
    const [catalog, setCatalog] = useState<ProviderCatalog>(
      () => mocks.catalog ?? BUILTIN_PROVIDER_CATALOG,
    );
    useEffect(() => {
      mocks.catalogListeners.add(setCatalog);
      return () => {
        mocks.catalogListeners.delete(setCatalog);
      };
    }, []);
    return {
      catalog,
      refreshing: false,
      message: "",
      refresh: vi.fn(),
    };
  },
}));

vi.mock("@/hooks/use-config", () => ({
  useConfig: () => ({ data: mocks.config, isLoading: false }),
  useModelInfo: () => ({ data: mocks.modelInfo, isLoading: false, isError: false }),
  useSaveConfig: () => ({ mutateAsync: mocks.saveConfig }),
}));

vi.mock("@/hooks/use-env", () => ({
  useEnvVars: () => ({ data: mocks.envVars, isLoading: false }),
  useSetEnv: () => ({ mutateAsync: mocks.setEnv }),
  useRevealEnv: () => ({ mutateAsync: mocks.revealEnv }),
}));

vi.mock("@/hooks/use-gateway", () => ({
  useGateway: () => ({
    probeProvider: mocks.probeProvider,
    setRuntimeModel: mocks.setRuntimeModel,
  }),
}));

vi.mock("@/hooks/use-oauth-providers", () => ({
  useOAuthProviders: () => ({ data: [], isLoading: false }),
}));

vi.mock("@/components/onboarding/local-discovery-card", () => ({
  LocalDiscoveryCard: () => null,
}));

vi.mock("@/routes/settings-oauth-section", () => ({
  OAuthProvidersSection: () => null,
}));

vi.mock("@/lib/bots/default-chief-of-staff", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/bots/default-chief-of-staff")>()),
  syncDefaultModelToFollowingAgents: (...args: unknown[]) => mocks.syncDefaultModel(...args),
}));

vi.mock("@/lib/provider-probe", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/provider-probe")>()),
  probeChatCompletionsProvider: (...args: unknown[]) => mocks.probeChatCompletions(...args),
  probeAnthropicMessagesProvider: (...args: unknown[]) => mocks.probeAnthropic(...args),
  probeGeminiProvider: (...args: unknown[]) => mocks.probeGemini(...args),
  probeResponsesProvider: (...args: unknown[]) => mocks.probeResponses(...args),
}));

function buildCatalogWithDeepseek(defaultModel: string, modelIds: string[]): ProviderCatalog {
  return {
    ...BUILTIN_PROVIDER_CATALOG,
    version: "remote-v2",
    providers: BUILTIN_PROVIDER_CATALOG.providers.map((provider) =>
      provider.id === "deepseek"
        ? {
            ...provider,
            defaultModel,
            models: modelIds.map((id) => ({ id, supportsTools: true })),
          }
        : provider,
    ),
  };
}

function pushRemoteCatalog(next: ProviderCatalog) {
  mocks.catalog = next;
  act(() => {
    mocks.catalogListeners.forEach((listener) => listener(next));
  });
}

function renderStep(onSaved = vi.fn()) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const buildUi = () => (
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <StepModelSetup
          backendReady
          replay={false}
          onBack={vi.fn()}
          onSkip={vi.fn()}
          onSaved={onSaved}
        />
      </MemoryRouter>
    </QueryClientProvider>
  );
  const view = render(buildUi());
  return {
    ...view,
    onSaved,
    pushCatalog: pushRemoteCatalog,
  };
}

beforeEach(() => {
  mocks.catalog = buildCatalogWithDeepseek("deepseek-v4-flash", [
    "deepseek-v4-flash",
    "deepseek-v4-pro",
  ]);
  mocks.config = {};
  mocks.envVars = {};
  mocks.saveConfig.mockClear().mockResolvedValue({ ok: true });
  mocks.setEnv.mockClear().mockResolvedValue({ ok: true });
  mocks.setRuntimeModel.mockClear().mockResolvedValue({ ok: true });
  mocks.probeChatCompletions.mockReset().mockResolvedValue({ ok: true, latency_ms: 42, model_count: 1, sample_models: [] });
  mocks.probeAnthropic.mockReset().mockResolvedValue({ ok: true, latency_ms: 42, model_count: 1, sample_models: [] });
  mocks.probeResponses.mockReset().mockResolvedValue({ ok: true, latency_ms: 42, model_count: 1, sample_models: [] });
  mocks.probeGemini.mockReset().mockResolvedValue({ ok: true, latency_ms: 42, model_count: 1, sample_models: [] });
});

afterEach(() => {
  cleanup();
});

describe("StepModelSetup H225 late remote catalog sync", () => {
  it("syncs untouched default model when late remote catalog arrives with a new defaultModel", async () => {
    const { pushCatalog, onSaved } = renderStep();
    const select = screen.getByLabelText("3. 默认模型（已自动推荐）") as HTMLSelectElement;
    expect(select.value).toBe("deepseek-v4-flash");

    // Late remote catalog arrives with a newer default model.
    pushCatalog(
      buildCatalogWithDeepseek("deepseek-v5-flash", [
        "deepseek-v5-flash",
        "deepseek-v4-pro",
      ]),
    );

    await waitFor(() => expect(select.value).toBe("deepseek-v5-flash"));

    // Saving submits the updated remote default model (not stale built-in id).
    fireEvent.change(screen.getByLabelText("2. 粘贴 API Key"), { target: { value: "sk-ds-test" } });
    fireEvent.click(screen.getByRole("button", { name: "保存并下一步" }));

    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    const patch = mocks.saveConfig.mock.calls[0][0] as { model?: { default?: string } };
    expect(patch.model?.default).toBe("deepseek-v5-flash");
  });

  it("preserves user's manual model choice when late remote catalog arrives and still contains that model", async () => {
    const { pushCatalog } = renderStep();
    const select = screen.getByLabelText("3. 默认模型（已自动推荐）") as HTMLSelectElement;
    fireEvent.change(select, { target: { value: "deepseek-v4-pro" } });
    expect(select.value).toBe("deepseek-v4-pro");

    // Late remote catalog changes defaultModel, while keeping deepseek-v4-pro available.
    pushCatalog(
      buildCatalogWithDeepseek("deepseek-v5-flash", [
        "deepseek-v5-flash",
        "deepseek-v4-pro",
      ]),
    );

    await waitFor(() => expect(select.value).toBe("deepseek-v4-pro"));
  });

  it("warns and blocks silent submit when late remote catalog removes user's manually chosen model", async () => {
    const { pushCatalog, onSaved } = renderStep();
    const select = screen.getByLabelText("3. 默认模型（已自动推荐）") as HTMLSelectElement;
    fireEvent.change(select, { target: { value: "deepseek-v4-pro" } });
    expect(select.value).toBe("deepseek-v4-pro");

    // Late remote catalog removes deepseek-v4-pro completely.
    pushCatalog(
      buildCatalogWithDeepseek("deepseek-v5-flash", [
        "deepseek-v5-flash",
        "deepseek-v5-pro",
      ]),
    );

    expect(await screen.findByText(/已从最新目录中移除/)).toBeTruthy();

    fireEvent.change(screen.getByLabelText("2. 粘贴 API Key"), { target: { value: "sk-ds-test" } });
    fireEvent.click(screen.getByRole("button", { name: "保存并下一步" }));

    expect(mocks.saveConfig).not.toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();

    // Selecting a valid model from the new catalog clears the block and allows saving.
    fireEvent.change(select, { target: { value: "deepseek-v5-pro" } });
    fireEvent.click(screen.getByRole("button", { name: "保存并下一步" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    const patch = mocks.saveConfig.mock.calls[0][0] as { model?: { default?: string } };
    expect(patch.model?.default).toBe("deepseek-v5-pro");
  });
});

describe("StepModelSetup custom provider codex_responses (#573)", () => {
  it("allows selecting codex_responses (OpenAI Responses API) and persists it with zero plaintext secret in config.yaml", async () => {
    const { onSaved } = renderStep();
    fireEvent.click(screen.getByRole("tab", { name: /已有 Key \/ 中转/ }));

    fireEvent.change(screen.getByLabelText("1. 接口地址"), {
      target: { value: "https://relay.example.com/v1" },
    });
    fireEvent.click(screen.getByRole("radio", { name: "OpenAI Responses" }));
    fireEvent.change(screen.getByLabelText("2. API Key"), {
      target: { value: "sk-relay-secret-573" },
    });
    fireEvent.change(screen.getByLabelText("3. 模型名称"), {
      target: { value: "gpt-6.3-astra" },
    });

    fireEvent.click(screen.getByRole("button", { name: "测试连通" }));
    await waitFor(() =>
      expect(mocks.probeResponses).toHaveBeenCalledWith({
        apiKey: "sk-relay-secret-573",
        baseUrl: "https://relay.example.com/v1",
        model: "gpt-6.3-astra",
      }),
    );

    fireEvent.click(screen.getByRole("button", { name: "保存并下一步" }));

    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(mocks.setEnv).toHaveBeenCalledWith({
      key: "HERMES_CUSTOM_RELAY_EXAMPLE_COM_API_KEY",
      value: "sk-relay-secret-573",
    });

    const patch = mocks.saveConfig.mock.calls[0][0] as {
      model?: Record<string, unknown>;
      providers?: Record<string, Record<string, unknown>>;
    };
    const customEntry = patch.providers?.["custom:relay-example-com"];
    expect(customEntry?.api_mode).toBe("codex_responses");
    expect(customEntry?.transport).toBe("codex_responses");
    expect(customEntry?.key_env).toBe("HERMES_CUSTOM_RELAY_EXAMPLE_COM_API_KEY");
    expect(patch.model?.api_mode).toBe("codex_responses");
    // Zero plaintext secret in config.yaml (#1000).
    expect(JSON.stringify(patch)).not.toContain("sk-relay-secret-573");
  });
});
