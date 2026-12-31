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
import { detectImPlatformCapabilities, kernelSupportsWecom } from "@/hooks/use-im-onboarding";
import { getGatewayClient } from "@/lib/gateway-client";
import {
  buildImDiagnosticBundle,
  explainMessagingFailure,
  explainWecomFailure,
} from "@/lib/im-onboarding-diagnostics";
import { fetchJSON, postJSON, putJSON } from "@/lib/transport";
import { runtime } from "@/lib/runtime";
import { ConfirmProvider } from "@/lib/use-confirm";
import {
  ImOnboardingRoute,
  localizeWecomPlatform,
  localizeWecomTest,
  railPanels,
  sectionFromPath,
} from "./im-onboarding";

vi.mock("@/lib/transport", async (original) => ({
  ...(await original<typeof import("@/lib/transport")>()),
  fetchJSON: vi.fn(),
  postJSON: vi.fn(),
  putJSON: vi.fn(async () => ({ ok: true, platform: "wecom", hot_served: true, live: { applied: true } })),
}));

const wecomCn13 = [
  { key: "WECOM_BOT_ID", required: true },
  { key: "WECOM_SECRET", required: false },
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

const wecomPlatform = (env_vars: unknown[], extra = {}) =>
  MessagingPlatformInfo.parse({ id: "wecom", name: "WeCom", env_vars, ...extra });
const dingtalkPlatform = (env_vars: unknown[], extra = {}) =>
  MessagingPlatformInfo.parse({ id: "dingtalk", name: "DingTalk", env_vars, ...extra });

const flow = {
  flowId: "wecom-flow-1",
  platform: "wecom",
  qrUrl: "https://work.weixin.qq.com/ai/qc/auth?token=demo",
  qrScanData: "https://work.weixin.qq.com/ai/qc/auth?token=demo",
  intervalSeconds: 2,
  expiresAtMs: Date.now() + 300_000,
  status: "pending",
  message: "用手机企业微信扫码并确认创建智能机器人。",
};

const applied: ImOnboardingApplyResult = {
  ok: true,
  platform: "wecom",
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
  platforms = async () => ({ platforms: [dingtalkPlatform(dingtalkCn5), wecomPlatform(wecomCn14)] });
  vi.mocked(fetchJSON).mockImplementation(async (path: string) => {
    if (path === "/api/messaging/platforms" || path.startsWith("/api/messaging/platforms?")) {
      return (await platforms()) as never;
    }
    if (path.startsWith("/api/messaging/channels")) return { profile: "default", platforms: [] } as never;
    if (path === "/api/status") return StatusResponse.parse(status) as never;
    if (path === "/api/pairing" || path.startsWith("/api/pairing?")) return pairingPayload as never;
    if (path.startsWith("/api/config")) return { streaming: { enabled: false }, display: { platforms: {} } } as never;
    throw new Error(`unexpected ${path}`);
  });
  vi.mocked(postJSON).mockResolvedValue({ ok: true } as never);
  gatewayRequestSpy = vi.spyOn(getGatewayClient(), "request").mockResolvedValue({ updated: 0 } as never);
  desktop.imOnboardingState.mockImplementation(async () => ({
    platform: "wecom",
    currentProfile: "default",
    hermesHome: "/tmp/hh",
    envPath: "/tmp/hh/.env",
    configured: {},
    openToAll: false,
    wecomGroupPolicy: "pairing",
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

function open(path = "/im/wecom", store = createStore()) {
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
    flowId: "wecom-flow-1",
    platform: "wecom",
    status: statusTextValue,
    intervalSeconds: 2,
    expiresAtMs: Date.now() + 300_000,
    message,
    ...extra,
  }) as ImOnboardingPollResult;

const confirmed = polled("confirmed", "智能机器人已经创建好。", {
  credentialSummary: {
    botId: { isSet: true, redactedValue: "weco…1001" },
    botSecret: { isSet: true, redactedValue: "••••9876" },
    botName: "Hermes 企微助手",
  },
});

async function startQr() {
  fireEvent.click((await screen.findAllByRole("button", { name: "开始扫码" }))[0]!);
  await waitFor(() => expect(desktop.imOnboardingBegin).toHaveBeenCalledWith({ platform: "wecom" }));
  const check = await screen.findByRole("button", { name: "立即检查" });
  await waitFor(() => expect((check as HTMLButtonElement).disabled).toBe(false));
  return () => act(async () => { fireEvent.click(check); });
}

describe("企业微信能力探测与旧内核守卫", () => {
  it("只在 WECOM_SECRET.required === true 时判定为支持（精准过滤 cn.13 旧内核）", () => {
    expect(kernelSupportsWecom([wecomPlatform(wecomCn14)])).toBe(true);
    expect(kernelSupportsWecom([wecomPlatform(wecomCn13)])).toBe(false);
    expect(kernelSupportsWecom([])).toBe(false);
    expect(
      detectImPlatformCapabilities([dingtalkPlatform(dingtalkCn5), wecomPlatform(wecomCn13)]),
    ).toEqual({ dingtalk: true, wecom: false, qqbot: false, telegram: false });
    expect(
      detectImPlatformCapabilities([dingtalkPlatform(dingtalkCn5), wecomPlatform(wecomCn14)]),
    ).toEqual({ dingtalk: true, wecom: true, qqbot: false, telegram: false });
    expect(sectionFromPath("/im/wecom")).toBe("wecom");
  });

  it("新内核支持时在横向 Tab 栏显示企业微信入口并渲染 /im/wecom 页面", async () => {
    open();
    await screen.findByText(/用手机企业微信扫一扫/);
    expect(screen.getByRole("tab", { name: "企业微信" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getAllByText(/企业微信扫码不返回个人账号/).length).toBeGreaterThan(0);
  });

  it.each([
    ["旧内核 cn.13（WECOM_SECRET.required=false）", async () => ({ platforms: [dingtalkPlatform(dingtalkCn5), wecomPlatform(wecomCn13)] })],
    ["接口 404 不可用", async () => { throw new Error("HTTP 404"); }],
  ])("%s：隐藏横向 Tab 入口且直接访问 /im/wecom 重定向到飞书", async (_name, reply) => {
    platforms = reply;
    open("/im/wecom");
    await screen.findByRole("heading", { name: "飞书" });
    expect(screen.queryByRole("tab", { name: "企业微信" })).toBeNull();
  });

  it("能力探测尚未返回时不闪烁内容", () => {
    platforms = () => new Promise(() => undefined);
    open("/im/wecom");
    expect(screen.queryByText(/企业微信接入/)).toBeNull();
    expect(screen.queryByRole("heading")).toBeNull();
  });
});

describe("企业微信扫码与手填兜底", () => {
  it("扫码成功后自动保存并写入默认安全群聊策略 pairing", async () => {
    open();
    const check = await startQr();
    desktop.imOnboardingPoll.mockResolvedValue(polled("scanned", "已扫码，请在手机确认"));
    await check();
    expect((await screen.findAllByText("已扫码，请在手机确认")).length).toBeGreaterThan(0);
    expect(desktop.imOnboardingApply).not.toHaveBeenCalled();

    desktop.imOnboardingPoll.mockResolvedValue(confirmed);
    await check();
    await waitFor(() => expect(desktop.imOnboardingApply).toHaveBeenCalledTimes(1));
    expect(desktop.imOnboardingApply).toHaveBeenCalledWith({
      platform: "wecom",
      flowId: "wecom-flow-1",
      manualCredentials: undefined,
      settings: { WECOM_GROUP_POLICY: "pairing" },
      restartGateway: true,
      expectedHermesHome: "/tmp/hh",
    });
    expect(screen.getByText(/Bot ID weco…1001/)).toBeTruthy();
  });

  it("二维码过期后停止轮询、不保存并允许重新扫码", async () => {
    open();
    const check = await startQr();
    desktop.imOnboardingPoll.mockResolvedValue(polled("expired", "二维码已过期，请刷新"));
    await check();
    expect((await screen.findAllByText("二维码已过期，请刷新")).length).toBeGreaterThan(0);
    expect(desktop.imOnboardingApply).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "重新扫码" })).toBeTruthy();
  });

  it("扫码接口出错时自动展开手动填写入口，支持手填 Bot ID / Secret 验证并保存", async () => {
    desktop.imOnboardingBegin.mockRejectedValueOnce(new Error("连不上企业微信，请检查网络。"));
    open();
    fireEvent.click((await screen.findAllByRole("button", { name: "开始扫码" }))[0]!);
    await screen.findByText(/扫码创建暂时不可用，已为你展开手动填写/);
    expect(document.body.textContent).not.toContain("`");
    const codeTexts = Array.from(document.querySelectorAll("code")).map((el) => el.textContent);
    expect(codeTexts).toEqual(expect.arrayContaining(["@机器人"]));

    const botIdInput = screen.getByLabelText(/Bot ID/);
    const secretInput = screen.getByLabelText(/Secret/);
    const saveBtn = screen.getByRole("button", { name: "验证并保存" }) as HTMLButtonElement;
    expect(saveBtn.disabled).toBe(true);

    fireEvent.change(botIdInput, { target: { value: " bot-manual-1 " } });
    expect(saveBtn.disabled).toBe(true);
    fireEvent.change(secretInput, { target: { value: " sec-manual-1 " } });
    expect(saveBtn.disabled).toBe(false);
    fireEvent.click(saveBtn);

    await waitFor(() =>
      expect(desktop.imOnboardingApply).toHaveBeenCalledWith({
        platform: "wecom",
        flowId: undefined,
        manualCredentials: { botId: "bot-manual-1", botSecret: "sec-manual-1" },
        settings: { WECOM_GROUP_POLICY: "pairing" },
        restartGateway: true,
        expectedHermesHome: "/tmp/hh",
      }),
    );
  });
});

describe("群聊开关、配对审批与放开提醒", () => {
  it("网关离线时直接指出私聊权限冲突，并提示恢复配对", async () => {
    desktop.imOnboardingState.mockResolvedValue({
      platform: "wecom",
      currentProfile: "default",
      hermesHome: "/tmp/hh",
      configured: {
        WECOM_BOT_ID: { isSet: true },
        WECOM_SECRET: { isSet: true },
        WECOM_DM_POLICY: { isSet: true, value: "open" },
      },
      openPolicyRequiresAllowAll: true,
      openToAll: false,
    });
    open();
    expect(await screen.findByText("企业微信私聊权限设置冲突")).toBeTruthy();
    expect(screen.getByText(/改回.*配对.*重启网关/)).toBeTruthy();
    expect(desktop.imOnboardingApply).not.toHaveBeenCalled();
  });

  it("未配置凭据前勾选群聊开关会随后续手填保存一并提交 WECOM_GROUP_POLICY=open", async () => {
    open();
    const toggle = (await screen.findByRole("checkbox", { name: /允许在群聊中/ })) as HTMLInputElement;
    await waitFor(() => expect(toggle.disabled).toBe(false));
    expect(toggle.checked).toBe(false);
    expect(screen.getByText(/私聊配对.*名单放行.*陌生人.*拦截/)).toBeTruthy();
    expect(screen.getAllByText(/群聊仅支持被动回复/).length).toBeGreaterThan(0);

    fireEvent.click(toggle);
    expect(toggle.checked).toBe(true);
    expect(desktop.imOnboardingApply).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: /已有智能机器人？手动填写/ }));
    fireEvent.change(screen.getByLabelText(/Bot ID/), { target: { value: "bot-group-1" } });
    fireEvent.change(screen.getByLabelText(/Secret/), { target: { value: "sec-group-1" } });
    fireEvent.click(screen.getByRole("button", { name: "验证并保存" }));

    await waitFor(() =>
      expect(desktop.imOnboardingApply).toHaveBeenCalledWith(
        expect.objectContaining({
          platform: "wecom",
          manualCredentials: { botId: "bot-group-1", botSecret: "sec-group-1" },
          settings: { WECOM_GROUP_POLICY: "open" },
        }),
      ),
    );
  });

  it("已保存凭据后切换群聊开关立即保存 WECOM_GROUP_POLICY 而不传新凭据", async () => {
    desktop.imOnboardingState.mockResolvedValue({
      platform: "wecom",
      currentProfile: "default",
      hermesHome: "/tmp/hh",
      envPath: "/tmp/hh/.env",
      configured: {
        WECOM_BOT_ID: { isSet: true, redactedValue: "weco…1001" },
        WECOM_SECRET: { isSet: true, redactedValue: "••••9876" },
        WECOM_GROUP_POLICY: { isSet: true, redactedValue: "••iring", value: "pairing" },
      },
      openToAll: false,
      wecomGroupPolicy: "pairing",
    });
    open();
    const toggle = (await screen.findByRole("switch", { name: /允许在群聊中/ })) as HTMLButtonElement;
    await waitFor(() => expect(toggle.disabled).toBe(false));
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(screen.getByText(/私聊配对.*名单放行.*陌生人.*拦截/)).toBeTruthy();
    fireEvent.click(toggle);

    await waitFor(() =>
      expect(desktop.imOnboardingApply).toHaveBeenCalledWith({
        platform: "wecom",
        flowId: undefined,
        manualCredentials: undefined,
        settings: { WECOM_GROUP_POLICY: "open" },
        restartGateway: true,
        expectedHermesHome: "/tmp/hh",
      }),
    );
  });

  it("展示配对审批列表并支持一键允许企业微信私聊用户", async () => {
    desktop.imOnboardingState.mockResolvedValue({
      platform: "wecom",
      currentProfile: "default",
      hermesHome: "/tmp/hh",
      envPath: "/tmp/hh/.env",
      configured: {
        WECOM_BOT_ID: { isSet: true, redactedValue: "weco…1001" },
        WECOM_SECRET: { isSet: true, redactedValue: "••••9876" },
      },
      openToAll: false,
      wecomGroupPolicy: "pairing",
    });
    pairingPayload = {
      pending: [
        {
          platform: "wecom",
          user_id: "zhangsan_corp",
          user_name: "张三",
          request_id: "req-wecom-1",
          age_minutes: 0,
        },
      ],
      approved: [],
    };
    open();
    expect(await screen.findByRole("region", { name: "企业微信使用申请" })).toBeTruthy();
    const allowBtn = await screen.findByRole("button", { name: "允许 张三" });
    fireEvent.click(allowBtn);

    await waitFor(() =>
      expect(gatewayRequestSpy).toHaveBeenCalledWith("reload.env", {}),
    );
    await waitFor(() =>
      expect(postJSON).toHaveBeenCalledWith(
        "/api/pairing/approve",
        { platform: "wecom", request_id: "req-wecom-1" },
        expect.anything(),
      ),
    );
    expect(await screen.findByText(/已允许 张三/)).toBeTruthy();
  });

  it("放开所有人时展示风险提醒，并提供使用说明关键约束", async () => {
    desktop.imOnboardingState.mockResolvedValue({
      platform: "wecom",
      currentProfile: "default",
      hermesHome: "/tmp/hh",
      envPath: "/tmp/hh/.env",
      configured: { WECOM_BOT_ID: { isSet: true, redactedValue: "weco…1001" } },
      openToAll: true,
      wecomGroupPolicy: "pairing",
    });
    open();
    await screen.findByText("已开放所有人");
    expect(screen.getByText(/任何群成员都能 @机器人/)).toBeTruthy();
    expect(screen.queryByText(/陌生人默认仍会被拦截/)).toBeNull();
    expect(screen.getByText(/企业微信允许所有人/)).toBeTruthy();
    expect(screen.getAllByText(/原生流式/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/单连接限制/).length).toBeGreaterThan(0);
    expect(screen.getByText(/图片 ≤ 10MB、文件 ≤ 20MB、MP4 视频 ≤ 10MB/)).toBeTruthy();
  });

  it("离开 /im/wecom 再返回保留当前档案会话，且与钉钉 session 互不干扰", async () => {
    const { store, unmount } = open("/im/wecom");
    const check = await startQr();
    desktop.imOnboardingPoll.mockResolvedValue(polled("scanned", "已扫码，待确认"));
    await check();
    await screen.findAllByText("已扫码，待确认");
    unmount();

    // 切到钉钉页时不会误显示企业微信的扫码进度。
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
    expect(screen.queryByText("已扫码，待确认")).toBeNull();
    ding.unmount();

    // 回到企业微信页，原进度仍在。
    desktop.imOnboardingState.mockResolvedValue({
      platform: "wecom",
      currentProfile: "default",
      hermesHome: "/tmp/hh",
      envPath: "/tmp/hh/.env",
      configured: {},
      openToAll: false,
      wecomGroupPolicy: "pairing",
    });
    open("/im/wecom", store);
    expect((await screen.findAllByText("已扫码，待确认")).length).toBeGreaterThan(0);
  });
});

describe("企业微信诊断错误映射与侧栏检查", () => {
  it.each([
    ["wecom_auth_failed", "企业微信不认这组凭据"],
    ["wecom_ws_disconnected", "暂时收不到企业微信消息"],
    ["wecom_kicked", "企业微信连接被另一端顶掉了"],
    ["wecom_missing_dependency", "企业微信组件不完整"],
  ])("%s 映射为人话中文且不暴露英文原文", (error_code, title) => {
    const info = wecomPlatform(wecomCn14, {
      state: "fatal",
      error_code,
      error_message: "raw english error text",
    });
    expect(explainWecomFailure(error_code, "raw english error text")?.title).toBe(title);
    expect(localizeWecomPlatform(info)?.error_message).not.toContain("raw english error text");
    expect(
      localizeWecomTest({ ok: false, state: "fatal", message: "raw english error text" }, info)?.message,
    ).toContain(title);
    const { issues } = buildImDiagnosticBundle({ platform: "wecom", platformInfo: info, configured: {} });
    expect(issues.filter((issue) => issue.title === title)).toHaveLength(1);
  });

  it("页面上方和诊断区同步显示被踢错误，不把 WS 断连误判成端口占用", async () => {
    platforms = async () => ({
      platforms: [
        wecomPlatform(wecomCn14, {
          state: "fatal",
          error_code: "wecom_kicked",
          error_message: "Kicked by server (disconnected_event)",
        }),
      ],
    });
    open();
    await screen.findByText("企业微信连接被另一端顶掉了");
    fireEvent.click(screen.getByRole("button", { name: /连接详情/ }));
    await waitFor(() => expect(screen.getAllByText("企业微信连接被另一端顶掉了")).toHaveLength(2));
    expect(screen.queryByText(/disconnected_event/)).toBeNull();

    const wsErr = "WeCom startup failed: Cannot connect to host openws.work.weixin.qq.com port=443";
    expect(explainMessagingFailure("wecom", wsErr)?.title).toBe("暂时收不到企业微信消息");
    expect(
      explainWecomFailure("wecom_connect_error", "Kicked by server: another WS connection")?.title,
    ).toBe("企业微信连接被另一端顶掉了");

    const wecomRailCopy = JSON.stringify(railPanels("wecom"));
    expect(wecomRailCopy).toContain("wecom_auth_failed");
    expect(wecomRailCopy).toContain("wecom_ws_disconnected");
    expect(wecomRailCopy).toContain("wecom_kicked");
  });

  it("P1-4: 手动重新接入企业微信恢复 enabled:true，仅切换群聊策略不擅自重新启用", async () => {
    desktop.imOnboardingState.mockResolvedValue({
      platform: "wecom",
      currentProfile: "default",
      hermesHome: "/tmp/hh",
      envPath: "/tmp/hh/.env",
      configured: {
        WECOM_BOT_ID: { isSet: true, redactedValue: "bot_••old" },
        WECOM_SECRET: { isSet: true, redactedValue: "••••old" },
      },
      openToAll: false,
      wecomGroupPolicy: "pairing",
    });
    vi.mocked(putJSON).mockClear();

    open();
    // 1. Policy-only toggle (saveSettings) must NOT send PUT { enabled: true }.
    const groupSwitch = await screen.findByRole("switch", { name: /允许在群聊中/ });
    fireEvent.click(groupSwitch);
    await waitFor(() => expect(desktop.imOnboardingApply).toHaveBeenCalledTimes(1));
    expect(vi.mocked(putJSON)).not.toHaveBeenCalled();

    // 2. Deliberate manual credential save MUST restore enabled:true.
    fireEvent.click(screen.getByRole("button", { name: /连接详情/ }));
    fireEvent.change(screen.getByLabelText(/Bot ID/), { target: { value: "bot_reconnected" } });
    fireEvent.change(screen.getByLabelText(/Secret/), { target: { value: "sec_reconnected" } });
    fireEvent.click(screen.getByRole("button", { name: "验证并保存" }));
    await waitFor(() =>
      expect(vi.mocked(putJSON)).toHaveBeenCalledWith(
        "/api/messaging/platforms/wecom?profile=default",
        { enabled: true },
        expect.anything(),
      ),
    );
  });

  it("P2-1: 企业微信凭据保存后若启用 PUT 失败，显示可见报错并提供重试启用按钮", async () => {
    vi.mocked(putJSON)
      .mockRejectedValueOnce(new Error('HTTP 503: {"detail":"busy"}'))
      .mockResolvedValue({ ok: true, platform: "wecom", hot_served: true, live: { applied: true } } as never);

    open();
    fireEvent.click(await screen.findByRole("button", { name: /已有智能机器人？手动填写/ }));
    fireEvent.change(screen.getByLabelText(/Bot ID/), { target: { value: "bot_retry_1" } });
    fireEvent.change(screen.getByLabelText(/Secret/), { target: { value: "sec_retry_1" } });
    fireEvent.click(screen.getByRole("button", { name: "验证并保存" }));

    const alert = await screen.findByText(/凭据已保存，但重新启用平台失败/);
    expect(alert).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "重试启用" }));
    await waitFor(() => expect(vi.mocked(putJSON)).toHaveBeenCalledTimes(2));
  });

  it("R3 P1-5: 后端经 applyConfigMigrationResult 原地切到 B 后，点企业微信重试启用向 B 发 0 次请求", async () => {
    const prevRuntime = window.__HERMES_RUNTIME__;
    window.__HERMES_RUNTIME__ = {
      platform: "tauri",
      apiBaseUrl: "http://127.0.0.1:49152",
      dashboardApiBaseUrl: "http://127.0.0.1:49152",
      gatewayUrl: "ws://127.0.0.1:49152/api/ws",
      sessionToken: "tok-a",
      connectionMode: "managed",
      nativeGateway: true,
      currentProfile: "default",
    };
    try {
      vi.mocked(putJSON).mockRejectedValueOnce(new Error('HTTP 503: {"detail":"busy"}'));
      open();
      fireEvent.click(await screen.findByRole("button", { name: /已有智能机器人？手动填写/ }));
      fireEvent.change(screen.getByLabelText(/Bot ID/), { target: { value: "bot_fence_1" } });
      fireEvent.change(screen.getByLabelText(/Secret/), { target: { value: "sec_fence_1" } });
      fireEvent.click(screen.getByRole("button", { name: "验证并保存" }));

      await screen.findByText(/凭据已保存，但重新启用平台失败/);
      vi.mocked(putJSON).mockClear();

      runtime.applyConfigMigrationResult({
        ok: true,
        apiBaseUrl: "http://127.0.0.1:49999",
        gatewayUrl: "ws://127.0.0.1:49999/api/ws",
        sessionToken: "tok-b",
        targetProfileName: "default",
      } as never);

      fireEvent.click(screen.getByRole("button", { name: "重试启用" }));
      await new Promise((r) => setTimeout(r, 20));
      expect(vi.mocked(putJSON)).not.toHaveBeenCalled();
    } finally {
      window.__HERMES_RUNTIME__ = prevRuntime;
    }
  });
});
