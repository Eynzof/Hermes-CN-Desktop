// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LocalDiscoveryResult } from "@hermes/protocol";
import type { HostOS } from "@/lib/runtime";
import { BUILTIN_PROVIDER_CATALOG } from "@/lib/provider-catalog";
import { TELEMETRY_ENABLED_KEY } from "@/lib/telemetry";
import { __resetUiStoreForTests, readUiValue } from "@/lib/ui-store";
import { __resetOnboardingStateCacheForTests, readOnboardingState } from "@/lib/onboarding-state";
import { LocalDiscoveryCard } from "./local-discovery-card";
import { formatFriendlyModelLabel } from "./onboarding-presets";
import { StepWelcome } from "./step-welcome";
import { StepModelSetup } from "./step-model-setup";
import { StepQuickTour } from "./step-quick-tour";
import { GuideRoute } from "@/routes/guide";

const mocks = vi.hoisted(() => ({
  hostOs: "macos" as HostOS,
  backendReady: true,
  config: {} as Record<string, unknown> | undefined,
  envVars: {} as Record<string, { is_set: boolean; redacted_value?: string }>,
  modelInfo: { model: "", provider: "", effective_context_length: 0 },
  saveConfig: vi.fn().mockResolvedValue({ ok: true }),
  setEnv: vi.fn().mockResolvedValue({ ok: true }),
  revealEnv: vi.fn().mockResolvedValue({ value: "" }),
  probeProvider: vi.fn(),
  setRuntimeModel: vi.fn().mockResolvedValue({ ok: true }),
  createSession: vi.fn().mockResolvedValue("sess-cos-new"),
  setSessionTitle: vi.fn().mockResolvedValue(undefined),
  provisionChiefOfStaff: vi.fn(),
  syncDefaultModel: vi.fn().mockResolvedValue({ syncedProfiles: [], skippedEnvKeys: [] }),
  probeChatCompletions: vi.fn(),
  probeAnthropic: vi.fn(),
  probeGemini: vi.fn(),
  fetchJSON: vi.fn(),
  useOAuthProviders: vi.fn((_enabled?: boolean) => ({ data: [] as Array<{ id: string; name: string; flow: string; status: { logged_in: boolean } }>, isLoading: false })),
  oauthExcludeProviders: undefined as readonly string[] | undefined,
  localDiscovery: {
    hasBridge: false,
    data: undefined as LocalDiscoveryResult | undefined,
    isFetching: false,
    refetch: vi.fn().mockResolvedValue({}),
  },
}));

vi.mock("@/lib/runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/runtime")>();
  const runtime = Object.create(actual.runtime, {
    platform: { get: () => "web" },
    isBackendReady: { value: () => mocks.backendReady },
  });
  return {
    ...actual,
    runtime,
    detectHostOS: () => mocks.hostOs,
  };
});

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
    createSession: mocks.createSession,
    setSessionTitle: mocks.setSessionTitle,
  }),
}));

vi.mock("@/lib/bots/default-chief-of-staff", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/bots/default-chief-of-staff")>();
  return {
    ...actual,
    provisionDefaultChiefOfStaff: (...args: unknown[]) => mocks.provisionChiefOfStaff(...args),
    syncDefaultModelToFollowingAgents: (...args: unknown[]) => mocks.syncDefaultModel(...args),
  };
});

vi.mock("@/hooks/use-provider-catalog", () => ({
  useProviderCatalog: () => ({ catalog: BUILTIN_PROVIDER_CATALOG, message: "" }),
}));

vi.mock("@/hooks/use-oauth-providers", () => ({
  useOAuthProviders: (enabled?: boolean) => mocks.useOAuthProviders(enabled),
}));

vi.mock("@/hooks/use-local-gateways", () => ({
  useLocalGatewaysDiscovery: () => mocks.localDiscovery,
}));

vi.mock("@/routes/settings-oauth-section", () => ({
  OAuthProvidersSection: (props: { excludeProviders?: readonly string[] }) => {
    mocks.oauthExcludeProviders = props.excludeProviders;
    return <div data-testid="oauth-providers-mock">OAuth Providers</div>;
  },
}));

vi.mock("@/routes/settings-connection-section", () => ({
  ConnectionSection: ({ onApplied }: { onApplied?: () => void }) => (
    <div data-testid="external-connection-mock">
      <button type="button" onClick={onApplied}>应用外部连接</button>
    </div>
  ),
}));

vi.mock("@/lib/provider-probe", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/provider-probe")>();
  return {
    ...actual,
    probeChatCompletionsProvider: mocks.probeChatCompletions,
    probeAnthropicMessagesProvider: mocks.probeAnthropic,
    probeGeminiProvider: mocks.probeGemini,
  };
});

vi.mock("@/lib/transport", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/transport")>()),
  fetchJSON: (...args: unknown[]) => mocks.fetchJSON(...args),
}));

function wrap(node: React.ReactNode, initialEntry = "/guide") {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <Routes>
          <Route path="/guide" element={node} />
          <Route path="/" element={<div data-testid="workbench-home">工作台主页</div>} />
          <Route path="/tasks/:taskId" element={<div data-testid="chief-of-staff-chat">幕僚长常驻对话</div>} />
          <Route path="/im/feishu" element={<div data-testid="im-feishu">飞书接入</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  mocks.hostOs = "macos";
  mocks.backendReady = true;
  mocks.config = {};
  mocks.envVars = {};
  mocks.modelInfo = { model: "", provider: "", effective_context_length: 0 };
  mocks.saveConfig.mockClear();
  mocks.setEnv.mockClear();
  mocks.revealEnv.mockReset().mockResolvedValue({ value: "" });
  mocks.probeProvider.mockReset();
  mocks.probeChatCompletions.mockReset();
  mocks.probeAnthropic.mockReset();
  mocks.probeGemini.mockReset();
  mocks.fetchJSON.mockReset().mockRejectedValue(new Error("unmocked fetchJSON"));
  mocks.setRuntimeModel.mockClear();
  mocks.createSession.mockClear();
  mocks.setSessionTitle.mockClear();
  mocks.provisionChiefOfStaff.mockReset();
  mocks.provisionChiefOfStaff.mockResolvedValue({
    status: "created",
    profile: "chief-of-staff",
    title: "幕僚长",
    sessionId: "sess-cos-new",
    route: "/tasks/sess-cos-new?profile=chief-of-staff",
    soulFallbackWritten: false,
  });
  mocks.syncDefaultModel.mockClear();
  mocks.useOAuthProviders.mockClear();
  mocks.oauthExcludeProviders = undefined;
  mocks.localDiscovery = {
    hasBridge: false,
    data: undefined,
    isFetching: false,
    refetch: vi.fn().mockResolvedValue({}),
  };
  window.localStorage.clear();
  __resetUiStoreForTests();
  __resetOnboardingStateCacheForTests();
  delete (window as unknown as { hermesDesktop?: unknown }).hermesDesktop;
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("Onboarding v2 Step 1 / Step 2 / Step 3", () => {
  it("Step 1 renders 4 value cards, IM highlight, and live engine status without jargon", () => {
    const onStart = vi.fn();
    const onOpenExternal = vi.fn();
    const { rerender } = render(
      <StepWelcome
        backendReady={false}
        replay={false}
        onStart={onStart}
        onOpenExternalConnection={onOpenExternal}
        onOpenCommunity={vi.fn()}
      />,
    );

    expect(screen.getByRole("heading", { name: "不止是聊天框，而是装在电脑里的全能 AI 搭档" })).toBeTruthy();
    expect(screen.getByText("真能动手干活")).toBeTruthy();
    expect(screen.getByText("越用越懂你")).toBeTruthy();
    expect(screen.getByText("多角色协作")).toBeTruthy();
    expect(screen.getByText("手机随时遥控电脑")).toBeTruthy();
    expect(screen.getByText("核心亮点")).toBeTruthy();
    expect(screen.getByText("正在准备本地引擎，你可以先浏览功能…")).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/Gateway|Daemon|SQLite|9120/);
    expect(document.body.textContent).not.toContain("工作区安全可控");
    const telemetryToggle = screen.getByTestId("onboarding-telemetry-toggle") as HTMLInputElement;
    expect(telemetryToggle.checked).toBe(true);
    expect(readUiValue(TELEMETRY_ENABLED_KEY, undefined)).toBe(true);
    const telemetryNoticeText = screen.getByTestId("onboarding-telemetry-notice").textContent ?? "";
    expect(telemetryNoticeText).toContain("按月轮换的随机匿名设备标识");
    expect(telemetryNoticeText).toContain("不收集聊天内容、文件与密钥");
    expect(telemetryNoticeText).not.toContain("device_id");

    fireEvent.click(telemetryToggle);
    expect(telemetryToggle.checked).toBe(false);
    expect(readUiValue(TELEMETRY_ENABLED_KEY, undefined)).toBe(false);

    rerender(
      <StepWelcome
        backendReady={true}
        replay={false}
        onStart={onStart}
        onOpenExternalConnection={onOpenExternal}
        onOpenCommunity={vi.fn()}
      />,
    );
    expect(screen.getByText(/本地引擎已在后台自动就绪/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /开始 2 分钟上手设置/ }));
    expect(onStart).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: /连接外部内核/ }));
    expect(onOpenExternal).toHaveBeenCalledTimes(1);
  });

  it("Step 2 tests connectivity with friendly copy, detects custom Anthropic URLs, and saves credentials", async () => {
    const onSaved = vi.fn();
    mocks.probeProvider.mockResolvedValueOnce({
      ok: true,
      latency_ms: 280,
      model_count: 2,
      sample_models: ["deepseek-flash"],
      status_code: 200,
      error: null,
      error_kind: null,
    });

    wrap(
      <StepModelSetup
        backendReady={true}
        replay={false}
        onBack={vi.fn()}
        onSkip={vi.fn()}
        onSaved={onSaved}
      />,
    );

    fireEvent.change(screen.getByLabelText("2. 粘贴 API Key"), { target: { value: "sk-test-demo-key" } });
    fireEvent.click(screen.getByRole("button", { name: "测试连通" }));
    expect(await screen.findByText(/已连通 · DeepSeek Flash · 响应 280ms/)).toBeTruthy();
    expect(formatFriendlyModelLabel("deepseek-flash")).toBe("DeepSeek Flash");
    expect(formatFriendlyModelLabel("deepseek-v4-flash")).toBe("DeepSeek V4 Flash");
    expect(formatFriendlyModelLabel("kimi-k3.2-flash")).toBe("Kimi K3.2 Flash");
    expect(formatFriendlyModelLabel("qwen4-max")).toBe("Qwen4 Max");

    fireEvent.click(screen.getByRole("button", { name: /保存并下一步/ }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(mocks.setEnv).toHaveBeenCalledWith({ key: "DEEPSEEK_API_KEY", value: "sk-test-demo-key" });
    expect(mocks.saveConfig).toHaveBeenCalledTimes(1);

    // Switch to custom path and verify protocol auto-detection
    fireEvent.click(screen.getByRole("tab", { name: /已有 Key \/ 中转/ }));
    fireEvent.change(screen.getByLabelText("1. 接口地址"), {
      target: { value: "https://relay.example/anthropic" },
    });
    expect(screen.getByText(/Anthropic 格式/)).toBeTruthy();

    // Verify friendly 401 probe error translation
    mocks.probeAnthropic.mockResolvedValueOnce({
      ok: false,
      latency_ms: 150,
      model_count: 0,
      sample_models: [],
      status_code: 401,
      error: "HTTP 401 invalid key",
      error_kind: "auth",
    });
    fireEvent.change(screen.getByLabelText("3. 模型名称"), { target: { value: "claude-sonnet-5" } });
    fireEvent.click(screen.getByRole("button", { name: "测试连通" }));
    expect(await screen.findByText("密钥验证未通过，请检查是否复制完整或余额是否充足。")).toBeTruthy();
  });

  it("Step 3 adapts macOS vs Windows shortcut copy and triggers IM bind / finish", () => {
    mocks.hostOs = "windows";
    const onBind = vi.fn();
    const onFinish = vi.fn();
    render(
      <StepQuickTour
        replay={false}
        onBack={vi.fn()}
        onBindImNow={onBind}
        onFinish={onFinish}
      />,
    );

    expect(screen.getByText(/截完图直接按 Ctrl\+V 粘贴/)).toBeTruthy();
    expect(screen.getByText(/任何页面按 Ctrl\+K/)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/[⌘⌥⌃⇧]/);
    expect(document.body.textContent).not.toContain("完全隔离");
    expect(document.body.textContent).not.toContain("已授权");
    expect(document.body.textContent).toContain("审批模式");
    expect(screen.getByTestId("onboarding-chief-of-staff-card")).toBeTruthy();
    expect((screen.getByRole("checkbox") as HTMLInputElement).checked).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: /现在扫码绑定/ }));
    expect(onBind).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: /进入工作台，开始第一件事/ }));
    expect(onFinish).toHaveBeenCalledTimes(1);
  });

  it("GuideRoute Step 3 provisions default Chief of Staff with custom title and opens its chat when model is ready", async () => {
    mocks.modelInfo = { model: "deepseek-v4-flash", provider: "deepseek", effective_context_length: 128000 };
    wrap(<GuideRoute />, "/guide?step=3");

    const titleInput = screen.getByLabelText("称呼") as HTMLInputElement;
    expect(titleInput.value).toBe("幕僚长");
    fireEvent.change(titleInput, { target: { value: "大总管" } });
    fireEvent.click(screen.getByRole("button", { name: /进入工作台，开始第一件事/ }));

    expect(await screen.findByTestId("chief-of-staff-chat")).toBeTruthy();
    expect(mocks.provisionChiefOfStaff).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "大总管",
        source: "onboarding",
        replay: false,
      }),
    );
  });

  it("GuideRoute Step 3 unchecking Chief of Staff records skipped and navigates home without provisioning", async () => {
    mocks.modelInfo = { model: "deepseek-v4-flash", provider: "deepseek", effective_context_length: 128000 };
    wrap(<GuideRoute />, "/guide?step=3");

    fireEvent.click(screen.getByRole("checkbox"));
    expect(screen.queryByLabelText("称呼")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /进入工作台，开始第一件事/ }));

    expect(await screen.findByTestId("workbench-home")).toBeTruthy();
    expect(mocks.provisionChiefOfStaff).not.toHaveBeenCalled();
    expect(readOnboardingState().defaultAgentSeed).toBe("skipped");
  });

  it("GuideRoute replay mode hides Chief of Staff opt-in card and never provisions", async () => {
    wrap(<GuideRoute />, "/guide?replay=1&step=3");
    expect(screen.queryByTestId("onboarding-chief-of-staff-card")).toBeNull();
    const backButtons = screen.getAllByRole("button", { name: /返回工作台/ });
    fireEvent.click(backButtons[backButtons.length - 1]!);
    expect(await screen.findByTestId("workbench-home")).toBeTruthy();
    expect(mocks.provisionChiefOfStaff).not.toHaveBeenCalled();
  });

  it("GuideRoute handles skip (deferred) and replay mode without overwriting completed state", async () => {
    const setGuideState = vi.fn().mockResolvedValue({
      ok: true,
      guideState: "deferred",
      desiredState: "running",
      lifecycleState: "running",
      installed: true,
      running: true,
      backendReady: true,
    });
    (window as unknown as { hermesDesktop: { setGuideState: typeof setGuideState } }).hermesDesktop = {
      setGuideState,
    };

    wrap(<GuideRoute />, "/guide");
    fireEvent.click(screen.getByRole("button", { name: /跳过，先逛逛/ }));
    expect(await screen.findByTestId("workbench-home")).toBeTruthy();
    expect(setGuideState).toHaveBeenCalledWith("deferred");
    expect(readOnboardingState().skippedAt).not.toBeNull();

    cleanup();
    setGuideState.mockClear();

    // Replay mode must NOT mutate guide_state
    wrap(<GuideRoute />, "/guide?replay=1");
    fireEvent.click(screen.getByRole("button", { name: /返回工作台/ }));
    expect(await screen.findByTestId("workbench-home")).toBeTruthy();
    expect(setGuideState).not.toHaveBeenCalled();
  });

  it("GuideRoute navigates Step 1 → Step 2 normally even when a model is already configured", async () => {
    mocks.modelInfo = { model: "deepseek-v4-flash", provider: "deepseek", effective_context_length: 128000 };
    wrap(<GuideRoute />, "/guide");
    fireEvent.click(screen.getByRole("button", { name: /开始 2 分钟上手设置/ }));
    expect(await screen.findByTestId("onboarding-step-model")).toBeTruthy();
  });

  it("Step 2 lazy-loads OAuth providers only on subscription tab and excludes Claude subscription OAuth", () => {
    wrap(
      <StepModelSetup
        backendReady={true}
        replay={false}
        onBack={vi.fn()}
        onSkip={vi.fn()}
        onSaved={vi.fn()}
      />,
    );

    // On initial "direct" tab, OAuth status endpoint must NOT be queried (prevents Keychain prompt).
    expect(mocks.useOAuthProviders).toHaveBeenCalledWith(false);
    expect(mocks.useOAuthProviders).not.toHaveBeenCalledWith(true);

    // Switching to subscription tab enables OAuth query and explicitly excludes Claude OAuth.
    fireEvent.click(screen.getByRole("tab", { name: /订阅账号登录/ }));
    expect(mocks.useOAuthProviders).toHaveBeenCalledWith(true);
    expect(mocks.oauthExcludeProviders).toEqual(["claude-code", "anthropic"]);
  });

  it("Step 2 probes .env-backed saved credentials without sending an empty API key", async () => {
    mocks.envVars = {
      DEEPSEEK_API_KEY: { is_set: true, redacted_value: "sk-***9999" },
    };
    mocks.revealEnv.mockResolvedValueOnce({ value: "sk-real-env-deepseek" });
    mocks.probeProvider.mockResolvedValueOnce({
      ok: true,
      latency_ms: 120,
      model_count: 2,
      sample_models: ["deepseek-v4-flash"],
      status_code: 200,
      error: null,
      error_kind: null,
    });

    wrap(
      <StepModelSetup
        backendReady={true}
        replay={false}
        onBack={vi.fn()}
        onSkip={vi.fn()}
        onSaved={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "测试连通" }));
    await waitFor(() => expect(mocks.revealEnv).toHaveBeenCalledWith("DEEPSEEK_API_KEY"));
    expect(mocks.probeProvider).toHaveBeenCalledWith(
      expect.objectContaining({ api_key: "sk-real-env-deepseek" }),
    );
  });

  it("Step 2 activates newly logged-in OAuth provider and persists Coding Plan switches, and never skips when config is unloaded in replay", async () => {
    const onSaved = vi.fn();
    mocks.useOAuthProviders.mockImplementation((enabled?: boolean) => ({
      data: enabled
        ? [{ id: "openai-codex", name: "ChatGPT / Codex", flow: "device_code", status: { logged_in: true } }]
        : [],
      isLoading: false,
    }));

    wrap(
      <StepModelSetup
        backendReady={true}
        replay={false}
        onBack={vi.fn()}
        onSkip={vi.fn()}
        onSaved={onSaved}
      />,
    );

    fireEvent.click(screen.getByRole("tab", { name: /订阅账号登录/ }));
    fireEvent.click(screen.getByRole("button", { name: /保存并下一步/ }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(mocks.saveConfig).toHaveBeenCalledWith(
      expect.objectContaining({
        model: expect.objectContaining({ provider: "openai-codex", default: "gpt-6.3-astra" }),
      }),
    );

    cleanup();
    onSaved.mockClear();
    mocks.saveConfig.mockClear();
    mocks.useOAuthProviders.mockReturnValue({ data: [], isLoading: false });
    mocks.modelInfo = { model: "deepseek-v4-flash", provider: "deepseek", effective_context_length: 128000 };
    mocks.envVars = { DASHSCOPE_CODING_API_KEY: { is_set: true, redacted_value: "sk-***plan" } };

    wrap(
      <StepModelSetup
        backendReady={true}
        replay={false}
        onBack={vi.fn()}
        onSkip={vi.fn()}
        onSaved={onSaved}
      />,
    );

    fireEvent.click(screen.getByRole("tab", { name: /订阅账号登录/ }));
    fireEvent.click(screen.getByRole("button", { name: /通义百炼 Coding Plan/ }));
    fireEvent.click(screen.getByRole("button", { name: /保存并下一步/ }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(mocks.saveConfig).toHaveBeenCalledWith(
      expect.objectContaining({
        model: expect.objectContaining({ provider: "alibaba-coding-cn" }),
      }),
    );

    // !config && replay must NOT silently skip saving.
    cleanup();
    onSaved.mockClear();
    mocks.saveConfig.mockClear();
    mocks.config = undefined;
    mocks.modelInfo = { model: "", provider: "", effective_context_length: 0 };

    wrap(
      <StepModelSetup
        backendReady={true}
        replay={true}
        onBack={vi.fn()}
        onSkip={vi.fn()}
        onSaved={onSaved}
      />,
    );
    fireEvent.change(screen.getByLabelText("2. 粘贴 API Key"), { target: { value: "sk-replay-test" } });
    fireEvent.click(screen.getByRole("button", { name: /保存并下一步/ }));
    expect(await screen.findByText(/本地引擎正在完成最后准备/)).toBeTruthy();
    expect(onSaved).not.toHaveBeenCalled();
  });

  it("Step 2 lets a newly completed Codex OAuth login override an earlier Alibaba Coding Plan click, blocks empty OAuth recommended models (xai-oauth), and redacts reflected probe keys (P1-4 / P1-5)", async () => {
    // 1. P1-4: non-401 probe error echoing .env secret must NEVER leak the key into DOM.
    mocks.envVars = { DEEPSEEK_API_KEY: { is_set: true, redacted_value: "sk-***env" } };
    mocks.revealEnv.mockResolvedValueOnce({ value: "sk-onboarding-secret-echo" });
    mocks.probeProvider.mockResolvedValueOnce({
      ok: false,
      latency_ms: 90,
      model_count: 0,
      sample_models: [],
      status_code: 500,
      error: "upstream rejected token sk-onboarding-secret-echo unexpectedly",
      error_kind: "http",
    });

    const onSaved = vi.fn();
    let oauthData: Array<{ id: string; name: string; flow: string; status: { logged_in: boolean } }> = [
      { id: "openai-codex", name: "ChatGPT / Codex", flow: "device_code", status: { logged_in: false } },
      { id: "xai-oauth", name: "xAI OAuth", flow: "device_code", status: { logged_in: false } },
    ];
    mocks.useOAuthProviders.mockImplementation((enabled?: boolean) => ({
      data: enabled ? oauthData : [],
      isLoading: false,
    }));
    mocks.envVars.DASHSCOPE_CODING_API_KEY = { is_set: true, redacted_value: "sk-***ali" };

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { rerender } = render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/guide"]}>
          <StepModelSetup
            backendReady={true}
            replay={false}
            onBack={vi.fn()}
            onSkip={vi.fn()}
            onSaved={onSaved}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "测试连通" }));
    expect(await screen.findByText(/\[REDACTED\]/)).toBeTruthy();
    expect(document.body.textContent).not.toContain("sk-onboarding-secret-echo");

    // 2. P1-5a: click saved Alibaba Coding Plan FIRST, then complete Codex OAuth login — Save must persist Codex!
    fireEvent.click(screen.getByRole("tab", { name: /订阅账号登录/ }));
    fireEvent.click(screen.getByRole("button", { name: /通义百炼 Coding Plan/ }));

    oauthData = [
      { id: "openai-codex", name: "ChatGPT / Codex", flow: "device_code", status: { logged_in: true } },
      { id: "xai-oauth", name: "xAI OAuth", flow: "device_code", status: { logged_in: false } },
    ];
    mocks.fetchJSON.mockResolvedValueOnce({ model: "gpt-6.3-astra" });
    rerender(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/guide"]}>
          <StepModelSetup
            backendReady={true}
            replay={false}
            onBack={vi.fn()}
            onSkip={vi.fn()}
            onSaved={onSaved}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: /保存并下一步/ }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(mocks.saveConfig).toHaveBeenCalledWith(
      expect.objectContaining({
        model: expect.objectContaining({ provider: "openai-codex", default: "gpt-6.3-astra" }),
      }),
    );

    // 3. P1-5b: completing xai-oauth when recommended-default returns empty model must fail validation and never save empty model.default!
    onSaved.mockClear();
    mocks.saveConfig.mockClear();
    oauthData = [
      { id: "openai-codex", name: "ChatGPT / Codex", flow: "device_code", status: { logged_in: true } },
      { id: "xai-oauth", name: "xAI OAuth", flow: "device_code", status: { logged_in: true } },
    ];
    mocks.fetchJSON.mockResolvedValueOnce({ model: "" });
    rerender(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/guide"]}>
          <StepModelSetup
            backendReady={true}
            replay={false}
            onBack={vi.fn()}
            onSkip={vi.fn()}
            onSaved={onSaved}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: /保存并下一步/ }));
    expect(await screen.findByText(/未能获取「xAI OAuth」的可用默认模型/)).toBeTruthy();
    expect(mocks.saveConfig).not.toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();
  });

  it("Step 2 detects re-login after logging out Codex so Logout Codex -> click Alibaba -> Re-login Codex persists Codex (P1-3)", async () => {
    const onSaved = vi.fn();
    mocks.envVars = { DASHSCOPE_CODING_API_KEY: { is_set: true, redacted_value: "sk-***ali" } };
    let oauthData: Array<{ id: string; name: string; flow: string; status: { logged_in: boolean } }> = [
      { id: "openai-codex", name: "ChatGPT / Codex", flow: "device_code", status: { logged_in: true } },
    ];
    mocks.useOAuthProviders.mockImplementation((enabled?: boolean) => ({
      data: enabled ? oauthData : [],
      isLoading: false,
    }));

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const renderStep = (ui: React.ReactNode) => (
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/guide"]}>{ui}</MemoryRouter>
      </QueryClientProvider>
    );
    const { rerender } = render(
      renderStep(
        <StepModelSetup
          backendReady={true}
          replay={false}
          onBack={vi.fn()}
          onSkip={vi.fn()}
          onSaved={onSaved}
        />,
      ),
    );

    // 1. Open Subscription tab while Codex is initially logged in.
    fireEvent.click(screen.getByRole("tab", { name: /订阅账号登录/ }));

    // 2. Log out of Codex.
    oauthData = [
      { id: "openai-codex", name: "ChatGPT / Codex", flow: "device_code", status: { logged_in: false } },
    ];
    rerender(
      renderStep(
        <StepModelSetup
          backendReady={true}
          replay={false}
          onBack={vi.fn()}
          onSkip={vi.fn()}
          onSaved={onSaved}
        />,
      ),
    );

    // 3. Click saved Alibaba Coding Plan.
    fireEvent.click(screen.getByRole("button", { name: /通义百炼 Coding Plan/ }));

    // 4. Re-login Codex — must be recognized as a new login overriding Alibaba!
    oauthData = [
      { id: "openai-codex", name: "ChatGPT / Codex", flow: "device_code", status: { logged_in: true } },
    ];
    mocks.fetchJSON.mockResolvedValueOnce({ model: "gpt-6.3-astra" });
    rerender(
      renderStep(
        <StepModelSetup
          backendReady={true}
          replay={false}
          onBack={vi.fn()}
          onSkip={vi.fn()}
          onSaved={onSaved}
        />,
      ),
    );

    fireEvent.click(screen.getByRole("button", { name: /保存并下一步/ }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(mocks.saveConfig).toHaveBeenCalledWith(
      expect.objectContaining({
        model: expect.objectContaining({ provider: "openai-codex", default: "gpt-6.3-astra" }),
      }),
    );
  });

  it("LocalDiscoveryCard supports Magpie one-click multi-wire connect, rejects Ollama <64K, and imports env keys only on click", async () => {
    const importAllowlistedEnvKey = vi.fn().mockResolvedValue("sk-deepseek-imported-demo");
    (window as unknown as {
      hermesDesktop: { importAllowlistedEnvKey: typeof importAllowlistedEnvKey };
    }).hermesDesktop = { importAllowlistedEnvKey };

    mocks.localDiscovery = {
      hasBridge: true,
      isFetching: false,
      refetch: vi.fn().mockResolvedValue({}),
      data: {
        generatedAtMs: 1700000000000,
        desktopHermesHome: "/Users/demo/Library/Application Support/hermes-desktop/hermes-home",
        gateways: [
          {
            id: "magpie",
            kind: "magpie",
            label: "Magpie 本机网关",
            version: "0.1.7576",
            baseUrl: "http://127.0.0.1:3425",
            status: "ready",
            detail: "发现 2 个模型，将按协议拆分为 Anthropic / Responses 路由",
            oneClickSupported: true,
            routes: [
              {
                providerId: "custom:magpie-anthropic",
                label: "Magpie (Anthropic)",
                baseUrl: "http://127.0.0.1:3425",
                apiMode: "anthropic_messages",
                models: [{ id: "claude/claude-sonnet-5", contextLength: 200_000 }],
              },
              {
                providerId: "custom:magpie-responses",
                label: "Magpie (Responses)",
                baseUrl: "http://127.0.0.1:3425/v1",
                apiMode: "codex_responses",
                models: [{ id: "codex/gpt-5.4", contextLength: 272_000 }],
              },
            ],
          },
          {
            id: "ollama",
            kind: "ollama",
            label: "Ollama 本机服务",
            baseUrl: "http://127.0.0.1:11434/v1",
            status: "context_too_small",
            detail: "检测到 1 个模型，但上下文窗口均低于 Hermes 最低要求 64,000 tokens",
            oneClickSupported: false,
            routes: [],
          },
          {
            id: "cc-switch",
            kind: "cc_switch",
            label: "CC Switch 本地代理",
            baseUrl: "http://127.0.0.1:15721/v1",
            status: "ready",
            detail: "检测到运行中的 CC Switch 代理（未返回模型列表）",
            oneClickSupported: false,
            routes: [],
            detectedProviderCards: [
              { id: "c1", appType: "hermes", name: "主力中转", isCurrent: true },
            ],
          },
        ],
        envKeys: [
          { envVar: "DEEPSEEK_API_KEY", providerId: "deepseek", providerLabel: "DeepSeek" },
        ],
        cliTools: [
          { id: "codex", label: "Codex CLI", installed: true, path: "/usr/local/bin/codex" },
          { id: "dsh", label: "DSH (DeepSeek Harness)", installed: true, path: "/usr/local/bin/dsh" },
          { id: "claude-code", label: "Claude Code", installed: true, path: "/usr/local/bin/claude" },
        ],
      },
    };

    const onConnected = vi.fn();
    const onPrefill = vi.fn();
    wrap(
      <LocalDiscoveryCard
        variant="onboarding"
        backendReady={true}
        onConnected={onConnected}
        onPrefillCustomEndpoint={onPrefill}
      />,
    );

    expect(screen.getByTestId("local-discovery-card")).toBeTruthy();
    expect(screen.getByText(/复制配置目录路径/)).toBeTruthy();
    expect(screen.getByText(/不直连 Claude 订阅账号/)).toBeTruthy();

    // Passive discovery must NEVER call importAllowlistedEnvKey on mount.
    expect(importAllowlistedEnvKey).not.toHaveBeenCalled();

    // Ollama <64K row must NOT have a one-click connect button.
    const ollamaRow = screen.getByTestId("local-gateway-ollama");
    expect(ollamaRow.querySelector("button")).toBeNull();

    // CC Switch without models offers "填入接口地址".
    const ccRow = screen.getByTestId("local-gateway-cc-switch");
    fireEvent.click(ccRow.querySelector("button")!);
    expect(onPrefill).toHaveBeenCalledWith({
      baseUrl: "http://127.0.0.1:15721/v1",
      label: "CC Switch 本地代理",
    });

    // Magpie one-click writes both routes and calls onConnected.
    const magpieRow = screen.getByTestId("local-gateway-magpie");
    fireEvent.click(magpieRow.querySelector("button")!);
    await waitFor(() => expect(onConnected).toHaveBeenCalledTimes(1));
    expect(mocks.saveConfig).toHaveBeenCalledTimes(1);
    expect(mocks.setRuntimeModel).toHaveBeenCalledWith(
      "claude/claude-sonnet-5",
      "custom:magpie-anthropic",
    );

    // Explicit click on env key imports and saves credential.
    const envRow = screen.getByTestId("local-env-DEEPSEEK_API_KEY");
    fireEvent.click(envRow.querySelector("button")!);
    await waitFor(() => expect(importAllowlistedEnvKey).toHaveBeenCalledWith("DEEPSEEK_API_KEY"));
    await waitFor(() =>
      expect(mocks.setEnv).toHaveBeenCalledWith({
        key: "DEEPSEEK_API_KEY",
        value: "sk-deepseek-imported-demo",
      }),
    );
  });
});
