// @vitest-environment jsdom
import { useLayoutEffect } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createStore, Provider as JotaiProvider, useAtomValue } from "jotai";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EnvVarInfo } from "@hermes/protocol";
import { BUILTIN_PROVIDER_CATALOG } from "@/lib/provider-catalog";
import { advanceProfileSwitchGeneration, __resetSessionProfilesForTests } from "@/lib/session-profile";
import { ConfirmProvider } from "@/lib/use-confirm";
import { activeProfileAtom } from "@/stores/ui";
import { ModelsSection } from "./settings-models-section";

const mocks = vi.hoisted(() => ({
  config: {} as Record<string, unknown>,
  envVars: {} as Record<string, EnvVarInfo>,
  modelInfo: { model: "gemini-4-neon", provider: "gemini", effective_context_length: 1_000_000 },
  saveConfigMutate: vi.fn(),
  saveConfigMutateAsync: vi.fn(),
  setEnvMutateAsync: vi.fn(),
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
  useSetEnv: () => ({ mutate: vi.fn(), mutateAsync: mocks.setEnvMutateAsync }),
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

vi.mock("@/lib/provider-probe", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/provider-probe")>();
  return {
    ...actual,
    probeGeminiProvider: (...args: unknown[]) => mocks.probeGemini(...args),
    probeAnthropicMessagesProvider: (...args: unknown[]) => mocks.probeAnthropic(...args),
    probeChatCompletionsProvider: (...args: unknown[]) => mocks.probeChatCompletions(...args),
  };
});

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
  mocks.saveConfigMutateAsync.mockReset().mockResolvedValue({ ok: true });
  mocks.setEnvMutateAsync.mockReset().mockResolvedValue({ ok: true });
  mocks.revealEnv.mockReset();
  __resetSessionProfilesForTests();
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
  delete window.hermesDesktop;
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("ModelsSection .env probe, modal errors & profile isolation (T1-1 / T1-3)", () => {
  it("checks a draft before saving and discards results on protocol changes", async () => {
    const externalRequest = vi.fn().mockResolvedValue({
      ok: false, status: 401, headers: { "x-request-id": "req_draft97" }, body: "untrusted error",
    });
    window.hermesDesktop = { windowType: "tauri", request: vi.fn(), externalRequest };
    renderModels();
    fireEvent.click(screen.getByTitle(/添加自定义服务商/));
    const dialog = within(screen.getByRole("dialog", { name: "添加自定义服务商" }));
    fireEvent.change(dialog.getByLabelText("Base URL"), { target: { value: "https://relay.test/v1" } });
    fireEvent.change(dialog.getByLabelText("API Key"), { target: { value: "sk-draft" } });
    fireEvent.change(dialog.getByRole("combobox"), { target: { value: "my-model" } });
    fireEvent.keyDown(dialog.getByRole("combobox"), { key: "Enter" });
    fireEvent.click(dialog.getByRole("button", { name: "开始诊断" }));
    expect(await dialog.findByText("req_draft97")).toBeTruthy();
    expect(dialog.queryByText(/untrusted error/)).toBeNull();
    fireEvent.click(dialog.getByRole("radio", { name: /Anthropic/ }));
    expect(dialog.queryByText("req_draft97")).toBeNull();
    expect(mocks.saveConfigMutate).not.toHaveBeenCalled();
    expect(mocks.revealEnv).not.toHaveBeenCalled();
  });

  it("diagnoses the selected Gemini endpoint with its saved key and invalidates both probes when edited", async () => {
    mocks.envVars = { GEMINI_API_KEY: makeEnv() };
    mocks.revealEnv.mockResolvedValue({ value: "AIza-real-key" });
    const externalRequest = vi.fn().mockResolvedValue({
      ok: false, status: 401, headers: { "x-request-id": "req_gemini123" }, body: "private error",
    });
    window.hermesDesktop = { windowType: "tauri", request: vi.fn(), externalRequest };
    renderModels();
    fireEvent.click(screen.getByRole("button", { name: "测试连接" }));
    expect(await screen.findByText(/连接成功/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "开始诊断" }));
    expect(await screen.findByText("req_gemini123")).toBeTruthy();
    expect(externalRequest).toHaveBeenCalledWith(expect.objectContaining({
      path: "https://generativelanguage.googleapis.com/v1beta/models",
      headers: expect.objectContaining({ "x-goog-api-key": "AIza-real-key" }),
    }));
    fireEvent.change(screen.getByLabelText("Base URL"), { target: { value: "https://new.test/v1" } });
    expect(screen.queryByText("req_gemini123")).toBeNull();
    expect(screen.queryByText(/连接成功/)).toBeNull();
    expect((screen.getByRole("button", { name: "开始诊断" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("does not finish an old quick test when the address changed while revealing the key", async () => {
    mocks.envVars = { GEMINI_API_KEY: makeEnv() };
    let resolve!: (result: { value: string }) => void;
    mocks.revealEnv.mockReturnValueOnce(new Promise(r => { resolve = r; }));
    renderModels();
    fireEvent.click(screen.getByRole("button", { name: "测试连接" }));
    fireEvent.change(screen.getByLabelText("Base URL"), { target: { value: "https://other.test" } });
    await act(async () => { resolve({ value: "old-key" }); });
    expect(mocks.probeGemini).not.toHaveBeenCalled();
  });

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

    const layoutInputsOnPersonal: string[] = [];
    let rootEl!: HTMLElement;
    function LayoutCommitObserver() {
      const active = useAtomValue(activeProfileAtom);
      useLayoutEffect(() => {
        if (active === "personal") {
          const input = rootEl.querySelector('input[aria-label="COMPSHARE_API_KEY"]') as HTMLInputElement | null;
          layoutInputsOnPersonal.push(input?.value ?? "");
        }
      }, [active]);
      return null;
    }

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = render(
      <JotaiProvider store={store}>
        <QueryClientProvider client={qc}>
          <MemoryRouter initialEntries={["/models"]}>
            <ConfirmProvider>
              <ModelsSection />
              <LayoutCommitObserver />
            </ConfirmProvider>
          </MemoryRouter>
        </QueryClientProvider>
      </JotaiProvider>,
    );
    rootEl = container;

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

    // First committed frame of personal profile (inside useLayoutEffect before passive useEffect)
    // must already be empty with ZERO work-profile draft leakage.
    expect(layoutInputsOnPersonal.length).toBeGreaterThan(0);
    expect(layoutInputsOnPersonal[0]).toBe("");
  });

  it("aborts follow-up saveConfig when activeProfile switches while setEnv is still pending (P0-1)", async () => {
    let resolveSetEnv!: (val: { ok: boolean }) => void;
    mocks.setEnvMutateAsync.mockImplementationOnce(
      () => new Promise<{ ok: boolean }>((resolve) => { resolveSetEnv = resolve; }),
    );
    const store = createStore();
    store.set(activeProfileAtom, "profile-a");
    renderModels(store);

    fireEvent.change(screen.getByLabelText("GEMINI_API_KEY"), { target: { value: "AIza-profile-a-secret" } });
    fireEvent.click(screen.getByRole("button", { name: "保存配置" }));
    await waitFor(() => expect(mocks.setEnvMutateAsync).toHaveBeenCalledTimes(1));

    // Switch to Profile B while Profile A's setEnv is pending.
    await act(async () => {
      advanceProfileSwitchGeneration();
      store.set(activeProfileAtom, "profile-b");
    });
    await act(async () => {
      resolveSetEnv({ ok: true });
      await Promise.resolve();
      await Promise.resolve();
    });

    // Profile A's config write must be aborted — never leaked into Profile B.
    expect(mocks.saveConfigMutateAsync).not.toHaveBeenCalled();
  });

  it("redacts reflected .env API keys from 401 probe errors before rendering to DOM (P1-4)", async () => {
    mocks.envVars = {
      GEMINI_API_KEY: makeEnv("AIza***demo"),
    };
    mocks.revealEnv.mockResolvedValueOnce({ value: "AIza-super-secret-env-key" });
    mocks.probeGemini.mockResolvedValueOnce({
      ok: false,
      latency_ms: 45,
      model_count: 0,
      sample_models: [],
      status_code: 401,
      error: "HTTP 401: invalid api key AIza-super-secret-env-key for generativelanguage",
      error_kind: "auth",
    });

    renderModels();
    fireEvent.click(screen.getByRole("button", { name: "测试连接" }));

    expect(await screen.findByText(/API Key 无效或没有权限.*401/)).toBeTruthy();
    expect(document.body.textContent).not.toContain("invalid api key");
    expect(document.body.textContent).not.toContain("AIza-super-secret-env-key");
  });

  it("disables probing with old .env credential after modifying Gemini Base URL until a new API Key is entered (P2-9)", async () => {
    mocks.envVars = {
      GEMINI_API_KEY: makeEnv("AIza***demo"),
    };
    renderModels();

    const probeBtn = screen.getByRole("button", { name: "测试连接" }) as HTMLButtonElement;
    expect(probeBtn.disabled).toBe(false);

    // Edit Base URL to a custom endpoint without entering a new API Key.
    fireEvent.change(screen.getByLabelText("Base URL"), {
      target: { value: "https://custom-gemini-proxy.example/v1beta" },
    });
    expect(probeBtn.disabled).toBe(true);
    fireEvent.click(probeBtn);
    expect(mocks.revealEnv).not.toHaveBeenCalled();
    expect(mocks.probeGemini).not.toHaveBeenCalled();

    // Entering a new API Key for the modified Base URL re-enables probing with the new key only.
    fireEvent.change(screen.getByLabelText("GEMINI_API_KEY"), {
      target: { value: "AIza-new-endpoint-key" },
    });
    expect(probeBtn.disabled).toBe(false);
    fireEvent.click(probeBtn);
    await waitFor(() => expect(mocks.probeGemini).toHaveBeenCalledTimes(1));
    expect(mocks.revealEnv).not.toHaveBeenCalled();
    expect(mocks.probeGemini).toHaveBeenCalledWith(
      expect.objectContaining({
        apiKey: "AIza-new-endpoint-key",
        baseUrl: "https://custom-gemini-proxy.example/v1beta",
      }),
    );
  });
});
