// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createStore, Provider } from "jotai";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { MessagingPlatformInfo, StatusResponse, type ImOnboardingApplyResult, type ImOnboardingPollResult } from "@hermes/protocol";
import { kernelSupportsDingtalk } from "@/hooks/use-im-onboarding";
import { buildImDiagnosticBundle, explainDingtalkFailure, explainMessagingFailure } from "@/lib/im-onboarding-diagnostics";
import { fetchJSON } from "@/lib/transport";
import { ConfirmProvider } from "@/lib/use-confirm";
import { ImOnboardingRoute, localizeDingtalkPlatform, localizeDingtalkTest } from "./im-onboarding";

vi.mock("@/lib/transport", async (original) => ({
  ...(await original<typeof import("@/lib/transport")>()),
  fetchJSON: vi.fn(),
  postJSON: vi.fn(),
}));

const cn4 = [{ key: "DINGTALK_CLIENT_ID" }, { key: "DINGTALK_CLIENT_SECRET" }];
const cn5 = [...cn4, { key: "DINGTALK_DM_POLICY" }];
const platform = (env_vars: unknown[], extra = {}) =>
  MessagingPlatformInfo.parse({ id: "dingtalk", name: "DingTalk", env_vars, ...extra });

const flow = {
  flowId: "flow-1", platform: "dingtalk", qrUrl: "https://example.invalid/qr", qrScanData: "https://example.invalid/qr",
  expiresAt: "2099-01-01T00:00:00Z", intervalSeconds: 2, status: "pending", message: "请用手机钉钉扫码",
};
const applied: ImOnboardingApplyResult = {
  ok: true, platform: "dingtalk", currentProfile: "default", envPath: "/tmp/hh/.env", written: {},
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
const gateway = (running: boolean, gateway_pid: number | null = running ? 100 : null) => ({
  gateway_pid,
  version: "test", release_date: "", gateway_running: running, gateway_state: running ? "running" : "stopped",
  gateway_exit_reason: null, gateway_updated_at: null, active_sessions: 0, gateway_platforms: {},
});

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  status = gateway(false);
  platforms = async () => ({ platforms: [platform(cn5)] });
  vi.mocked(fetchJSON).mockImplementation(async (path: string) => {
    if (path === "/api/messaging/platforms") return (await platforms()) as never;
    if (path.startsWith("/api/messaging/channels")) return { profile: "default", platforms: [] } as never;
    if (path === "/api/status") return StatusResponse.parse(status) as never;
    if (path === "/api/pairing") return { pending: [], approved: [] } as never;
    if (path.startsWith("/api/config")) return { streaming: { enabled: false }, platforms: {} } as never;
    throw new Error(`unexpected ${path}`);
  });
  desktop.imOnboardingState.mockImplementation(async () => ({
    platform: "dingtalk", currentProfile: "default", hermesHome: "/tmp/hh", envPath: "/tmp/hh/.env", configured: {}, dingtalkOpenToAll: false,
  }));
  desktop.imOnboardingBegin.mockResolvedValue(flow);
  desktop.imOnboardingApply.mockResolvedValue(applied);
  vi.stubGlobal("hermesDesktop", desktop);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

function open(path = "/im/dingtalk", store = createStore()) {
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

const polled = (status: string, message: string, extra: Partial<ImOnboardingPollResult> = {}) =>
  ({ flowId: "flow-1", platform: "dingtalk", status, message, ...extra }) as ImOnboardingPollResult;
const confirmed = polled("confirmed", "机器人已创建", {
  credentialSummary: { appId: { isSet: true, redactedValue: "ding…t-1" }, botName: "Hermes", userId: { isSet: true, redactedValue: "mana…1234" } },
} as Partial<ImOnboardingPollResult>);

async function scan() {
  fireEvent.click((await screen.findAllByRole("button", { name: "开始扫码" }))[0]!);
  await waitFor(() => expect(desktop.imOnboardingBegin).toHaveBeenCalledWith({ platform: "dingtalk" }));
  const check = await screen.findByRole("button", { name: "立即检查" });
  await waitFor(() => expect((check as HTMLButtonElement).disabled).toBe(false));
  return () => act(async () => { fireEvent.click(check); });
}

describe("入口开关", () => {
  it("只认 cn.5 才有的配置项", () => {
    expect(kernelSupportsDingtalk([platform(cn5)])).toBe(true);
    expect(kernelSupportsDingtalk([platform(cn4)])).toBe(false);
    expect(kernelSupportsDingtalk([])).toBe(false);
    expect(kernelSupportsDingtalk([MessagingPlatformInfo.parse({ id: "feishu", name: "", env_vars: cn5 })])).toBe(false);
  });

  it("内核支持时显示横向 Tab 入口和页面", async () => {
    open();
    await screen.findByText("手机上提示没有权限？");
    expect(screen.getByRole("tab", { name: "钉钉" }).getAttribute("aria-selected")).toBe("true");
  });

  it.each([
    ["旧内核", async () => ({ platforms: [platform(cn4)] })],
    ["接口读不到", async () => { throw new Error("HTTP 404"); }],
  ])("%s：没有入口，直接输入地址也回到飞书", async (_name, reply) => {
    platforms = reply;
    open();
    await screen.findByRole("heading", { name: "飞书" });
    expect(screen.queryByText(/钉钉/)).toBeNull();
  });

  it("还没读到内核信息时什么都不闪", () => {
    platforms = () => new Promise(() => undefined);
    open();
    expect(screen.queryByText(/钉钉/)).toBeNull();
    expect(screen.queryByRole("heading")).toBeNull();
  });
});

describe("扫码", () => {
  it("逐步显示进度，成功后自动保存一次并启动", async () => {
    open();
    const check = await scan();
    for (const [status, label] of [
      ["scanned", "已扫码"], ["creating", "正在创建"], ["selecting", "正在选择应用"],
      ["publishing", "正在发布"], ["approving", "等待管理员审批"],
    ] as const) {
      desktop.imOnboardingPoll.mockResolvedValue(polled(status, `进度-${status}`));
      await check();
      expect(await screen.findAllByText(new RegExp(label))).not.toHaveLength(0);
      expect(screen.getAllByText(`进度-${status}`)).not.toHaveLength(0);
    }
    expect(desktop.imOnboardingApply).not.toHaveBeenCalled();

    desktop.imOnboardingPoll.mockResolvedValue(confirmed);
    await check();
    await waitFor(() => expect(desktop.imOnboardingApply).toHaveBeenCalledTimes(1));
    expect(desktop.imOnboardingApply).toHaveBeenCalledWith({
      platform: "dingtalk", flowId: "flow-1", manualCredentials: undefined, settings: {}, restartGateway: true,
      expectedHermesHome: "/tmp/hh",
    });
    expect(desktop.imOnboardingApply).toHaveBeenCalledTimes(1);
    expect(((await screen.findByRole("button", { name: "立即检查" })) as HTMLButtonElement).disabled).toBe(true);
  });

  it.each([["expired", "二维码已过期"], ["denied", "你取消了授权"], ["failed", "钉钉没有创建成功"]])(
    "%s 时停止轮询、不保存，并能重新生成", async (status, message) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      open();
      const check = await scan();
      desktop.imOnboardingPoll.mockResolvedValue(polled(status, message));
      await check();
      expect((await screen.findAllByText(message)).length).toBeGreaterThan(0);
      const calls = desktop.imOnboardingPoll.mock.calls.length;
      await act(async () => { await vi.advanceTimersByTimeAsync(2_300); });
      expect(desktop.imOnboardingPoll.mock.calls.length).toBe(calls);
      expect(desktop.imOnboardingApply).not.toHaveBeenCalled();
      expect(screen.getByRole("button", { name: "重新扫码" })).toBeTruthy();
    },
  );

  it("断网时说明会自动继续，恢复后接着走", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    open();
    const check = await scan();
    desktop.imOnboardingPoll.mockRejectedValue(new Error("连不上钉钉，请检查网络。"));
    await check();
    expect((await screen.findAllByText(/不用重新扫码/)).length).toBeGreaterThan(0);
    desktop.imOnboardingPoll.mockResolvedValue(confirmed);
    await act(async () => { await vi.advanceTimersByTimeAsync(2_100); });
    await waitFor(() => expect(desktop.imOnboardingApply).toHaveBeenCalledTimes(1));
  });

  it("配置还没读完就点扫码，读完后照样继续；读不到就说明", async () => {
    const state = await desktop.imOnboardingState();
    let ready = (_: unknown) => {};
    desktop.imOnboardingState.mockImplementation(() => new Promise((resolve) => { ready = resolve; }));
    const { unmount } = open();
    fireEvent.click((await screen.findAllByRole("button", { name: "开始扫码" }))[0]!);
    expect(desktop.imOnboardingBegin).not.toHaveBeenCalled();
    ready(state);
    await waitFor(() => expect(desktop.imOnboardingBegin).toHaveBeenCalledTimes(1));
    unmount();

    desktop.imOnboardingState.mockRejectedValue(new Error("读不到配置"));
    open();
    fireEvent.click((await screen.findAllByRole("button", { name: "开始扫码" }))[0]!);
    expect((await screen.findAllByText(/读不到配置/)).length).toBeGreaterThan(0);
    expect(desktop.imOnboardingBegin).toHaveBeenCalledTimes(1);
  });

  it("保存失败时能重试，不用重新扫码", async () => {
    desktop.imOnboardingApply.mockRejectedValueOnce(new Error("钉钉暂时没有响应，还没有保存。"));
    open();
    const check = await scan();
    desktop.imOnboardingPoll.mockResolvedValue(confirmed);
    await check();
    fireEvent.click(await screen.findByRole("button", { name: "再试一次" }));
    await waitFor(() => expect(desktop.imOnboardingApply).toHaveBeenCalledTimes(2));
    expect(desktop.imOnboardingApply.mock.calls[1]?.[0].flowId).toBe("flow-1");
    expect(desktop.imOnboardingBegin).toHaveBeenCalledTimes(1);
  });

  it("等审批时离开再回来还在；切到别的档案后不带过去", async () => {
    const { store, unmount } = open();
    const check = await scan();
    desktop.imOnboardingPoll.mockResolvedValue(polled("approving", "等管理员审批"));
    await check();
    await screen.findAllByText("等管理员审批");
    unmount();

    const again = open("/im/dingtalk", store);
    expect((await screen.findAllByText("等管理员审批")).length).toBeGreaterThan(0);
    again.unmount();

    desktop.imOnboardingState.mockResolvedValue({
      platform: "dingtalk", currentProfile: "work", hermesHome: "/tmp/other", envPath: "/tmp/other/.env", configured: {},
    });
    open("/im/dingtalk", store);
    await screen.findAllByText(/当前档案：work/);
    expect(screen.queryByText("等管理员审批")).toBeNull();
  });

  it("保存后很快显示已连接，不等平时的刷新间隔", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    platforms = async () => ({ platforms: [platform(cn5, { state: "pending_restart" })] });
    open();
    const check = await scan();
    desktop.imOnboardingPoll.mockResolvedValue(confirmed);
    await check();
    await waitFor(() => expect(desktop.imOnboardingApply).toHaveBeenCalledTimes(1));
    expect(screen.queryByText(/钉钉已连接/)).toBeNull();
    // /api/status 不列刚接入的平台，状态胶囊仍要立即更新为已连接。
    platforms = async () => ({ platforms: [platform(cn5, { state: "connected" })] });
    status = gateway(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(3_100); });
    await screen.findByText("已连接");
    // 二维码用完后，上方不再提示去扫码。
    expect(screen.queryByText("二维码准备好了")).toBeNull();
  });

  it("手动填写要两项都填，去掉首尾空格后保存", async () => {
    open();
    fireEvent.click(await screen.findByRole("button", { name: /手动填写/ }));
    const save = screen.getByRole("button", { name: "验证并保存" }) as HTMLButtonElement;
    fireEvent.change(screen.getByLabelText(/Client ID/), { target: { value: " ding-1 " } });
    expect(save.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText(/Client Secret/), { target: { value: " s " } });
    fireEvent.click(save);
    await waitFor(() => expect(desktop.imOnboardingApply).toHaveBeenCalledWith(expect.objectContaining({
      flowId: undefined, manualCredentials: { clientId: "ding-1", clientSecret: "s" },
    })));
  });
});

describe("手填和扫码先后保存", () => {
  const deferred = <T,>() => {
    let resolve!: (value: T) => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<T>((ok, no) => { resolve = ok; reject = no; });
    return { promise, resolve, reject };
  };
  const calls = () => desktop.imOnboardingApply.mock.calls.map(([input]) => (input.flowId ? "scan" : "manual"));
  async function saveManually() {
    if (!screen.queryByLabelText(/Client ID/)) {
      const toggle =
        screen.queryByRole("button", { name: /手动填写/ }) ??
        screen.getByRole("button", { name: /连接详情/ });
      fireEvent.click(toggle);
    }
    fireEvent.change(screen.getByLabelText(/Client ID/), { target: { value: "ding-1" } });
    fireEvent.change(screen.getByLabelText(/Client Secret/), { target: { value: "s" } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "验证并保存" })); });
  }

  it.each(["成功", "失败"])("手填保存%s后再扫同一个码，照样自动保存，失败了也能重试", async (outcome) => {
    open();
    const check = await scan();
    if (outcome === "失败") desktop.imOnboardingApply.mockRejectedValueOnce(new Error("钉钉不认"));
    await saveManually();
    await waitFor(() => expect(calls()).toEqual(["manual"]));

    desktop.imOnboardingApply.mockRejectedValueOnce(new Error("钉钉暂时没有响应"));
    desktop.imOnboardingPoll.mockResolvedValue(confirmed);
    await check();
    await waitFor(() => expect(calls()).toEqual(["manual", "scan"]));
    fireEvent.click(await screen.findByRole("button", { name: "再试一次" }));
    await waitFor(() => expect(calls()).toEqual(["manual", "scan", "scan"]));
  });

  it("手填正在保存时扫码成功：不同时保存；手填存成后由用户决定换不换", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const manual = deferred<ImOnboardingApplyResult>();
    open();
    const check = await scan();
    // “立即检查”在保存期间不能点，靠轮询拿到结果。
    void check;
    desktop.imOnboardingApply.mockReturnValueOnce(manual.promise);
    await saveManually();
    desktop.imOnboardingPoll.mockResolvedValue(confirmed);
    await act(async () => { await vi.advanceTimersByTimeAsync(2_100); });
    await screen.findByText(/机器人：Hermes/);
    expect(calls()).toEqual(["manual"]);

    await act(async () => { manual.resolve(applied); });
    const swap = await screen.findByRole("button", { name: "改用扫码的机器人" });
    expect(calls()).toEqual(["manual"]);
    // 之后手填又失败一次，也不能趁机自动换掉。
    desktop.imOnboardingApply.mockRejectedValueOnce(new Error("钉钉不认"));
    await saveManually();
    await screen.findByText("钉钉不认");
    expect(calls()).toEqual(["manual", "manual"]);
    expect(swap).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "改用扫码的机器人" }));
    await waitFor(() => expect(calls()).toEqual(["manual", "manual", "scan"]));
    await waitFor(() => expect(screen.queryByRole("button", { name: "改用扫码的机器人" })).toBeNull());
  });

  it("手填正在保存时扫码成功：手填没存成就自动保存扫码的", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const manual = deferred<ImOnboardingApplyResult>();
    open();
    await scan();
    desktop.imOnboardingApply.mockReturnValueOnce(manual.promise);
    await saveManually();
    desktop.imOnboardingPoll.mockResolvedValue(confirmed);
    await act(async () => { await vi.advanceTimersByTimeAsync(2_100); });
    await screen.findByText(/机器人：Hermes/);
    expect(calls()).toEqual(["manual"]);
    await act(async () => { manual.reject(new Error("钉钉不认")); });
    await waitFor(() => expect(calls()).toEqual(["manual", "scan"]));
  });

  it("扫码中途重新生成：旧码的结果不保存，只认新码", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    open();
    const check = await scan();
    desktop.imOnboardingPoll.mockResolvedValue(polled("scanned", "已扫码，请继续"));
    await check();
    const oldPoll = deferred<ImOnboardingPollResult>();
    desktop.imOnboardingPoll.mockReturnValueOnce(oldPoll.promise);
    await check();
    const next = deferred<typeof flow>();
    desktop.imOnboardingBegin.mockReturnValueOnce(next.promise);
    fireEvent.click(await screen.findByRole("button", { name: "重新扫码" }));
    // 新码还没回来，旧码先成功了。
    await act(async () => { oldPoll.resolve(confirmed); });
    expect(calls()).toEqual([]);

    desktop.imOnboardingPoll.mockResolvedValue({ ...confirmed, flowId: "flow-2" });
    await act(async () => { next.resolve({ ...flow, flowId: "flow-2" }); });
    await act(async () => { await vi.advanceTimersByTimeAsync(2_100); });
    await waitFor(() => expect(desktop.imOnboardingApply).toHaveBeenCalledTimes(1));
    expect(desktop.imOnboardingApply.mock.calls[0]?.[0].flowId).toBe("flow-2");
  });
});

describe("保存结果如实显示", () => {
  it("保存了但没启动成功时，状态不误判为已连接且展示重启失败原因", async () => {
    // 旧网关还连着旧机器人。
    platforms = async () => ({ platforms: [platform(cn5, { state: "connected" })] });
    status = gateway(true);
    desktop.imOnboardingApply.mockResolvedValue({ ...applied, restart: { requested: true, ok: false, message: "网关没有起来" } });
    open();
    const check = await scan();
    desktop.imOnboardingPoll.mockResolvedValue(confirmed);
    await check();
    await screen.findByText("网关没有起来");
    expect(screen.getByText("需要重启网关")).toBeTruthy();
    expect(screen.queryByText("已连接")).toBeNull();
    expect(screen.getByText(/配置已保存到当前档案/)).toBeTruthy();
  });

  it.each([
    ["旧网关还在，后来换了新进程", gateway(true, 100), gateway(true, 200)],
    ["保存前没在运行，后来启动了", gateway(false), gateway(true, 200)],
  ])("重启失败后网关从别处恢复：%s", async (_name, before, after) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    platforms = async () => ({ platforms: [platform(cn5, { state: "connected" })] });
    status = before;
    desktop.imOnboardingApply.mockResolvedValue({ ...applied, restart: { requested: true, ok: false, message: "网关没有起来" } });
    open();
    const check = await scan();
    desktop.imOnboardingPoll.mockResolvedValue(confirmed);
    await check();
    await screen.findByText("网关没有起来");
    status = after;
    await act(async () => { await vi.advanceTimersByTimeAsync(3_100); });
    await screen.findAllByText("网关后来已经启动，正在使用新配置。");
    expect(screen.queryByText("网关没有起来")).toBeNull();
    expect(screen.queryByText(/没有启动成功/)).toBeNull();
    expect(await screen.findByText("已连接")).toBeTruthy();
  });

  it("重启失败后旧网关一直没换：不当成恢复", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    platforms = async () => ({ platforms: [platform(cn5, { state: "connected" })] });
    status = gateway(true);
    desktop.imOnboardingApply.mockResolvedValue({ ...applied, restart: { requested: true, ok: false, message: "网关没有起来" } });
    open();
    const check = await scan();
    desktop.imOnboardingPoll.mockResolvedValue(confirmed);
    await check();
    await screen.findByText("网关没有起来");
    const asked = () => vi.mocked(fetchJSON).mock.calls.filter(([path]) => path === "/api/status").length;
    const seen = asked();
    await act(async () => { await vi.advanceTimersByTimeAsync(3_100); });
    await waitFor(() => expect(asked()).toBeGreaterThan(seen));
    expect(screen.getByText("网关没有起来")).toBeTruthy();
    expect(screen.getByText("需要重启网关")).toBeTruthy();
  });

  it("读不准谁能用时只说以内核设置为准，不给安心的说法", async () => {
    desktop.imOnboardingState.mockResolvedValue({
      platform: "dingtalk", currentProfile: "default", hermesHome: "/tmp/hh", envPath: "/tmp/hh/.env", configured: {}, dingtalkOpenToAll: null,
    });
    open();
    await screen.findByText(/这里读不准谁能用，以内核设置为准/);
    expect(screen.queryByText(/其他人由你逐个允许/)).toBeNull();
    expect(screen.queryByText(/除你以外，群里每个人都要/)).toBeNull();
    expect(screen.queryByText(/现在群里每个人都能用/)).toBeNull();
  });

  it("切了档案被拒绝时说明原因，切回来能重试", async () => {
    desktop.imOnboardingApply.mockRejectedValueOnce(new Error("还没有保存：当前档案已经换了。"));
    open();
    const check = await scan();
    desktop.imOnboardingPoll.mockResolvedValue(confirmed);
    await check();
    expect((await screen.findByText(/当前档案已经换了/)).closest("[role=alert]")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "再试一次" }));
    await waitFor(() => expect(desktop.imOnboardingApply).toHaveBeenCalledTimes(2));
    for (const [input] of desktop.imOnboardingApply.mock.calls) expect(input.expectedHermesHome).toBe("/tmp/hh");
  });

  it.each([[true, "现在所有人都能用"], [false, "扫码的人直接能用，其他人由你逐个允许"]])(
    "允许所有人=%s 时，页面按实际情况说明", async (dingtalkOpenToAll, meta) => {
      desktop.imOnboardingState.mockResolvedValue({
        platform: "dingtalk", currentProfile: "default", hermesHome: "/tmp/hh", envPath: "/tmp/hh/.env",
        configured: { DINGTALK_CLIENT_ID: { isSet: true, redactedValue: "ding…t-1" } }, dingtalkOpenToAll,
      });
      open();
      await screen.findByText(meta);
      expect(Boolean(screen.queryByText(/不用你允许。想改成逐个允许/))).toBe(dingtalkOpenToAll);
      expect(Boolean(screen.queryByRole("link", { name: "打开环境设置" }))).toBe(dingtalkOpenToAll);
      expect(Boolean(screen.queryByText(/现在群里每个人都能用/))).toBe(dingtalkOpenToAll);
      // 展开重新扫码时提前提示：换机器人不会让以前的批准失效。
      fireEvent.click(screen.getByRole("button", { name: "重新扫码" }));
      expect(await screen.findByText(/以前在下面点过“允许”的人仍然有效/)).toBeTruthy();
    },
  );
});

describe("连接状态说明", () => {
  it.each([
    ["dingtalk_auth_failed", "钉钉不认这组密钥"],
    ["dingtalk_stream_disconnected", "暂时收不到钉钉消息"],
    ["dingtalk_stream_error", "钉钉组件不能用"],
  ])("%s 用中文说明，不露英文原文", (error_code, title) => {
    const info = platform(cn5, { state: "retrying", error_code, error_message: "raw english" });
    expect(explainDingtalkFailure(error_code, "raw english")?.title).toBe(title);
    expect(localizeDingtalkPlatform(info)?.error_message).not.toContain("raw english");
    expect(localizeDingtalkTest({ ok: false, state: "retrying", message: "raw english" }, info)?.message).toContain(title);
    const { issues } = buildImDiagnosticBundle({ platform: "dingtalk", platformInfo: info, configured: {} });
    expect(issues.filter((issue) => issue.title === title)).toHaveLength(1);
  });

  it("连接出错时在页面上方直接说明", async () => {
    platforms = async () => ({ platforms: [platform(cn5, {
      state: "fatal", error_code: "dingtalk_auth_failed", error_message: "raw english",
    })] });
    open();
    await screen.findByText("钉钉不认这组密钥");
    fireEvent.click(screen.getByRole("button", { name: /连接详情/ }));
    await waitFor(() => expect(screen.getAllByText("钉钉不认这组密钥")).toHaveLength(2));
    expect(screen.queryByText(/raw english/)).toBeNull();
  });

  it("不把钉钉报错误判成端口占用，也不影响其他平台", () => {
    const raw = "DingTalk is not receiving messages: Cannot connect to host api.dingtalk.com port=443";
    expect(explainMessagingFailure("dingtalk", raw)?.title).toBe("暂时收不到钉钉消息");
    expect(explainDingtalkFailure(null, "something else")).toBeNull();
    expect(explainMessagingFailure("feishu", raw)?.title).not.toContain("钉钉");
  });
});
