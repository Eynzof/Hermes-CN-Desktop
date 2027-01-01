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
  envVars: {} as Record<string, EnvVarInfo> | undefined,
  modelInfo: { model: "gemini-4-neon", provider: "gemini", effective_context_length: 1_000_000 },
  saveConfigMutate: vi.fn(),
  saveConfigMutateAsync: vi.fn(),
  setEnvMutateAsync: vi.fn(),
  revealEnv: vi.fn(),
  deleteEnv: vi.fn(),
  listModels: vi.fn(),
  probeProvider: vi.fn(),
  probeGemini: vi.fn(),
  probeAnthropic: vi.fn(),
  probeChatCompletions: vi.fn(),
  probeResponses: vi.fn(),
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

vi.mock("@/lib/provider-probe", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/provider-probe")>();
  return {
    ...actual,
    probeGeminiProvider: (...args: unknown[]) => mocks.probeGemini(...args),
    probeAnthropicMessagesProvider: (...args: unknown[]) => mocks.probeAnthropic(...args),
    probeChatCompletionsProvider: (...args: unknown[]) => mocks.probeChatCompletions(...args),
    probeResponsesProvider: (...args: unknown[]) => mocks.probeResponses(...args),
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
  mocks.probeProvider.mockReset().mockResolvedValue({ ok: true, model_count: 1, sample_models: ["m"] });
  mocks.deleteEnv.mockReset().mockResolvedValue({ ok: true });
  mocks.listModels.mockReset().mockResolvedValue({ ok: true, models: ["m"] });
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
  mocks.probeResponses.mockReset().mockResolvedValue({
    ok: true,
    latency_ms: 95,
    model_count: 1,
    sample_models: ["gpt-6.3-astra"],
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
    expect(dialog.getByRole("alert").textContent).toContain("添加服务商失败：服务暂时不可用，请稍后重试");
    expect(dialog.getByRole("alert").textContent).not.toContain("HTTP 500: disk full");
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

it("keeps the custom provider draft through an outside click and IME Escape", async () => {
  renderModels();
  fireEvent.click(screen.getByTitle(/添加自定义服务商/));
  const name = screen.getByRole("dialog", { name: "添加自定义服务商" }).querySelector<HTMLInputElement>('input[aria-label="名称"]')!;
  fireEvent.change(name, { target: { value: "Relay" } });
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); });
  fireEvent.pointerDown(document.body, { pointerType: "mouse", button: 0 });
  fireEvent.click(document.body);
  expect(name.isConnected).toBe(true);
  fireEvent.keyDown(name, { key: "Escape", isComposing: true, keyCode: 229 });
  expect(name.isConnected).toBe(true);
  expect(name.value).toBe("Relay");
  fireEvent.click(within(screen.getByRole("dialog", { name: "添加自定义服务商" })).getByRole("button", { name: "取消" }));
  expect(screen.queryByRole("dialog", { name: "添加自定义服务商" })).toBeNull();
});

describe("provider credential persistence", () => {
  const url = "https://relay.example/v1";
  const legacy = { name: "relay", base_url: url, model: "m", api_key: "old-inline" };
  const key = "HERMES_CUSTOM_RELAY_API_KEY";

  it("moves only the submitted providers block into .env before writing the active model", async () => {
    mocks.config = {
      providers: { gemini: { api_key: "old-gemini" }, "custom:relay": legacy },
      custom_providers: [{ ...legacy, name: "untouched" }],
      auxiliary: { vision: { api_key: "unrelated" } },
      model: { provider: "gemini", api_key: "old-gemini" },
    };
    renderModels();
    fireEvent.change(screen.getByLabelText("GEMINI_API_KEY"), { target: { value: "replacement" } });
    fireEvent.click(screen.getByRole("button", { name: "保存配置" }));
    await waitFor(() => expect(mocks.saveConfigMutateAsync).toHaveBeenCalledOnce());
    expect(mocks.setEnvMutateAsync).toHaveBeenCalledWith({ key: "GEMINI_API_KEY", value: "replacement" });
    expect(mocks.setEnvMutateAsync).toHaveBeenCalledWith({ key, value: "old-inline" });
    const patch = mocks.saveConfigMutateAsync.mock.calls[0][0];
    expect(patch).toMatchObject({
      providers: { gemini: { key_env: "GEMINI_API_KEY" }, "custom:relay": { key_env: key } },
      model: { api_key: null, key_env: "GEMINI_API_KEY" },
    });
    expect(JSON.stringify(patch)).not.toMatch(/old-inline|old-gemini|replacement|untouched|unrelated/);
  });

  it("aborts the config PUT if any sibling migration fails", async () => {
    mocks.config = { providers: { "custom:relay": legacy } };
    mocks.setEnvMutateAsync.mockResolvedValueOnce({ ok: true }).mockRejectedValueOnce(new Error("env failure"));
    renderModels();
    fireEvent.change(screen.getByLabelText("GEMINI_API_KEY"), { target: { value: "replacement" } });
    fireEvent.click(screen.getByRole("button", { name: "保存配置" }));
    expect(await screen.findByText(/保存模型配置失败/)).toBeTruthy();
    expect(screen.queryByText(/env failure/)).toBeNull();
    expect(mocks.saveConfigMutateAsync).not.toHaveBeenCalled();
  });

  it("allocates a free custom key and does not send the draft secret in the config payload", async () => {
    mocks.envVars = { HERMES_CUSTOM_RELAY_EXAMPLE_API_KEY: makeEnv() };
    renderModels();
    fireEvent.click(screen.getByTitle(/添加自定义服务商/));
    const dialog = within(screen.getByRole("dialog", { name: "添加自定义服务商" }));
    fireEvent.change(dialog.getByLabelText("名称"), { target: { value: "Friendly name" } });
    fireEvent.change(dialog.getByLabelText("Base URL"), { target: { value: url } });
    fireEvent.change(dialog.getByLabelText("API Key"), { target: { value: "new-custom" } });
    fireEvent.change(dialog.getByRole("combobox"), { target: { value: "m" } });
    fireEvent.keyDown(dialog.getByRole("combobox"), { key: "Enter" });
    fireEvent.click(dialog.getByRole("button", { name: "添加并使用" }));
    await waitFor(() => expect(mocks.saveConfigMutate).toHaveBeenCalledOnce());
    const patch = mocks.saveConfigMutate.mock.calls[0][0];
    const name = patch.providers["custom:relay-example"].key_env;
    expect(name).toMatch(/^HERMES_CUSTOM_RELAY_EXAMPLE_2_API_KEY$/);
    expect(mocks.setEnvMutateAsync).toHaveBeenCalledWith({ key: name, value: "new-custom" });
    expect(patch.model).toMatchObject({ provider: "custom:relay-example", key_env: name, api_key: null });
    expect(JSON.stringify(patch)).not.toContain("new-custom");
  });

  it("uses a saved key for custom probes and lists, and never sends it to a changed URL", async () => {
    mocks.config = { custom_providers: [{ ...legacy, api_key: undefined, api_key_env: key }] };
    mocks.modelInfo = { ...mocks.modelInfo, provider: "custom:relay", model: "m" };
    mocks.envVars = { [key]: makeEnv() };
    mocks.revealEnv.mockResolvedValue({ value: "scoped-key" });
    renderModels();
    fireEvent.click(screen.getByRole("button", { name: "测试连接" }));
    await waitFor(() => expect(mocks.probeProvider).toHaveBeenCalledWith(
      expect.objectContaining({ base_url: url, api_key: "scoped-key" })));
    fireEvent.click(screen.getByTitle(`从 ${url}/models 获取`));
    await waitFor(() => expect(mocks.listModels).toHaveBeenCalledWith(
      expect.objectContaining({ base_url: url, api_key: "scoped-key" })));
    fireEvent.change(screen.getByLabelText("Base URL"), { target: { value: "https://other.test" } });
    fireEvent.click(screen.getByRole("button", { name: "测试连接" }));
    fireEvent.click(screen.getByTitle("从 https://other.test/models 获取"));
    await waitFor(() => expect(mocks.listModels).toHaveBeenLastCalledWith(
      expect.objectContaining({ base_url: "https://other.test", api_key: undefined })));
    expect(mocks.probeProvider).toHaveBeenCalledOnce();
    expect(mocks.revealEnv).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole("button", { name: "保存配置" }));
    await act(async () => {});
    expect(mocks.saveConfigMutateAsync).not.toHaveBeenCalled();
  });

  it("clears an exclusive legacy key and the active model's merged credential fields", async () => {
    mocks.config = { custom_providers: [{ ...legacy, api_key_env: key }], model: "m" };
    mocks.modelInfo = { ...mocks.modelInfo, provider: "custom:relay", model: "m" };
    mocks.envVars = { [key]: makeEnv() };
    renderModels();
    fireEvent.click(screen.getByRole("button", { name: "清除已保存密钥" }));
    fireEvent.click(await screen.findByRole("button", { name: "确认清除" }));
    await waitFor(() => expect(mocks.deleteEnv).toHaveBeenCalledWith(key));
    const patch = mocks.saveConfigMutateAsync.mock.calls[0][0];
    expect(patch.custom_providers).toEqual([{ name: "relay", base_url: url, model: "m" }]);
    expect(patch.model).toMatchObject({ api_key: null, key_env: null, api_key_env: null });
    expect(mocks.saveConfigMutateAsync.mock.invocationCallOrder[0]).toBeLessThan(mocks.deleteEnv.mock.invocationCallOrder[0]);
  });
});

describe("provider request and credential boundaries", () => {
  it("allows Coding Plan list refresh at a draft LAN HTTP endpoint only with a new key", async () => {
    mocks.envVars = { GLM_CODING_API_KEY: makeEnv() };
    renderModels();
    fireEvent.click(document.getElementById("provider-zai-coding-cn")!);
    const baseUrl = "http://192.168.1.10:11434/v1";
    fireEvent.change(screen.getByLabelText("Base URL"), { target: { value: baseUrl } });
    const refresh = screen.getByRole("button", { name: "刷新模型列表" }) as HTMLButtonElement;
    expect(refresh.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("GLM_CODING_API_KEY"), { target: { value: "draft-key" } });
    expect(refresh.disabled).toBe(false);
    fireEvent.click(refresh);
    await waitFor(() => expect(mocks.listModels).toHaveBeenCalledWith(expect.objectContaining({
      provider: "custom-draft", base_url: baseUrl, api_key: "draft-key",
    })));
    expect(mocks.revealEnv).not.toHaveBeenCalled();
  });

  it.each(["http://relay.local/v1", "http://127.0.0.1:9999/v1"])(
    "does not let Core inject the builtin key when probing %s", async baseUrl => {
      mocks.envVars = { DEEPSEEK_API_KEY: makeEnv() };
      mocks.modelInfo = { ...mocks.modelInfo, provider: "deepseek", model: "deepseek-flash" };
      renderModels();
      fireEvent.change(screen.getByLabelText("Base URL"), { target: { value: baseUrl } });
      fireEvent.click(screen.getByRole("button", { name: "测试连接" }));
      await waitFor(() => expect(mocks.probeProvider).toHaveBeenCalledOnce());
      expect(mocks.probeProvider).toHaveBeenCalledWith(expect.objectContaining({
        provider: "custom-draft", base_url: baseUrl, api_key: undefined,
      }));
      expect(mocks.revealEnv).not.toHaveBeenCalled();
    },
  );

  it("does not submit either PUT while env metadata is unavailable", async () => {
    mocks.envVars = undefined;
    mocks.config = { providers: { deepseek: { api_key: "old" } } };
    renderModels();
    fireEvent.change(screen.getByLabelText("GEMINI_API_KEY"), { target: { value: "new" } });
    fireEvent.click(screen.getByRole("button", { name: "保存配置" }));
    await act(async () => {});
    expect(mocks.setEnvMutateAsync).not.toHaveBeenCalled();
    expect(mocks.saveConfigMutateAsync).not.toHaveBeenCalled();
    expect(screen.getByText(/环境变量尚未读取成功/)).toBeTruthy();
  });

  it("clears the active bare custom route, model binding and exclusive environment variable together", async () => {
    const key = "HERMES_CUSTOM_RELAY_API_KEY";
    const relay = { base_url: "https://relay.test/v1", model: "m" };
    mocks.modelInfo = { ...mocks.modelInfo, provider: "relay", model: "m" };
    mocks.config = { providers: { relay: { ...relay, key_env: key } }, model: { provider: "relay", key_env: key } };
    mocks.envVars = { [key]: makeEnv() };
    renderModels();
    expect((screen.getByLabelText("Base URL") as HTMLInputElement).value).toBe(relay.base_url);
    fireEvent.click(screen.getByRole("button", { name: "清除已保存密钥" }));
    fireEvent.click(await screen.findByRole("button", { name: "确认清除" }));
    await waitFor(() => expect(mocks.saveConfigMutateAsync).toHaveBeenCalledOnce());
    expect(mocks.saveConfigMutateAsync.mock.calls[0][0]).toEqual({
      providers: { relay }, model: { api_key: null, api_key_env: null, key_env: null },
    });
    expect(mocks.deleteEnv).toHaveBeenCalledWith(key);
  });
});

describe("CommandCode & extra_headers probe passthrough and save preservation (H283b)", () => {
  it("routes saved CommandCode custom providers through direct probe across chat_completions, anthropic_messages, and codex_responses", async () => {
    const key = "HERMES_CUSTOM_COMMANDCODE_API_KEY";
    const baseUrl = "https://api.commandcode.ai/provider/v1";
    mocks.envVars = { [key]: makeEnv() };
    mocks.revealEnv.mockResolvedValue({ value: "cc-secret-key" });
    mocks.probeChatCompletions.mockResolvedValue({
      ok: true,
      latency_ms: 42,
      model_count: 1,
      sample_models: ["gpt-5.5"],
      status_code: 200,
      error: null,
      error_kind: null,
    });

    // 1. chat_completions
    mocks.config = {
      providers: {
        "custom:commandcode": {
          name: "CommandCode Chat",
          base_url: baseUrl,
          api_mode: "chat_completions",
          model: "gpt-5.5",
          key_env: key,
        },
      },
    };
    mocks.modelInfo = { ...mocks.modelInfo, provider: "custom:commandcode", model: "gpt-5.5" };
    const view1 = renderModels();
    fireEvent.click(screen.getByRole("button", { name: "测试连接" }));
    await waitFor(() => expect(mocks.probeChatCompletions).toHaveBeenCalledWith({
      apiKey: "cc-secret-key",
      baseUrl,
      model: "gpt-5.5",
      extraHeaders: undefined,
    }));
    expect(mocks.probeProvider).not.toHaveBeenCalled();
    view1.unmount();

    // 2. anthropic_messages
    mocks.config = {
      providers: {
        "custom:commandcode": {
          name: "CommandCode Claude",
          base_url: baseUrl,
          api_mode: "anthropic_messages",
          model: "claude-opus-5-6",
          key_env: key,
        },
      },
    };
    mocks.modelInfo = { ...mocks.modelInfo, provider: "custom:commandcode", model: "claude-opus-5-6" };
    const view2 = renderModels();
    fireEvent.click(screen.getByRole("button", { name: "测试连接" }));
    await waitFor(() => expect(mocks.probeAnthropic).toHaveBeenCalledWith({
      apiKey: "cc-secret-key",
      baseUrl,
      model: "claude-opus-5-6",
      extraHeaders: undefined,
    }));
    view2.unmount();

    // 3. codex_responses
    mocks.config = {
      providers: {
        "custom:commandcode": {
          name: "CommandCode Responses",
          base_url: baseUrl,
          api_mode: "codex_responses",
          model: "gpt-6.3-astra",
          key_env: key,
        },
      },
    };
    mocks.modelInfo = { ...mocks.modelInfo, provider: "custom:commandcode", model: "gpt-6.3-astra" };
    renderModels();
    fireEvent.click(screen.getByRole("button", { name: "测试连接" }));
    await waitFor(() => expect(mocks.probeResponses).toHaveBeenCalledWith({
      apiKey: "cc-secret-key",
      baseUrl,
      model: "gpt-6.3-astra",
      extraHeaders: undefined,
    }));
    expect(mocks.probeProvider).not.toHaveBeenCalled();
  });

  it("forwards extra_headers and ephemeral session_affinity_header for saved custom relays, and never sends them after URL edit", async () => {
    const key = "HERMES_CUSTOM_RELAY_API_KEY";
    const url = "https://third-party-relay.example.com/v1";
    mocks.config = {
      custom_providers: [
        {
          name: "relay",
          base_url: url,
          model: "claude-sonnet-5",
          api_mode: "chat_completions",
          key_env: key,
          extra_headers: { "X-Gateway-Token": "gw-secret-123" },
          session_affinity_header: "CommandCode-Session-Id",
        },
      ],
    };
    mocks.modelInfo = { ...mocks.modelInfo, provider: "custom:relay", model: "claude-sonnet-5" };
    mocks.envVars = { [key]: makeEnv() };
    mocks.revealEnv.mockResolvedValue({ value: "relay-key" });
    mocks.probeChatCompletions.mockResolvedValue({
      ok: true,
      latency_ms: 55,
      model_count: 1,
      sample_models: ["claude-sonnet-5"],
      status_code: 200,
      error: null,
      error_kind: null,
    });

    renderModels();
    fireEvent.click(screen.getByRole("button", { name: "测试连接" }));
    await waitFor(() => expect(mocks.probeChatCompletions).toHaveBeenCalledTimes(1));
    expect(mocks.probeChatCompletions).toHaveBeenCalledWith({
      apiKey: "relay-key",
      baseUrl: url,
      model: "claude-sonnet-5",
      extraHeaders: {
        "X-Gateway-Token": "gw-secret-123",
        "CommandCode-Session-Id": expect.stringMatching(/^hermes-probe-[a-z0-9-]+$/i),
      },
    });
    expect(mocks.probeProvider).not.toHaveBeenCalled();

    // Changing Base URL must NOT forward the old endpoint's extra_headers to the new origin.
    fireEvent.change(screen.getByLabelText("Base URL"), { target: { value: "https://api.commandcode.ai/provider/v1" } });
    fireEvent.change(screen.getByLabelText("API Key"), { target: { value: "new-cc-key" } });
    fireEvent.click(screen.getByRole("button", { name: "测试连接" }));
    await waitFor(() => expect(mocks.probeChatCompletions).toHaveBeenCalledTimes(2));
    expect(mocks.probeChatCompletions).toHaveBeenLastCalledWith({
      apiKey: "new-cc-key",
      baseUrl: "https://api.commandcode.ai/provider/v1",
      model: "claude-sonnet-5",
      extraHeaders: undefined,
    });
  });

  it("preserves hand-written extra_headers and session_affinity_header when saving a custom provider", async () => {
    const key = "HERMES_CUSTOM_RELAY_API_KEY";
    const url = "https://relay.example.com/v1";
    mocks.config = {
      providers: {
        "custom:relay": {
          name: "My Relay",
          base_url: url,
          api_mode: "anthropic_messages",
          model: "claude-sonnet-5",
          key_env: key,
          extra_headers: { "X-Team": "core", "CF-Access-Client-Id": "id-1" },
          session_affinity_header: "CommandCode-Session-Id",
        },
      },
    };
    mocks.modelInfo = { ...mocks.modelInfo, provider: "custom:relay", model: "claude-sonnet-5" };
    mocks.envVars = { [key]: makeEnv() };

    renderModels();
    fireEvent.change(screen.getByLabelText("API Key"), { target: { value: "rotated-key" } });
    fireEvent.click(screen.getByRole("button", { name: "保存配置" }));
    await waitFor(() => expect(mocks.saveConfigMutateAsync).toHaveBeenCalledOnce());

    const patch = mocks.saveConfigMutateAsync.mock.calls[0][0] as {
      providers: Record<string, Record<string, unknown>>;
    };
    expect(patch.providers["custom:relay"]).toMatchObject({
      base_url: url,
      extra_headers: { "X-Team": "core", "CF-Access-Client-Id": "id-1" },
      session_affinity_header: "CommandCode-Session-Id",
    });
  });
});
