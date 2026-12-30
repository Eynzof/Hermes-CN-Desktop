// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ConnectionMode,
  LocalDiscoveryResult,
  LocalSubscriptionPresenceResult,
  OAuthProvider,
} from "@hermes/protocol";
import { LocalDiscoveryCard } from "@/components/onboarding/local-discovery-card";
import { ConfirmProvider } from "@/lib/use-confirm";
import { SubscriptionsSection } from "./settings-subscriptions-section";

const {
  mockOAuthProviders,
  mockDisconnectMutate,
  mockStartMutateAsync,
  mockGetModelOptions,
  mockLocalSubscriptionsDiscover,
  mockLocalGatewaysDiscover,
  connectionModeRef,
} = vi.hoisted(() => ({
  mockOAuthProviders: { current: [] as OAuthProvider[] },
  mockDisconnectMutate: vi.fn(),
  mockStartMutateAsync: vi.fn(),
  mockGetModelOptions: vi.fn(),
  mockLocalSubscriptionsDiscover: vi.fn<() => Promise<LocalSubscriptionPresenceResult>>(),
  mockLocalGatewaysDiscover: vi.fn<() => Promise<LocalDiscoveryResult>>(),
  connectionModeRef: { current: "managed" as ConnectionMode },
}));

vi.mock("@/lib/runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/runtime")>();
  return {
    ...actual,
    runtime: {
      ...actual.runtime,
      platform: "tauri",
      getConnectionMode: () => connectionModeRef.current,
    },
  };
});

vi.mock("@/hooks/use-config", () => ({
  useConfig: () => ({ data: {}, isLoading: false }),
  useModelInfo: () => ({ data: { model: "gemini-4-neon", provider: "google-ai-ultra" }, isLoading: false }),
  useSaveConfig: () => ({ mutateAsync: vi.fn() }),
}));

vi.mock("@/hooks/use-env", () => ({
  useSetEnv: () => ({ mutateAsync: vi.fn() }),
}));

vi.mock("@/hooks/use-provider-catalog", () => ({
  useProviderCatalog: () => ({ catalog: { providers: [] } }),
}));

vi.mock("@/hooks/use-profiles", () => ({
  useActiveProfileName: () => "default",
}));

vi.mock("@/hooks/use-gateway", () => ({
  useGateway: () => ({
    getModelOptions: mockGetModelOptions,
    listProviderModels: vi.fn(),
    setRuntimeModel: vi.fn(),
  }),
}));

vi.mock("@/hooks/use-oauth-providers", () => ({
  useOAuthProviders: () => ({
    data: mockOAuthProviders.current,
    isLoading: false,
    isError: false,
    error: null,
    isFetching: false,
    refetch: vi.fn(),
  }),
  useDisconnectOAuth: () => ({
    mutate: mockDisconnectMutate,
    mutateAsync: mockDisconnectMutate,
    isPending: false,
  }),
  useStartOAuthLogin: () => ({
    mutateAsync: mockStartMutateAsync,
  }),
  useSubmitOAuthCode: () => ({
    mutateAsync: vi.fn(),
    isPending: false,
  }),
  usePollOAuthSession: () => ({
    data: undefined,
    isError: false,
    error: null,
    errorUpdateCount: 0,
  }),
  useCancelOAuthSession: () => ({
    mutate: vi.fn(),
  }),
  formatOAuthPollFailure: () => "授权失败",
  isFatalOAuthPollError: () => false,
}));

vi.mock("@/lib/external-links", () => ({
  openExternalUrl: vi.fn().mockResolvedValue(undefined),
}));

function renderSubscriptions(initialEntry = "/subscriptions") {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <ConfirmProvider>
          <SubscriptionsSection />
        </ConfirmProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  connectionModeRef.current = "managed";
  mockOAuthProviders.current = [];
  mockDisconnectMutate.mockReset();
  mockStartMutateAsync.mockReset();
  mockGetModelOptions.mockReset();
  mockLocalSubscriptionsDiscover.mockReset();
  mockLocalGatewaysDiscover.mockReset();
  window.localStorage.clear();
  window.hermesDesktop = {
    localSubscriptionsDiscover: mockLocalSubscriptionsDiscover,
    localGatewaysDiscover: mockLocalGatewaysDiscover,
  } as unknown as NonNullable<typeof window.hermesDesktop>;
});

afterEach(() => {
  cleanup();
  delete window.hermesDesktop;
});

describe("SubscriptionsSection & 方案 A 静默本地发现", () => {
  it("partitions connected vs available subscriptions, hides logged-out qwen-oauth, excludes anthropic env_var, and quarantines claude-code", async () => {
    mockLocalSubscriptionsDiscover.mockResolvedValue({
      generatedAtMs: Date.now(),
      managedLocalMode: true,
      tools: [],
    });
    mockOAuthProviders.current = [
      {
        id: "google-ai-ultra",
        name: "Google AI Ultra",
        flow: "pkce",
        split_sign_out: true,
        disconnectable: true,
        status: {
          logged_in: true,
          account_email: "ultra@example.com",
          has_refresh_token: true,
          account_tier: "Ultra",
        },
      },
      {
        id: "openai-codex",
        name: "ChatGPT or Codex",
        flow: "device_code",
        status: { logged_in: false },
      },
      {
        id: "qwen-oauth",
        name: "Qwen OAuth",
        flow: "device_code",
        status: { logged_in: false },
      },
      {
        id: "anthropic",
        name: "Anthropic",
        flow: "external",
        status: { logged_in: true, source: "env_var", source_label: "ANTHROPIC_API_KEY" },
      },
      {
        id: "claude-code",
        name: "Claude Code",
        flow: "external",
        status: { logged_in: false },
      },
    ];

    renderSubscriptions();

    const connected = screen.getByRole("region", { name: "已连接订阅" });
    expect(within(connected).getByText("Google AI Ultra")).toBeTruthy();
    expect(within(connected).getByText("ultra@example.com")).toBeTruthy();
    expect(within(connected).getByText("当前默认")).toBeTruthy();
    // anthropic env_var MUST NOT appear in connected OAuth subscriptions
    expect(within(connected).queryByText("Anthropic")).toBeNull();
    // split_sign_out exposes both 退出登录 and 撤销授权
    expect(within(connected).getByRole("button", { name: "退出登录" })).toBeTruthy();
    expect(within(connected).getByRole("button", { name: "撤销授权" })).toBeTruthy();

    const available = screen.getByRole("region", { name: "可接入订阅" });
    expect(within(available).getByText("ChatGPT / Codex 订阅")).toBeTruthy();
    // Logged-out discontinued qwen-oauth is suppressed
    expect(screen.queryByText(/Qwen OAuth/)).toBeNull();

    // External/restricted rows live inside collapsed disclosure
    const disclosureToggle = screen.getByRole("button", { name: /外部 CLI 与受限订阅说明/ });
    expect(disclosureToggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(disclosureToggle);
    expect(disclosureToggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText(/Extra Usage Credits/)).toBeTruthy();
  });

  it("honors disconnectable=false and inherited=true by hiding disconnect buttons and showing hint", () => {
    mockLocalSubscriptionsDiscover.mockResolvedValue({
      generatedAtMs: Date.now(),
      managedLocalMode: true,
      tools: [],
    });
    mockOAuthProviders.current = [
      {
        id: "openai-codex",
        name: "ChatGPT or Codex",
        flow: "device_code",
        disconnectable: false,
        disconnect_hint: "请切换到默认档案退出登录",
        status: { logged_in: true, inherited: true, account_email: "codex@example.com" },
      },
    ];

    renderSubscriptions();
    expect(screen.getByText("沿用默认档案")).toBeTruthy();
    expect(screen.getByText("请切换到默认档案退出登录")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "退出登录" })).toBeNull();
    expect(screen.queryByRole("button", { name: "撤销授权" })).toBeNull();
  });

  it("shows silent stat-only local discovery card in Managed Local Mode, deduplicates AGY+Gemini, and launches native OAuth on click", async () => {
    mockLocalSubscriptionsDiscover.mockResolvedValue({
      generatedAtMs: Date.now(),
      managedLocalMode: true,
      tools: [
        {
          id: "codex",
          label: "Codex CLI",
          installed: true,
          hasAuthMarker: true,
          signal: "detected",
          evidence: "binary_and_marker",
          detail: "检测到本机已安装 Codex CLI 并存在配置痕迹",
          mappedOauthProviderId: "openai-codex",
          actionKind: "oauth_login",
        },
        {
          id: "antigravity",
          label: "Antigravity (AGY)",
          installed: true,
          hasAuthMarker: true,
          signal: "detected",
          evidence: "app_and_marker",
          detail: "检测到本机已安装 Antigravity 应用并存在配置目录",
          mappedOauthProviderId: "google-ai-ultra",
          actionKind: "oauth_login",
        },
        {
          id: "gemini-cli",
          label: "Gemini CLI",
          installed: true,
          hasAuthMarker: true,
          signal: "detected",
          evidence: "binary_and_marker",
          detail: "检测到 Gemini CLI",
          mappedOauthProviderId: "google-ai-ultra",
          actionKind: "oauth_login",
        },
      ],
    });
    mockOAuthProviders.current = [
      { id: "openai-codex", name: "ChatGPT or Codex", flow: "device_code", status: { logged_in: false } },
      { id: "google-ai-ultra", name: "Google AI Ultra", flow: "pkce", status: { logged_in: false } },
    ];
    mockStartMutateAsync.mockResolvedValue({
      session_id: "sid-codex-1",
      flow: "device_code",
      user_code: "ABCD-1234",
      verification_url: "https://auth.example.com/device",
      expires_in: 300,
      poll_interval: 3,
    });

    renderSubscriptions();

    const card = await screen.findByTestId("subscription-local-discovery");
    expect(card.textContent).not.toMatch(/仅存在性探测|未读取密钥|不读取本地密钥/);
    expect(within(card).getByTestId("subscription-local-tool-codex")).toBeTruthy();
    expect(within(card).getByTestId("subscription-local-tool-antigravity")).toBeTruthy();
    // Gemini CLI deduplicated because AGY already maps to google-ai-ultra
    expect(within(card).queryByTestId("subscription-local-tool-gemini-cli")).toBeNull();

    // One-click connect starts native OAuth flow
    fireEvent.click(within(card).getByRole("button", { name: /一键接入 ChatGPT/ }));
    await waitFor(() => expect(mockStartMutateAsync).toHaveBeenCalledWith("openai-codex"));
    expect(await screen.findByText("ABCD-1234")).toBeTruthy();
  });

  it("completely hides BOTH subscription local discovery card AND LocalDiscoveryCard in Remote Mode without calling native probes", async () => {
    connectionModeRef.current = "remote";
    mockOAuthProviders.current = [
      { id: "openai-codex", name: "ChatGPT or Codex", flow: "device_code", status: { logged_in: false } },
    ];
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={["/subscriptions"]}>
          <ConfirmProvider>
            <SubscriptionsSection />
            <LocalDiscoveryCard backendReady variant="settings" />
          </ConfirmProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(screen.queryByTestId("subscription-local-discovery")).toBeNull();
    expect(screen.queryByTestId("local-discovery-card")).toBeNull();
    expect(screen.queryByRole("button", { name: "重新检测本机工具" })).toBeNull();
    expect(mockLocalSubscriptionsDiscover).not.toHaveBeenCalled();
    expect(mockLocalGatewaysDiscover).not.toHaveBeenCalled();
  });

  it("renders inline NousPortalPanel inside connected Nous Portal subscription card without duplicating header or sign-out buttons", async () => {
    mockLocalSubscriptionsDiscover.mockResolvedValue({
      generatedAtMs: Date.now(),
      managedLocalMode: true,
      tools: [],
    });
    mockGetModelOptions.mockResolvedValue({
      providers: [{ slug: "nous", models: [], catalog_state: "empty" }],
    });
    mockOAuthProviders.current = [
      { id: "nous", name: "Nous Portal", flow: "device_code", disconnectable: true, status: { logged_in: true } },
    ];

    renderSubscriptions();
    expect(await screen.findByText("这个账号暂无可用模型")).toBeTruthy();

    const nousCard = document.getElementById("provider-nous")!;
    expect(nousCard).toBeTruthy();
    expect(within(nousCard).getAllByText("Nous Portal")).toHaveLength(1);
    expect(within(nousCard).getAllByRole("button", { name: "退出登录" })).toHaveLength(1);
  });

  it("shows honest warning when revoking Google AI Ultra returns revoked: false", async () => {
    mockLocalSubscriptionsDiscover.mockResolvedValue({
      generatedAtMs: Date.now(),
      managedLocalMode: true,
      tools: [],
    });
    mockDisconnectMutate.mockResolvedValue({
      ok: true,
      provider: "google-ai-ultra",
      mode: "disconnect",
      revoked: false,
      revoke_error: "offline",
      connections_url: "https://myaccount.google.com/connections",
    });
    mockOAuthProviders.current = [
      {
        id: "google-ai-ultra",
        name: "Google AI Ultra",
        flow: "pkce",
        split_sign_out: true,
        disconnectable: true,
        status: {
          logged_in: true,
          account_email: "ultra@example.com",
          has_refresh_token: true,
        },
      },
    ];

    renderSubscriptions();
    fireEvent.click(screen.getByRole("button", { name: "撤销授权" }));
    const confirmBtn = screen.getAllByRole("button", { name: "撤销授权" }).at(-1)!;
    fireEvent.click(confirmBtn);

    expect(
      await screen.findByText(/已清除本地登录，但远端授权未能吊销，请联网后或在服务商后台手动撤销/),
    ).toBeTruthy();
    expect(mockDisconnectMutate).toHaveBeenCalledWith({
      providerId: "google-ai-ultra",
      mode: "disconnect",
    });
  });
});
