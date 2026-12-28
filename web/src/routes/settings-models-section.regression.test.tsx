// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createStore, Provider as JotaiProvider } from "jotai";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EnvVarInfo } from "@hermes/protocol";
import { BUILTIN_PROVIDER_CATALOG } from "@/lib/provider-catalog";
import { ConfirmProvider } from "@/lib/use-confirm";
import { activeProfileAtom } from "@/stores/ui";
import { ModelsSection } from "./settings-models-section";

const mocks = vi.hoisted(() => ({
  config: {} as Record<string, unknown>,
  envVars: {} as Record<string, EnvVarInfo>,
  modelInfo: { model: "gemini-4-neon", provider: "gemini", effective_context_length: 1_000_000 },
  saveConfigMutate: vi.fn(),
  saveConfigMutateAsync: vi.fn(),
  revealEnv: vi.fn(),
  probeProvider: vi.fn(),
  probeGemini: vi.fn(),
  probeAnthropic: vi.fn(),
  probeChatCompletions: vi.fn(),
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
  useSetEnv: () => ({ mutate: vi.fn(), mutateAsync: vi.fn() }),
  useDeleteEnv: () => ({ mutate: vi.fn() }),
  useRevealEnv: () => ({ mutateAsync: mocks.revealEnv }),
}));

vi.mock("@/hooks/use-gateway", () => ({
  useGateway: () => ({
    probeProvider: mocks.probeProvider,
    listProviderModels: vi.fn(),
    setRuntimeModel: vi.fn(),
    getModelOptions: vi.fn(),
  }),
}));

vi.mock("@/hooks/use-provider-models", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/hooks/use-provider-models")>(),
  useProviderModels: () => ({}),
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

vi.mock("@/lib/provider-probe", () => ({
  probeGeminiProvider: (...args: unknown[]) => mocks.probeGemini(...args),
  probeAnthropicMessagesProvider: (...args: unknown[]) => mocks.probeAnthropic(...args),
  probeChatCompletionsProvider: (...args: unknown[]) => mocks.probeChatCompletions(...args),
}));

vi.mock("@/lib/transport", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/transport")>(),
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

function renderModels(store = createStore()) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <JotaiProvider store={store}>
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
  mocks.config = {};
  mocks.envVars = {};
  mocks.modelInfo = { model: "gemini-4-neon", provider: "gemini", effective_context_length: 1_000_000 };
  mocks.saveConfigMutate.mockReset();
  mocks.saveConfigMutateAsync.mockReset();
  mocks.revealEnv.mockReset();
  mocks.probeProvider.mockReset();
  mocks.probeGemini.mockReset().mockResolvedValue({
    ok: true,
    latency_ms: 88,
    model_count: 1,
    sample_models: ["gemini-4-neon"],
    status_code: 200,
    error: null,
    error_kind: null,
  });
  mocks.probeAnthropic.mockReset().mockResolvedValue({
    ok: true,
    latency_ms: 92,
    model_count: 1,
    sample_models: ["claude-opus-5-6"],
    status_code: 200,
    error: null,
    error_kind: null,
  });
  mocks.probeChatCompletions.mockReset().mockResolvedValue({
    ok: true,
    latency_ms: 95,
    model_count: 1,
    sample_models: ["qwen3.8-max"],
    status_code: 200,
    error: null,
    error_kind: null,
  });
  mocks.fetchJSON.mockReset().mockResolvedValue({ current: {} });
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("ModelsSection .env probe, modal errors & profile isolation (T1-1 / T1-3)", () => {
  it("reveals .env key before direct-probing Gemini, Anthropic relay, and Coding Plan instead of sending empty key (401)", async () => {
    mocks.envVars = {
      GEMINI_API_KEY: makeEnv("AIza***demo"),
      PACKYCODE_API_KEY: makeEnv("sk-packy***demo"),
      DASHSCOPE_CODING_API_KEY: makeEnv("sk-coding***demo"),
    };
    mocks.revealEnv
      .mockResolvedValueOnce({ value: "AIza-real-gemini-key" })
      .mockResolvedValueOnce({ value: "sk-real-packy-key" })
      .mockResolvedValueOnce({ value: "sk-real-coding-key" });

    renderModels();

    // 1. Gemini direct probe with empty input box must reveal GEMINI_API_KEY.
    fireEvent.click(screen.getByRole("button", { name: "测试连接" }));
    await waitFor(() => expect(mocks.probeGemini).toHaveBeenCalledTimes(1));
    expect(mocks.revealEnv).toHaveBeenCalledWith("GEMINI_API_KEY");
    expect(mocks.probeGemini).toHaveBeenCalledWith(
      expect.objectContaining({ apiKey: "AIza-real-gemini-key" }),
    );

    // 2. Anthropic relay (PackyCode) direct probe with empty input box must reveal PACKYCODE_API_KEY.
    fireEvent.click(document.getElementById("provider-packycode")!);
    fireEvent.click(screen.getByRole("button", { name: "测试连接" }));
    await waitFor(() => expect(mocks.probeAnthropic).toHaveBeenCalledTimes(1));
    expect(mocks.revealEnv).toHaveBeenCalledWith("PACKYCODE_API_KEY");
    expect(mocks.probeAnthropic).toHaveBeenCalledWith(
      expect.objectContaining({ apiKey: "sk-real-packy-key" }),
    );

    // 3. Coding Plan (alibaba-coding-cn) direct probe with empty input box must reveal DASHSCOPE_CODING_API_KEY.
    fireEvent.click(document.getElementById("provider-alibaba-coding-cn")!);
    fireEvent.click(screen.getByRole("button", { name: "测试连接" }));
    await waitFor(() => expect(mocks.probeChatCompletions).toHaveBeenCalledTimes(1));
    expect(mocks.revealEnv).toHaveBeenCalledWith("DASHSCOPE_CODING_API_KEY");
    expect(mocks.probeChatCompletions).toHaveBeenCalledWith(
      expect.objectContaining({ apiKey: "sk-real-coding-key" }),
    );
  });

  it("displays saveConfig errors directly inside the custom provider modal instead of swallowing them", async () => {
    mocks.saveConfigMutate.mockImplementation((_next, options) => {
      options?.onError?.(new Error("HTTP 500: disk full"));
    });

    renderModels();
    fireEvent.click(screen.getByTitle(/添加自定义服务商/));
    const dialog = within(screen.getByRole("dialog", { name: "添加自定义服务商" }));

    fireEvent.change(dialog.getByLabelText("名称"), { target: { value: "MyRelay" } });
    fireEvent.change(dialog.getByLabelText("Base URL"), { target: { value: "https://relay.example/v1" } });
    const modelInput = dialog.getByRole("combobox");
    fireEvent.change(modelInput, { target: { value: "my-model" } });
    fireEvent.keyDown(modelInput, { key: "Enter" });

    fireEvent.click(dialog.getByRole("button", { name: "添加并使用" }));
    expect(await dialog.findByRole("alert")).toBeTruthy();
    expect(dialog.getByRole("alert").textContent).toContain("HTTP 500: disk full");
  });

  it("passes ?profile= on legacyEndpoint query and resets dirty form draft when activeProfile switches", async () => {
    mocks.config = { providers: { stepfun: { base_url: "https://api.stepfun.com/v1" } } };
    mocks.modelInfo = { model: "step-2", provider: "stepfun", effective_context_length: 64000 };

    const store = createStore();
    store.set(activeProfileAtom, "work");
    renderModels(store);

    await waitFor(() => {
      expect(mocks.fetchJSON).toHaveBeenCalledWith(
        "/api/providers/custom-endpoints?profile=work",
        expect.anything(),
      );
    });

    const apiKeyInput = screen.getByLabelText("COMPSHARE_API_KEY") as HTMLInputElement;
    fireEvent.change(apiKeyInput, { target: { value: "sk-unsaved-work-key" } });
    expect(apiKeyInput.value).toBe("sk-unsaved-work-key");

    await act(async () => {
      store.set(activeProfileAtom, "personal");
    });

    await waitFor(() => {
      expect((screen.getByLabelText("COMPSHARE_API_KEY") as HTMLInputElement).value).toBe("");
    });
  });
});
