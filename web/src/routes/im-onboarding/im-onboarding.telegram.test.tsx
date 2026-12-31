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
import { advanceProfileSwitchGeneration } from "@/lib/session-profile";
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

/** 构造贴合真实 Core GET /api/env 契约的脱敏项（无明文 value，短值脱敏为 «redacted:***»）。 */
function makeCoreEnvEntry(redacted: string | null, isSet = true, isPassword = false) {
  return {
    is_set: isSet,
    redacted_value: redacted,
    description: "",
    url: null,
    category: "messaging",
    is_password: isPassword,
    tools: [],
    advanced: true,
  };
}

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

function makeConnectedTelegram(allowedUsers = "10001") {
  return makeTelegramPlatform({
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
        redacted_value: "«redacted:1234...1234»",
        value: null,
      },
      {
        key: "TELEGRAM_ALLOWED_USERS",
        required: false,
        is_set: Boolean(allowedUsers),
        is_password: false,
        is_list: true,
        redacted_value: allowedUsers ? `«redacted:${allowedUsers}»` : "",
        value: allowedUsers,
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
    version: "1.0.3",
    release_date: "2026-12-30",
    gateway_running: gatewayRunning,
    gateway_state: gatewayRunning ? "running" : "stopped",
    gateway_exit_reason: null,
    gateway_updated_at: null,
    gateway_platforms: {},
    active_sessions: 0,
  });
}

function makeEmptyChannels() {
  return {
    profile: "default",
    platforms: [
      {
        platform: "telegram",
        name: "Telegram",
        home_channel: null,
        candidates: [],
        reachability: { cron: false, send_message: false, notices: false },
        reasons: { cron: "home_unset", send_message: "home_unset", notices: "home_unset" },
      },
    ],
  };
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
    vi.mocked(fetchJSON).mockImplementation(() => new Promise(() => undefined) as never);
    renderTelegramApp("/im/telegram");
    expect(screen.queryByRole("heading")).toBeNull();
  });
});

describe("Telegram 未接入态、已接入态与 R1 回归守卫", () => {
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

  it("未接入态展示密码显隐、代理短链、@BotFather 指引，并按 Core 契约分流保存且无条件收回旧 TELEGRAM_ALLOW_ALL_USERS", async () => {
    vi.mocked(fetchJSON).mockImplementation(async (path: string) => {
      if (path.startsWith("/api/messaging/platforms")) {
        return { platforms: makeAllPlatforms(makeTelegramPlatform()) } as never;
      }
      if (path.startsWith("/api/status")) return makeStatus(true) as never;
      // 模拟真实 Core：.env 中残留 TELEGRAM_ALLOW_ALL_USERS 且脱敏为 «redacted:***»
      if (path.startsWith("/api/env")) {
        return {
          TELEGRAM_ALLOW_ALL_USERS: makeCoreEnvEntry("«redacted:***»", true, false),
        } as never;
      }
      if (path.startsWith("/api/config")) return { platforms: {} } as never;
      return {} as never;
    });
    vi.mocked(putJSON).mockResolvedValue({ ok: true, platform: "telegram", hot_served: true } as never);
    vi.mocked(deleteJSON).mockResolvedValue({ ok: true } as never);

    const { container } = renderTelegramApp("/im/telegram", "work");
    await screen.findByRole("heading", { name: "Telegram" });

    expect(screen.getAllByRole("tab")).toHaveLength(6);
    expect(screen.getByRole("tab", { name: "Telegram" }).getAttribute("aria-selected")).toBe("true");
    expect(container.querySelector('svg[data-im-platform="telegram"]')).not.toBeNull();

    const fullText = container.textContent ?? "";
    expect(fullText).not.toMatch(/[!！]/);
    expect(fullText).not.toMatch(/\bIM\b/);

    const proxyLink = screen.getByRole("link", { name: /网络代理设置/ });
    expect(proxyLink.getAttribute("href")).toBe("/connection#network-proxy");

    const tokenInput = screen.getByLabelText(/^Bot Token/, {
      selector: "input",
    }) as HTMLInputElement;
    expect(tokenInput.type).toBe("password");
    fireEvent.click(screen.getByRole("button", { name: "显示 Bot Token" }));
    expect(tokenInput.type).toBe("text");
    fireEvent.click(screen.getByRole("button", { name: "隐藏 Bot Token" }));
    expect(tokenInput.type).toBe("password");

    fireEvent.change(tokenInput, { target: { value: "bad-token" } });
    fireEvent.click(screen.getByRole("button", { name: "保存并启用" }));
    await screen.findByText(/Bot Token 格式不正确/);
    expect(putJSON).not.toHaveBeenCalled();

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
      // P0-1: 即使 GET /api/env 仅返回 «redacted:***»，默认 pairing 保存仍无条件删除 TELEGRAM_ALLOW_ALL_USERS
      expect(deleteJSON).toHaveBeenCalledWith(
        "/api/env?profile=work",
        { key: "TELEGRAM_ALLOW_ALL_USERS" },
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

    const platformPutCall = vi
      .mocked(putJSON)
      .mock.calls.find(([url]) => url.startsWith("/api/messaging/platforms/telegram"));
    const body = platformPutCall?.[1] as { env?: Record<string, string> };
    expect(body?.env?.TELEGRAM_PROXY).toBeUndefined();
  });

  it("P0-1: 真实 Core «redacted:***» 脱敏形态下从 open 切回 pairing 或 allowlist 必须无条件删除 TELEGRAM_ALLOW_ALL_USERS", async () => {
    vi.mocked(fetchJSON).mockImplementation(async (path: string) => {
      if (path.startsWith("/api/messaging/platforms")) {
        return { platforms: makeAllPlatforms(makeConnectedTelegram("10001")) } as never;
      }
      if (path.startsWith("/api/status")) return makeStatus(true) as never;
      if (path.startsWith("/api/env")) {
        // 真实 Core 返回：无 value 字段，布尔值统一脱敏为 «redacted:***»
        return {
          TELEGRAM_ALLOW_ALL_USERS: makeCoreEnvEntry("«redacted:***»", true, false),
        } as never;
      }
      if (path.startsWith("/api/config")) {
        return { platforms: { telegram: { extra: { dm_policy: "open" } } } } as never;
      }
      if (path.startsWith("/api/pairing")) return { pending: [], approved: [] } as never;
      if (path.startsWith("/api/messaging/channels")) return makeEmptyChannels() as never;
      return {} as never;
    });
    vi.mocked(putJSON).mockResolvedValue({ ok: true, platform: "telegram", hot_served: true } as never);
    vi.mocked(deleteJSON).mockResolvedValue({ ok: true } as never);

    renderTelegramApp("/im/telegram");
    await screen.findByText("谁能和它对话");
    // 当前策略正确识别为 open
    expect(screen.getByRole("radio", { name: "所有私聊" }).getAttribute("aria-checked")).toBe("true");

    // 切回「需我批准」并保存
    fireEvent.click(screen.getByRole("radio", { name: "需我批准" }));
    fireEvent.click(screen.getByRole("button", { name: "保存访问设置" }));

    await waitFor(() => {
      expect(deleteJSON).toHaveBeenCalledWith(
        "/api/env?profile=default",
        { key: "TELEGRAM_ALLOW_ALL_USERS" },
        expect.anything(),
      );
      expect(putJSON).toHaveBeenCalledWith(
        "/api/config?profile=default",
        { config: { platforms: { telegram: { extra: { dm_policy: "pairing" } } } } },
        expect.anything(),
      );
    });
  });

  it("P1-1 / P2-1 / P2-2: 群聊开关不写入 group_policy、剥离 «redacted:...» 哨兵且不回填输入框、deny_all 测试用警告态渲染", async () => {
    vi.mocked(fetchJSON).mockImplementation(async (path: string) => {
      if (path.startsWith("/api/messaging/platforms")) {
        return { platforms: makeAllPlatforms(makeConnectedTelegram("10001")) } as never;
      }
      if (path.startsWith("/api/status")) return makeStatus(true) as never;
      if (path.startsWith("/api/env")) {
        return {
          TELEGRAM_PROXY: makeCoreEnvEntry("«redacted:sock...7891»", true, false),
          TELEGRAM_REQUIRE_MENTION: makeCoreEnvEntry("«redacted:***»", true, false),
        } as never;
      }
      if (path.startsWith("/api/config")) {
        return {
          streaming: { enabled: true, transport: "auto" },
          platforms: {
            telegram: { extra: { dm_policy: "allowlist", require_mention: true } },
          },
        } as never;
      }
      if (path.startsWith("/api/pairing")) {
        return {
          pending: [],
          approved: [{ platform: "telegram", user_id: "10001", user_name: "Alice" }],
        } as never;
      }
      if (path.startsWith("/api/messaging/channels")) return makeEmptyChannels() as never;
      return {} as never;
    });

    vi.mocked(postJSON).mockResolvedValue({
      ok: true,
      state: "connected",
      message: "Telegram is connected, but no users are authorized yet — set TELEGRAM_ALLOWED_USERS.",
      auth_posture: "deny_all",
    } as never);
    vi.mocked(putJSON).mockResolvedValue({ ok: true, platform: "telegram", hot_served: true } as never);
    vi.mocked(deleteJSON).mockResolvedValue({ ok: true } as never);

    const { container } = renderTelegramApp("/im/telegram");
    await screen.findByText("消息网关与后台常驻");
    expect(screen.queryByRole("button", { name: /重新扫码/ })).toBeNull();

    // P2-1: 界面预览剥离 «redacted:» 哨兵包装，且代理输入框不会预填哨兵
    expect(container.textContent).not.toContain("«redacted:");
    expect(container.textContent).toContain("1234...1234");
    fireEvent.click(screen.getByRole("button", { name: "修改凭据与代理" }));
    const editProxyInput = document.getElementById("edit-telegram-proxy") as HTMLInputElement;
    expect(editProxyInput.value).toBe("");

    // P2-2: deny_all 测试结果必须用 warn 态和警告图标渲染，绝不用绿色成功态
    fireEvent.click(screen.getByRole("button", { name: "测试连接" }));
    const denyText = await screen.findByText(/还没有放行任何用户/);
    const banner = denyText.closest("[data-tone]");
    expect(banner?.getAttribute("data-tone")).toBe("warn");
    expect(banner?.querySelector('svg[data-hermes-icon="sys-warn"]')).not.toBeNull();
    expect(banner?.querySelector('svg[data-hermes-icon="sys-success"]')).toBeNull();

    // P1-1: 切换群聊仅 @ 触发开关时，仅写 require_mention，不污染 group_policy
    fireEvent.click(screen.getByRole("switch", { name: "群聊仅在 @机器人 时回复" }));
    await waitFor(() => {
      expect(putJSON).toHaveBeenCalledWith(
        "/api/env?profile=default",
        { key: "TELEGRAM_REQUIRE_MENTION", value: "false" },
        expect.anything(),
      );
      expect(putJSON).toHaveBeenCalledWith(
        "/api/config?profile=default",
        { config: { platforms: { telegram: { extra: { require_mention: false } } } } },
        expect.anything(),
      );
    });
    const configCall = vi
      .mocked(putJSON)
      .mock.calls.find(([url]) => url.startsWith("/api/config"));
    const extra = (configCall?.[1] as { config?: { platforms?: { telegram?: { extra?: Record<string, unknown> } } } })
      ?.config?.platforms?.telegram?.extra;
    expect(extra).toEqual({ require_mention: false });
    expect("group_policy" in (extra ?? {})).toBe(false);
  });

  it("P1-3: 停用无条件清理 3 个隐藏环境变量（即便 GET /api/env 为空）并在部分失败时上报告警", async () => {
    vi.mocked(fetchJSON).mockImplementation(async (path: string) => {
      if (path.startsWith("/api/messaging/platforms")) {
        return { platforms: makeAllPlatforms(makeConnectedTelegram("10001")) } as never;
      }
      if (path.startsWith("/api/status")) return makeStatus(true) as never;
      // 模拟 /api/env 尚未加载或不含隐藏键
      if (path.startsWith("/api/env")) return {} as never;
      if (path.startsWith("/api/config")) return { platforms: {} } as never;
      if (path.startsWith("/api/pairing")) return { pending: [], approved: [] } as never;
      if (path.startsWith("/api/messaging/channels")) return makeEmptyChannels() as never;
      return {} as never;
    });
    vi.mocked(putJSON).mockResolvedValue({ ok: true, platform: "telegram", hot_served: true } as never);
    vi.mocked(deleteJSON).mockImplementation(async (url: string, body?: unknown) => {
      if (url.startsWith("/api/env") && (body as { key?: string })?.key === "TELEGRAM_ALLOW_ALL_USERS") {
        throw new Error("HTTP 500: disk locked");
      }
      return { ok: true } as never;
    });

    renderTelegramApp("/im/telegram");
    await screen.findByText("消息网关与后台常驻");
    fireEvent.click(screen.getByRole("button", { name: /连接详情/ }));
    await screen.findByTestId("disconnect-platform-telegram");

    const disconnectBtns = screen.getAllByRole("button", { name: "停用并清除凭证" });
    fireEvent.click(disconnectBtns[disconnectBtns.length - 1]!);
    fireEvent.click(await screen.findByRole("button", { name: "停用并清除" }));

    await waitFor(() => {
      expect(deleteJSON).toHaveBeenCalledWith(
        "/api/env?profile=default",
        { key: "TELEGRAM_PROXY" },
        expect.anything(),
      );
      expect(deleteJSON).toHaveBeenCalledWith(
        "/api/env?profile=default",
        { key: "TELEGRAM_ALLOW_ALL_USERS" },
        expect.anything(),
      );
      expect(deleteJSON).toHaveBeenCalledWith(
        "/api/env?profile=default",
        { key: "TELEGRAM_REQUIRE_MENTION" },
        expect.anything(),
      );
    });
    // 部分隐藏环境变量清理失败时必须可见告警，不能静默吞错
    await screen.findByText(/TELEGRAM_ALLOW_ALL_USERS/);
  });

  it("P1-4: 多步写中途切档立刻中止后续步骤，步骤失败后仍刷新缓存防止脱节", async () => {
    vi.mocked(fetchJSON).mockImplementation(async (path: string) => {
      if (path.startsWith("/api/messaging/platforms")) {
        return { platforms: makeAllPlatforms(makeTelegramPlatform()) } as never;
      }
      if (path.startsWith("/api/status")) return makeStatus(true) as never;
      if (path.startsWith("/api/env")) return {} as never;
      if (path.startsWith("/api/config")) return { platforms: {} } as never;
      return {} as never;
    });

    // 子场景 A: 第 1 步写 proxy 后切换档案，后续 /api/config 与 /api/messaging/platforms/telegram 必须中止
    vi.mocked(putJSON).mockImplementation(async (url: string) => {
      if (url.startsWith("/api/env")) {
        advanceProfileSwitchGeneration();
      }
      return { ok: true, platform: "telegram", hot_served: true } as never;
    });
    vi.mocked(deleteJSON).mockResolvedValue({ ok: true } as never);

    const viewA = renderTelegramApp("/im/telegram");
    await screen.findByRole("heading", { name: "Telegram" });
    fireEvent.change(screen.getByLabelText(/^Bot Token/, { selector: "input" }), {
      target: { value: VALID_BOT_TOKEN },
    });
    fireEvent.change(screen.getByLabelText(/专属代理/), {
      target: { value: "http://127.0.0.1:7890" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存并启用" }));

    await waitFor(() => {
      expect(putJSON).toHaveBeenCalledWith(
        "/api/env?profile=default",
        { key: "TELEGRAM_PROXY", value: "http://127.0.0.1:7890" },
        expect.anything(),
      );
    });
    await new Promise((r) => setTimeout(r, 30));
    expect(
      vi.mocked(putJSON).mock.calls.some(([url]) => url.startsWith("/api/messaging/platforms/telegram")),
    ).toBe(false);
    viewA.unmount();

    // 子场景 B: 第 3 步失败后，finally 仍必须刷新 env / config / messaging-platforms 缓存
    vi.mocked(putJSON).mockReset();
    vi.mocked(putJSON).mockImplementation(async (url: string) => {
      if (url.startsWith("/api/messaging/platforms/telegram")) {
        throw new Error("HTTP 500: reconcile failed");
      }
      return { ok: true } as never;
    });

    const viewB = renderTelegramApp("/im/telegram");
    const invalidateSpy = vi.spyOn(viewB.qc, "invalidateQueries");
    await screen.findByRole("heading", { name: "Telegram" });
    fireEvent.change(screen.getByLabelText(/^Bot Token/, { selector: "input" }), {
      target: { value: VALID_BOT_TOKEN },
    });
    fireEvent.change(screen.getByLabelText(/专属代理/), {
      target: { value: "http://127.0.0.1:7890" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存并启用" }));

    await screen.findByText(/服务暂时不可用/);
    expect(screen.queryByText(/reconcile failed/)).toBeNull();
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["env", "default"] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["messaging-platforms", "default"] });
  });

  it("P2-3: 空白名单切到「仅限名单」自动展开输入区，输入非法非数字 ID 显示行内错误", async () => {
    vi.mocked(fetchJSON).mockImplementation(async (path: string) => {
      if (path.startsWith("/api/messaging/platforms")) {
        return { platforms: makeAllPlatforms(makeConnectedTelegram("")) } as never;
      }
      if (path.startsWith("/api/status")) return makeStatus(true) as never;
      if (path.startsWith("/api/env")) return {} as never;
      if (path.startsWith("/api/config")) {
        return { platforms: { telegram: { extra: { dm_policy: "pairing" } } } } as never;
      }
      if (path.startsWith("/api/pairing")) return { pending: [], approved: [] } as never;
      if (path.startsWith("/api/messaging/channels")) return makeEmptyChannels() as never;
      return {} as never;
    });

    renderTelegramApp("/im/telegram");
    await screen.findByText("谁能和它对话");
    const manageBtn = screen.getByRole("button", { name: /管理名单/ });
    expect(manageBtn.getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(screen.getByRole("radio", { name: "仅限名单" }));
    expect(manageBtn.getAttribute("aria-expanded")).toBe("true");

    const allowInput = screen.getByPlaceholderText("123456789,987654321");
    fireEvent.change(allowInput, { target: { value: "alice_not_numeric" } });
    await screen.findByText(/仅支持纯数字用户 ID/);
    expect((screen.getByRole("button", { name: "保存访问设置" }) as HTMLButtonElement).disabled).toBe(true);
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
    expect((screen.getByRole("button", { name: "保存并启用" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("P1-2: 错误本地化不把网关未运行/未启用/未上报连接误判为网络代理错误，并准确覆盖认证/冲突/网络异常", () => {
    // 网关类原文不得被 explainTelegramFailure 劫持为网络错误
    expect(
      explainTelegramFailure(null, "Gateway is not running. Restart the gateway to connect this platform."),
    ).toBeNull();
    expect(
      explainTelegramFailure(null, "Setup looks complete, but the gateway has not reported a connection yet. Restart the gateway."),
    ).toBeNull();
    expect(
      explainTelegramFailure(null, "Telegram is disabled. Enable it, then restart the gateway."),
    ).toBeNull();

    // localizeTelegramTest 明确翻译网关未运行 / 未启用 / 待重启
    const stoppedTest = localizeTelegramTest(
      { ok: false, state: "gateway_stopped", message: "Gateway is not running. Restart the gateway to connect this platform." },
      null,
    );
    expect(stoppedTest?.message).toContain("网关未运行");
    expect(stoppedTest?.message).not.toContain("代理");

    const pendingTest = localizeTelegramTest(
      { ok: false, state: "pending_restart", message: "Setup looks complete, but the gateway has not reported a connection yet. Restart the gateway." },
      null,
    );
    expect(pendingTest?.message).toContain("重启网关");
    expect(pendingTest?.message).not.toContain("代理");

    const disabledTest = localizeTelegramTest(
      { ok: false, state: "disabled", message: "Telegram is disabled. Enable it, then restart the gateway." },
      null,
    );
    expect(disabledTest?.message).toContain("未启用");
    expect(disabledTest?.message).not.toContain("代理");

    // 真实 Telegram 故障码正确映射
    expect(explainTelegramFailure("telegram_auth_error", "Unauthorized")?.title).toContain("Bot Token");
    expect(explainTelegramFailure("telegram_polling_conflict", "409 Conflict")?.title).toContain("冲突");
    expect(explainTelegramFailure("telegram_network_error", "ConnectTimeout")?.title).toContain("连不上");
    expect(explainTelegramFailure(null, "httpx.ConnectError: failed to connect to api.telegram.org")?.title).toContain("连不上");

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

    const bundle = buildImDiagnosticBundle({
      platform: "telegram",
      currentProfile: "default",
      configured: { TELEGRAM_BOT_TOKEN: { isSet: false, redactedValue: "" } },
      statusData: makeStatus(true),
      platformInfo: makeTelegramPlatform(),
    });
    expect(bundle.platformLabel).toBe("Telegram");
    expect(bundle.issues.some((issue) => issue.title.includes("Telegram"))).toBe(true);
  });

  it("P0-1 补充: 非 open 策略但 .env 存在脱敏 TELEGRAM_ALLOW_ALL_USERS 时展示提醒并支持一键清除", async () => {
    vi.mocked(fetchJSON).mockImplementation(async (path: string) => {
      if (path.startsWith("/api/messaging/platforms")) {
        return { platforms: makeAllPlatforms(makeConnectedTelegram("10001")) } as never;
      }
      if (path.startsWith("/api/status")) return makeStatus(true) as never;
      if (path.startsWith("/api/env")) {
        return { TELEGRAM_ALLOW_ALL_USERS: makeCoreEnvEntry("«redacted:***»", true, false) } as never;
      }
      if (path.startsWith("/api/config")) return { platforms: { telegram: { extra: { dm_policy: "pairing" } } } } as never;
      if (path.startsWith("/api/pairing")) return { pending: [], approved: [] } as never;
      if (path.startsWith("/api/messaging/channels")) return makeEmptyChannels() as never;
      return {} as never;
    });
    vi.mocked(putJSON).mockResolvedValue({ ok: true, platform: "telegram", hot_served: true } as never);
    vi.mocked(deleteJSON).mockResolvedValue({ ok: true } as never);

    renderTelegramApp("/im/telegram");
    await screen.findByText(/检测到旧环境变量 TELEGRAM_ALLOW_ALL_USERS/);
    fireEvent.click(screen.getByRole("button", { name: "清除旧开放标记" }));

    await waitFor(() => {
      expect(deleteJSON).toHaveBeenCalledWith(
        "/api/env?profile=default",
        { key: "TELEGRAM_ALLOW_ALL_USERS" },
        expect.anything(),
      );
      expect(putJSON).toHaveBeenCalledWith(
        "/api/messaging/platforms/telegram?profile=default",
        expect.objectContaining({ enabled: true, env: {} }),
        expect.anything(),
      );
    });
  });
});
