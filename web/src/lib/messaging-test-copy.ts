import type { MessagingPlatformTestResponse } from "@hermes/protocol";
import { explainMessagingFailure, type ImOnboardingPlatform } from "@/lib/im-onboarding-diagnostics";

const PLATFORM_LABELS: Record<string, string> = {
  feishu: "飞书",
  weixin: "微信",
  wecom: "企业微信",
  qqbot: "QQ 机器人",
  dingtalk: "钉钉",
  telegram: "Telegram",
  discord: "Discord",
  slack: "Slack",
  whatsapp: "WhatsApp",
};

function labelForPlatform(platform: string): string {
  return PLATFORM_LABELS[platform] ?? platform;
}

function asNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function formatConnectedMessage(
  label: string,
  posture: string,
  detail: Record<string, unknown>,
  rawMessage: string,
): string {
  if (posture === "open") {
    const envVar = asString(detail.env_var);
    if (envVar === "GATEWAY_ALLOW_ALL_USERS") {
      return `${label}已连接，网关已开放给所有用户访问，可直接发消息测试。`;
    }
    return `${label}已连接，当前已开放所有私聊，可直接给机器人发消息。`;
  }
  if (posture === "allowlist") {
    const count = asNumber(detail.count);
    if (count !== null && count > 0) {
      return `${label}已连接，当前已放行 ${count} 位名单用户，可直接发消息测试。`;
    }
    if (asString(detail.policy) === "allow_from") {
      return `${label}已连接，当前按配置的白名单策略限制访问。`;
    }
    return `${label}已连接，名单内用户可直接给机器人发消息。`;
  }
  if (posture === "pairing") {
    const approved = asNumber(detail.approved_count);
    if (approved !== null && approved > 0) {
      return `${label}已连接，已有 ${approved} 位用户完成配对，可直接发消息测试。`;
    }
    return `${label}已连接，已配对用户可直接给机器人发消息。`;
  }
  if (posture === "deny_all" || /no users are authorized/i.test(rawMessage)) {
    const pending = asNumber(detail.pending_count);
    const pendingText = pending && pending > 0 ? `当前有 ${pending} 条待审批的配对请求。` : "";
    return `${label}已连接，但尚未放行任何用户。请先添加允许名单或批准配对请求。${pendingText}`;
  }
  return `${label}已连接，可以去${label}里给机器人发消息了。`;
}

/**
 * Localizes `POST /api/messaging/platforms/{platform}/test` responses.
 * Prefers structured `reason_code` / `missing_env_vars` / `auth_posture_detail`
 * from Core P-231+, and falls back cleanly for cn.18 / older Cores.
 */
export function localizeMessagingTestResult(
  platform: ImOnboardingPlatform | string,
  result: MessagingPlatformTestResponse,
): MessagingPlatformTestResponse {
  const label = labelForPlatform(platform);
  const raw = result.message?.trim() ?? "";
  const reasonCode = asString(result.reason_code)?.toLowerCase() ?? "";
  const posture = asString(result.auth_posture)?.toLowerCase() ?? "";
  const detail =
    result.auth_posture_detail && typeof result.auth_posture_detail === "object"
      ? result.auth_posture_detail
      : {};

  if (result.ok) {
    // Parse legacy English counts if Core P-231 detail isn't present yet.
    const mergedDetail: Record<string, unknown> = { ...detail };
    if (mergedDetail.count === undefined) {
      const allowlistCount = raw.match(/(\d+)\s+users?\s+allowlisted/i);
      if (allowlistCount) mergedDetail.count = Number(allowlistCount[1]);
    }
    if (mergedDetail.approved_count === undefined) {
      const pairedCount = raw.match(/(\d+)\s+users?\s+paired/i);
      if (pairedCount) mergedDetail.approved_count = Number(pairedCount[1]);
    }
    if (mergedDetail.pending_count === undefined) {
      const pendingCount = raw.match(/(\d+)\s+pairing\s+requests?\s+pending/i);
      if (pendingCount) mergedDetail.pending_count = Number(pendingCount[1]);
    }
    return {
      ...result,
      message: formatConnectedMessage(label, posture, mergedDetail, raw),
    };
  }

  if (reasonCode === "disabled" || result.state === "disabled" || /\bis disabled\b/i.test(raw)) {
    return {
      ...result,
      message: `${label}当前未启用。请先保存并启用，再重启网关后测试连接。`,
    };
  }

  if (
    reasonCode === "incomplete_setup" ||
    result.state === "not_configured" ||
    /^missing required setup:/i.test(raw) ||
    /platform setup is incomplete/i.test(raw)
  ) {
    const missing = Array.isArray(result.missing_env_vars) && result.missing_env_vars.length > 0
      ? result.missing_env_vars
      : raw.match(/^Missing required setup:\s*(.+)$/i)?.[1]
          ?.split(",")
          .map((item) => item.trim())
          .filter(Boolean) ?? [];
    return {
      ...result,
      message:
        missing.length > 0
          ? `${label}配置不完整，缺少必填项：${missing.join("、")}。`
          : `${label}配置不完整，请先填完必填信息并保存。`,
    };
  }

  if (
    reasonCode === "gateway_not_running" ||
    result.state === "gateway_stopped" ||
    /gateway is not running/i.test(raw)
  ) {
    return {
      ...result,
      message: "网关未运行。请先启动网关，再点击测试连接。",
    };
  }

  if (
    reasonCode === "awaiting_connection" ||
    result.state === "pending_restart" ||
    /has not reported a connection yet/i.test(raw)
  ) {
    return {
      ...result,
      message: `配置已保存，网关尚未上报${label}连接状态。请重启网关后再测试。`,
    };
  }

  const issue = explainMessagingFailure(platform as ImOnboardingPlatform, raw);
  if (issue) {
    return {
      ...result,
      message: `${issue.title}。${issue.nextStep}`,
    };
  }

  return result;
}
