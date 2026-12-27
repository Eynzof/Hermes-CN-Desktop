// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostOS } from "@/lib/runtime";
import { BUILTIN_PROVIDER_CATALOG } from "@/lib/provider-catalog";
import { __resetUiStoreForTests } from "@/lib/ui-store";
import { __resetOnboardingStateCacheForTests, readOnboardingState } from "@/lib/onboarding-state";
import { StepWelcome } from "./step-welcome";
import { StepModelSetup } from "./step-model-setup";
import { StepQuickTour } from "./step-quick-tour";
import { GuideRoute } from "@/routes/guide";

const mocks = vi.hoisted(() => ({
  hostOs: "macos" as HostOS,
  backendReady: true,
  config: {} as Record<string, unknown>,
  modelInfo: { model: "", provider: "", effective_context_length: 0 },
  saveConfig: vi.fn().mockResolvedValue({ ok: true }),
  setEnv: vi.fn().mockResolvedValue({ ok: true }),
  probeProvider: vi.fn(),
  setRuntimeModel: vi.fn().mockResolvedValue({ ok: true }),
  probeChatCompletions: vi.fn(),
  probeAnthropic: vi.fn(),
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
  useEnvVars: () => ({ data: {}, isLoading: false }),
  useSetEnv: () => ({ mutateAsync: mocks.setEnv }),
}));

vi.mock("@/hooks/use-gateway", () => ({
  useGateway: () => ({
    probeProvider: mocks.probeProvider,
    setRuntimeModel: mocks.setRuntimeModel,
  }),
}));

vi.mock("@/hooks/use-provider-catalog", () => ({
  useProviderCatalog: () => ({ catalog: BUILTIN_PROVIDER_CATALOG, message: "" }),
}));

vi.mock("@/hooks/use-oauth-providers", () => ({
  useOAuthProviders: () => ({ data: [], isLoading: false }),
}));

vi.mock("@/routes/settings-oauth-section", () => ({
  OAuthProvidersSection: () => <div data-testid="oauth-providers-mock">OAuth Providers</div>,
}));

vi.mock("@/routes/settings-connection-section", () => ({
  ConnectionSection: ({ onApplied }: { onApplied?: () => void }) => (
    <div data-testid="external-connection-mock">
      <button type="button" onClick={onApplied}>应用外部连接</button>
    </div>
  ),
}));

vi.mock("@/lib/provider-probe", () => ({
  probeChatCompletionsProvider: mocks.probeChatCompletions,
  probeAnthropicMessagesProvider: mocks.probeAnthropic,
}));

function wrap(node: React.ReactNode, initialEntry = "/guide") {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <Routes>
          <Route path="/guide" element={node} />
          <Route path="/" element={<div data-testid="workbench-home">工作台主页</div>} />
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
  mocks.modelInfo = { model: "", provider: "", effective_context_length: 0 };
  mocks.saveConfig.mockClear();
  mocks.setEnv.mockClear();
  mocks.probeProvider.mockReset();
  mocks.probeChatCompletions.mockReset();
  mocks.probeAnthropic.mockReset();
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
        onSaved={onSaved}
      />,
    );

    fireEvent.change(screen.getByLabelText("2. 粘贴 API Key"), { target: { value: "sk-test-demo-key" } });
    fireEvent.click(screen.getByRole("button", { name: "测试连通" }));
    expect(await screen.findByText(/已连通 · DeepSeek V4 Flash · 响应 280ms/)).toBeTruthy();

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
    expect(screen.getByText(/任何页面按 Ctrl\+K（macOS 按 ⌘K）/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /现在扫码绑定/ }));
    expect(onBind).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: /进入工作台，开始第一件事/ }));
    expect(onFinish).toHaveBeenCalledTimes(1);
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
});
