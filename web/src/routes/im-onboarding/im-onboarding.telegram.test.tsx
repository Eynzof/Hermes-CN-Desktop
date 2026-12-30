// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createStore, Provider } from "jotai";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { MessagingPlatformInfo, StatusResponse } from "@hermes/protocol";
import {
  detectImPlatformCapabilities,
  kernelSupportsTelegram,
} from "@/hooks/use-im-onboarding";
import {
  buildImDiagnosticBundle,
  explainTelegramFailure,
  IM_PLATFORM_LABELS,
} from "@/lib/im-onboarding-diagnostics";
import { deleteJSON, fetchJSON, postJSON, putJSON } from "@/lib/transport";
import { ConfirmProvider } from "@/lib/use-confirm";
import { activeProfileAtom } from "@/stores/ui";
import {
  IM_PLATFORM_TABS,
  ImOnboardingRoute,
  localizeTelegramPlatform,
  localizeTelegramTest,
  sectionFromPath,
} from "./index";

vi.mock("@/lib/transport", async (original) => ({
  ...(await original<typeof import("@/lib/transport")>()),
  fetchJSON: vi.fn(),
  postJSON: vi.fn(),
  putJSON: vi.fn(),
  deleteJSON: vi.fn(),
}));

const VALID_BOT_TOKEN = "123456789:ABCDEFGHIJKLMNOPQRSTUVWXYZabcdef1234";

function makeTelegramPlatform(
  overrides: Record<string, unknown> = {},
): MessagingPlatformInfo {
  return MessagingPlatformInfo.parse({
    id: "telegram",
    name: "Telegram",
    description: "Run Hermes from Telegram DMs, groups, and topics.",
    docs_url: "https://core.telegram.org/bots/features#botfather",
    enabled: false,
    configured: false,
    gateway_running: true,
    state: "not_configured",
    error_code: null,
    error_message: null,
    updated_at: null,
    home_channel: null,
    env_vars: [
      {
        key: "TELEGRAM_BOT_TOKEN",
        required: true,
        is_set: false,
        is_password: true,
        redacted_value: "",
        value: null,
      },
      {
        key: "TELEGRAM_ALLOWED_USERS",
        required: false,
        is_set: false,
        is_password: false,
        is_list: true,
        redacted_value: "",
        value: "",
      },
      {
        key: "TELEGRAM_WEBHOOK_SECRET",
        required: false,
        is_set: false,
        is_password: true,
        redacted_value: "",
        value: null,
      },
    ],
    ...overrides,
  });
}

function makeAllPlatforms(telegram?: MessagingPlatformInfo | null): MessagingPlatformInfo[] {
  const base: MessagingPlatformInfo[] = [
    MessagingPlatformInfo.parse({
      id: "feishu",
      name: "Feishu",
      enabled: false,
      configured: false,
      gateway_running: true,
      state: "not_configured",
      env_vars: [
        { key: "FEISHU_APP_ID", required: true },
        { key: "FEISHU_APP_SECRET", required: true },
      ],
    }),
    MessagingPlatformInfo.parse({
      id: "weixin",
      name: "Weixin",
      enabled: false,
      configured: false,
      gateway_running: true,
      state: "not_configured",
      env_vars: [
        { key: "WEIXIN_ACCOUNT_ID", required: true },
        { key: "WEIXIN_TOKEN", required: true },
      ],
    }),
    MessagingPlatformInfo.parse({
      id: "dingtalk",
      name: "DingTalk",
      enabled: false,
      configured: false,
      gateway_running: true,
      state: "not_configured",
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
      gateway_running: true,
      state: "not_configured",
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
      gateway_running: true,
      state: "not_configured",
      env_vars: [
        { key: "QQ_APP_ID", required: true },
        { key: "QQ_CLIENT_SECRET", required: true },
        { key: "QQ_DM_POLICY", required: false },
      ],
    }),
  ];
  if (telegram !== null) {
    base.push(telegram ?? makeTelegramPlatform());
  }
  return base;
}

function makeStatus(gatewayRunning = true) {
  return StatusResponse.parse({
    version: "1.0.9",
    release_date: "2026-12-30",
    gateway_running: gatewayRunning,
    gateway_state: gatewayRunning ? "running" : "stopped",
    gateway_exit_reason: null,
    gateway_updated_at: null,
    gateway_platforms: {},
    active_sessions: 0,
  });
}

function renderTelegramApp(path = "/im/telegram", profile = "default") {
  const store = createStore();
  store.set(activeProfileAtom, profile);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return {
    store,
    qc,
    ...render(
      <Provider store={store}>
        <QueryClientProvider client={qc}>
          <ConfirmProvider>
            <MemoryRouter initialEntries={[path]}>
              <Routes>
                <Route path="/im/*" element={<ImOnboardingRoute />} />
                <Route path="/connection" element={<div>CONNECTION_PROXY_PAGE</div>} />
                <Route path="/background" element={<div>BACKGROUND_PAGE</div>} />
                <Route path="/plugins" element={<div>PLUGINS_PAGE</div>} />
                <Route path="/voice" element={<div>VOICE_PAGE</div>} />
                <Route path="/env-vars" element={<div>ENV_VARS_PAGE</div>} />
              </Routes>
            </MemoryRouter>
          </ConfirmProvider>
        </QueryClientProvider>
      </Provider>,
    ),
  };
}

describe("Telegram 能力探测、页签注册与旧内核门控", () => {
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
    window.localStorage.clear();
    window.__HERMES_RUNTIME__ = originalRuntime;
    window.hermesDesktop = originalDesktop;
    vi.resetAllMocks();
  });

  it("在 IM_PLATFORM_TABS 末尾注册第 6 个页签 Telegram 并解析 /im/telegram 路径", () => {
    expect(IM_PLATFORM_TABS).toHaveLength(6);
    expect(IM_PLATFORM_TABS[5]).toEqual({
      value: "telegram",
      label: "Telegram",
      path: "/im/telegram",
      brand: "telegram",
      capabilityKey: "telegram",
    });
    expect(sectionFromPath("/im/telegram")).toBe("telegram");
    expect(IM_PLATFORM_LABELS.telegram).toBe("Telegram");
  });

  it("仅在 Core 返回 telegram 且含必填 TELEGRAM_BOT_TOKEN 时判定支持", () => {
    const supportedRow = makeTelegramPlatform();
    const unbundledRow = MessagingPlatformInfo.parse({
      id: "telegram",
      name: "Telegram",
      env_vars: [],
    });
    expect(kernelSupportsTelegram([supportedRow])).toBe(true);
    expect(kernelSupportsTelegram([unbundledRow])).toBe(false);
    expect(kernelSupportsTelegram([])).toBe(false);
    expect(detectImPlatformCapabilities([supportedRow])).toEqual({
      dingtalk: false,
      wecom: false,
      qqbot: false,
      telegram: true,
    });
  });

  it.each([
    ["旧内核未返回 telegram 平台", async () => ({ platforms: makeAllPlatforms(null) })],
    ["接口 404 不可用", async () => { throw new Error("HTTP 404"); }],
  ])("%s 时隐藏 Telegram 页签并把 /im/telegram 重定向到 /im/feishu", async (_name, reply) => {
    vi.mocked(fetchJSON).mockImplementation(async (path: string) => {
      if (path.startsWith("/api/messaging/platforms")) return (await reply()) as never;
      if (path.startsWith("/api/status")) return makeStatus(true) as never;
      return {} as never;
    });

    renderTelegramApp("/im/telegram");
    await screen.findByRole("heading", { name: "飞书" });
    expect(screen.queryByRole("tab", { name: "Telegram" })).toBeNull();
  });

  it("能力探测尚未返回时不闪烁内容", () => {
    vi.mocked(fetchJSON).mockImplementation(
      () => new Promise(() => undefined) as never,
    );
    renderTelegramApp("/im/telegram");
    expect(screen.queryByRole("heading")).toBeNull();
  });
});

describe("Telegram 未接入态与已接入态核心流程", () => {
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
    window.localStorage.clear();
    window.__HERMES_RUNTIME__ = originalRuntime;
    window.hermesDesktop = originalDesktop;
    vi.resetAllMocks();
  });

  it("未接入态展示 Bot Token 密码显隐、代理提示与全局代理短链、@BotFather 指引，并按 Core 契约分流保存", async () => {
    vi.mocked(fetchJSON).mockImplementation(async (path: string) => {
      if (path.startsWith("/api/messaging/platforms")) {
        return { platforms: makeAllPlatforms(makeTelegramPlatform()) } as never;
      }
      if (path.startsWith("/api/status")) return makeStatus(true) as never;
      if (path.startsWith("/api/env")) return {} as never;
      if (path.startsWith("/api/config")) return { platforms: {} } as never;
      return {} as never;
    });
    vi.mocked(putJSON).mockResolvedValue({ ok: true, platform: "telegram", hot_served: true } as never);

    const { container } = renderTelegramApp("/im/telegram", "work");
    await screen.findByRole("heading", { name: "Telegram" });

    // 6 个页签均展示且 Telegram 处于选中态，带 telegram 品牌图标
    const tabs = screen.getAllByRole("tab");
    expect(tabs).toHaveLength(6);
    expect(screen.getByRole("tab", { name: "Telegram" }).getAttribute("aria-selected")).toBe("true");
    expect(container.querySelector('svg[data-im-platform="telegram"]')).not.toBeNull();

    // 文案合规：无感叹号、无裸 "IM" 缩写
    const fullText = container.textContent ?? "";
    expect(fullText).not.toMatch(/[!！]/);
    expect(fullText).not.toMatch(/\bIM\b/);

    // 代理短链指向 /connection#network-proxy
    const proxyLink = screen.getByRole("link", { name: /网络代理设置/ });
    expect(proxyLink.getAttribute("href")).toBe("/connection#network-proxy");

    // Bot Token 密码框支持显示/隐藏切换
    const tokenInput = screen.getByLabelText(/^Bot Token/, {
      selector: "input",
    }) as HTMLInputElement;
    expect(tokenInput.type).toBe("password");
    fireEvent.click(screen.getByRole("button", { name: "显示 Bot Token" }));
    expect(tokenInput.type).toBe("text");
    fireEvent.click(screen.getByRole("button", { name: "隐藏 Bot Token" }));
    expect(tokenInput.type).toBe("password");

    // 校验错误格式 Token 时拦截提交
    fireEvent.change(tokenInput, { target: { value: "bad-token" } });
    fireEvent.click(screen.getByRole("button", { name: "保存并启用" }));
    await screen.findByText(/Bot Token 格式不正确/);
    expect(putJSON).not.toHaveBeenCalled();

    // 填入合法 Token 与 SOCKS5 代理，保存时按 Core 契约分流并透传 ?profile=work
    fireEvent.change(tokenInput, { target: { value: VALID_BOT_TOKEN } });
    const proxyInput = screen.getByLabelText(/专属代理/);
    fireEvent.change(proxyInput, { target: { value: "socks5://127.0.0.1:7891" } });
    fireEvent.click(screen.getByRole("button", { name: "保存并启用" }));

    await waitFor(() => {
      expect(putJSON).toHaveBeenCalledWith(
        "/api/env?profile=work",
        { key: "TELEGRAM_PROXY", value: "socks5://127.0.0.1:7891" },
        expect.anything(),
      );
      expect(putJSON).toHaveBeenCalledWith(
        "/api/messaging/platforms/telegram?profile=work",
        expect.objectContaining({
          enabled: true,
          env: expect.objectContaining({ TELEGRAM_BOT_TOKEN: VALID_BOT_TOKEN }),
        }),
        expect.anything(),
      );
    });

    // 确保 TELEGRAM_PROXY 不会混入 /api/messaging/platforms/telegram（避免 Core 返回 400）
    const platformPutCall = vi
      .mocked(putJSON)
      .mock.calls.find(([url]) => url.startsWith("/api/messaging/platforms/telegram"));
    const body = platformPutCall?.[1] as { env?: Record<string, string> };
    expect(body?.env?.TELEGRAM_PROXY).toBeUndefined();
  });

  it("已接入态渲染完整双态卡片，支持测试连接、访问控制、群聊开关与安全断开", async () => {
    const connectedTelegram = makeTelegramPlatform({
      enabled: true,
      configured: true,
      gateway_running: true,
      state: "connected",
      env_vars: [
        {
          key: "TELEGRAM_BOT_TOKEN",
          required: true,
          is_set: true,
          is_password: true,
          redacted_value: "1234••••1234",
          value: null,
        },
        {
          key: "TELEGRAM_ALLOWED_USERS",
          required: false,
          is_set: true,
          is_password: false,
          is_list: true,
          redacted_value: "10001",
          value: "10001",
        },
        {
          key: "TELEGRAM_WEBHOOK_SECRET",
          required: false,
          is_set: false,
          is_password: true,
          redacted_value: "",
          value: null,
        },
      ],
    });

    vi.mocked(fetchJSON).mockImplementation(async (path: string) => {
      if (path.startsWith("/api/messaging/platforms")) {
        return { platforms: makeAllPlatforms(connectedTelegram) } as never;
      }
      if (path.startsWith("/api/status")) return makeStatus(true) as never;
      if (path.startsWith("/api/env")) {
        return {
          TELEGRAM_PROXY: {
            is_set: true,
            redacted_value: "socks5://127.0.0.1:7891",
            value: "socks5://127.0.0.1:7891",
          },
          TELEGRAM_ALLOW_ALL_USERS: { is_set: false, redacted_value: "" },
          TELEGRAM_REQUIRE_MENTION: { is_set: true, value: "true", redacted_value: "true" },
        } as never;
      }
      if (path.startsWith("/api/config")) {
        return {
          streaming: { enabled: true, transport: "auto" },
          platforms: {
            telegram: {
              extra: { dm_policy: "allowlist", require_mention: true },
            },
          },
        } as never;
      }
      if (path.startsWith("/api/pairing")) {
        return {
          pending: [],
          approved: [{ platform: "telegram", user_id: "10001", user_name: "Alice" }],
        } as never;
      }
      if (path.startsWith("/api/messaging/channels")) {
        return {
          profile: "default",
          platforms: [
            {
              platform: "telegram",
              home_channel: null,
              candidates: [],
              reachability: { cron: false, send_message: false, notices: false },
              reasons: { cron: "home_unset", send_message: "home_unset", notices: "home_unset" },
            },
          ],
        } as never;
      }
      return {} as never;
    });

    vi.mocked(postJSON).mockResolvedValue({
      ok: true,
      state: "connected",
      message: "Connected. 1 user allowlisted via TELEGRAM_ALLOWED_USERS.",
      auth_posture: "allowlist",
    } as never);
    vi.mocked(putJSON).mockResolvedValue({ ok: true, platform: "telegram", hot_served: true } as never);
    vi.mocked(deleteJSON).mockResolvedValue({ ok: true } as never);

    renderTelegramApp("/im/telegram");
    await screen.findByText("消息网关与后台常驻");
    expect(screen.getByTestId("home-channel-card-telegram")).toBeTruthy();
    expect(screen.getByText("谁能和它对话")).toBeTruthy();
    expect(screen.getByText("Telegram 体验增强与运行边界")).toBeTruthy();
    // 不应出现扫码文案
    expect(screen.queryByRole("button", { name: /重新扫码/ })).toBeNull();

    // 测试连接
    fireEvent.click(screen.getByRole("button", { name: "测试连接" }));
    await screen.findByText(/Telegram 已连接，名单内用户可直接给机器人发消息/);
    expect(postJSON).toHaveBeenCalledWith(
      "/api/messaging/platforms/telegram/test?profile=default",
      {},
      expect.anything(),
    );

    // 切换群聊仅 @ 触发开关
    const mentionSwitch = screen.getByRole("switch", { name: "群聊仅在 @机器人 时回复" });
    fireEvent.click(mentionSwitch);
    await waitFor(() => {
      expect(putJSON).toHaveBeenCalledWith(
        "/api/env?profile=default",
        { key: "TELEGRAM_REQUIRE_MENTION", value: "false" },
        expect.anything(),
      );
    });

    // 展开连接详情并触发停用清除
    fireEvent.click(screen.getByRole("button", { name: /连接详情/ }));
    const disconnectSection = await screen.findByTestId("disconnect-platform-telegram");
    expect(disconnectSection).toBeTruthy();

    // 点击「停用并清除凭证」确认后，验证 PUT enabled:false + safe clear_env + 隐藏 env 清理
    const disconnectBtns = screen.getAllByRole("button", { name: "停用并清除凭证" });
    fireEvent.click(disconnectBtns[disconnectBtns.length - 1]!);
    const confirmBtn = await screen.findByRole("button", { name: "停用并清除" });
    fireEvent.click(confirmBtn);

    await waitFor(() => {
      expect(putJSON).toHaveBeenCalledWith(
        "/api/messaging/platforms/telegram?profile=default",
        expect.objectContaining({
          enabled: false,
          clear_env: ["TELEGRAM_BOT_TOKEN", "TELEGRAM_ALLOWED_USERS", "TELEGRAM_WEBHOOK_SECRET"],
        }),
        expect.anything(),
      );
      expect(deleteJSON).toHaveBeenCalledWith(
        "/api/messaging/home-channel?profile=default&platform=telegram",
        undefined,
        expect.anything(),
      );
      expect(deleteJSON).toHaveBeenCalledWith(
        "/api/env?profile=default",
        { key: "TELEGRAM_PROXY" },
        expect.anything(),
      );
      expect(deleteJSON).toHaveBeenCalledWith(
        "/api/env?profile=default",
        { key: "TELEGRAM_REQUIRE_MENTION" },
        expect.anything(),
      );
    });
  });

  it("已接入态支持修改私聊访问策略（open / allowlist 校验）并走正确接口", async () => {
    const connectedTelegram = makeTelegramPlatform({
      enabled: true,
      configured: true,
      gateway_running: true,
      state: "connected",
      env_vars: [
        { key: "TELEGRAM_BOT_TOKEN", required: true, is_set: true, is_password: true, redacted_value: "1234••••1234", value: null },
        { key: "TELEGRAM_ALLOWED_USERS", required: false, is_set: false, is_password: false, is_list: true, redacted_value: "", value: "" },
      ],
    });
    vi.mocked(fetchJSON).mockImplementation(async (path: string) => {
      if (path.startsWith("/api/messaging/platforms")) return { platforms: makeAllPlatforms(connectedTelegram) } as never;
      if (path.startsWith("/api/status")) return makeStatus(true) as never;
      if (path.startsWith("/api/env")) return {} as never;
      if (path.startsWith("/api/config")) return { platforms: { telegram: { extra: { dm_policy: "pairing" } } } } as never;
      if (path.startsWith("/api/pairing")) return { pending: [], approved: [] } as never;
      if (path.startsWith("/api/messaging/channels")) {
        return {
          profile: "default",
          platforms: [{ platform: "telegram", home_channel: null, candidates: [], reachability: { cron: false, send_message: false, notices: false }, reasons: {} }],
        } as never;
      }
      return {} as never;
    });
    vi.mocked(putJSON).mockResolvedValue({ ok: true, platform: "telegram", hot_served: true } as never);

    renderTelegramApp("/im/telegram");
    await screen.findByText("谁能和它对话");

    // 切到「所有私聊」并保存
    fireEvent.click(screen.getByRole("radio", { name: "所有私聊" }));
    fireEvent.click(screen.getByRole("button", { name: "保存访问设置" }));

    await waitFor(() => {
      expect(putJSON).toHaveBeenCalledWith(
        "/api/env?profile=default",
        { key: "TELEGRAM_ALLOW_ALL_USERS", value: "true" },
        expect.anything(),
      );
      expect(putJSON).toHaveBeenCalledWith(
        "/api/config?profile=default",
        { config: { platforms: { telegram: { extra: { dm_policy: "open" } } } } },
        expect.anything(),
      );
    });
  });

  it("远程模式下只读提示可见且禁用保存操作", async () => {
    window.__HERMES_RUNTIME__ = {
      platform: "tauri",
      apiBaseUrl: "https://remote.example.com",
      gatewayUrl: "wss://remote.example.com/api/ws",
      connectionMode: "remote",
      nativeGateway: false,
      currentProfile: "default",
    };
    vi.mocked(fetchJSON).mockImplementation(async (path: string) => {
      if (path.startsWith("/api/messaging/platforms")) {
        return { platforms: makeAllPlatforms(makeTelegramPlatform()) } as never;
      }
      if (path.startsWith("/api/status")) return makeStatus(true) as never;
      if (path.startsWith("/api/env")) return {} as never;
      if (path.startsWith("/api/config")) return {} as never;
      return {} as never;
    });

    renderTelegramApp("/im/telegram");
    await screen.findByTestId("im-remote-mode-banner");
    const saveBtn = screen.getByRole("button", { name: "保存并启用" }) as HTMLButtonElement;
    expect(saveBtn.disabled).toBe(true);
  });

  it("错误本地化与诊断包覆盖认证失效、轮询冲突、网络异常与未放行用户提示", () => {
    expect(explainTelegramFailure("telegram_auth_error", "Unauthorized")?.title).toContain("Bot Token");
    expect(explainTelegramFailure("telegram_polling_conflict", "409 Conflict")?.title).toContain("冲突");
    expect(explainTelegramFailure("telegram_network_error", "timed out")?.title).toContain("连不上");

    const localized = localizeTelegramPlatform(
      makeTelegramPlatform({
        enabled: true,
        configured: true,
        state: "fatal",
        error_code: "telegram_polling_conflict",
        error_message: "409 Conflict: terminated by other getUpdates request",
      }),
    );
    expect(localized?.error_message).toContain("另一台设备或另一处网关");

    const denyAllTest = localizeTelegramTest(
      {
        ok: true,
        state: "connected",
        message: "Telegram is connected, but no users are authorized yet",
        auth_posture: "deny_all",
      } as never,
      null,
    );
    expect(denyAllTest?.message).toContain("还没有放行任何用户");

    const bundle = buildImDiagnosticBundle({
      platform: "telegram",
      currentProfile: "default",
      configured: {
        TELEGRAM_BOT_TOKEN: { isSet: false, redactedValue: "" },
      },
      statusData: makeStatus(true),
      platformInfo: makeTelegramPlatform(),
    });
    expect(bundle.platformLabel).toBe("Telegram");
    expect(bundle.issues.some((issue) => issue.title.includes("Telegram"))).toBe(true);
  });
});
