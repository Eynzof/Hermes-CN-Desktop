import { describe, expect, it } from "vitest";
import { MessagingPlatformInfo, StatusResponse } from "@hermes/protocol";
import { buildImDiagnosticBundle, explainMessagingFailure } from "./im-onboarding-diagnostics";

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

  it("只使用当前档案的平台状态，已连接时忽略过期隔离信息", () => {
    const check = (key: string, state = "error", currentProfile = "team", gatewayRunning = true) => {
      const statusData = StatusResponse.parse({
        version: "test", release_date: "", gateway_running: gatewayRunning, gateway_state: "running",
        gateway_exit_reason: null, gateway_updated_at: null, active_sessions: 0,
        gateway_platforms: { [key]: { ...isolation, state } },
      });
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
