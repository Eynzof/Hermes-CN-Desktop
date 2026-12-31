import { describe, expect, it } from "vitest";
import { localizeMessagingTestResult } from "./messaging-test-copy";

describe("localizeMessagingTestResult", () => {
  it("uses Core P-231 structured reason_code and auth_posture_detail", () => {
    const denyAll = localizeMessagingTestResult("feishu", {
      ok: true,
      state: "connected",
      reason_code: "connected",
      auth_posture: "deny_all",
      auth_posture_detail: { pending_count: 2 },
      message: "Feishu is connected, but no users are authorized yet — 2 pairing requests pending approval.",
    });
    expect(denyAll.message).toContain("飞书已连接，但尚未放行任何用户");
    expect(denyAll.message).toContain("2 条待审批的配对请求");
    expect(denyAll.auth_posture).toBe("deny_all");

    const missing = localizeMessagingTestResult("feishu", {
      ok: false,
      state: "not_configured",
      reason_code: "incomplete_setup",
      missing_env_vars: ["FEISHU_APP_ID", "FEISHU_APP_SECRET"],
      message: "Missing required setup: FEISHU_APP_ID, FEISHU_APP_SECRET",
    });
    expect(missing.message).toBe("飞书配置不完整，缺少必填项：FEISHU_APP_ID、FEISHU_APP_SECRET。");

    const allowlist = localizeMessagingTestResult("weixin", {
      ok: true,
      state: "connected",
      reason_code: "connected",
      auth_posture: "allowlist",
      auth_posture_detail: { count: 3, env_var: "WEIXIN_ALLOWED_USERS" },
      message: "Connected. 3 users allowlisted via WEIXIN_ALLOWED_USERS.",
    });
    expect(allowlist.message).toContain("微信已连接，当前已放行 3 位名单用户");
  });

  it("localizes cn.18 legacy English /test responses without reason_code", () => {
    const stopped = localizeMessagingTestResult("feishu", {
      ok: false,
      state: "gateway_stopped",
      message: "Gateway is not running. Restart the gateway to connect this platform.",
    });
    expect(stopped.message).toBe("网关未运行。请先启动网关，再点击测试连接。");

    const pending = localizeMessagingTestResult("weixin", {
      ok: false,
      state: "pending_restart",
      message: "Setup looks complete, but the gateway has not reported a connection yet. Restart the gateway.",
    });
    expect(pending.message).toContain("配置已保存，网关尚未上报微信连接状态");

    const disabled = localizeMessagingTestResult("qqbot", {
      ok: false,
      state: "disabled",
      message: "QQ Bot is disabled. Enable it, then restart the gateway.",
    });
    expect(disabled.message).toContain("QQ 机器人当前未启用");
  });
});
