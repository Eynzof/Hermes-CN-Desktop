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
  loadingModel: false,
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
  useModelInfo: () => ({ data: mocks.loadingModel ? undefined : mocks.modelInfo, isLoading: mocks.loadingModel, isError: false }),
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
    refresh: () => view.rerender(buildUi()),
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
  mocks.modelInfo = { model: "", provider: "", effective_context_length: 0 };
  mocks.loadingModel = false;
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

describe("first-run model discovery", () => {
  it("waits for the installed model before treating an untouched form as missing credentials", () => {
    mocks.loadingModel = true;
    const { onSaved, refresh } = renderStep();
    const save = screen.getByRole("button", { name: /保存并下一步/ }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    expect((screen.getByRole("button", { name: "先跳过逛逛" }) as HTMLButtonElement).disabled).toBe(false);
    mocks.modelInfo = { model: "configured-model", provider: "custom", effective_context_length: 128000 };
    mocks.loadingModel = false;
    refresh();
    expect(save.disabled).toBe(false);
    fireEvent.click(save);
    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(mocks.saveConfig).not.toHaveBeenCalled();
  });

  it("keeps explicit setup available during a slow initial query", () => {
    mocks.loadingModel = true;
    renderStep();
    fireEvent.change(screen.getByLabelText("2. 粘贴 API Key"), { target: { value: "test-value" } });
    expect((screen.getByRole("button", { name: /保存并下一步/ }) as HTMLButtonElement).disabled).toBe(false);
  });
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

  it("aborts pending save and setRuntimeModel if remote catalog removes the chosen model during async setEnv", async () => {
    let resolveEnv!: (value: { ok: boolean }) => void;
    mocks.setEnv.mockImplementation(
      () =>
        new Promise<{ ok: boolean }>((resolve) => {
          resolveEnv = resolve;
        }),
    );

    mocks.catalog = buildCatalogWithDeepseek("deepseek-v4-flash", [
      "deepseek-v4-flash",
      "deepseek-v4.1-flash",
      "deepseek-v4-pro",
    ]);

    const { pushCatalog, onSaved } = renderStep();
    const select = screen.getByLabelText("3. 默认模型（已自动推荐）") as HTMLSelectElement;
    fireEvent.change(select, { target: { value: "deepseek-v4.1-flash" } });
    fireEvent.change(screen.getByLabelText("2. 粘贴 API Key"), { target: { value: "sk-ds-race" } });

    fireEvent.click(screen.getByRole("button", { name: "保存并下一步" }));
    await waitFor(() => expect(mocks.setEnv).toHaveBeenCalledTimes(1));

    // Remote catalog arrives while .env write is in flight, removing deepseek-v4.1-flash.
    pushCatalog(
      buildCatalogWithDeepseek("deepseek-flash", ["deepseek-flash", "deepseek-v4-pro"]),
    );
    expect(await screen.findByText(/已从最新目录中移除/)).toBeTruthy();

    // Now release the pending .env write.
    await act(async () => {
      resolveEnv({ ok: true });
      await Promise.resolve();
      await Promise.resolve();
    });

    // Must NOT submit the removed model, call setRuntimeModel, or advance onboarding.
    expect(mocks.saveConfig).not.toHaveBeenCalled();
    expect(mocks.setRuntimeModel).not.toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();
    expect(screen.getByText(/已从最新目录中移除/)).toBeTruthy();
  });

  it("aborts pending probe if remote catalog removes the chosen model during async revealEnv", async () => {
    let resolveReveal!: (value: { value: string }) => void;
    mocks.revealEnv.mockReset().mockImplementation(
      () =>
        new Promise<{ value: string }>((resolve) => {
          resolveReveal = resolve;
        }),
    );
    mocks.config = {
      providers: {
        "alibaba-coding-cn": {
          key_env: "ALIBABA_CODING_API_KEY",
        },
      },
    };
    mocks.envVars = {
      ALIBABA_CODING_API_KEY: { is_set: true, redacted_value: "sk-***1234" },
    };
    mocks.catalog = {
      ...BUILTIN_PROVIDER_CATALOG,
      version: "remote-v1",
      providers: BUILTIN_PROVIDER_CATALOG.providers.map((provider) =>
        provider.id === "alibaba-coding-cn"
          ? {
              ...provider,
              defaultModel: "qwen3.8-max",
              supportsModelListing: false,
              models: [
                { id: "qwen3.8-max", supportsTools: true },
                { id: "qwen3.8-flash", supportsTools: true },
              ],
            }
          : provider,
      ),
    };

    const { pushCatalog } = renderStep();
    fireEvent.click(screen.getByRole("tab", { name: /订阅账号登录/ }));

    const select = screen.getByLabelText("推荐默认模型") as HTMLSelectElement;
    fireEvent.change(select, { target: { value: "qwen3.8-flash" } });
    fireEvent.click(screen.getByRole("button", { name: "测试连通" }));

    await waitFor(() => expect(mocks.revealEnv).toHaveBeenCalledTimes(1));

    // Remote catalog arrives while revealEnv is in flight, removing qwen3.8-flash.
    pushCatalog({
      ...BUILTIN_PROVIDER_CATALOG,
      version: "remote-v2",
      providers: BUILTIN_PROVIDER_CATALOG.providers.map((provider) =>
        provider.id === "alibaba-coding-cn"
          ? {
              ...provider,
              defaultModel: "qwen3.7-plus",
              supportsModelListing: false,
              models: [{ id: "qwen3.7-plus", supportsTools: true }],
            }
          : provider,
      ),
    });
    expect(await screen.findByText(/已从最新目录中移除/)).toBeTruthy();

    await act(async () => {
      resolveReveal({ value: "sk-alibaba-saved" });
      await Promise.resolve();
      await Promise.resolve();
    });

    // Must NOT fire probe with the removed model.
    expect(mocks.probeChatCompletions).not.toHaveBeenCalled();
    expect(mocks.probeProvider).not.toHaveBeenCalled();
    expect(screen.getByText(/已从最新目录中移除/)).toBeTruthy();
  });

  it("resets pending probe button when revealEnv rejects after catalog removes the old model so new model can be probed (P2-2)", async () => {
    let rejectReveal!: (err: Error) => void;
    mocks.revealEnv.mockReset().mockImplementation(
      () =>
        new Promise<{ value: string }>((_, reject) => {
          rejectReveal = reject;
        }),
    );
    mocks.config = {
      providers: {
        "alibaba-coding-cn": {
          key_env: "ALIBABA_CODING_API_KEY",
        },
      },
    };
    mocks.envVars = {
      ALIBABA_CODING_API_KEY: { is_set: true, redacted_value: "sk-***1234" },
    };
    mocks.catalog = {
      ...BUILTIN_PROVIDER_CATALOG,
      version: "remote-v1",
      providers: BUILTIN_PROVIDER_CATALOG.providers.map((provider) =>
        provider.id === "alibaba-coding-cn"
          ? {
              ...provider,
              defaultModel: "qwen3.8-max",
              supportsModelListing: false,
              models: [
                { id: "qwen3.8-max", supportsTools: true },
                { id: "qwen3.8-flash", supportsTools: true },
              ],
            }
          : provider,
      ),
    };

    const { pushCatalog } = renderStep();
    fireEvent.click(screen.getByRole("tab", { name: /订阅账号登录/ }));

    const select = screen.getByLabelText("推荐默认模型") as HTMLSelectElement;
    fireEvent.change(select, { target: { value: "qwen3.8-flash" } });
    fireEvent.click(screen.getByRole("button", { name: "测试连通" }));
    await waitFor(() => expect(mocks.revealEnv).toHaveBeenCalledTimes(1));

    // Catalog removes qwen3.8-flash, then revealEnv rejects.
    pushCatalog({
      ...BUILTIN_PROVIDER_CATALOG,
      version: "remote-v2",
      providers: BUILTIN_PROVIDER_CATALOG.providers.map((provider) =>
        provider.id === "alibaba-coding-cn"
          ? {
              ...provider,
              defaultModel: "qwen3.7-plus",
              supportsModelListing: false,
              models: [{ id: "qwen3.7-plus", supportsTools: true }],
            }
          : provider,
      ),
    });
    expect(await screen.findByText(/已从最新目录中移除/)).toBeTruthy();

    await act(async () => {
      rejectReveal(new Error("reveal network failure"));
      await Promise.resolve();
      await Promise.resolve();
    });

    // Select the new valid model qwen3.7-plus: button must be enabled (not stuck at "正在测试…").
    fireEvent.change(select, { target: { value: "qwen3.7-plus" } });
    const probeBtn = screen.getByRole("button", { name: "测试连通" }) as HTMLButtonElement;
    expect(probeBtn.disabled).toBe(false);

    mocks.revealEnv.mockResolvedValueOnce({ value: "sk-alibaba-ok" });
    fireEvent.click(probeBtn);
    await waitFor(() =>
      expect(mocks.probeChatCompletions).toHaveBeenCalledWith(
        expect.objectContaining({ model: "qwen3.7-plus" }),
      ),
    );
  });

  it("does not reinstate obsolete removal warning when a superseded setEnv settles after user picks a valid model (P2-3)", async () => {
    let resolveEnv!: (value: { ok: boolean }) => void;
    mocks.setEnv.mockImplementationOnce(
      () =>
        new Promise<{ ok: boolean }>((resolve) => {
          resolveEnv = resolve;
        }),
    );

    mocks.catalog = buildCatalogWithDeepseek("deepseek-v4-flash", [
      "deepseek-v4-flash",
      "deepseek-v4.1-flash",
      "deepseek-v4-pro",
    ]);

    const { pushCatalog, onSaved } = renderStep();
    const select = screen.getByLabelText("3. 默认模型（已自动推荐）") as HTMLSelectElement;
    fireEvent.change(select, { target: { value: "deepseek-v4.1-flash" } });
    fireEvent.change(screen.getByLabelText("2. 粘贴 API Key"), { target: { value: "sk-ds-race-2" } });

    fireEvent.click(screen.getByRole("button", { name: "保存并下一步" }));
    await waitFor(() => expect(mocks.setEnv).toHaveBeenCalledTimes(1));

    // Catalog removes deepseek-v4.1-flash while keeping deepseek-v4-pro.
    pushCatalog(
      buildCatalogWithDeepseek("deepseek-flash", ["deepseek-flash", "deepseek-v4-pro"]),
    );
    expect(await screen.findByText(/已从最新目录中移除/)).toBeTruthy();

    // User immediately selects valid deepseek-v4-pro BEFORE the old setEnv settles.
    fireEvent.change(select, { target: { value: "deepseek-v4-pro" } });
    expect(screen.queryByText(/已从最新目录中移除/)).toBeNull();

    // Now the obsolete setEnv settles.
    await act(async () => {
      resolveEnv({ ok: true });
      await Promise.resolve();
      await Promise.resolve();
    });

    // Must NOT reinstate the removed-model warning onto the valid selection.
    expect(screen.queryByText(/已从最新目录中移除/)).toBeNull();
    expect(mocks.saveConfig).not.toHaveBeenCalled();

    // Next Save on valid deepseek-v4-pro must succeed immediately.
    mocks.setEnv.mockResolvedValueOnce({ ok: true });
    fireEvent.click(screen.getByRole("button", { name: "保存并下一步" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    const patch = mocks.saveConfig.mock.calls[0][0] as { model?: { default?: string } };
    expect(patch.model?.default).toBe("deepseek-v4-pro");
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
    fireEvent.change(screen.getByLabelText("2. 填写 API Key"), {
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

  it("forwards saved preset extra_headers and session_affinity_header on direct onboarding probe (H283b)", async () => {
    mocks.config = {
      providers: {
        deepseek: {
          base_url: "https://api.deepseek.com",
          extra_headers: { "X-Corp-Proxy": "proxy-token-42" },
          session_affinity_header: "X-Session-Affinity",
        },
      },
    };
    mocks.envVars = {
      DEEPSEEK_API_KEY: { is_set: true, redacted_value: "sk-***1234" },
    };
    mocks.revealEnv.mockResolvedValueOnce({ value: "sk-deepseek-saved" });
    mocks.probeChatCompletions.mockResolvedValueOnce({
      ok: true,
      latency_ms: 48,
      model_count: 1,
      sample_models: ["deepseek-chat"],
      status_code: 200,
      error: null,
      error_kind: null,
    });

    renderStep();
    fireEvent.click(screen.getByRole("button", { name: "测试连通" }));

    await waitFor(() => expect(mocks.probeChatCompletions).toHaveBeenCalledTimes(1));
    expect(mocks.probeChatCompletions).toHaveBeenCalledWith({
      apiKey: "sk-deepseek-saved",
      baseUrl: "https://api.deepseek.com",
      model: expect.any(String),
      extraHeaders: {
        "X-Corp-Proxy": "proxy-token-42",
        "X-Session-Affinity": expect.stringMatching(/^hermes-probe-[a-z0-9-]+$/i),
      },
    });
    expect(mocks.probeProvider).not.toHaveBeenCalled();
  });
});
