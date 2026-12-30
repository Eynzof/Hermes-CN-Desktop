import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { StatusResponse } from "@hermes/protocol";
import { MessagingPlatformInfo } from "@hermes/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildImDiagnosticBundle,
  buildImDiagnosticPrompt,
  explainMessagingFailure,
  platformStateLabel,
} from "@/lib/im-onboarding-diagnostics";
import {
  FeishuScanSaveAction,
  MetaStrip,
  FEISHU_GROUP_SCOPE,
  FEISHU_RECOMMENDED_SCOPES,
  FEISHU_REQUIRED_SCOPES,
  railPanels,
  sectionFromPath,
  startSerialPolling,
  statusText,
  uniqueAllowedUserCount,
} from "./im-onboarding";
import { DiagnosticAssistant, MessagingTestGuide, SectionTitle } from "./im-onboarding/shared";

afterEach(() => {
  vi.useRealTimers();
});

describe("im onboarding routing helpers", () => {
  it("waits for an in-flight onboarding poll before scheduling the next one", async () => {
    vi.useFakeTimers();
    const releases: Array<() => void> = [];
    let started = 0;
    let inFlight = 0;
    let maxInFlight = 0;

    const stop = startSerialPolling(async () => {
      started += 1;
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise<void>((resolve) => releases.push(resolve));
      inFlight -= 1;
    }, 1_500);

    await vi.advanceTimersByTimeAsync(1_500);
    expect(started).toBe(1);

    await vi.advanceTimersByTimeAsync(15_000);
    expect(started).toBe(1);
    expect(maxInFlight).toBe(1);

    releases.shift()?.();
    await vi.advanceTimersByTimeAsync(1_499);
    expect(started).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(started).toBe(2);
    expect(maxInFlight).toBe(1);

    stop();
    releases.shift()?.();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(started).toBe(2);
  });

  it("maps /im to the Feishu page by default", () => {
    expect(sectionFromPath("/im")).toBe("feishu");
    expect(sectionFromPath("/im/")).toBe("feishu");
  });

  it("counts allowlist users with the same deduplication used by save", () => {
    expect(uniqueAllowedUserCount("id_alpha, id_alpha  id_beta，id_beta"))
      .toBe(2);
    expect(uniqueAllowedUserCount("  ")).toBe(0);
  });

  it("maps platform subroutes and rejects unrelated paths", () => {
    expect(sectionFromPath("/im/feishu")).toBe("feishu");
    expect(sectionFromPath("/im/weixin")).toBe("weixin");
    expect(sectionFromPath("/im/qq")).toBe("qqbot");
    expect(sectionFromPath("/im/qqbot")).toBe("qqbot");
    expect(sectionFromPath("/im/telegram")).toBe("telegram");
    expect(sectionFromPath("/models")).toBeNull();
  });

  it("renders stable Chinese labels for QR states", () => {
    expect(statusText("confirmed")).toBe("已确认");
    expect(statusText("scanned")).toBe("已扫码");
    expect(statusText("expired")).toBe("已过期");
    expect(statusText(undefined)).toBe("待开始");
  });

  it("keeps context rail entries compact and secret-safe", () => {
    expect(railPanels("feishu").map((panel) => panel.label)).toEqual(["检查", "推荐", "诊断"]);
    expect(railPanels("weixin").map((panel) => panel.label)).toEqual(["接入", "诊断"]);

    const visibleCopy = JSON.stringify([railPanels("feishu"), railPanels("weixin")]).toLowerCase();
    expect(visibleCopy).not.toContain("app_secret=");
    expect(visibleCopy).not.toContain("weixin_token=");
  });

  it("documents Feishu chat readiness scopes in the onboarding flow", () => {
    expect(FEISHU_REQUIRED_SCOPES).toEqual([
      "im:message.p2p_msg:readonly",
      "im:message:send_as_bot",
    ]);
    expect(FEISHU_REQUIRED_SCOPES).not.toContain(FEISHU_GROUP_SCOPE);
    expect(FEISHU_GROUP_SCOPE).toBe("im:message.group_at_msg:readonly");
    expect(FEISHU_RECOMMENDED_SCOPES).toContain("im:resource");

    const feishuRailCopy = JSON.stringify(railPanels("feishu"));
    expect(feishuRailCopy).toContain("im.message.receive_v1");
    expect(feishuRailCopy).toContain(FEISHU_GROUP_SCOPE);
    expect(feishuRailCopy).toContain("创建版本并发布");
  });

  it("maps platform failures to beginner-friendly next steps", () => {
    expect(explainMessagingFailure("feishu", "403 permission denied")?.title).toContain("权限");
    expect(explainMessagingFailure("feishu", "event subscription missing")?.nextStep).toContain("im.message.receive_v1");
    expect(explainMessagingFailure("weixin", "ImportError: No module named aiohttp")?.title).toContain("组件");
    expect(explainMessagingFailure("weixin", "QR code expired")?.nextStep).toContain("重新生成二维码");
  });

  it("builds a secret-safe diagnostic prompt for Hermes Agent", () => {
    const bundle = buildImDiagnosticBundle({
      platform: "weixin",
      currentProfile: "default",
      configured: {
        WEIXIN_ACCOUNT_ID: { isSet: true, redactedValue: "wxid…demo" },
        WEIXIN_TOKEN: { isSet: true, redactedValue: "raw-token-that-should-not-leak" },
        WEIXIN_DM_POLICY: { isSet: true, redactedValue: "allowlist" },
      },
      statusData: {
        version: "dev",
        release_date: "today",
        gateway_running: false,
        gateway_pid: null,
        gateway_health_url: null,
        gateway_state: "stopped",
        gateway_platforms: {
          weixin: {
            state: "gateway_stopped",
            error_code: null,
            error_message: "gateway stopped",
            updated_at: null,
          },
        },
        gateway_exit_reason: "port already in use",
        gateway_updated_at: null,
        active_sessions: 0,
      },
      testResult: {
        ok: false,
        state: "gateway_stopped",
        message: "gateway stopped",
      },
    });
    const prompt = buildImDiagnosticPrompt(bundle);

    expect(prompt).toContain("消息平台接入排障助手");
    expect(prompt).toContain("网关未运行");
    expect(prompt).not.toContain("raw-token-that-should-not-leak");
    expect(JSON.stringify(bundle)).toContain("已设置（已隐藏）");
  });

  it("does not classify a successful WeChat Official Account check as an account failure", () => {
    const bundle = buildImDiagnosticBundle({
      platform: "weixin",
      currentProfile: "default",
      configured: {
        WEIXIN_ACCOUNT_ID: { isSet: true, redactedValue: "9c5fd2…im.bot" },
        WEIXIN_TOKEN: { isSet: true, redactedValue: "••••6a21" },
        WEIXIN_DM_POLICY: { isSet: true, redactedValue: "open" },
        WEIXIN_ALLOW_ALL_USERS: { isSet: true, redactedValue: "true" },
      },
      statusData: {
        version: "dev",
        release_date: "today",
        gateway_running: true,
        gateway_pid: 123,
        gateway_health_url: null,
        gateway_state: "running",
        gateway_platforms: {
          weixin: {
            state: "connected",
            error_code: null,
            error_message: null,
            updated_at: "today",
          },
        },
        gateway_exit_reason: null,
        gateway_updated_at: "today",
        active_sessions: 0,
      },
      platformInfo: {
        id: "weixin",
        name: "WeChat (Official Account)",
        description: "Connect WeChat.",
        docs_url: "",
        enabled: true,
        configured: true,
        gateway_running: true,
        state: "connected",
        error_code: null,
        error_message: "stale token warning should be ignored once connected",
        updated_at: "today",
        home_channel: null,
        env_vars: [],
      },
      testResult: {
        ok: true,
        state: "connected",
        message: "WeChat (Official Account) is connected.",
      },
    });

    expect(bundle.issues).toEqual([
      expect.objectContaining({
        level: "ok",
        title: "暂未发现明显问题",
      }),
    ]);
    expect(JSON.stringify(bundle.issues)).not.toContain("微信账号或口令不可用");
  });
});

it("shows the gateway configuration notice on the channel page, including after repair", () => {
  const base = {
    version: "test", release_date: "", gateway_running: true, gateway_state: "running",
    gateway_exit_reason: null, gateway_updated_at: null, gateway_platforms: {}, active_sessions: 0,
  };
  function markup(notice?: string) {
    const statusData = StatusResponse.parse({ ...base, gateway_channel_notice: notice });
    return renderToStaticMarkup(createElement(MetaStrip, {
      platform: "weixin", profile: "default", configured: {}, statusData,
    }));
  }
  expect(markup("无法读取渠道配置")).toContain("无法读取渠道配置");
  expect(markup("请重启网关以启用之前暂停的渠道")).toContain("请重启网关以启用之前暂停的渠道");
  expect(markup()).not.toContain('role="status"');
});

describe("网关未运行时的启动按钮", () => {
  const base = {
    version: "test", release_date: "", gateway_running: false, gateway_state: "stopped",
    gateway_exit_reason: null, gateway_updated_at: null, gateway_platforms: {}, active_sessions: 0,
  };
  const keys = { FEISHU_APP_ID: { isSet: true }, FEISHU_APP_SECRET: { isSet: true } };
  const render = (running: boolean, configured: Record<string, { isSet: boolean }>, busy = false) =>
    renderToStaticMarkup(createElement(MetaStrip, {
      platform: "feishu", profile: "default", configured,
      statusData: StatusResponse.parse({ ...base, gateway_running: running, gateway_state: running ? "running" : "stopped" }),
      gatewayStart: { onStart: () => {}, busy },
    }));

  it("凭据已保存、网关未运行时显示，不要求重新扫码", () => {
    const html = render(false, keys);
    expect(html).toContain("启动网关");
    expect(html).toContain("不用重新扫码");
  });
  it("网关在运行或凭据没保存时不显示", () => {
    expect(render(true, keys)).not.toContain("不用重新扫码");
    expect(render(false, {})).not.toContain("不用重新扫码");
  });
  it("启动中禁用按钮", () => {
    const html = render(false, keys, true);
    expect(html).toContain("正在启动网关");
    expect(html).toMatch(/<button[^>]*disabled/);
  });
});

describe("飞书接入状态", () => {
  const keys = { FEISHU_APP_ID: { isSet: true }, FEISHU_APP_SECRET: { isSet: true } };
  const official = (configured: boolean) => MessagingPlatformInfo.parse({
    id: "feishu", name: "Feishu", configured, enabled: true, state: "connected",
  });

  it.each([
    [official(true), {}, "已配置", false],
    [official(true), keys, "已配置", false],
    [official(false), keys, "未配置", true],
    [null, keys, "已配置", false],
    [null, {}, "待确认", false],
  ] as const)("摘要和诊断使用同一个凭据判断 %#", (platformInfo, configured, label, missing) => {
    const html = renderToStaticMarkup(createElement(MetaStrip, {
      platform: "feishu", profile: "default", statusData: undefined, platformInfo, configured,
    }));
    expect(html).toContain(label);
    const { issues } = buildImDiagnosticBundle({ platform: "feishu", platformInfo, configured });
    expect(issues.some(issue => issue.title.includes("凭据还没保存完整"))).toBe(missing);
    if (platformInfo?.configured && !("FEISHU_APP_ID" in configured)) {
      expect(issues.map(issue => issue.level)).toEqual(["ok"]);
    }
  });

  it.each([
    ["websocket", "长连接"], ["webhook", "Webhook 回调"], ["…bsocket", "未知"], [undefined, "未知"],
  ])("只显示接口明确返回的连接方式 %s", (mode, label) => {
    const html = renderToStaticMarkup(createElement(MetaStrip, {
      platform: "feishu", profile: "default", statusData: undefined,
      configured: { FEISHU_CONNECTION_MODE: { isSet: Boolean(mode), redactedValue: mode } },
    }));
    expect(html).toContain(label);
  });

  it("优先读取后端 FEISHU_CONNECTION_MODE.value，避免 redactedValue 脱敏导致恒显未知", () => {
    const wsHtml = renderToStaticMarkup(createElement(MetaStrip, {
      platform: "feishu",
      profile: "default",
      statusData: undefined,
      configured: {
        FEISHU_CONNECTION_MODE: { isSet: true, redactedValue: "••bsocket", value: "websocket" },
      },
    }));
    expect(wsHtml).toContain("长连接");
    expect(wsHtml).not.toContain("未知");

    const webhookHtml = renderToStaticMarkup(createElement(MetaStrip, {
      platform: "feishu",
      profile: "default",
      statusData: undefined,
      configured: {
        FEISHU_CONNECTION_MODE: { isSet: true, redactedValue: "••ebhook", value: "webhook" },
      },
    }));
    expect(webhookHtml).toContain("Webhook 回调");
    expect(webhookHtml).not.toContain("未知");
  });

  it("诊断包优先读取 WEIXIN_DM_POLICY.value 识别白名单空列表告警", () => {
    const bundle = buildImDiagnosticBundle({
      platform: "weixin",
      configured: {
        WEIXIN_ACCOUNT_ID: { isSet: true, redactedValue: "wx_••1234" },
        WEIXIN_TOKEN: { isSet: true, redactedValue: "••••5678" },
        WEIXIN_DM_POLICY: { isSet: true, redactedValue: "••owlist", value: "allowlist" },
      },
    });
    expect(bundle.issues.some((issue) => issue.title.includes("微信允许用户列表为空"))).toBe(true);
  });

  it.each([
    ["connected", "已连接"], ["disconnected", "已断开"], ["connecting", "连接中"],
    ["retrying", "正在重试"], ["starting", "启动中"], ["startup_failed", "启动失败"],
    ["fatal", "连接失败"], ["disabled", "未启用"], ["future_state", "未知状态"], [null, "暂无状态"],
  ])("翻译网关状态 %s", (state, label) => expect(platformStateLabel(state)).toBe(label));

  it.each([[false, false, true], [false, true, true], [true, false, false], [true, true, true]])(
    "扫码与策略就绪 %s、操作进行中 %s 时保持保存条件", (ready, busy, disabled) => {
      const html = renderToStaticMarkup(createElement(FeishuScanSaveAction, { ready, busy, onSave: () => {} }));
      expect(html.includes("disabled")).toBe(disabled);
      expect(html.includes('aria-describedby="feishu-scan-save-hint"')).toBe(!ready);
      expect(html.includes("请先完成扫码确认并设置访问策略")).toBe(!ready);
    },
  );

  it("SectionTitle 缺失或非数字编号时不渲染圆形徽章，且向导无装饰性英文大写标签", () => {
    const withStep = renderToStaticMarkup(createElement(SectionTitle, { num: "[ STEP 02 ]", title: "保存设置", meta: "说明" }));
    expect(withStep).toContain("<span>2</span>");

    const withoutNum = renderToStaticMarkup(createElement(SectionTitle, { title: "保存前看一眼", meta: "说明" }));
    expect(withoutNum).not.toContain("<span>");
    expect(withoutNum).toContain("保存前看一眼");

    const nonNumeric = renderToStaticMarkup(createElement(SectionTitle, { num: "[ REVIEW ]", title: "保存前看一眼", meta: "说明" }));
    expect(nonNumeric).not.toContain("<span>");
    expect(nonNumeric).not.toContain("REVIEW");

    const guideHtml = renderToStaticMarkup(
      createElement(MessagingTestGuide, {
        result: null,
        platform: null,
        platformLoading: false,
        testPending: false,
        onTest: () => {},
        platformLabel: "飞书",
      }),
    );
    expect(guideHtml).not.toContain("LIVE TEST");

    const diagHtml = renderToStaticMarkup(
      createElement(DiagnosticAssistant, {
        bundle: buildImDiagnosticBundle({ platform: "feishu", platformInfo: null, configured: {} }),
        onAskHermes: () => {},
        asking: false,
      }),
    );
    expect(diagHtml).not.toContain("HERMES CHECK");

    for (const platform of ["feishu", "dingtalk", "wecom", "qqbot", "weixin"] as const) {
      for (const panel of railPanels(platform)) {
        expect("eyebrow" in panel).toBe(false);
      }
    }
  });

  it("#471 默认档案网关运行且实时飞书 connected 时，不被旧核 cn.16 的 disabled 覆盖为未启用", () => {
    const runningStatus = StatusResponse.parse({
      version: "1.0.3-cn.16",
      release_date: "today",
      gateway_running: true,
      gateway_pid: 4242,
      gateway_health_url: null,
      gateway_state: "running",
      gateway_platforms: {
        feishu: {
          state: "connected",
          error_code: null,
          error_message: null,
          updated_at: "2026-12-29T10:00:00Z",
        },
      },
      gateway_exit_reason: null,
      gateway_updated_at: "2026-12-29T10:00:00Z",
      active_sessions: 0,
    });
    const cn16StaleDisabled = MessagingPlatformInfo.parse({
      id: "feishu",
      name: "Feishu",
      enabled: false,
      configured: true,
      gateway_running: true,
      state: "disabled",
      updated_at: "2026-12-29T09:55:00Z",
      error_code: null,
      error_message: null,
    });
    const bundle = buildImDiagnosticBundle({
      platform: "feishu",
      currentProfile: "default",
      configured: {
        FEISHU_APP_ID: { isSet: true, redactedValue: "cli_••1234" },
        FEISHU_APP_SECRET: { isSet: true, redactedValue: "••••5678" },
        FEISHU_ALLOWED_USERS: { isSet: true, redactedValue: "ou_••owner" },
      },
      statusData: runningStatus,
      platformInfo: cn16StaleDisabled,
    });
    expect(bundle.issues.some((issue) => issue.title.includes("未启用"))).toBe(false);
    expect(bundle.issues).toEqual([
      expect.objectContaining({ level: "ok", title: "暂未发现明显问题" }),
    ]);

    // 旧核 cn.16 插件未加载时 configured 也可能为 false，实时在线时同样不得误报未启用或凭据缺失。
    const cn16Undiscovered = MessagingPlatformInfo.parse({
      id: "feishu",
      name: "Feishu",
      enabled: false,
      configured: false,
      gateway_running: true,
      state: "disabled",
      error_code: null,
      error_message: null,
    });
    const bundleUndiscovered = buildImDiagnosticBundle({
      platform: "feishu",
      currentProfile: "default",
      configured: {},
      statusData: runningStatus,
      platformInfo: cn16Undiscovered,
    });
    expect(bundleUndiscovered.issues.some((issue) => issue.title.includes("未启用"))).toBe(false);
    expect(bundleUndiscovered.issues.some((issue) => issue.title.includes("凭据还没保存完整"))).toBe(false);
  });

  it("#471 网关已停、显式停用、非默认档案或旧进程残留时严守 disabled 诚实状态，绝不冒充在线", () => {
    const basePlatformInfo = MessagingPlatformInfo.parse({
      id: "feishu",
      name: "Feishu",
      enabled: false,
      configured: true,
      gateway_running: true,
      state: "disabled",
      error_code: null,
      error_message: null,
    });
    const baseStatus = StatusResponse.parse({
      version: "1.0.9",
      release_date: "today",
      gateway_running: true,
      gateway_pid: 4242,
      gateway_health_url: null,
      gateway_state: "running",
      gateway_platforms: {
        feishu: {
          state: "connected",
          error_code: null,
          error_message: null,
          updated_at: "2026-12-29T10:00:00Z",
        },
      },
      gateway_exit_reason: null,
      gateway_updated_at: "2026-12-29T10:00:00Z",
      active_sessions: 0,
    });

    // 1. 网关已停
    const stoppedBundle = buildImDiagnosticBundle({
      platform: "feishu",
      currentProfile: "default",
      statusData: { ...baseStatus, gateway_running: false, gateway_state: "stopped" },
      platformInfo: { ...basePlatformInfo, gateway_running: false },
    });
    expect(stoppedBundle.issues.some((issue) => issue.title.includes("未启用"))).toBe(true);

    // 2. 显式停用（disabled_by_relay 或检测接口明确返回 disabled）
    const relayDisabled = buildImDiagnosticBundle({
      platform: "feishu",
      currentProfile: "default",
      statusData: baseStatus,
      platformInfo: MessagingPlatformInfo.parse({ ...basePlatformInfo, disabled_by_relay: true }),
    });
    expect(relayDisabled.issues.some((issue) => issue.title.includes("未启用"))).toBe(true);

    const testDisabled = buildImDiagnosticBundle({
      platform: "feishu",
      currentProfile: "default",
      statusData: baseStatus,
      platformInfo: basePlatformInfo,
      testResult: { ok: false, state: "disabled", message: "Feishu is disabled." },
    });
    expect(testDisabled.issues.some((issue) => issue.title.includes("未启用"))).toBe(true);

    // 3. 非默认卫星档案绝不借用默认在线态
    const satelliteBundle = buildImDiagnosticBundle({
      platform: "feishu",
      currentProfile: "research",
      statusData: baseStatus,
      platformInfo: basePlatformInfo,
    });
    expect(satelliteBundle.issues.some((issue) => issue.title.includes("未启用"))).toBe(true);

    // 4. 旧进程残留（writer_pid 与当前 gateway_pid 矛盾）
    const staleProcessStatus = {
      ...baseStatus,
      gateway_platforms: {
        feishu: {
          ...baseStatus.gateway_platforms!.feishu!,
          writer_pid: 1111,
        },
      },
    } as typeof baseStatus;
    const staleBundle = buildImDiagnosticBundle({
      platform: "feishu",
      currentProfile: "default",
      statusData: staleProcessStatus,
      platformInfo: basePlatformInfo,
    });
    expect(staleBundle.issues.some((issue) => issue.title.includes("未启用"))).toBe(true);

    // 5. P1-7 未知档案（如 Remote/Webapp 缺桌面 currentProfile）保持保守，绝不套用默认档兜底
    const unknownProfileBundle = buildImDiagnosticBundle({
      platform: "feishu",
      currentProfile: undefined,
      statusData: baseStatus,
      platformInfo: basePlatformInfo,
    });
    expect(unknownProfileBundle.issues.some((issue) => issue.title.includes("未启用"))).toBe(true);

    // 6. P1-7 更新的 disabled 行（updated_at 晚于旧 status）不得被旧缓存 connected 抬成在线
    const newerDisabledRow = MessagingPlatformInfo.parse({
      ...basePlatformInfo,
      updated_at: "2026-12-29T10:05:00Z",
    });
    const newerDisabledBundle = buildImDiagnosticBundle({
      platform: "feishu",
      currentProfile: "default",
      statusData: baseStatus,
      platformInfo: newerDisabledRow,
    });
    expect(newerDisabledBundle.issues.some((issue) => issue.title.includes("未启用"))).toBe(true);

    // 7. P1-7 已发现的飞书插件明确报告未配置且必填凭据全部未设置时，不被旧缓存 connected 抬成在线
    const clearedDisabledRow = MessagingPlatformInfo.parse({
      ...basePlatformInfo,
      configured: false,
      env_vars: [
        { key: "FEISHU_APP_ID", required: true, is_set: false },
        { key: "FEISHU_APP_SECRET", required: true, is_set: false },
      ],
    });
    const clearedBundle = buildImDiagnosticBundle({
      platform: "feishu",
      currentProfile: "default",
      statusData: baseStatus,
      platformInfo: clearedDisabledRow,
    });
    expect(clearedBundle.issues.some((issue) => issue.title.includes("未启用"))).toBe(true);
  });

  it("P1-7 MetaStrip 飞书统一采用对账后的 platformInfo，不绕过它直接取原始 status", () => {
    const statusConnected = StatusResponse.parse({
      version: "1.0.9",
      release_date: "today",
      gateway_running: true,
      gateway_pid: 500,
      gateway_health_url: null,
      gateway_state: "running",
      gateway_platforms: {
        feishu: {
          state: "connected",
          error_code: null,
          error_message: null,
          updated_at: "2026-12-29T10:00:00Z",
        },
      },
      gateway_exit_reason: null,
      gateway_updated_at: "2026-12-29T10:00:00Z",
      active_sessions: 0,
    });
    // Stable Core PID 500 vs writer 501 returns pending_restart while /api/status still projects connected:
    const pendingRestartRow = MessagingPlatformInfo.parse({
      id: "feishu",
      name: "Feishu",
      enabled: true,
      configured: true,
      gateway_running: true,
      state: "pending_restart",
    });
    const pendingHtml = renderToStaticMarkup(createElement(MetaStrip, {
      platform: "feishu",
      profile: "default",
      statusData: statusConnected,
      platformInfo: pendingRestartRow,
      configured: { FEISHU_APP_ID: { isSet: true }, FEISHU_APP_SECRET: { isSet: true } },
    }));
    expect(pendingHtml).toContain("等待重启");
    expect(pendingHtml).not.toContain("已连接");

    // Cold discovery: platformInfo is connected while /api/status omits feishu:
    const statusMissing = StatusResponse.parse({
      ...statusConnected,
      gateway_platforms: {},
    });
    const connectedRow = MessagingPlatformInfo.parse({
      id: "feishu",
      name: "Feishu",
      enabled: true,
      configured: true,
      gateway_running: true,
      state: "connected",
    });
    const connectedHtml = renderToStaticMarkup(createElement(MetaStrip, {
      platform: "feishu",
      profile: "default",
      statusData: statusMissing,
      platformInfo: connectedRow,
      configured: { FEISHU_APP_ID: { isSet: true }, FEISHU_APP_SECRET: { isSet: true } },
    }));
    expect(connectedHtml).toContain("已连接");
    expect(connectedHtml).not.toContain("待连接");
  });

  it("P1-6 飞书等时间戳或缺失时间戳的 disabled/connected 冲突及未知档案无行场景均保持保守，不误报已连接", () => {
    const sharedTs = "2026-12-29T12:10:23.558478+00:00";
    const statusWithTs = StatusResponse.parse({
      version: "1.0.9",
      release_date: "today",
      gateway_running: true,
      gateway_pid: 4242,
      gateway_health_url: null,
      gateway_state: "running",
      gateway_platforms: {
        feishu: {
          state: "connected",
          error_code: null,
          error_message: null,
          updated_at: sharedTs,
        },
      },
      gateway_exit_reason: null,
      gateway_updated_at: sharedTs,
      active_sessions: 0,
    });
    const equalTsDisabled = MessagingPlatformInfo.parse({
      id: "feishu",
      name: "Feishu",
      enabled: false,
      configured: true,
      gateway_running: true,
      state: "disabled",
      updated_at: sharedTs,
      env_vars: [
        { key: "FEISHU_APP_ID", required: true, is_set: true },
        { key: "FEISHU_APP_SECRET", required: true, is_set: true },
      ],
    });
    const equalBundle = buildImDiagnosticBundle({
      platform: "feishu",
      currentProfile: "default",
      statusData: statusWithTs,
      platformInfo: equalTsDisabled,
    });
    expect(equalBundle.issues.some((issue) => issue.title.includes("未启用"))).toBe(true);

    // 缺失时间戳且配置已发现（configured: true）时同样不抬成在线
    const missingTsStatus = StatusResponse.parse({
      ...statusWithTs,
      gateway_platforms: {
        feishu: { state: "connected", error_code: null, error_message: null, updated_at: null },
      },
    });
    const missingTsDisabled = MessagingPlatformInfo.parse({
      ...equalTsDisabled,
      updated_at: null,
    });
    const missingTsBundle = buildImDiagnosticBundle({
      platform: "feishu",
      currentProfile: "default",
      statusData: missingTsStatus,
      platformInfo: missingTsDisabled,
    });
    expect(missingTsBundle.issues.some((issue) => issue.title.includes("未启用"))).toBe(true);

    // 未知档案且无 platformInfo 行时，MetaStrip 与诊断均不得退回 default 抬成已连接
    const unknownStripHtml = renderToStaticMarkup(createElement(MetaStrip, {
      platform: "feishu",
      profile: undefined,
      statusData: statusWithTs,
      platformInfo: null,
      configured: {},
    }));
    expect(unknownStripHtml).not.toContain("已连接");

    const unknownNoRowBundle = buildImDiagnosticBundle({
      platform: "feishu",
      currentProfile: undefined,
      statusData: statusWithTs,
      platformInfo: null,
      configured: {},
    });
    expect(unknownNoRowBundle.currentProfile).not.toBe("default");
    expect(unknownNoRowBundle.issues.some((issue) => issue.level === "warn")).toBe(true);
    expect(unknownNoRowBundle.issues.some((issue) => issue.title === "暂未发现明显问题")).toBe(false);
  });
});
