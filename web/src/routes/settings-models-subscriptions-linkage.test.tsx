// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createStore, Provider as JotaiProvider } from "jotai";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EnvVarInfo, ModelOptionsResult, OAuthProvider } from "@hermes/protocol";
import { BUILTIN_PROVIDER_CATALOG, type ProviderPreset } from "@/lib/provider-catalog";
import {
  __resetSessionProfilesForTests,
  advanceProfileSwitchGeneration,
} from "@/lib/session-profile";
import { buildSubscriptionDefaultModelPatch } from "@/lib/subscription-providers";
import { activeProfileAtom } from "@/stores/ui";
import { ConfirmProvider } from "@/lib/use-confirm";
import { ModelsSection } from "./settings-models-section";

const mocks = vi.hoisted(() => ({
  activeProfile: "default",
  config: {} as Record<string, unknown>,
  envVars: {} as Record<string, EnvVarInfo>,
  modelInfo: { model: "deepseek-flash", provider: "deepseek", effective_context_length: 1_048_576 } as {
    model: string;
    provider: string;
    effective_context_length: number;
  } | undefined,
  oauthProviders: [] as OAuthProvider[],
  extraCatalogProviders: [] as ProviderPreset[],
  modelOptions: { providers: [] } as ModelOptionsResult,
  saveConfigMutate: vi.fn(),
  saveConfigMutateAsync: vi.fn(),
  setRuntimeModel: vi.fn(),
  getModelOptions: vi.fn(),
  fetchJSON: vi.fn(),
}));

vi.mock("@/hooks/use-profiles", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/use-profiles")>()),
  useActiveProfileName: () => mocks.activeProfile,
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
  useSetEnv: () => ({ mutate: vi.fn(), mutateAsync: vi.fn().mockResolvedValue({ ok: true }) }),
  useDeleteEnv: () => ({ mutate: vi.fn(), mutateAsync: vi.fn().mockResolvedValue({ ok: true }) }),
  useRevealEnv: () => ({ mutateAsync: vi.fn() }),
}));

vi.mock("@/hooks/use-gateway", () => ({
  useGateway: () => ({
    probeProvider: vi.fn(),
    listProviderModels: vi.fn(),
    setRuntimeModel: mocks.setRuntimeModel,
    getModelOptions: mocks.getModelOptions,
  }),
}));

vi.mock("@/hooks/use-provider-catalog", () => ({
  useProviderCatalog: () => ({
    catalog: {
      ...BUILTIN_PROVIDER_CATALOG,
      providers: [...BUILTIN_PROVIDER_CATALOG.providers, ...mocks.extraCatalogProviders],
    },
    message: "",
    refresh: vi.fn(),
  }),
}));

vi.mock("@/hooks/use-oauth-providers", () => ({
  useOAuthProviders: () => ({ data: mocks.oauthProviders, isLoading: false }),
  useDisconnectOAuth: () => ({}),
}));

vi.mock("@/hooks/use-moa-config", () => ({ useMoaConfig: () => ({}) }));
vi.mock("@/components/onboarding/local-discovery-card", () => ({ LocalDiscoveryCard: () => null }));
vi.mock("./settings-oauth-section", () => ({ OAuthProvidersSection: () => null }));

vi.mock("@/lib/transport", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/transport")>()),
  fetchJSON: (...args: unknown[]) => mocks.fetchJSON(...args),
}));

function renderModelsAt(initialEntry = "/models", store = createStore()) {
  store.set(activeProfileAtom, mocks.activeProfile);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const renderTree = () => (
    <JotaiProvider store={store}>
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={[initialEntry]}>
          <ConfirmProvider>
            <Routes>
              <Route path="/models" element={<ModelsSection />} />
              <Route path="/subscriptions" element={<div data-testid="subscriptions-page">账号订阅</div>} />
            </Routes>
          </ConfirmProvider>
        </MemoryRouter>
      </QueryClientProvider>
    </JotaiProvider>
  );
  const view = render(renderTree());
  return { ...view, store, qc, rerenderApp: () => view.rerender(renderTree()) };
}

beforeEach(() => {
  __resetSessionProfilesForTests();
  mocks.activeProfile = "default";
  mocks.config = { model: { provider: "deepseek", default: "deepseek-flash" } };
  mocks.envVars = {};
  mocks.modelInfo = { model: "deepseek-flash", provider: "deepseek", effective_context_length: 1_048_576 };
  mocks.extraCatalogProviders = [];
  mocks.oauthProviders = [
    {
      id: "openai-codex",
      name: "ChatGPT or Codex",
      flow: "device_code",
      status: { logged_in: false },
    },
    {
      id: "google-ai-ultra",
      name: "Google AI Ultra",
      flow: "pkce",
      disconnectable: true,
      status: {
        logged_in: true,
        account_email: "ultra@example.com",
        account_tier: "Ultra",
        has_refresh_token: true,
      },
    },
    {
      id: "nous",
      name: "Nous Portal",
      flow: "device_code",
      disconnectable: true,
      status: { logged_in: true, account_email: "nous@example.com" },
    },
  ];
  mocks.modelOptions = {
    provider: "deepseek",
    model: "deepseek-flash",
    providers: [
      {
        slug: "google-ai-ultra",
        name: "Google AI Ultra",
        authenticated: true,
        models: ["gemini-4-neon", "gemini-4-hydrogen", "gemini-4-carbon"],
      },
      {
        slug: "nous",
        name: "Nous Portal",
        authenticated: true,
        models: ["hermes-4-70b"],
      },
    ],
  };
  mocks.saveConfigMutate.mockReset();
  mocks.saveConfigMutateAsync.mockReset().mockResolvedValue({ ok: true });
  mocks.setRuntimeModel.mockReset().mockResolvedValue({});
  mocks.getModelOptions.mockReset().mockImplementation(async () => mocks.modelOptions);
  mocks.fetchJSON.mockReset().mockImplementation(async (url: string) => {
    if (url.includes("/api/providers/oauth")) {
      return { providers: mocks.oauthProviders };
    }
    if (url.includes("/api/model/options")) {
      return mocks.modelOptions;
    }
    return { current: {} };
  });
  Object.defineProperty(Element.prototype, "scrollIntoView", { configurable: true, value: vi.fn() });
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
});

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(Element.prototype, "scrollIntoView");
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("H266: /models 账号订阅分组、去重、深链、设为默认与无 API Key 测试连接", () => {
  it("renders 账号订阅 filter pill and group with connected-first order and deduplicates overlapping catalog IDs", async () => {
    // Inject a duplicate catalog provider sharing ID 'nous' to verify dedup
    mocks.extraCatalogProviders = [
      {
        id: "nous",
        name: "Nous Portal (Catalog Dup)",
        vendor: "Nous",
        region: "global",
        baseUrl: "https://inference-api.nousresearch.com/v1",
        apiMode: "chat_completions",
        transport: "openai_chat",
        apiKeyLabel: "NOUS_API_KEY",
        defaultModel: "hermes-4-70b",
        models: [{ id: "hermes-4-70b" }],
      },
    ];

    renderModelsAt("/models");

    const filterGroup = screen.getByRole("group", { name: "按服务商分组筛选" });
    const subPill = within(filterGroup).getByRole("button", { name: /账号订阅/ });
    expect(subPill.textContent).toContain("3");

    // Filter to 账号订阅 and verify connected cards sort ahead of logged-out cards
    fireEvent.click(subPill);
    expect(subPill.getAttribute("data-active")).toBe("true");

    const subGroup = screen.getByTestId("models-subscription-group");
    const cards = within(subGroup).getAllByRole("button");
    expect(cards.map((el) => el.id)).toEqual([
      "provider-google-ai-ultra",
      "provider-nous",
      "provider-openai-codex",
    ]);
    expect(cards[0]!.textContent).toContain("已连接");
    expect(cards[2]!.textContent).toContain("未登录");

    // Switch back to 全部 -> 'provider-nous' appears strictly once (deduplicated)
    fireEvent.click(within(filterGroup).getByRole("button", { name: /全部/ }));
    expect(document.querySelectorAll("#provider-nous")).toHaveLength(1);
  });

  it("deep-links via /models?provider=google-ai-ultra to subscription detail without API key input, sets gemini-4-hydrogen as default, and runs live connection test", async () => {
    renderModelsAt("/models?provider=google-ai-ultra");

    const detailPanel = await screen.findByTestId("models-subscription-detail");
    expect(document.getElementById("provider-google-ai-ultra")?.getAttribute("data-active")).toBe("true");
    // Must NEVER ask for an API Key
    expect(within(detailPanel).queryByLabelText(/API Key/i)).toBeNull();
    expect(within(detailPanel).queryByPlaceholderText(/粘贴 API Key/)).toBeNull();

    // Link back to /subscriptions#provider-google-ai-ultra
    const manageLink = within(detailPanel).getByRole("link", { name: /管理订阅授权/ });
    expect(manageLink.getAttribute("href")).toBe("/subscriptions#provider-google-ai-ultra");

    // Pick gemini-4-hydrogen and set as default
    const combobox = within(detailPanel).getByRole("combobox");
    fireEvent.click(combobox);
    const hydrogenOpt = await screen.findByRole("option", { name: "gemini-4-hydrogen" });
    fireEvent.click(hydrogenOpt);

    fireEvent.click(within(detailPanel).getByRole("button", { name: "设为默认模型" }));
    await waitFor(() => expect(mocks.saveConfigMutateAsync).toHaveBeenCalledTimes(1));
    const savedPatch = mocks.saveConfigMutateAsync.mock.calls[0]?.[0];
    expect(savedPatch).toEqual(
      expect.objectContaining({
        model: expect.objectContaining({
          provider: "google-ai-ultra",
          default: "gemini-4-hydrogen",
          base_url: null,
          api_mode: null,
          api: null,
          api_key: null,
          apiKey: null,
          api_key_env: null,
          key_env: null,
          context_length: null,
        }),
      }),
    );
    expect(savedPatch).not.toHaveProperty("model_context_length");
    // B3: must NOT fire invalid sessionless config.set (4001 on Core cn.17)
    expect(mocks.setRuntimeModel).not.toHaveBeenCalled();

    // Run connectivity test without requiring API key
    fireEvent.click(within(detailPanel).getByRole("button", { name: "测试连接" }));
    expect(await within(detailPanel).findByText(/订阅连接正常.*可用模型 3 个/)).toBeTruthy();
    expect(mocks.fetchJSON).toHaveBeenCalledWith(
      expect.stringContaining("/api/providers/oauth?refresh=true"),
      undefined,
      expect.anything(),
    );
    expect(mocks.fetchJSON).toHaveBeenCalledWith(
      expect.stringContaining("/api/model/options?refresh=true"),
      undefined,
      expect.anything(),
    );
  });

  it("guides logged-out subscription card to /subscriptions#provider-<id> and disables default/test actions", async () => {
    renderModelsAt("/models?provider=openai-codex");

    const detailPanel = await screen.findByTestId("models-subscription-detail");
    const loginLink = within(detailPanel).getByRole("link", { name: /去账号订阅登录/ });
    expect(loginLink.getAttribute("href")).toBe("/subscriptions#provider-openai-codex");

    const setDefaultBtn = within(detailPanel).getByRole("button", { name: "设为默认模型" }) as HTMLButtonElement;
    const testBtn = within(detailPanel).getByRole("button", { name: "测试连接" }) as HTMLButtonElement;
    expect(setDefaultBtn.disabled).toBe(true);
    expect(testBtn.disabled).toBe(true);
  });

  it("H266 CSS audit hygiene: aligns settings warning strips to H265 neutral+left-accent grammar and removes dead .providerNotice & .privacyPill", () => {
    const settingsCss = readFileSync(resolve(__dirname, "./settings.module.css"), "utf8");
    const voiceCss = readFileSync(resolve(__dirname, "./voice.module.css"), "utf8");
    const subsCss = readFileSync(resolve(__dirname, "./settings-subscriptions-section.module.css"), "utf8");

    for (const selector of [".modelsLoadWarning", ".localContextWarning", ".auxWarning"]) {
      const blocks = Array.from(
        settingsCss.matchAll(new RegExp(`\\${selector}\\s*\\{([^}]*)\\}`, "gm")),
      ).map((m) => m[1] ?? "");
      const combined = blocks.join("\n");
      expect(combined, `${selector} should use var(--h-bg-soft)`).toContain("background: var(--h-bg-soft);");
      expect(combined, `${selector} should use 1px solid var(--h-line)`).toContain("border: 1px solid var(--h-line);");
      expect(combined, `${selector} should use 3px solid var(--h-status-warning-dot)`).toContain(
        "border-left: 3px solid var(--h-status-warning-dot);",
      );
      expect(combined, `${selector} should use var(--h-text)`).toContain("color: var(--h-text);");
      expect(combined, `${selector} should not use legacy warning-bg`).not.toContain("--h-color-warning-bg");
      expect(combined, `${selector} should not hardcode hex colors`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    }

    expect(voiceCss).not.toContain(".providerNotice");
    expect(subsCss).not.toContain(".privacyPill");
  });

  it("B1: testConnection reports auth failure when OAuth row is missing from refresh, when model.options omits row, or when authenticated=false", async () => {
    // Case 1: /api/providers/oauth?refresh=true omits google-ai-ultra
    mocks.fetchJSON.mockImplementation(async (url: string) => {
      if (url.includes("/api/providers/oauth")) {
        return { providers: mocks.oauthProviders.filter((p) => p.id !== "google-ai-ultra") };
      }
      if (url.includes("/api/model/options")) {
        return mocks.modelOptions;
      }
      return { current: {} };
    });

    const { unmount } = renderModelsAt("/models?provider=google-ai-ultra");
    let detailPanel = await screen.findByTestId("models-subscription-detail");
    fireEvent.click(within(detailPanel).getByRole("button", { name: "测试连接" }));
    expect(await within(detailPanel).findByRole("alert")).toBeTruthy();
    expect(within(detailPanel).queryByText(/订阅连接正常/)).toBeNull();
    expect(within(detailPanel).getByRole("link", { name: /前往重新登录/ })).toBeTruthy();
    unmount();

    // Case 2: /api/model/options?refresh=true omits the provider row (Core cn.17 unauthenticated shape)
    mocks.fetchJSON.mockImplementation(async (url: string) => {
      if (url.includes("/api/providers/oauth")) return { providers: mocks.oauthProviders };
      if (url.includes("/api/model/options")) {
        return { provider: "deepseek", model: "deepseek-flash", providers: [] };
      }
      return { current: {} };
    });
    const view2 = renderModelsAt("/models?provider=google-ai-ultra");
    detailPanel = await screen.findByTestId("models-subscription-detail");
    fireEvent.click(within(detailPanel).getByRole("button", { name: "测试连接" }));
    expect(await within(detailPanel).findByRole("alert")).toBeTruthy();
    expect(within(detailPanel).queryByText(/订阅连接正常/)).toBeNull();
    expect(within(detailPanel).getByRole("link", { name: /前往重新登录/ })).toBeTruthy();
    view2.unmount();

    // Case 3: /api/model/options?refresh=true returns row with authenticated: false
    mocks.fetchJSON.mockImplementation(async (url: string) => {
      if (url.includes("/api/providers/oauth")) return { providers: mocks.oauthProviders };
      if (url.includes("/api/model/options")) {
        return {
          provider: "deepseek",
          model: "deepseek-flash",
          providers: [{ slug: "google-ai-ultra", authenticated: false, models: ["gemini-4-neon"] }],
        };
      }
      return { current: {} };
    });
    renderModelsAt("/models?provider=google-ai-ultra");
    detailPanel = await screen.findByTestId("models-subscription-detail");
    fireEvent.click(within(detailPanel).getByRole("button", { name: "测试连接" }));
    expect(await within(detailPanel).findByRole("alert")).toBeTruthy();
    expect(within(detailPanel).queryByText(/订阅连接正常/)).toBeNull();
    expect(within(detailPanel).getByRole("link", { name: /前往重新登录/ })).toBeTruthy();
  });

  it("B1: testConnection returns error on REST 500/network failure without falling back to cached WS getModelOptions, and falls back only on 404/405 with explicit profile", async () => {
    mocks.activeProfile = "work";
    // Case 1: HTTP 500 must fail honestly and MUST NOT invoke getModelOptions fallback during test
    mocks.fetchJSON.mockImplementation(async (url: string) => {
      if (url.includes("/api/providers/oauth")) return { providers: mocks.oauthProviders };
      if (url.includes("/api/model/options")) {
        throw new Error("HTTP 500: Internal Server Error");
      }
      return { current: {} };
    });

    const view1 = renderModelsAt("/models?provider=google-ai-ultra");
    let detailPanel = await screen.findByTestId("models-subscription-detail");
    await waitFor(() => expect(mocks.getModelOptions).toHaveBeenCalledWith(undefined, "work"));
    mocks.getModelOptions.mockClear();

    fireEvent.click(within(detailPanel).getByRole("button", { name: "测试连接" }));
    const errEl = await within(detailPanel).findByRole("alert");
    expect(errEl.textContent).toContain("连接测试失败：服务暂时不可用");
    expect(errEl.textContent).not.toContain("HTTP 500");
    expect(within(detailPanel).queryByText(/订阅连接正常/)).toBeNull();
    expect(mocks.getModelOptions).not.toHaveBeenCalled();
    view1.unmount();

    // Case 2: HTTP 404 (older Core without /api/model/options) falls back to getModelOptions(undefined, "work")
    mocks.fetchJSON.mockImplementation(async (url: string) => {
      if (url.includes("/api/providers/oauth")) return { providers: mocks.oauthProviders };
      if (url.includes("/api/model/options")) {
        throw new Error("HTTP 404: Not Found");
      }
      return { current: {} };
    });
    renderModelsAt("/models?provider=google-ai-ultra");
    detailPanel = await screen.findByTestId("models-subscription-detail");
    await waitFor(() => expect(mocks.getModelOptions).toHaveBeenCalledWith(undefined, "work"));
    mocks.getModelOptions.mockClear();

    fireEvent.click(within(detailPanel).getByRole("button", { name: "测试连接" }));
    expect(await within(detailPanel).findByText(/订阅连接正常.*可用模型 3 个/)).toBeTruthy();
    expect(mocks.getModelOptions).toHaveBeenCalledWith(undefined, "work");
  });

  it("B2: buildSubscriptionDefaultModelPatch clears legacy context_length, api, and apiKey inside model without top-level model_context_length", () => {
    const patch = buildSubscriptionDefaultModelPatch(
      {
        model: {
          provider: "custom:ollama",
          default: "qwen2.5-coder:7b",
          base_url: "http://127.0.0.1:11434/v1",
          api_mode: "chat_completions",
          api: "http://127.0.0.1:11434/v1",
          api_key: "sk-old",
          apiKey: "sk-legacy",
          api_key_env: "OLD_KEY",
          key_env: "OLD_KEY",
          context_length: 65536,
        },
      },
      { providerId: "google-ai-ultra", model: "gemini-4-hydrogen" },
    );

    expect(patch).toEqual({
      model: {
        provider: "google-ai-ultra",
        default: "gemini-4-hydrogen",
        base_url: null,
        api_mode: null,
        api: null,
        api_key: null,
        apiKey: null,
        api_key_env: null,
        key_env: null,
        context_length: null,
      },
    });
    expect(Object.prototype.hasOwnProperty.call(patch, "model_context_length")).toBe(false);
  });

  it("B3: cross-profile switch during setDefaultModel aborts stale completion feedback", async () => {
    let resolveSave!: (v: { ok: boolean }) => void;
    mocks.saveConfigMutateAsync.mockImplementation(
      () => new Promise<{ ok: boolean }>((resolve) => { resolveSave = resolve; }),
    );

    const { store } = renderModelsAt("/models?provider=google-ai-ultra");
    const detailPanel = await screen.findByTestId("models-subscription-detail");
    const combobox = within(detailPanel).getByRole("combobox");
    fireEvent.click(combobox);
    fireEvent.click(await screen.findByRole("option", { name: "gemini-4-hydrogen" }));

    fireEvent.click(within(detailPanel).getByRole("button", { name: "设为默认模型" }));
    await waitFor(() => expect(mocks.saveConfigMutateAsync).toHaveBeenCalledTimes(1));

    // Simulate switching profile before save resolves
    advanceProfileSwitchGeneration();
    store.set(activeProfileAtom, "other-profile");
    resolveSave({ ok: true });
    await new Promise((r) => setTimeout(r, 20));

    expect(within(detailPanel).queryByText(/已将 gemini-4-hydrogen 设为默认模型/)).toBeNull();
  });

  it("UX polish: aligns top 已配置 count with filter pill, shows locked-model tooltip, and syncs late-arriving modelInfo", async () => {
    // 2 connected OAuth subscriptions + 0 API keys -> both header summary and 已配置 pill show 2
    mocks.modelInfo = undefined;
    mocks.modelOptions = {
      provider: "google-ai-ultra",
      model: "gemini-4-hydrogen",
      providers: [
        {
          slug: "google-ai-ultra",
          name: "Google AI Ultra",
          authenticated: true,
          models: ["gemini-4-neon", "gemini-4-hydrogen", "gemini-locked"],
          unavailable_models: ["gemini-locked"],
        },
        {
          slug: "nous",
          name: "Nous Portal",
          authenticated: true,
          models: ["hermes-4-70b"],
        },
      ],
    };

    const { rerenderApp } = renderModelsAt("/models?provider=google-ai-ultra");
    const detailPanel = await screen.findByTestId("models-subscription-detail");

    // Header summary count matches filter pill count (2)
    expect(screen.getByText(/已配置 2 个/)).toBeTruthy();
    const filterGroup = screen.getByRole("group", { name: "按服务商分组筛选" });
    expect(within(filterGroup).getByRole("button", { name: /已配置/ }).textContent).toContain("2");

    // Initially modelInfo is undefined -> combobox defaults to models[0] (gemini-4-neon)
    const combobox = within(detailPanel).getByRole("combobox") as HTMLInputElement;
    await waitFor(() => expect(combobox.value).toBe("gemini-4-neon"));

    // Late-arriving modelInfo reports current default is gemini-4-hydrogen -> syncs cleanly since user hasn't edited
    mocks.modelInfo = {
      model: "gemini-4-hydrogen",
      provider: "google-ai-ultra",
      effective_context_length: 1_048_576,
    };
    rerenderApp();
    await waitFor(() => expect(combobox.value).toBe("gemini-4-hydrogen"));
    expect((within(detailPanel).getByRole("button", { name: "已是默认模型" }) as HTMLButtonElement).disabled).toBe(true);

    // Selecting locked model disables button with exact locked tooltip
    fireEvent.click(combobox);
    fireEvent.click(await screen.findByRole("option", { name: "gemini-locked" }));
    const lockedBtn = within(detailPanel).getByRole("button", { name: "设为默认模型" }) as HTMLButtonElement;
    expect(lockedBtn.disabled).toBe(true);
    expect(lockedBtn.getAttribute("title")).toBe("当前套餐暂不支持此模型");
  });
});
