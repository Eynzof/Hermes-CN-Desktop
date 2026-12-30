// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createStore, Provider } from "jotai";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { MessagingPlatformInfo, StatusResponse } from "@hermes/protocol";
import { fetchJSON, postJSON, putJSON } from "@/lib/transport";
import { ConfirmProvider } from "@/lib/use-confirm";
import { activeProfileAtom } from "@/stores/ui";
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
    window.localStorage.clear();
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
    createStore().set(activeProfileAtom, "default");
    window.localStorage.clear();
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

  it("P0 (a): ImPlatformTabs on non-default profile 'work' never leaks default profile green dots under loading, 404, or disabled/null state", async () => {
    window.__HERMES_RUNTIME__ = {
      platform: "tauri",
      apiBaseUrl: "http://127.0.0.1:49152",
      gatewayUrl: "ws://127.0.0.1:49152/api/ws",
      connectionMode: "managed",
      nativeGateway: true,
      currentProfile: "work",
    };

    const statusWithDefaultOnline = StatusResponse.parse({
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
    });

    const renderTabsForWork = () => {
      const store = createStore();
      store.set(activeProfileAtom, "work");
      const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      return render(
        <Provider store={store}>
          <QueryClientProvider client={qc}>
            <MemoryRouter initialEntries={["/im/feishu"]}>
              <ImPlatformTabs active="feishu" />
            </MemoryRouter>
          </QueryClientProvider>
        </Provider>,
      );
    };

    // Sub-case 1: /api/messaging/platforms?profile=work still loading
    vi.mocked(fetchJSON).mockImplementation((path: string) => {
      if (path.startsWith("/api/messaging/platforms")) return new Promise(() => {}) as never;
      if (path.startsWith("/api/status")) return Promise.resolve(statusWithDefaultOnline) as never;
      return Promise.resolve({}) as never;
    });
    const loadingView = renderTabsForWork();
    await waitFor(() =>
      expect(vi.mocked(fetchJSON)).toHaveBeenCalledWith(
        expect.stringContaining("/api/status"),
        expect.anything(),
        expect.anything(),
      ),
    );
    expect(loadingView.container.querySelectorAll('[data-tab-status-dot="ok"]').length).toBe(0);
    expect(screen.getByTestId("im-tabs-summary").textContent).not.toContain("个平台在线");
    loadingView.unmount();

    // Sub-case 2: /api/messaging/platforms?profile=work returns 404
    vi.mocked(fetchJSON).mockImplementation(async (path: string) => {
      if (path.startsWith("/api/messaging/platforms")) throw new Error("HTTP 404: Not Found");
      if (path.startsWith("/api/status")) return statusWithDefaultOnline as never;
      return {} as never;
    });
    const errorView = renderTabsForWork();
    await waitFor(() =>
      expect(vi.mocked(fetchJSON)).toHaveBeenCalledWith(
        "/api/messaging/platforms?profile=work",
        expect.anything(),
        expect.anything(),
      ),
    );
    await new Promise((r) => setTimeout(r, 20));
    expect(errorView.container.querySelectorAll('[data-tab-status-dot="ok"]').length).toBe(0);
    expect(screen.getByTestId("im-tabs-summary").textContent).not.toContain("个平台在线");
    errorView.unmount();

    // Sub-case 3: /api/messaging/platforms?profile=work returns { enabled: false, configured: false, state: null }
    vi.mocked(fetchJSON).mockImplementation(async (path: string) => {
      if (path.startsWith("/api/messaging/platforms")) {
        return {
          platforms: [
            MessagingPlatformInfo.parse({
              id: "feishu",
              name: "Feishu",
              enabled: false,
              configured: false,
              state: null,
              env_vars: [],
            }),
            MessagingPlatformInfo.parse({
              id: "weixin",
              name: "Weixin",
              enabled: false,
              configured: false,
              state: null,
              env_vars: [],
            }),
          ],
        } as never;
      }
      if (path.startsWith("/api/status")) return statusWithDefaultOnline as never;
      return {} as never;
    });
    const disabledView = renderTabsForWork();
    await waitFor(() =>
      expect(screen.getByTestId("im-tabs-summary").textContent).toContain("当前档案：work"),
    );
    await new Promise((r) => setTimeout(r, 20));
    expect(disabledView.container.querySelectorAll('[data-tab-status-dot="ok"]').length).toBe(0);
    expect(screen.getByTestId("im-tabs-summary").textContent).not.toContain("个平台在线");
    disabledView.unmount();
  });

  it("P0 (b): ImPlatformTabs ignores api_server running entry and respects writer_pid guard on legacy fallback", async () => {
    // Legacy kernel 404 fallback on default profile with api_server: running + feishu: connected
    vi.mocked(fetchJSON).mockImplementation(async (path: string) => {
      if (path.startsWith("/api/messaging/platforms")) throw new Error("HTTP 404: Not Found");
      if (path.startsWith("/api/status")) {
        return {
          version: "1.0.9",
          release_date: "2026-12-30",
          gateway_running: true,
          gateway_pid: 4242,
          gateway_state: "running",
          gateway_exit_reason: null,
          gateway_updated_at: null,
          gateway_platforms: {
            api_server: { state: "running", error_code: null, error_message: null, updated_at: null },
            feishu: {
              state: "connected",
              error_code: null,
              error_message: null,
              updated_at: null,
              writer_pid: 4242,
            },
            weixin: {
              state: "connected",
              error_code: null,
              error_message: null,
              updated_at: null,
              writer_pid: 9999,
            },
          },
          active_sessions: 0,
        } as never;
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

    // Only feishu (writer_pid === gateway_pid) counts; api_server is ignored and stale weixin writer_pid is rejected.
    await screen.findByText(/1 个平台在线/);
    expect(container.querySelectorAll('[data-tab-status-dot="ok"]').length).toBe(1);
  });

  it("P0 (c): ImPlatformTabs shows 0 green dots when gateway_running is false despite stale gateway_platforms", async () => {
    const staleStatus = StatusResponse.parse({
      version: "1.0.9",
      release_date: "2026-12-30",
      gateway_running: false,
      gateway_state: "stopped",
      gateway_exit_reason: null,
      gateway_updated_at: null,
      gateway_platforms: {
        feishu: { state: "connected", error_code: null, error_message: null, updated_at: null },
        weixin: { state: "connected", error_code: null, error_message: null, updated_at: null },
      },
      active_sessions: 0,
    });

    // Case 1: legacy 404 fallback + gateway_running: false
    vi.mocked(fetchJSON).mockImplementation(async (path: string) => {
      if (path.startsWith("/api/messaging/platforms")) throw new Error("HTTP 404: Not Found");
      if (path.startsWith("/api/status")) return staleStatus as never;
      return {} as never;
    });
    const qc1 = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view1 = render(
      <Provider store={createStore()}>
        <QueryClientProvider client={qc1}>
          <MemoryRouter initialEntries={["/im/feishu"]}>
            <ImPlatformTabs active="feishu" />
          </MemoryRouter>
        </QueryClientProvider>
      </Provider>,
    );
    await waitFor(() =>
      expect(vi.mocked(fetchJSON)).toHaveBeenCalledWith(
        expect.stringContaining("/api/status"),
        expect.anything(),
        expect.anything(),
      ),
    );
    await new Promise((r) => setTimeout(r, 20));
    expect(view1.container.querySelectorAll('[data-tab-status-dot="ok"]').length).toBe(0);
    expect(screen.getByTestId("im-tabs-summary").textContent).not.toContain("个平台在线");
    view1.unmount();

    // Case 2: platform rows present with state: null / connected while gateway_running: false
    vi.mocked(fetchJSON).mockImplementation(async (path: string) => {
      if (path.startsWith("/api/messaging/platforms")) {
        return {
          platforms: [
            MessagingPlatformInfo.parse({
              id: "feishu",
              name: "Feishu",
              enabled: true,
              configured: true,
              state: null,
              env_vars: [],
            }),
            MessagingPlatformInfo.parse({
              id: "weixin",
              name: "Weixin",
              enabled: true,
              configured: true,
              state: "connected",
              env_vars: [],
            }),
          ],
        } as never;
      }
      if (path.startsWith("/api/status")) return staleStatus as never;
      return {} as never;
    });
    const qc2 = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view2 = render(
      <Provider store={createStore()}>
        <QueryClientProvider client={qc2}>
          <MemoryRouter initialEntries={["/im/feishu"]}>
            <ImPlatformTabs active="feishu" />
          </MemoryRouter>
        </QueryClientProvider>
      </Provider>,
    );
    await new Promise((r) => setTimeout(r, 30));
    expect(view2.container.querySelectorAll('[data-tab-status-dot="ok"]').length).toBe(0);
    expect(screen.getByTestId("im-tabs-summary").textContent).not.toContain("个平台在线");
    view2.unmount();
  });

  it("P1: Feishu Setup preserves pre-selected open policy when QR omits openId and renders styled Field for allowlist", async () => {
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
    vi.mocked(putJSON).mockResolvedValue({ ok: true } as never);

    const imOnboardingApply = vi.fn(async () => ({
      ok: true,
      platform: "feishu",
      currentProfile: "default",
      envPath: "/tmp/h/.env",
      written: {},
      restart: { requested: true, ok: true, message: "ok" },
    }));
    window.hermesDesktop = {
      imOnboardingState: vi.fn(async () => ({
        platform: "feishu",
        currentProfile: "default",
        hermesHome: "/tmp/h",
        envPath: "/tmp/h/.env",
        configured: {},
        feishuGroupPolicy: "disabled",
      })),
      imOnboardingBegin: vi.fn(async () => ({
        flowId: "feishu-no-openid",
        platform: "feishu",
        status: "pending",
        qrUrl: "https://example.test/feishu",
        qrScanData: "https://example.test/feishu",
        intervalSeconds: 5,
        expiresAtMs: Date.now() + 300_000,
      })),
      imOnboardingPoll: vi.fn(async () => ({
        flowId: "feishu-no-openid",
        platform: "feishu",
        status: "confirmed",
        intervalSeconds: 5,
        expiresAtMs: Date.now() + 300_000,
        credentialSummary: {
          appId: { isSet: true, redactedValue: "cli_••1111" },
          appSecret: { isSet: true, redactedValue: "••••2222" },
        },
      })),
      imOnboardingApply,
    } as unknown as typeof window.hermesDesktop;

    renderApp("/im/feishu");
    await screen.findByText("用手机飞书扫一扫");

    // Pre-select "所有私聊可用" BEFORE scanning
    fireEvent.click(screen.getByRole("radio", { name: "所有私聊可用" }));
    fireEvent.click(screen.getByRole("button", { name: "开始扫码" }));
    await waitFor(() => expect(window.hermesDesktop!.imOnboardingBegin).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: "立即检查" }));
    await screen.findByText(/扫码结果/);

    // Pre-selection "open" must NOT be silently dropped to "pairing"
    expect(screen.getByRole("radio", { name: "所有私聊" }).getAttribute("aria-checked")).toBe("true");

    // Switch briefly to "仅限名单" to verify styled <Field> replaces broken s.fieldTop
    fireEvent.click(screen.getByRole("radio", { name: "仅限名单" }));
    const allowInput = screen.getByPlaceholderText("ou_xxx,ou_yyy");
    const fieldLabel = allowInput.closest("label");
    expect(fieldLabel?.getAttribute("title")).toBe("FEISHU_ALLOWED_USERS");
    expect(fieldLabel?.querySelector("small")?.textContent).toContain("open_id");

    // Switch back to "所有私聊" and save
    fireEvent.click(screen.getByRole("radio", { name: "所有私聊" }));
    fireEvent.click(screen.getByRole("button", { name: "保存并启动网关" }));
    await waitFor(() => expect(imOnboardingApply).toHaveBeenCalledTimes(1));
    expect((imOnboardingApply.mock.calls[0] as unknown as [{ settings: Record<string, string> }])[0].settings.FEISHU_ALLOW_ALL_USERS).toBe("true");
  });

  it("P1: Feishu Connected re-scan preserves saved open and multi-user allowlist policies without resetting to scanned", async () => {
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
          gateway_platforms: {},
          active_sessions: 0,
        }) as never;
      }
      if (path.startsWith("/api/pairing")) return { pending: [], approved: [] } as never;
      if (path.startsWith("/api/messaging/channels")) return { profile: "default", platforms: [] } as never;
      if (path.startsWith("/api/config")) return { streaming: { enabled: false }, stt: { enabled: true } } as never;
      if (path.startsWith("/api/dashboard/plugins/hub")) return { plugins: [] } as never;
      return {} as never;
    });
    vi.mocked(putJSON).mockResolvedValue({ ok: true } as never);

    // Sub-case 1: saved "open" policy preserved across Connected re-scan
    const applyOpen = vi.fn(async () => ({
      ok: true,
      platform: "feishu",
      currentProfile: "default",
      envPath: "/tmp/h/.env",
      written: {},
      restart: { requested: true, ok: true, message: "ok" },
    }));
    window.hermesDesktop = {
      imOnboardingState: vi.fn(async () => ({
        platform: "feishu",
        currentProfile: "default",
        hermesHome: "/tmp/h",
        envPath: "/tmp/h/.env",
        configured: {
          FEISHU_APP_ID: { isSet: true, redactedValue: "cli_••1111" },
          FEISHU_APP_SECRET: { isSet: true, redactedValue: "••••2222" },
          FEISHU_ALLOW_ALL_USERS: { isSet: true, value: "true", redactedValue: "true" },
        },
        feishuGroupPolicy: "disabled",
      })),
      imOnboardingBegin: vi.fn(async () => ({
        flowId: "rescan-open-1",
        platform: "feishu",
        status: "pending",
        qrUrl: "https://example.test/feishu",
        qrScanData: "https://example.test/feishu",
        intervalSeconds: 5,
        expiresAtMs: Date.now() + 300_000,
      })),
      imOnboardingPoll: vi.fn(async () => ({
        flowId: "rescan-open-1",
        platform: "feishu",
        status: "confirmed",
        intervalSeconds: 5,
        expiresAtMs: Date.now() + 300_000,
        credentialSummary: {
          appId: { isSet: true, redactedValue: "cli_••3333" },
          appSecret: { isSet: true, redactedValue: "••••4444" },
          openId: { isSet: true, redactedValue: "ou_••rescan", fingerprint: "sha256:r1" },
        },
      })),
      imOnboardingApply: applyOpen,
    } as unknown as typeof window.hermesDesktop;

    const openView = renderApp("/im/feishu");
    await screen.findByText("谁能和它对话");
    // Polish 1: persistent open-mode warning visible even when !dirty && !manageOpen
    expect(screen.getByTestId("access-control-open-warning")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "重新扫码" }));
    fireEvent.click(await screen.findByRole("button", { name: "开始扫码" }));
    await waitFor(() => expect(window.hermesDesktop!.imOnboardingBegin).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: "立即检查" }));
    await screen.findByText(/扫码结果/);
    fireEvent.click(screen.getByRole("button", { name: "保存并启动网关" }));
    await waitFor(() => expect(applyOpen).toHaveBeenCalledTimes(1));
    expect((applyOpen.mock.calls[0] as unknown as [{ settings: Record<string, string> }])[0].settings.FEISHU_ALLOW_ALL_USERS).toBe("true");
    openView.unmount();

    // Sub-case 2: saved multi-user allowlist preserved (not wiped to scannedOpenId) across Connected re-scan
    const applyAllowlist = vi.fn(async () => ({
      ok: true,
      platform: "feishu",
      currentProfile: "default",
      envPath: "/tmp/h/.env",
      written: {},
      restart: { requested: true, ok: true, message: "ok" },
    }));
    window.hermesDesktop = {
      imOnboardingState: vi.fn(async () => ({
        platform: "feishu",
        currentProfile: "default",
        hermesHome: "/tmp/h",
        envPath: "/tmp/h/.env",
        configured: {
          FEISHU_APP_ID: { isSet: true, redactedValue: "cli_••1111" },
          FEISHU_APP_SECRET: { isSet: true, redactedValue: "••••2222" },
          FEISHU_ALLOW_ALL_USERS: { isSet: true, value: "false", redactedValue: "false" },
          FEISHU_ALLOWED_USERS: { isSet: true, redactedValue: "ou_••u1,ou_••u2" },
        },
        feishuGroupPolicy: "disabled",
      })),
      imOnboardingBegin: vi.fn(async () => ({
        flowId: "rescan-allow-1",
        platform: "feishu",
        status: "pending",
        qrUrl: "https://example.test/feishu",
        qrScanData: "https://example.test/feishu",
        intervalSeconds: 5,
        expiresAtMs: Date.now() + 300_000,
      })),
      imOnboardingPoll: vi.fn(async () => ({
        flowId: "rescan-allow-1",
        platform: "feishu",
        status: "confirmed",
        intervalSeconds: 5,
        expiresAtMs: Date.now() + 300_000,
        credentialSummary: {
          appId: { isSet: true, redactedValue: "cli_••5555" },
          appSecret: { isSet: true, redactedValue: "••••6666" },
          openId: { isSet: true, redactedValue: "ou_••rescan2", fingerprint: "sha256:r2" },
        },
      })),
      imOnboardingApply: applyAllowlist,
    } as unknown as typeof window.hermesDesktop;

    renderApp("/im/feishu");
    await screen.findByText("谁能和它对话");
    fireEvent.click(screen.getByRole("button", { name: "重新扫码" }));
    fireEvent.click(await screen.findByRole("button", { name: "开始扫码" }));
    await waitFor(() => expect(window.hermesDesktop!.imOnboardingBegin).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: "立即检查" }));
    await screen.findByText(/扫码结果/);
    fireEvent.click(screen.getByRole("button", { name: "保存并启动网关" }));
    await waitFor(() => expect(applyAllowlist).toHaveBeenCalledTimes(1));
    const allowSettings = (applyAllowlist.mock.calls[0] as unknown as [{ settings: Record<string, string> }])[0].settings;
    expect(allowSettings.FEISHU_ALLOW_ALL_USERS).toBe("false");
    expect(allowSettings).not.toHaveProperty("FEISHU_ALLOWED_USERS");
  });

  it("P1: Weixin Setup highlights default allowlist, preserves explicit pairing after QR, and supports manual wxid fallback when QR omits userId", async () => {
    vi.mocked(fetchJSON).mockImplementation(async (path: string) => {
      if (path.startsWith("/api/messaging/platforms")) {
        return {
          platforms: cnPlatforms.map((p) =>
            p.id === "weixin" ? { ...p, configured: false, enabled: false, state: "not_configured" } : p,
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
    vi.mocked(putJSON).mockResolvedValue({ ok: true } as never);

    // Sub-case 1: initial default is allowlist; explicit pairing choice survives QR confirm with userId
    const applyPairing = vi.fn(async () => ({
      ok: true,
      platform: "weixin",
      currentProfile: "default",
      envPath: "/tmp/h/.env",
      written: {},
      restart: { requested: true, ok: true, message: "ok" },
    }));
    window.hermesDesktop = {
      imOnboardingState: vi.fn(async () => ({
        platform: "weixin",
        currentProfile: "default",
        hermesHome: "/tmp/h",
        envPath: "/tmp/h/.env",
        configured: {},
      })),
      imOnboardingBegin: vi.fn(async () => ({
        flowId: "wx-pairing-1",
        platform: "weixin",
        status: "pending",
        qrUrl: "https://example.test/wx",
        qrScanData: "https://example.test/wx",
        intervalSeconds: 2,
        expiresAtMs: Date.now() + 300_000,
      })),
      imOnboardingPoll: vi.fn(async () => ({
        flowId: "wx-pairing-1",
        platform: "weixin",
        status: "confirmed",
        intervalSeconds: 2,
        expiresAtMs: Date.now() + 300_000,
        credentialSummary: {
          accountId: { isSet: true, redactedValue: "wx_••new", fingerprint: "sha256:wx1" },
          token: { isSet: true, redactedValue: "••••tok", fingerprint: "sha256:tok1" },
          userId: { isSet: true, redactedValue: "wxid_••me", fingerprint: "sha256:u1" },
        },
      })),
      imOnboardingApply: applyPairing,
      backgroundStatus: vi.fn(async () => ({ activeTurns: 0, activeTurnsUnknown: false })),
    } as unknown as typeof window.hermesDesktop;

    const pairingView = renderApp("/im/weixin");
    await screen.findByText("用手机微信扫一扫");
    // Default radio matches "仅限扫码本人（默认）"
    expect(screen.getByRole("radio", { name: "仅限扫码本人（默认）" }).getAttribute("aria-checked")).toBe("true");
    // Explicitly choose pairing BEFORE scanning
    fireEvent.click(screen.getByRole("radio", { name: "陌生人先申请我批准" }));
    expect(screen.getByRole("radio", { name: "陌生人先申请我批准" }).getAttribute("aria-checked")).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "开始扫码" }));
    await waitFor(() => expect(window.hermesDesktop!.imOnboardingBegin).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: "立即检查" }));
    await screen.findByText(/已拿到微信扫码信息/);

    // Must NOT be silently overwritten back to allowlist
    expect(screen.getByRole("radio", { name: "陌生人先申请我批准" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "保存并启动网关" }));
    await waitFor(() => expect(applyPairing).toHaveBeenCalledTimes(1));
    expect((applyPairing.mock.calls[0] as unknown as [{ settings: Record<string, string> }])[0].settings.WEIXIN_DM_POLICY).toBe("pairing");
    pairingView.unmount();

    // Sub-case 2: default allowlist + QR confirms WITHOUT userId renders manual wxid input so save is never deadlocked
    const applyManualAllow = vi.fn(async () => ({
      ok: true,
      platform: "weixin",
      currentProfile: "default",
      envPath: "/tmp/h/.env",
      written: {},
      restart: { requested: true, ok: true, message: "ok" },
    }));
    window.hermesDesktop = {
      imOnboardingState: vi.fn(async () => ({
        platform: "weixin",
        currentProfile: "default",
        hermesHome: "/tmp/h",
        envPath: "/tmp/h/.env",
        configured: {},
      })),
      imOnboardingBegin: vi.fn(async () => ({
        flowId: "wx-no-uid-1",
        platform: "weixin",
        status: "pending",
        qrUrl: "https://example.test/wx",
        qrScanData: "https://example.test/wx",
        intervalSeconds: 2,
        expiresAtMs: Date.now() + 300_000,
      })),
      imOnboardingPoll: vi.fn(async () => ({
        flowId: "wx-no-uid-1",
        platform: "weixin",
        status: "confirmed",
        intervalSeconds: 2,
        expiresAtMs: Date.now() + 300_000,
        credentialSummary: {
          accountId: { isSet: true, redactedValue: "wx_••new2", fingerprint: "sha256:wx2" },
          token: { isSet: true, redactedValue: "••••tok2", fingerprint: "sha256:tok2" },
        },
      })),
      imOnboardingApply: applyManualAllow,
      backgroundStatus: vi.fn(async () => ({ activeTurns: 0, activeTurnsUnknown: false })),
    } as unknown as typeof window.hermesDesktop;

    renderApp("/im/weixin");
    await screen.findByText("用手机微信扫一扫");
    fireEvent.click(screen.getByRole("button", { name: "开始扫码" }));
    await waitFor(() => expect(window.hermesDesktop!.imOnboardingBegin).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: "立即检查" }));
    await screen.findByText(/已拿到微信扫码信息/);

    const wxidInput = screen.getByPlaceholderText("wxid_xxx,wxid_yyy");
    const saveBtn = screen.getByRole("button", { name: "保存并启动网关" }) as HTMLButtonElement;
    expect(saveBtn.disabled).toBe(true);
    fireEvent.change(wxidInput, { target: { value: "wxid_manual_owner" } });
    expect(saveBtn.disabled).toBe(false);
    fireEvent.click(saveBtn);
    await waitFor(() => expect(applyManualAllow).toHaveBeenCalledTimes(1));
    expect((applyManualAllow.mock.calls[0] as unknown as [{ settings: Record<string, string> }])[0].settings).toMatchObject({
      WEIXIN_DM_POLICY: "allowlist",
      WEIXIN_ALLOWED_USERS: "wxid_manual_owner",
    });
  });

  it("Polish: repair banner rescan keeps panel open, bundledOnly skips catalog fetch, and Weixin summarizes multi-user allowlist", async () => {
    const fetchedPaths: string[] = [];
    vi.mocked(fetchJSON).mockImplementation(async (path: string) => {
      fetchedPaths.push(path);
      if (path.startsWith("/api/messaging/platforms")) {
        return {
          platforms: [
            ...cnPlatforms.filter((p) => p.id !== "feishu"),
            MessagingPlatformInfo.parse({
              id: "feishu",
              name: "Feishu",
              enabled: true,
              configured: true,
              state: "fatal",
              error_code: "auth_failed",
              error_message: "invalid app_secret",
              env_vars: [],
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
      if (path.startsWith("/api/config")) return { streaming: { enabled: false }, stt: { enabled: true } } as never;
      if (path.startsWith("/api/dashboard/plugins/hub")) return { plugins: [] } as never;
      if (path.startsWith("/api/dashboard/plugins/catalog")) return { entries: [] } as never;
      return {} as never;
    });

    window.hermesDesktop = {
      imOnboardingState: vi.fn(async ({ platform }: { platform: string }) =>
        platform === "feishu"
          ? {
              platform: "feishu",
              currentProfile: "default",
              hermesHome: "/tmp/h",
              envPath: "/tmp/h/.env",
              configured: {
                FEISHU_APP_ID: { isSet: true, redactedValue: "cli_••1234" },
                FEISHU_APP_SECRET: { isSet: true, redactedValue: "••••5678" },
              },
              feishuGroupPolicy: "disabled",
            }
          : {
              platform: "weixin",
              currentProfile: "default",
              hermesHome: "/tmp/h",
              envPath: "/tmp/h/.env",
              configured: {
                WEIXIN_ACCOUNT_ID: { isSet: true, redactedValue: "wx_••1234" },
                WEIXIN_TOKEN: { isSet: true, redactedValue: "••••5678" },
                WEIXIN_DM_POLICY: { isSet: true, value: "allowlist", redactedValue: "allowlist" },
                WEIXIN_ALLOWED_USERS: {
                  isSet: true,
                  value: "wxid_a,wxid_b,wxid_c",
                  redactedValue: "wxid_••a,wxid_••b,wxid_••c",
                },
              },
            },
      ),
      imOnboardingBegin: vi.fn(),
      imOnboardingPoll: vi.fn(),
      imOnboardingApply: vi.fn(),
      getRuntimeInfo: vi.fn(async () => ({
        packaged: true,
        current: { runtimeFlavor: "cn", kernelVersion: "1.0.9" },
      })),
    } as unknown as typeof window.hermesDesktop;

    // 1. Feishu bundledOnly mode skips /api/dashboard/plugins/catalog AND repair "立即重新扫码" never collapses an already-open panel
    const feishuView = renderApp("/im/feishu");
    const repairRescanBtn = await screen.findByRole("button", { name: "立即重新扫码" });
    await new Promise((r) => setTimeout(r, 30));
    expect(fetchedPaths.some((p) => p.startsWith("/api/dashboard/plugins/catalog"))).toBe(false);

    // Open rescan panel first via top button, then click repair banner "立即重新扫码" -> MUST stay open!
    fireEvent.click(screen.getByRole("button", { name: "重新扫码" }));
    expect(screen.getByRole("button", { name: "收起扫码" }).getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(repairRescanBtn);
    expect(screen.getByRole("button", { name: "收起扫码" }).getAttribute("aria-expanded")).toBe("true");
    feishuView.unmount();

    // 2. Weixin Connected multi-user allowlist summary says "已允许 3 位成员私聊" instead of "扫码本人"
    renderApp("/im/weixin");
    expect(await screen.findByText(/已允许 3 位成员私聊/)).toBeTruthy();
    expect(screen.queryByText(/扫码本人（/)).toBeNull();
  });
});
