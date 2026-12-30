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
import { ConfirmProvider } from "@/lib/use-confirm";
import { ModelsSection } from "./settings-models-section";

const mocks = vi.hoisted(() => ({
  config: {} as Record<string, unknown>,
  envVars: {} as Record<string, EnvVarInfo>,
  modelInfo: { model: "deepseek-flash", provider: "deepseek", effective_context_length: 1_048_576 },
  oauthProviders: [] as OAuthProvider[],
  extraCatalogProviders: [] as ProviderPreset[],
  modelOptions: { providers: [] } as ModelOptionsResult,
  saveConfigMutate: vi.fn(),
  saveConfigMutateAsync: vi.fn(),
  setRuntimeModel: vi.fn(),
  getModelOptions: vi.fn(),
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

function renderModelsAt(initialEntry = "/models") {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <JotaiProvider store={createStore()}>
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
    </JotaiProvider>,
  );
}

beforeEach(() => {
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
    expect(mocks.saveConfigMutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        model: expect.objectContaining({
          provider: "google-ai-ultra",
          default: "gemini-4-hydrogen",
          base_url: null,
          api_key: null,
          key_env: null,
        }),
      }),
    );
    expect(mocks.setRuntimeModel).toHaveBeenCalledWith("gemini-4-hydrogen", "google-ai-ultra");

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
});
