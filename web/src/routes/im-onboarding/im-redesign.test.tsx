// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createStore, Provider } from "jotai";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { MessagingPlatformInfo, StatusResponse } from "@hermes/protocol";
import { fetchJSON, postJSON, putJSON } from "@/lib/transport";
import { ConfirmProvider } from "@/lib/use-confirm";
import { ImOnboardingRoute, ImPlatformTabs } from "./index";

vi.mock("@/lib/transport", async (original) => ({
  ...(await original<typeof import("@/lib/transport")>()),
  fetchJSON: vi.fn(),
  postJSON: vi.fn(),
  putJSON: vi.fn(),
  deleteJSON: vi.fn(),
}));

const cnPlatforms = [
  MessagingPlatformInfo.parse({
    id: "feishu",
    name: "Feishu",
    enabled: true,
    configured: true,
    gateway_running: true,
    state: "connected",
    env_vars: [
      { key: "FEISHU_APP_ID", required: true, is_set: true },
      { key: "FEISHU_APP_SECRET", required: true, is_set: true },
    ],
  }),
  MessagingPlatformInfo.parse({
    id: "weixin",
    name: "Weixin",
    enabled: true,
    configured: true,
    gateway_running: true,
    state: "connected",
    env_vars: [
      { key: "WEIXIN_ACCOUNT_ID", required: true, is_set: true },
      { key: "WEIXIN_TOKEN", required: true, is_set: true },
    ],
  }),
  MessagingPlatformInfo.parse({
    id: "dingtalk",
    name: "DingTalk",
    enabled: false,
    configured: false,
    state: "disabled",
    env_vars: [
      { key: "DINGTALK_CLIENT_ID", required: true },
      { key: "DINGTALK_CLIENT_SECRET", required: true },
      { key: "DINGTALK_DM_POLICY", required: false },
    ],
  }),
  MessagingPlatformInfo.parse({
    id: "wecom",
    name: "WeCom",
    enabled: false,
    configured: false,
    state: "disabled",
    env_vars: [
      { key: "WECOM_BOT_ID", required: true },
      { key: "WECOM_SECRET", required: true },
    ],
  }),
  MessagingPlatformInfo.parse({
    id: "qqbot",
    name: "QQ Bot",
    enabled: false,
    configured: false,
    state: "disabled",
    env_vars: [
      { key: "QQ_APP_ID", required: true },
      { key: "QQ_CLIENT_SECRET", required: true },
      { key: "QQ_DM_POLICY", required: false },
    ],
  }),
];

function renderApp(path: string, store = createStore()) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <Provider store={store}>
      <QueryClientProvider client={qc}>
        <ConfirmProvider>
          <MemoryRouter initialEntries={[path]}>
            <Routes>
              <Route path="/im/*" element={<ImOnboardingRoute />} />
              <Route path="/background" element={<div>BACKGROUND_PAGE</div>} />
              <Route path="/plugins" element={<div>PLUGINS_PAGE</div>} />
              <Route path="/voice" element={<div>VOICE_PAGE</div>} />
              <Route path="/env-vars" element={<div>ENV_VARS_PAGE</div>} />
            </Routes>
          </MemoryRouter>
        </ConfirmProvider>
      </QueryClientProvider>
    </Provider>,
  );
}

describe("H263 IM onboarding dual-state redesign", () => {
  const originalRuntime = window.__HERMES_RUNTIME__;
  const originalDesktop = window.hermesDesktop;

  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn();
    window.__HERMES_RUNTIME__ = {
      platform: "tauri",
      apiBaseUrl: "http://127.0.0.1:49152",
      gatewayUrl: "ws://127.0.0.1:49152/api/ws",
      connectionMode: "managed",
      nativeGateway: true,
      currentProfile: "default",
    };
  });

  afterEach(() => {
    cleanup();
    window.__HERMES_RUNTIME__ = originalRuntime;
    window.hermesDesktop = originalDesktop;
    vi.resetAllMocks();
  });

  it("ImPlatformTabs displays online status dots and right-side platform summary", async () => {
    vi.mocked(fetchJSON).mockImplementation(async (path: string) => {
      if (path.startsWith("/api/messaging/platforms")) return { platforms: cnPlatforms } as never;
      if (path.startsWith("/api/status")) {
        return StatusResponse.parse({
          version: "1.0.9",
          release_date: "2026-12-30",
          gateway_running: true,
          gateway_state: "running",
          gateway_exit_reason: null,
          gateway_updated_at: null,
          gateway_platforms: {
            feishu: { state: "connected", error_code: null, error_message: null, updated_at: null },
            weixin: { state: "connected", error_code: null, error_message: null, updated_at: null },
          },
          active_sessions: 0,
        }) as never;
      }
      return {} as never;
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = render(
      <Provider store={createStore()}>
        <QueryClientProvider client={qc}>
          <MemoryRouter initialEntries={["/im/feishu"]}>
            <ImPlatformTabs active="feishu" />
          </MemoryRouter>
        </QueryClientProvider>
      </Provider>,
    );

    await screen.findByText(/2 个平台在线/);
    expect(container.querySelectorAll('[data-tab-status-dot="ok"]').length).toBe(2);
  });

  it("Status A (Feishu unconfigured): removes right diagnostic rail, deduplicates QR actions, and hides raw scopes behind disclosure", async () => {
    vi.mocked(fetchJSON).mockImplementation(async (path: string) => {
      if (path.startsWith("/api/messaging/platforms")) {
        return {
          platforms: cnPlatforms.map((p) =>
            p.id === "feishu" ? { ...p, configured: false, enabled: false, state: "not_configured" } : p,
          ),
        } as never;
      }
      if (path.startsWith("/api/status")) {
        return StatusResponse.parse({
          version: "1.0.9",
          release_date: "2026-12-30",
          gateway_running: true,
          gateway_state: "running",
          gateway_exit_reason: null,
          gateway_updated_at: null,
          gateway_platforms: {},
          active_sessions: 0,
        }) as never;
      }
      if (path.startsWith("/api/pairing")) return { pending: [], approved: [] } as never;
      if (path.startsWith("/api/messaging/channels")) return { profile: "default", platforms: [] } as never;
      return {} as never;
    });

    window.hermesDesktop = {
      imOnboardingState: vi.fn(async () => ({
        platform: "feishu",
        currentProfile: "default",
        hermesHome: "/tmp/h",
        envPath: "/tmp/h/.env",
        configured: {},
        feishuGroupPolicy: "disabled",
      })),
      imOnboardingBegin: vi.fn(),
      imOnboardingPoll: vi.fn(),
      imOnboardingApply: vi.fn(),
    } as unknown as typeof window.hermesDesktop;

    renderApp("/im/feishu");

    await screen.findByText("用手机飞书扫一扫");
    // Right floating diagnostic rail must be completely removed.
    expect(screen.queryByLabelText("飞书接入诊断边栏")).toBeNull();
    expect(screen.queryByLabelText("飞书接入上下文")).toBeNull();
    // Deduplicated QR start trigger: never show both "开始扫码" and "生成二维码" simultaneously.
    expect(screen.queryAllByRole("button", { name: /开始扫码|生成二维码/ })).toHaveLength(1);
    // Raw permission scopes hidden by default until user expands disclosure.
    expect(screen.queryByText("im:message.p2p_msg:readonly")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /展开原始权限清单与导入 JSON/ }));
    expect(await screen.findByText("im:message.p2p_msg:readonly")).toBeTruthy();
    // Bottom gateway-ready strip links to /background.
    expect(screen.getByRole("link", { name: /后台保活设置/ }).getAttribute("href")).toBe("/background");
  });

  it("Status B (Feishu connected): renders keepalive card, /sethome card, human-readable access control, streaming toggle, and collapsed details", async () => {
    const saveBackgroundSettings = vi.fn(async (patch) => ({
      closeBehavior: "keep-background",
      preventAppNap: true,
      preventSleepDuringWork: true,
      preventSleepOnAcGateway: false,
      wakeReconnectEnabled: true,
      confirmBeforeQuit: true,
      ...patch,
    }));
    const backgroundWakeReconnect = vi.fn(async () => ({
      ok: true,
      coreWakeAcknowledged: true,
      restarted: false,
    }));
    const setAutostart = vi.fn(async (enabled: boolean) => ({ enabled }));

    vi.mocked(fetchJSON).mockImplementation(async (path: string) => {
      if (path.startsWith("/api/messaging/platforms")) return { platforms: cnPlatforms } as never;
      if (path.startsWith("/api/status")) {
        return StatusResponse.parse({
          version: "1.0.9",
          release_date: "2026-12-30",
          gateway_running: true,
          gateway_state: "running",
          gateway_exit_reason: null,
          gateway_updated_at: null,
          gateway_platforms: {
            feishu: { state: "connected", error_code: null, error_message: null, updated_at: null },
          },
          active_sessions: 0,
        }) as never;
      }
      if (path.startsWith("/api/pairing")) {
        return {
          pending: [
            { platform: "feishu", user_id: "ou_linche_1234", user_name: "林澈", request_id: "req-1", age_minutes: 2 },
          ],
          approved: [{ platform: "feishu", user_id: "ou_owner_0001", user_name: "Enzo" }],
        } as never;
      }
      if (path.startsWith("/api/messaging/channels")) {
        return {
          profile: "default",
          platforms: [
            {
              platform: "feishu",
              name: "Feishu",
              home_channel: { chat_id: "oc_enzo", name: "Enzo（私聊）", thread_id: null, source: "auto_first_dm" },
              reachability: { cron: true, send_message: true, notices: true },
              reasons: {},
              candidates: [
                {
                  chat_id: "oc_enzo",
                  thread_id: null,
                  name: "Enzo（私聊）",
                  chat_type: "dm",
                  session_id: "s1",
                  reachability: { cron: true, send_message: true, notices: true },
                  reasons: {},
                },
              ],
            },
          ],
        } as never;
      }
      if (path.startsWith("/api/config")) {
        return { streaming: { enabled: false }, display: { platforms: {} }, stt: { enabled: true } } as never;
      }
      if (path.startsWith("/api/dashboard/plugins/hub")) return { plugins: [] } as never;
      if (path.startsWith("/api/dashboard/plugins/catalog")) return { entries: [] } as never;
      return {} as never;
    });
    vi.mocked(putJSON).mockResolvedValue({ ok: true } as never);
    vi.mocked(postJSON).mockResolvedValue({ ok: true } as never);

    const imOnboardingBegin = vi.fn();
    window.hermesDesktop = {
      imOnboardingState: vi.fn(async () => ({
        platform: "feishu",
        currentProfile: "default",
        hermesHome: "/tmp/h",
        envPath: "/tmp/h/.env",
        configured: {
          FEISHU_APP_ID: { isSet: true, redactedValue: "cli_••1234" },
          FEISHU_APP_SECRET: { isSet: true, redactedValue: "••••5678" },
          FEISHU_ALLOWED_USERS: { isSet: true, redactedValue: "ou_••owner" },
          FEISHU_CONNECTION_MODE: { isSet: true, value: "websocket", redactedValue: "websocket" },
        },
        feishuGroupPolicy: "disabled",
      })),
      imOnboardingBegin,
      imOnboardingPoll: vi.fn(),
      imOnboardingApply: vi.fn(),
      backgroundStatus: vi.fn(async () => ({
        settings: {
          closeBehavior: "keep-background",
          preventAppNap: true,
          preventSleepDuringWork: true,
          preventSleepOnAcGateway: false,
          wakeReconnectEnabled: true,
          confirmBeforeQuit: true,
        },
        gateway: { running: true, watchdogPhase: "running", platforms: [] },
        dashboard: { running: true },
        autostart: { enabled: true },
        activeTurns: 0,
      })),
      saveBackgroundSettings,
      backgroundWakeReconnect,
      autostartStatus: vi.fn(async () => ({ enabled: true })),
      setAutostart,
    } as unknown as typeof window.hermesDesktop;

    renderApp("/im/feishu");

    // Card 1: Gateway keepalive card + 4 toggles + wake reconnect
    await screen.findByText("消息网关与后台常驻");
    expect(screen.getByRole("link", { name: /完整后台设置/ }).getAttribute("href")).toBe("/background");
    fireEvent.click(screen.getByRole("button", { name: /立即唤醒重连/ }));
    await waitFor(() => expect(backgroundWakeReconnect).toHaveBeenCalledTimes(1));

    const acSleepSwitch = screen.getByRole("switch", { name: /插电 7×24 防休眠/ });
    fireEvent.click(acSleepSwitch);
    await waitFor(() => expect(saveBackgroundSettings).toHaveBeenCalledWith({ preventSleepOnAcGateway: true }));

    // Card 2: HomeChannelCard with /sethome badge & NO legacy manual FEISHU_HOME_CHANNEL input
    expect(screen.getByText("默认主通道")).toBeTruthy();
    expect(screen.getAllByText("/sethome").length).toBeGreaterThan(0);
    expect(screen.queryByPlaceholderText(/oc_xxx/)).toBeNull();

    // Card 3: Access control card with pending badge, inline pairing, no raw open_id in main canvas
    expect(screen.getByText("谁能和它对话")).toBeTruthy();
    expect(screen.getByText(/1 人待批准/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "允许 林澈" })).toBeTruthy();
    expect(screen.queryByPlaceholderText("ou_xxx,ou_yyy")).toBeNull();

    // Card 4: Enhancements & plugins with real streaming sparse patch + restart notice
    expect(screen.getByText("飞书体验增强与插件")).toBeTruthy();
    const streamSwitch = screen.getByRole("switch", { name: /流式回复（消息编辑）/ });
    fireEvent.click(streamSwitch);
    await waitFor(() =>
      expect(vi.mocked(putJSON)).toHaveBeenCalledWith(
        expect.stringMatching(/^\/api\/config(?:\?profile=default)?$/),
        {
          config: {
            streaming: { enabled: true },
            display: { platforms: { feishu: { streaming: true } } },
          },
        },
        expect.anything(),
      ),
    );
    expect(await screen.findByRole("button", { name: /立即重启网关/ })).toBeTruthy();
    expect(screen.getByRole("link", { name: /插件中心/ }).getAttribute("href")).toBe("/plugins");
    expect(screen.getByRole("link", { name: /语音设置/ }).getAttribute("href")).toBe("/voice");

    // Connected state Re-scan button opens controlled QR panel and triggers imOnboardingBegin
    imOnboardingBegin.mockResolvedValueOnce({
      flowId: "rescan-flow-1",
      platform: "feishu",
      status: "pending",
      qrUrl: "https://example.test/rescan",
      qrScanData: "https://example.test/rescan",
      intervalSeconds: 5,
      expiresAtMs: Date.now() + 300_000,
    });
    fireEvent.click(screen.getByRole("button", { name: "重新扫码" }));
    fireEvent.click(await screen.findByRole("button", { name: "开始扫码" }));
    await waitFor(() => expect(imOnboardingBegin).toHaveBeenCalledTimes(1));

    // Bottom collapsed details drawer: hides raw scopes/JSON by default, reveals when expanded
    expect(screen.queryByText("im:message.p2p_msg:readonly")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /连接详情/ }));
    expect(await screen.findByText("im:message.p2p_msg:readonly")).toBeTruthy();
  });

  it("Status B (Weixin connected): hides group switch and streaming toggle, degrades gracefully without Tauri desktop bridge", async () => {
    window.__HERMES_RUNTIME__ = {
      platform: "web",
      connectionMode: "managed",
      currentProfile: "default",
    };
    window.hermesDesktop = undefined;

    vi.mocked(fetchJSON).mockImplementation(async (path: string) => {
      if (path.startsWith("/api/messaging/platforms")) return { platforms: cnPlatforms } as never;
      if (path.startsWith("/api/status")) {
        return StatusResponse.parse({
          version: "1.0.9",
          release_date: "2026-12-30",
          gateway_running: true,
          gateway_state: "running",
          gateway_exit_reason: null,
          gateway_updated_at: null,
          gateway_platforms: {
            weixin: { state: "connected", error_code: null, error_message: null, updated_at: null },
          },
          active_sessions: 0,
        }) as never;
      }
      if (path.startsWith("/api/pairing")) return { pending: [], approved: [] } as never;
      if (path.startsWith("/api/messaging/channels")) return { profile: "default", platforms: [] } as never;
      if (path.startsWith("/api/config")) return { stt: { enabled: true } } as never;
      return {} as never;
    });

    renderApp("/im/weixin");

    await screen.findByText("微信体验与运行边界");
    expect(screen.getByText("个人微信当前仅支持私聊对话")).toBeTruthy();
    expect(screen.queryByRole("switch", { name: /允许在群聊中/ })).toBeNull();
    expect(screen.queryByRole("switch", { name: /流式回复/ })).toBeNull();
    // Non-Tauri browser fallback shows honest status summary without throwing.
    expect(screen.getByText(/在桌面客户端中可直接配置/)).toBeTruthy();
  });

  it("Status B (WeCom connected): renders native streaming switch and elevates wecom_kicked repair banner", async () => {
    vi.mocked(fetchJSON).mockImplementation(async (path: string) => {
      if (path.startsWith("/api/messaging/platforms")) {
        return {
          platforms: [
            ...cnPlatforms.filter((p) => p.id !== "wecom"),
            MessagingPlatformInfo.parse({
              id: "wecom",
              name: "WeCom",
              configured: true,
              enabled: true,
              state: "fatal",
              error_code: "wecom_kicked",
              error_message: "Kicked by server (disconnected_event)",
              env_vars: [
                { key: "WECOM_BOT_ID", required: true },
                { key: "WECOM_SECRET", required: true },
              ],
            }),
          ],
        } as never;
      }
      if (path.startsWith("/api/status")) {
        return StatusResponse.parse({
          version: "1.0.9",
          release_date: "2026-12-30",
          gateway_running: true,
          gateway_state: "running",
          gateway_exit_reason: null,
          gateway_updated_at: null,
          gateway_platforms: {},
          active_sessions: 0,
        }) as never;
      }
      if (path.startsWith("/api/pairing")) return { pending: [], approved: [] } as never;
      if (path.startsWith("/api/messaging/channels")) return { profile: "default", platforms: [] } as never;
      if (path.startsWith("/api/config")) return { streaming: { enabled: false }, display: { platforms: {} } } as never;
      return {} as never;
    });
    vi.mocked(putJSON).mockResolvedValue({ ok: true } as never);
    window.hermesDesktop = {
      imOnboardingState: vi.fn(async () => ({
        platform: "wecom",
        currentProfile: "default",
        hermesHome: "/tmp/h",
        envPath: "/tmp/h/.env",
        configured: {
          WECOM_BOT_ID: { isSet: true, redactedValue: "weco••1001" },
          WECOM_SECRET: { isSet: true, redactedValue: "••••9876" },
        },
        openToAll: false,
        wecomGroupPolicy: "pairing",
      })),
      imOnboardingBegin: vi.fn(),
      imOnboardingPoll: vi.fn(),
      imOnboardingApply: vi.fn(),
    } as unknown as typeof window.hermesDesktop;

    renderApp("/im/wecom");

    expect(await screen.findByText("企业微信连接被另一端顶掉了")).toBeTruthy();
    expect(screen.getByRole("button", { name: "立即重新扫码" })).toBeTruthy();
    const nativeStream = screen.getByRole("switch", { name: "原生流式回复" });
    fireEvent.click(nativeStream);
    await waitFor(() =>
      expect(vi.mocked(putJSON)).toHaveBeenCalledWith(
        expect.stringMatching(/^\/api\/config(?:\?profile=default)?$/),
        {
          config: {
            streaming: { enabled: true },
            display: { platforms: { wecom: { streaming: true } } },
          },
        },
        expect.anything(),
      ),
    );
  });

  it("Status B (DingTalk connected): shows Markdown fallback without card_template_id and AI Card toggle when configured", async () => {
    let configPayload: Record<string, unknown> = { streaming: { enabled: false }, platforms: {} };
    vi.mocked(fetchJSON).mockImplementation(async (path: string) => {
      if (path.startsWith("/api/messaging/platforms")) {
        return {
          platforms: [
            ...cnPlatforms.filter((p) => p.id !== "dingtalk"),
            MessagingPlatformInfo.parse({
              id: "dingtalk",
              name: "DingTalk",
              configured: true,
              enabled: true,
              state: "connected",
              env_vars: [
                { key: "DINGTALK_CLIENT_ID", required: true },
                { key: "DINGTALK_CLIENT_SECRET", required: true },
                { key: "DINGTALK_DM_POLICY", required: false },
              ],
            }),
          ],
        } as never;
      }
      if (path.startsWith("/api/status")) {
        return StatusResponse.parse({
          version: "1.0.9",
          release_date: "2026-12-30",
          gateway_running: true,
          gateway_state: "running",
          gateway_exit_reason: null,
          gateway_updated_at: null,
          gateway_platforms: {},
          active_sessions: 0,
        }) as never;
      }
      if (path.startsWith("/api/pairing")) return { pending: [], approved: [] } as never;
      if (path.startsWith("/api/messaging/channels")) return { profile: "default", platforms: [] } as never;
      if (path.startsWith("/api/config")) return configPayload as never;
      return {} as never;
    });
    vi.mocked(putJSON).mockResolvedValue({ ok: true } as never);
    window.hermesDesktop = {
      imOnboardingState: vi.fn(async () => ({
        platform: "dingtalk",
        currentProfile: "default",
        hermesHome: "/tmp/h",
        envPath: "/tmp/h/.env",
        configured: {
          DINGTALK_CLIENT_ID: { isSet: true, redactedValue: "ding••1" },
          DINGTALK_CLIENT_SECRET: { isSet: true, redactedValue: "••••sec" },
        },
        dingtalkOpenToAll: false,
      })),
      imOnboardingBegin: vi.fn(),
      imOnboardingPoll: vi.fn(),
      imOnboardingApply: vi.fn(),
    } as unknown as typeof window.hermesDesktop;

    const first = renderApp("/im/dingtalk");
    expect(await screen.findByText("默认 Markdown")).toBeTruthy();
    expect(screen.queryByRole("switch", { name: "AI Card 流式回复" })).toBeNull();
    first.unmount();

    configPayload = {
      streaming: { enabled: true },
      display: { platforms: { dingtalk: { streaming: true } } },
      platforms: { dingtalk: { extra: { card_template_id: "tpl-ai-card-1" } } },
    };
    renderApp("/im/dingtalk");
    const aiCardSwitch = await screen.findByRole("switch", { name: "AI Card 流式回复" });
    expect(aiCardSwitch.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(aiCardSwitch);
    await waitFor(() =>
      expect(vi.mocked(putJSON)).toHaveBeenCalledWith(
        expect.stringMatching(/^\/api\/config(?:\?profile=default)?$/),
        {
          config: {
            display: { platforms: { dingtalk: { streaming: false } } },
          },
        },
        expect.anything(),
      ),
    );
  });

  it("Status B (QQ connected): renders honest non-streaming tiles and elevates 4014 repair banner", async () => {
    vi.mocked(fetchJSON).mockImplementation(async (path: string) => {
      if (path.startsWith("/api/messaging/platforms")) {
        return {
          platforms: [
            ...cnPlatforms.filter((p) => p.id !== "qqbot"),
            MessagingPlatformInfo.parse({
              id: "qqbot",
              name: "QQ Bot",
              configured: true,
              enabled: true,
              state: "fatal",
              error_code: "qq_intent_not_authorized",
              error_message: "QQ bot intent is not authorized (4014)",
              env_vars: [
                { key: "QQ_APP_ID", required: true },
                { key: "QQ_CLIENT_SECRET", required: true },
                { key: "QQ_DM_POLICY", required: false },
                { key: "QQ_GROUP_POLICY", required: false },
              ],
            }),
          ],
        } as never;
      }
      if (path.startsWith("/api/status")) {
        return StatusResponse.parse({
          version: "1.0.9",
          release_date: "2026-12-30",
          gateway_running: true,
          gateway_state: "running",
          gateway_exit_reason: null,
          gateway_updated_at: null,
          gateway_platforms: {},
          active_sessions: 0,
        }) as never;
      }
      if (path.startsWith("/api/pairing")) return { pending: [], approved: [] } as never;
      if (path.startsWith("/api/messaging/channels")) return { profile: "default", platforms: [] } as never;
      if (path.startsWith("/api/config")) return { stt: { enabled: true } } as never;
      return {} as never;
    });
    window.hermesDesktop = {
      imOnboardingState: vi.fn(async () => ({
        platform: "qqbot",
        currentProfile: "default",
        hermesHome: "/tmp/h",
        envPath: "/tmp/h/.env",
        configured: {
          QQ_APP_ID: { isSet: true, redactedValue: "••000888" },
          QQ_CLIENT_SECRET: { isSet: true, redactedValue: "••••9876" },
        },
        openToAll: false,
        qqGroupPolicy: "pairing",
      })),
      imOnboardingBegin: vi.fn(),
      imOnboardingPoll: vi.fn(),
      imOnboardingApply: vi.fn(),
    } as unknown as typeof window.hermesDesktop;

    renderApp("/im/qq");
    expect(await screen.findByText("QQ 机器人未开通私聊或群聊 @ 事件权限（4014）")).toBeTruthy();
    expect(screen.getByText("QQ 体验与运行边界")).toBeTruthy();
    expect(screen.queryByRole("switch", { name: /流式回复/ })).toBeNull();
  });
});
