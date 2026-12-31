// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createStore, Provider } from "jotai";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import {
  MessagingPlatformInfo,
  StatusResponse,
  type ImOnboardingApplyResult,
  type ImOnboardingPollResult,
} from "@hermes/protocol";
import { detectImPlatformCapabilities, kernelSupportsQqbot } from "@/hooks/use-im-onboarding";
import { getGatewayClient } from "@/lib/gateway-client";
import {
  buildImDiagnosticBundle,
  explainMessagingFailure,
  explainQqFailure,
} from "@/lib/im-onboarding-diagnostics";
import { fetchJSON, postJSON } from "@/lib/transport";
import { ConfirmProvider } from "@/lib/use-confirm";
import {
  ImOnboardingRoute,
  localizeQqPlatform,
  localizeQqTest,
  railPanels,
  sectionFromPath,
} from "./im-onboarding";

vi.mock("@/lib/transport", async (original) => ({
  ...(await original<typeof import("@/lib/transport")>()),
  fetchJSON: vi.fn(),
  postJSON: vi.fn(),
}));

const qqCn13 = [
  { key: "QQ_APP_ID", required: true },
  { key: "QQ_CLIENT_SECRET", required: true },
];
const qqCn14 = [
  { key: "QQ_APP_ID", required: true },
  { key: "QQ_CLIENT_SECRET", required: true },
  { key: "QQ_DM_POLICY", required: false },
  { key: "QQ_GROUP_POLICY", required: false },
];
const wecomCn14 = [
  { key: "WECOM_BOT_ID", required: true },
  { key: "WECOM_SECRET", required: true },
];
const dingtalkCn5 = [
  { key: "DINGTALK_CLIENT_ID", required: true },
  { key: "DINGTALK_CLIENT_SECRET", required: true },
  { key: "DINGTALK_DM_POLICY", required: false },
];

const qqPlatform = (env_vars: unknown[], extra = {}) =>
  MessagingPlatformInfo.parse({ id: "qqbot", name: "QQ Bot", env_vars, ...extra });
const wecomPlatform = (env_vars: unknown[], extra = {}) =>
  MessagingPlatformInfo.parse({ id: "wecom", name: "WeCom", env_vars, ...extra });
const dingtalkPlatform = (env_vars: unknown[], extra = {}) =>
  MessagingPlatformInfo.parse({ id: "dingtalk", name: "DingTalk", env_vars, ...extra });

const flow = {
  flowId: "qqbot-flow-1",
  platform: "qqbot",
  qrUrl: "https://q.qq.com/qqbot/openclaw/connect.html?task_id=demo&_wv=2&source=hermes",
  qrScanData: "https://q.qq.com/qqbot/openclaw/connect.html?task_id=demo&_wv=2&source=hermes",
  intervalSeconds: 2,
  expiresAtMs: Date.now() + 300_000,
  status: "pending",
  message: "用手机 QQ 扫码并确认绑定机器人。",
};

const applied: ImOnboardingApplyResult = {
  ok: true,
  platform: "qqbot",
  currentProfile: "default",
  envPath: "/tmp/hh/.env",
  written: {},
  restart: { requested: true, ok: true, message: "已重启" },
};

const desktop = {
  imOnboardingState: vi.fn(),
  imOnboardingBegin: vi.fn(),
  imOnboardingPoll: vi.fn(),
  imOnboardingApply: vi.fn(),
};

let platforms: () => Promise<unknown>;
let status: unknown;
let pairingPayload: { pending: unknown[]; approved: unknown[] };

const gateway = (running: boolean, gateway_pid: number | null = running ? 100 : null) => ({
  gateway_pid,
  version: "test",
  release_date: "",
  gateway_running: running,
  gateway_state: running ? "running" : "stopped",
  gateway_exit_reason: null,
  gateway_updated_at: null,
  active_sessions: 0,
  gateway_platforms: {},
});

let gatewayRequestSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  status = gateway(false);
  pairingPayload = { pending: [], approved: [] };
  platforms = async () => ({
    platforms: [dingtalkPlatform(dingtalkCn5), wecomPlatform(wecomCn14), qqPlatform(qqCn14)],
  });
  vi.mocked(fetchJSON).mockImplementation(async (path: string) => {
    if (path === "/api/messaging/platforms") return (await platforms()) as never;
    if (path.startsWith("/api/messaging/channels")) return { profile: "default", platforms: [] } as never;
    if (path === "/api/status") return StatusResponse.parse(status) as never;
    if (path === "/api/pairing" || path.startsWith("/api/pairing?")) return pairingPayload as never;
    if (path.startsWith("/api/config")) return { stt: { enabled: true } } as never;
    throw new Error(`unexpected ${path}`);
  });
  vi.mocked(postJSON).mockResolvedValue({ ok: true } as never);
  gatewayRequestSpy = vi.spyOn(getGatewayClient(), "request").mockResolvedValue({ updated: 0 } as never);
  desktop.imOnboardingState.mockImplementation(async () => ({
    platform: "qqbot",
    currentProfile: "default",
    hermesHome: "/tmp/hh",
    envPath: "/tmp/hh/.env",
    configured: {},
    openToAll: false,
    qqGroupPolicy: "pairing",
  }));
  desktop.imOnboardingBegin.mockResolvedValue(flow);
  desktop.imOnboardingApply.mockResolvedValue(applied);
  vi.stubGlobal("hermesDesktop", desktop);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

function open(path = "/im/qq", store = createStore()) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <Provider store={store}>
      <QueryClientProvider client={client}>
        <ConfirmProvider>
          <MemoryRouter initialEntries={[path]}>
            <Routes><Route path="/im/*" element={<ImOnboardingRoute />} /></Routes>
          </MemoryRouter>
        </ConfirmProvider>
      </QueryClientProvider>
    </Provider>,
  );
  return { ...view, store };
}

const polled = (
  statusTextValue: string,
  message: string,
  extra: Partial<ImOnboardingPollResult> = {},
) =>
  ({
    flowId: "qqbot-flow-1",
    platform: "qqbot",
    status: statusTextValue,
    intervalSeconds: 2,
    expiresAtMs: Date.now() + 300_000,
    message,
    ...extra,
  }) as ImOnboardingPollResult;

const confirmed = polled("confirmed", "QQ 机器人已扫码确认，正在校验并保存。", {
  credentialSummary: {
    appId: { isSet: true, redactedValue: "••000888" },
    appSecret: { isSet: true, redactedValue: "••••9876" },
    openId: { isSet: true, redactedValue: "OPENID••••3456" },
  },
});

async function startQr() {
  fireEvent.click((await screen.findAllByRole("button", { name: "开始扫码" }))[0]!);
  await waitFor(() => expect(desktop.imOnboardingBegin).toHaveBeenCalledWith({ platform: "qqbot" }));
  const check = await screen.findByRole("button", { name: "立即检查" });
  await waitFor(() => expect((check as HTMLButtonElement).disabled).toBe(false));
  return () => act(async () => { fireEvent.click(check); });
}

describe("QQ 能力探测与旧内核守卫", () => {
  it("只在 qqbot 暴露 QQ_DM_POLICY 时判定为支持（精准过滤 cn.13 旧内核）", () => {
    expect(kernelSupportsQqbot([qqPlatform(qqCn14)])).toBe(true);
    expect(kernelSupportsQqbot([qqPlatform(qqCn13)])).toBe(false);
    expect(kernelSupportsQqbot([])).toBe(false);
    expect(
      detectImPlatformCapabilities([dingtalkPlatform(dingtalkCn5), wecomPlatform(wecomCn14), qqPlatform(qqCn13)]),
    ).toEqual({ dingtalk: true, wecom: true, qqbot: false, telegram: false });
    expect(
      detectImPlatformCapabilities([dingtalkPlatform(dingtalkCn5), wecomPlatform(wecomCn14), qqPlatform(qqCn14)]),
    ).toEqual({ dingtalk: true, wecom: true, qqbot: true, telegram: false });
    expect(sectionFromPath("/im/qq")).toBe("qqbot");
  });

  it("新内核支持时在横向 Tab 栏显示 QQ 入口并渲染 /im/qq 页面", async () => {
    open();
    await screen.findByText(/用手机 QQ 扫一扫/);
    expect(screen.getByRole("tab", { name: "QQ" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByText(/扫码绑定会自动把你的 QQ 加入允许列表/)).toBeTruthy();
  });

  it.each([
    ["旧内核 cn.13（缺少 QQ_DM_POLICY）", async () => ({ platforms: [dingtalkPlatform(dingtalkCn5), qqPlatform(qqCn13)] })],
    ["接口 404 不可用", async () => { throw new Error("HTTP 404"); }],
  ])("%s：隐藏横向 Tab 入口且直接访问 /im/qq 重定向到飞书", async (_name, reply) => {
    platforms = reply;
    open("/im/qq");
    await screen.findByRole("heading", { name: "飞书" });
    expect(screen.queryByRole("tab", { name: "QQ" })).toBeNull();
  });

  it("能力探测尚未返回时不闪烁内容", () => {
    platforms = () => new Promise(() => undefined);
    open("/im/qq");
    expect(screen.queryByText(/QQ 接入/)).toBeNull();
    expect(screen.queryByRole("heading")).toBeNull();
  });
});

describe("QQ 扫码与手填兜底", () => {
  it("扫码成功后自动保存（platform=qqbot）并写入默认安全群聊策略 pairing", async () => {
    open();
    const check = await startQr();
    desktop.imOnboardingPoll.mockResolvedValue(polled("pending", "等待扫码，请用手机 QQ 扫描二维码"));
    await check();
    expect(desktop.imOnboardingApply).not.toHaveBeenCalled();

    desktop.imOnboardingPoll.mockResolvedValue(confirmed);
    await check();
    await waitFor(() => expect(desktop.imOnboardingApply).toHaveBeenCalledTimes(1));
    expect(desktop.imOnboardingApply).toHaveBeenCalledWith({
      platform: "qqbot",
      flowId: "qqbot-flow-1",
      manualCredentials: undefined,
      settings: { QQ_GROUP_POLICY: "pairing" },
      restartGateway: true,
      expectedHermesHome: "/tmp/hh",
    });
    expect(screen.getByText(/AppID ••000888/)).toBeTruthy();
    expect(screen.getByText(/扫码账号将自动加入允许列表/)).toBeTruthy();
  });

  it("二维码过期后停止轮询、不保存并允许重新扫码", async () => {
    open();
    const check = await startQr();
    desktop.imOnboardingPoll.mockResolvedValue(polled("expired", "二维码已过期，请点击“重新扫码”刷新。"));
    await check();
    expect((await screen.findAllByText("二维码已过期，请点击“重新扫码”刷新。")).length).toBeGreaterThan(0);
    expect(desktop.imOnboardingApply).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "重新扫码" })).toBeTruthy();
  });

  it("扫码接口出错时自动展开手动填写与 3 条开放平台避坑提示，支持手填 AppID / AppSecret 保存", async () => {
    desktop.imOnboardingBegin.mockRejectedValueOnce(new Error("连不上 QQ 开放平台，请检查网络或代理后重试。"));
    open();
    fireEvent.click((await screen.findAllByRole("button", { name: "开始扫码" }))[0]!);
    await screen.findByText(/扫码绑定暂时不可用，已为你展开手动填写/);
    expect(screen.getByText(/QQ 开放平台配置避坑提示/)).toBeTruthy();
    expect(screen.getByText(/开发管理 → IP 白名单/)).toBeTruthy();
    expect(screen.getByText(/沙箱配置中添加测试 QQ 号和测试群/)).toBeTruthy();
    expect(screen.getByText(/在能力配置中开通私聊与群聊/)).toBeTruthy();
    // Ensure all inline code hints use real <code> elements with zero raw Markdown backticks.
    expect(document.body.textContent).not.toContain("`");
    const codeTexts = Array.from(document.querySelectorAll("code")).map((el) => el.textContent);
    expect(codeTexts).toEqual(expect.arrayContaining(["@", "@机器人"]));

    const appIdInput = screen.getByLabelText(/AppID/);
    const secretInput = screen.getByLabelText(/AppSecret/);
    const saveBtn = screen.getByRole("button", { name: "验证并保存" }) as HTMLButtonElement;
    expect(saveBtn.disabled).toBe(true);

    fireEvent.change(appIdInput, { target: { value: " 102000888 " } });
    expect(saveBtn.disabled).toBe(true);
    fireEvent.change(secretInput, { target: { value: " qq-manual-sec " } });
    expect(saveBtn.disabled).toBe(false);
    fireEvent.click(saveBtn);

    await waitFor(() =>
      expect(desktop.imOnboardingApply).toHaveBeenCalledWith({
        platform: "qqbot",
        flowId: undefined,
        manualCredentials: { appId: "102000888", appSecret: "qq-manual-sec" },
        settings: { QQ_GROUP_POLICY: "pairing" },
        restartGateway: true,
        expectedHermesHome: "/tmp/hh",
      }),
    );
  });
});

describe("QQ 群聊开关、配对审批与会话隔离", () => {
  it("网关离线时直接指出私聊权限冲突，并提示恢复配对", async () => {
    desktop.imOnboardingState.mockResolvedValue({
      platform: "qqbot",
      currentProfile: "default",
      hermesHome: "/tmp/hh",
      configured: {
        QQ_APP_ID: { isSet: true },
        QQ_CLIENT_SECRET: { isSet: true },
        QQ_DM_POLICY: { isSet: true, value: "open" },
      },
      openPolicyRequiresAllowAll: true,
      openToAll: false,
    });
    open();
    expect(await screen.findByText("QQ 私聊权限设置冲突")).toBeTruthy();
    expect(screen.getByText(/改回.*配对.*重启网关/)).toBeTruthy();
    expect(desktop.imOnboardingApply).not.toHaveBeenCalled();
  });

  it("未配置凭据前勾选群聊开关会随后续手填保存一并提交 QQ_GROUP_POLICY=open", async () => {
    open();
    const toggle = (await screen.findByRole("checkbox", { name: /允许在 QQ 群聊中/ })) as HTMLInputElement;
    await waitFor(() => expect(toggle.disabled).toBe(false));
    expect(toggle.checked).toBe(false);
    expect(screen.getByText(/私聊配对.*名单放行.*陌生人.*拦截/)).toBeTruthy();

    fireEvent.click(toggle);
    expect(toggle.checked).toBe(true);
    expect(desktop.imOnboardingApply).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: /已有 QQ 机器人？手动填写/ }));
    fireEvent.change(screen.getByLabelText(/AppID/), { target: { value: "102000999" } });
    fireEvent.change(screen.getByLabelText(/AppSecret/), { target: { value: "sec-qq-group" } });
    fireEvent.click(screen.getByRole("button", { name: "验证并保存" }));

    await waitFor(() =>
      expect(desktop.imOnboardingApply).toHaveBeenCalledWith(
        expect.objectContaining({
          platform: "qqbot",
          manualCredentials: { appId: "102000999", appSecret: "sec-qq-group" },
          settings: { QQ_GROUP_POLICY: "open" },
        }),
      ),
    );
  });

  it("已保存凭据后切换群聊开关立即保存 QQ_GROUP_POLICY 而不传新凭据", async () => {
    desktop.imOnboardingState.mockResolvedValue({
      platform: "qqbot",
      currentProfile: "default",
      hermesHome: "/tmp/hh",
      envPath: "/tmp/hh/.env",
      configured: {
        QQ_APP_ID: { isSet: true, redactedValue: "••000888" },
        QQ_CLIENT_SECRET: { isSet: true, redactedValue: "••••9876" },
        QQ_GROUP_POLICY: { isSet: true, redactedValue: "••iring", value: "pairing" },
      },
      openToAll: false,
      qqGroupPolicy: "pairing",
    });
    open();
    const toggle = (await screen.findByRole("switch", { name: /允许在 QQ 群聊中/ })) as HTMLButtonElement;
    await waitFor(() => expect(toggle.disabled).toBe(false));
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(screen.getByText(/私聊配对.*名单放行.*陌生人.*拦截/)).toBeTruthy();
    fireEvent.click(toggle);

    await waitFor(() =>
      expect(desktop.imOnboardingApply).toHaveBeenCalledWith({
        platform: "qqbot",
        flowId: undefined,
        manualCredentials: undefined,
        settings: { QQ_GROUP_POLICY: "open" },
        restartGateway: true,
        expectedHermesHome: "/tmp/hh",
      }),
    );
  });

  it("展示配对审批列表并以 platform=qqbot 审批 QQ 私聊用户", async () => {
    desktop.imOnboardingState.mockResolvedValue({
      platform: "qqbot",
      currentProfile: "default",
      hermesHome: "/tmp/hh",
      envPath: "/tmp/hh/.env",
      configured: {
        QQ_APP_ID: { isSet: true, redactedValue: "••000888" },
        QQ_CLIENT_SECRET: { isSet: true, redactedValue: "••••9876" },
      },
      openToAll: false,
      qqGroupPolicy: "pairing",
    });
    pairingPayload = {
      pending: [
        {
          platform: "qqbot",
          user_id: "OPENID_FRIEND_999999",
          user_name: "小明",
          request_id: "req-qq-1",
          age_minutes: 1,
        },
      ],
      approved: [],
    };
    open();
    expect(await screen.findByRole("region", { name: "QQ使用申请" })).toBeTruthy();
    const allowBtn = await screen.findByRole("button", { name: "允许 小明" });
    fireEvent.click(allowBtn);

    await waitFor(() =>
      expect(gatewayRequestSpy).toHaveBeenCalledWith("reload.env", {}),
    );
    await waitFor(() =>
      expect(postJSON).toHaveBeenCalledWith(
        "/api/pairing/approve",
        { platform: "qqbot", request_id: "req-qq-1" },
        expect.anything(),
      ),
    );
    expect(await screen.findByText(/已允许 小明/)).toBeTruthy();
  });

  it("放开所有人时展示风险提醒，并呈现纯出站长连接/纯文本降级/沙箱/内联审批说明", async () => {
    desktop.imOnboardingState.mockResolvedValue({
      platform: "qqbot",
      currentProfile: "default",
      hermesHome: "/tmp/hh",
      envPath: "/tmp/hh/.env",
      configured: { QQ_APP_ID: { isSet: true, redactedValue: "••000888" } },
      openToAll: true,
      qqGroupPolicy: "pairing",
    });
    open();
    await screen.findByText("已开放所有人");
    expect(screen.getByText(/任何群成员都能 @机器人/)).toBeTruthy();
    expect(screen.queryByText(/陌生人默认仍会被拦截/)).toBeNull();
    expect(screen.getByText(/QQ允许所有人/)).toBeTruthy();
    expect(screen.getAllByText(/免公网 IP 纯出站长连接/).length).toBeGreaterThan(0);
    expect(screen.getByText(/自动兼容纯文本，免 Markdown 模板权限/)).toBeTruthy();
    expect(screen.getByText(/沙箱测试号与内联审批按钮/)).toBeTruthy();
  });

  it("离开 /im/qq 再返回保留会话，且与企业微信、钉钉会话互不干扰", async () => {
    const { store, unmount } = open("/im/qq");
    const check = await startQr();
    desktop.imOnboardingPoll.mockResolvedValue(polled("expired", "QQ 二维码状态隔离校验"));
    await check();
    await screen.findAllByText("QQ 二维码状态隔离校验");
    unmount();

    // 切到企业微信页：不得串显 QQ 状态。
    desktop.imOnboardingState.mockResolvedValue({
      platform: "wecom",
      currentProfile: "default",
      hermesHome: "/tmp/hh",
      envPath: "/tmp/hh/.env",
      configured: {},
      openToAll: false,
      wecomGroupPolicy: "pairing",
    });
    const wecom = open("/im/wecom", store);
    await screen.findByText(/用手机企业微信扫一扫/);
    expect(screen.queryByText("QQ 二维码状态隔离校验")).toBeNull();
    wecom.unmount();

    // 切到钉钉页：同样不得串显 QQ 状态。
    desktop.imOnboardingState.mockResolvedValue({
      platform: "dingtalk",
      currentProfile: "default",
      hermesHome: "/tmp/hh",
      envPath: "/tmp/hh/.env",
      configured: {},
      dingtalkOpenToAll: false,
    });
    const ding = open("/im/dingtalk", store);
    await screen.findByText("手机上提示没有权限？");
    expect(screen.queryByText("QQ 二维码状态隔离校验")).toBeNull();
    ding.unmount();

    // 回到 QQ 页：原状态完好保留。
    desktop.imOnboardingState.mockResolvedValue({
      platform: "qqbot",
      currentProfile: "default",
      hermesHome: "/tmp/hh",
      envPath: "/tmp/hh/.env",
      configured: {},
      openToAll: false,
      qqGroupPolicy: "pairing",
    });
    open("/im/qq", store);
    expect((await screen.findAllByText("QQ 二维码状态隔离校验")).length).toBeGreaterThan(0);
  });
});

describe("QQ 诊断错误映射与侧栏检查", () => {
  it.each([
    ["qq_auth_failed", "QQ 凭据无效或 IP 白名单未放行", "IP 白名单"],
    ["qq_intent_not_authorized", "QQ 机器人未开通私聊或群聊 @ 事件权限（4014）", "4014"],
    ["qq_bot_offline_or_sandbox", "QQ 机器人已下线或仅在沙箱生效（4914）", "沙箱"],
    ["qq_bot_banned", "QQ 机器人已被封禁（4915）", "q.qq.com"],
    ["qq_ws_disconnected", "QQ 网关长连接波动", "自动重连"],
  ])("%s 映射为人话中文且不暴露英文原文", (error_code, title, keyword) => {
    const info = qqPlatform(qqCn14, {
      state: "fatal",
      error_code,
      error_message: "raw qq english error text",
    });
    const explained = explainQqFailure(error_code, "raw qq english error text");
    expect(explained?.title).toBe(title);
    expect(`${explained?.detail}${explained?.nextStep}`).toContain(keyword);
    expect(localizeQqPlatform(info)?.error_message).not.toContain("raw qq english error text");
    expect(
      localizeQqTest({ ok: false, state: "fatal", message: "raw qq english error text" }, info)?.message,
    ).toContain(title);
    const { issues } = buildImDiagnosticBundle({ platform: "qqbot", platformInfo: info, configured: {} });
    expect(issues.filter((issue) => issue.title === title)).toHaveLength(1);
  });

  it("页面上方和诊断区同步显示 4014 错误，且不把 WS 断连误判成端口占用", async () => {
    platforms = async () => ({
      platforms: [
        qqPlatform(qqCn14, {
          state: "fatal",
          error_code: "qq_intent_not_authorized",
          error_message: "QQ bot intent is not authorized (4014)",
        }),
      ],
    });
    open();
    await screen.findByText("QQ 机器人未开通私聊或群聊 @ 事件权限（4014）");
    fireEvent.click(screen.getByRole("button", { name: /连接详情/ }));
    await waitFor(() =>
      expect(screen.getAllByText("QQ 机器人未开通私聊或群聊 @ 事件权限（4014）")).toHaveLength(2),
    );
    expect(screen.queryByText(/intent is not authorized/)).toBeNull();

    const wsErr = "QQ startup failed: Cannot connect to host api.sgroup.qq.com port=443";
    expect(explainMessagingFailure("qqbot", wsErr)?.title).toBe("QQ 网关长连接波动");
    expect(
      explainQqFailure("qq_connect_error", "QQ gateway rejected (4915) bot banned")?.title,
    ).toBe("QQ 机器人已被封禁（4915）");

    const qqRailCopy = JSON.stringify(railPanels("qqbot"));
    expect(qqRailCopy).toContain("qq_auth_failed");
    expect(qqRailCopy).toContain("qq_intent_not_authorized");
    expect(qqRailCopy).toContain("qq_bot_offline_or_sandbox");
    expect(qqRailCopy).toContain("qq_bot_banned");
    expect(qqRailCopy).toContain("qq_ws_disconnected");
    expect(qqRailCopy).toContain("IP 白名单");
  });
});
