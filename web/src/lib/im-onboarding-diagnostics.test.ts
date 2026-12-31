import { describe, expect, it } from "vitest";
import { type ImOnboardingStateResult, MessagingPlatformInfo, StatusResponse } from "@hermes/protocol";
import { buildImDiagnosticBundle, explainMessagingFailure, imPlatformProblem } from "./im-onboarding-diagnostics";

const isolation = {
  state: "error",
  error_code: "open_policy_requires_allow_all",
  error_message: null,
  updated_at: null,
};

describe.each([
  ["wecom", "WECOM", "企业微信"],
  ["qqbot", "QQ", "QQ"],
] as const)("%s 私聊与群聊权限诊断", (platform, prefix, label) => {
  const title = platform === "wecom" ? "企业微信私聊权限设置冲突" : "QQ 私聊权限设置冲突";
  const policy = (dm: string, allow?: string) => ({
    [`${prefix}_GROUP_POLICY`]: { isSet: true, value: "open" },
    [`${prefix}_DM_POLICY`]: { isSet: true, value: dm },
    [`${prefix}_ALLOW_ALL_USERS`]: { isSet: !!allow, value: allow },
  });

  it("旧版桌面端离线时只检查开放私聊，兼容显式放行", () => {
    const issues = (dm: string, allow?: string) =>
      buildImDiagnosticBundle({ platform, configured: policy(dm, allow) }).issues;
    expect(issues("pairing").some((issue) => issue.title === title)).toBe(false);
    for (const value of ["true", "YES", "1"]) {
      expect(issues("open", value).some((issue) => issue.title === title)).toBe(false);
    }
    for (const value of [undefined, "false", "on"]) {
      expect(issues(" OPEN ", value)[0]).toMatchObject({ level: "error", title });
    }
  });

  it("保留本地对全局授权的判断，不把未知设置当成授权缺失", () => {
    for (const openPolicyRequiresAllowAll of [false, null]) {
      const { issues } = buildImDiagnosticBundle({ platform, configured: policy("open"), openPolicyRequiresAllowAll });
      expect(issues.some((issue) => issue.title === title)).toBe(false);
    }
    const configured = { ...policy("open"), GATEWAY_ALLOW_ALL_USERS: { isSet: true, value: "yes" } };
    expect(buildImDiagnosticBundle({ platform, configured }).issues.some((issue) => issue.title === title)).toBe(false);
  });

  it("识别单平台隔离，不误报整个网关停止", () => {
    const platformInfo = MessagingPlatformInfo.parse({ id: platform, name: label, ...isolation });
    const { issues } = buildImDiagnosticBundle({ platform, platformInfo });
    expect(issues[0]).toMatchObject({ level: "error", title });
    expect(issues.some((issue) => issue.title === "网关未运行")).toBe(false);
    const old = explainMessagingFailure(platform, `${platform}: open policy without allow-all opt-in`);
    expect(old?.title).toBe(title);
    expect(old?.nextStep).toMatch(/配对.*重启网关/);
    expect(old?.nextStep).toContain(`${prefix}_DM_POLICY`);
  });

  const status = (key: string, state: string, running = true) => StatusResponse.parse({
    version: "test", release_date: "", gateway_running: running, gateway_state: running ? "running" : "stopped",
    gateway_exit_reason: null, gateway_updated_at: null, active_sessions: 0,
    gateway_platforms: { [key]: { ...isolation, state } },
  });

  it("已连接时忽略本地和旧版配置中的冲突，网关已停时不采信残留的连接状态", () => {
    const snapshot: Pick<ImOnboardingStateResult, "openPolicyRequiresAllowAll"> = { openPolicyRequiresAllowAll: true };
    const platformInfo = MessagingPlatformInfo.parse({ id: platform, name: label, ...isolation, state: "connected" });
    const statusData = status(`team:${platform}`, "connected");
    for (const local of [snapshot, { configured: policy("open") }]) {
      const input = { platform, currentProfile: "team", ...local };
      expect(imPlatformProblem({ ...input, platformInfo })).toBeNull();
      expect(imPlatformProblem({ ...input, statusData })).toBeNull();
      expect(imPlatformProblem({ ...input, statusData: status(`team:${platform}`, "connected", false) })?.title).toBe(title);
      expect(buildImDiagnosticBundle({ ...input, platformInfo }).issues.some((issue) => issue.title === title)).toBe(false);
    }
  });

  it("测试连接只有新版错误消息时，页面和诊断包都能指出具体的私聊设置", () => {
    const message = `${prefix}_DM_POLICY=open requires explicit allow-all consent. Set ${prefix}_DM_POLICY=pairing or, only to allow everyone, enable ${prefix}_ALLOW_ALL_USERS or GATEWAY_ALLOW_ALL_USERS.`;
    const platformInfo = MessagingPlatformInfo.parse({ id: platform, name: label, state: "error", error_message: message });
    const problem = explainMessagingFailure(platform, message);
    expect(problem?.title).toBe(title);
    expect(problem?.nextStep).toContain(`${prefix}_DM_POLICY`);
    expect(imPlatformProblem({ platform, platformInfo })?.title).toBe(title);
    for (const text of [message, `${title}。${problem?.nextStep}`]) {
      const testResult = { ok: false, state: "error", message: text };
      const { issues } = buildImDiagnosticBundle({ platform, testResult });
      expect(issues.filter((issue) => issue.level === "error").map((issue) => issue.title)).toEqual([title]);
    }
    const staleConnected = status(platform, "connected");
    const staleError = { platform, currentProfile: "default", platformInfo, statusData: staleConnected };
    expect(imPlatformProblem(staleError)?.title).toBe(title);
    expect(buildImDiagnosticBundle(staleError).issues.some((issue) => issue.level === "error" && issue.title === title)).toBe(true);
    const fatalCode = platform === "wecom" ? "wecom_kicked" : "qq_bot_banned";
    const fatalTitle = platform === "wecom" ? "企业微信连接被另一端顶掉了" : "QQ 机器人已被封禁（4915）";
    const fatalPlatformInfo = MessagingPlatformInfo.parse({ id: platform, name: label, state: "fatal", error_code: fatalCode });
    const staleFatal = { platform, currentProfile: "default", platformInfo: fatalPlatformInfo, statusData: staleConnected };
    expect(imPlatformProblem(staleFatal)?.title).toBe(fatalTitle);
    expect(buildImDiagnosticBundle(staleFatal).issues.some((issue) => issue.level === "error" && issue.title === fatalTitle)).toBe(true);
    const statusOnlyOnline = { platform, currentProfile: "default", statusData: staleConnected };
    expect(imPlatformProblem(statusOnlyOnline)).toBeNull();
    expect(buildImDiagnosticBundle(statusOnlyOnline).issues.some((issue) => issue.level === "error")).toBe(false);
  });

  it("只使用当前档案的平台状态，已连接时忽略过期隔离信息", () => {
    const check = (key: string, state = "error", currentProfile = "team", gatewayRunning = true) => {
      const statusData = status(key, state, gatewayRunning);
      return buildImDiagnosticBundle({ platform, currentProfile, statusData })
        .issues.some((issue) => issue.title === title);
    };
    expect(check(platform)).toBe(false);
    expect(check(platform, "error", "default")).toBe(true);
    expect(check(platform, "error", "")).toBe(false);
    expect(check(platform, "error", "default", false)).toBe(false);
    expect(check(`team:${platform}`)).toBe(true);
    expect(check(`team:${platform}`, "connected")).toBe(false);
  });
});
