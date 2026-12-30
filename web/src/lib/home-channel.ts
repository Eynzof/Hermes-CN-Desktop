import {
  HOME_CHANNEL_CAPABILITY_KEYS,
  HomeChannelErrorDetail,
  type HomeChannelCandidate,
  type HomeChannelCapabilityKey,
  type HomeChannelMutationResponse,
  type HomeChannelReachability,
  type HomeChannelReasons,
  type HomeChannelSource,
  type MessagingPlatformInfo,
  type SetHomeChannelInput,
  type SetHomeChannelPayload,
} from "@hermes/protocol";
import type { ImOnboardingPlatform } from "@/lib/im-onboarding-diagnostics";

export const HOME_CHANNEL_CAPABILITY_LABELS: Record<HomeChannelCapabilityKey, string> = {
  cron: "定时任务投递",
  send_message: "主动发送",
  notices: "通知",
};

export const HOME_CHANNEL_REASON_LABELS: Record<string, string> = {
  home_unset: "尚未设置默认通知频道",
  shared_bot: "共享机器人不支持此能力",
  other_bot_owned: "当前档案使用独立机器人，不能借用默认机器人主动发送",
  no_matching_route: "该对话或话题未绑定到当前档案",
  primary_bot_unavailable: "默认档案的机器人当前不可用",
  not_configured: "当前档案尚未配置该平台",
  adapter_offline: "当前档案的消息通道不在线",
  different_bot: "该对话属于其他机器人或已绑定到其他档案",
  different_profile: "该对话属于其他机器人或已绑定到其他档案",
};

export const OLD_KERNEL_HOME_CHANNEL_MESSAGE =
  "当前内核版本暂不支持桌面端配置默认通知频道，升级内核后可用。";

export function normalizeExplicitProfile(profile?: string | null): string {
  const trimmed = typeof profile === "string" ? profile.trim() : "";
  return trimmed || "default";
}

/**
 * Always emits `?profile=<profile>` (including `?profile=default`), as required
 * by Core's native HTTP ticket profile-scope verifier and multi-profile write endpoints.
 */
export function buildMessagingChannelsUrl(
  profile: string | null | undefined,
  options?: { platform?: string; limit?: number },
): string {
  const params = new URLSearchParams();
  params.set("profile", normalizeExplicitProfile(profile));
  const platform = options?.platform?.trim();
  if (platform) params.set("platform", platform);
  if (typeof options?.limit === "number" && Number.isFinite(options.limit)) {
    const bounded = Math.max(1, Math.min(100, Math.trunc(options.limit)));
    params.set("limit", String(bounded));
  }
  return `/api/messaging/channels?${params.toString()}`;
}

export function buildSetHomeChannelUrl(profile: string | null | undefined): string {
  const params = new URLSearchParams();
  params.set("profile", normalizeExplicitProfile(profile));
  return `/api/messaging/home-channel?${params.toString()}`;
}

export function buildDeleteHomeChannelUrl(
  profile: string | null | undefined,
  platform: string,
): string {
  const params = new URLSearchParams();
  params.set("profile", normalizeExplicitProfile(profile));
  params.set("platform", platform.trim());
  return `/api/messaging/home-channel?${params.toString()}`;
}

export function buildUpdateMessagingPlatformUrl(
  platform: string,
  profile: string | null | undefined,
): string {
  const params = new URLSearchParams();
  params.set("profile", normalizeExplicitProfile(profile));
  return `/api/messaging/platforms/${encodeURIComponent(platform.trim())}?${params.toString()}`;
}

/**
 * Builds the strict `PUT /api/messaging/home-channel` payload.
 * Never includes `profile` or extraneous fields (`extra="forbid"` in Core).
 */
export function buildSetHomeChannelBody(input: SetHomeChannelInput): SetHomeChannelPayload {
  const payload: SetHomeChannelPayload = {
    platform: input.platform,
    chat_id: input.chat_id,
    thread_id: input.thread_id && input.thread_id.length > 0 ? input.thread_id : null,
  };
  const trimmedName = typeof input.name === "string" ? input.name.trim() : "";
  if (trimmedName.length > 0) {
    payload.name = trimmedName;
  }
  return payload;
}

/**
 * Composite identity `(platform, chat_id, thread_id ?? "")`.
 * Never drops `thread_id` and never uses display name as key.
 */
export function homeChannelTargetKey(
  platform: string,
  chatId: string,
  threadId?: string | null,
): string {
  return JSON.stringify([platform, chatId, threadId ?? ""]);
}

export function findHomeChannelCandidate(
  platform: string,
  candidates: readonly HomeChannelCandidate[],
  key: string,
): HomeChannelCandidate | undefined {
  return candidates.find(
    (candidate) =>
      homeChannelTargetKey(platform, candidate.chat_id, candidate.thread_id) === key,
  );
}

export function hasAnyReachableCapability(reachability: HomeChannelReachability): boolean {
  return reachability.cron || reachability.send_message || reachability.notices;
}

export function homeChannelSourceLabel(source?: HomeChannelSource | string | null): string {
  return source === "auto_first_dm" ? "首条私聊自动设为" : "手动设置";
}

export function homeChannelReasonText(code?: string | null): string | null {
  if (!code) return null;
  return HOME_CHANNEL_REASON_LABELS[code] ?? `原因：${code}`;
}

export interface FormattedLiveStatus {
  tone: "ok" | "info" | "warn";
  text: string;
}

/**
 * Formats Core's `hot_served` and `live` acknowledgement honestly.
 * Never claims external IM delivery succeeded.
 */
export function formatHomeChannelLiveStatus(
  result: Pick<HomeChannelMutationResponse, "hot_served" | "live">,
  action: "save" | "clear" = "save",
): FormattedLiveStatus {
  const verb = action === "clear" ? "已清空并保存" : "已保存";
  const applied = Boolean(result.hot_served || result.live?.applied);
  const state = result.live?.state ?? null;
  const detail = result.live?.detail?.trim() || null;

  if (applied) {
    if (state === "connecting") {
      return {
        tone: "info",
        text: `${verb}，网关正在重连并同步配置。`,
      };
    }
    return {
      tone: "ok",
      text: `${verb}，新配置已立即生效。`,
    };
  }

  return {
    tone: "warn",
    text: detail
      ? `${verb}，当前未收到网关生效确认（${detail}），必要时请重启网关。`
      : `${verb}，重启网关后将按新配置生效。`,
  };
}

export interface ParsedHomeChannelError {
  status: number | null;
  code: string | null;
  message: string;
  unsupported: boolean;
  reachability?: HomeChannelReachability;
  reasons?: HomeChannelReasons;
}

function parseHttpError(error: unknown): { status: number | null; rawBody: string } {
  const text = error instanceof Error ? error.message : String(error ?? "");
  const match = /^HTTP\s+(\d{3}):\s*([\s\S]*)$/.exec(text);
  if (!match) {
    return { status: null, rawBody: text };
  }
  return { status: Number(match[1]), rawBody: match[2]?.trim() ?? "" };
}

function extractValidationSummary(items: unknown[]): string {
  const parts: string[] = [];
  for (const item of items) {
    if (typeof item === "string" && item.trim()) {
      parts.push(item.trim());
    } else if (item && typeof item === "object") {
      const record = item as { loc?: unknown; msg?: unknown };
      const msg = typeof record.msg === "string" ? record.msg.trim() : "";
      const loc = Array.isArray(record.loc)
        ? record.loc
            .filter((seg) => typeof seg === "string" || typeof seg === "number")
            .slice(-2)
            .join(".")
        : "";
      if (msg) parts.push(loc ? `${loc}: ${msg}` : msg);
    }
  }
  return parts.join("；");
}

function formatUnreachableReasons(reasons?: HomeChannelReasons): string {
  if (!reasons) return "";
  const lines: string[] = [];
  for (const key of HOME_CHANNEL_CAPABILITY_KEYS) {
    const code = reasons[key];
    if (!code) continue;
    lines.push(`${HOME_CHANNEL_CAPABILITY_LABELS[key]}：${homeChannelReasonText(code)}`);
  }
  return lines.join("；");
}

function isProfileNotFoundDetail(detail: unknown): boolean {
  return (
    typeof detail === "string" &&
    /profile\s+['"]?[^'"]+['"]?\s+(does not exist|not found)/i.test(detail)
  );
}

export function isHomeChannelUnsupportedError(error: unknown): boolean {
  const { status, rawBody } = parseHttpError(error);
  if (status === 405) return true;
  if (status !== 404) return false;
  if (!rawBody) return true;
  try {
    const parsed = JSON.parse(rawBody) as { detail?: unknown };
    if (isProfileNotFoundDetail(parsed.detail)) return false;
  } catch {
    // Non-JSON 404 body (e.g. proxy/old server) still indicates missing endpoint.
  }
  return true;
}

export function parseHomeChannelError(error: unknown): ParsedHomeChannelError {
  const { status, rawBody } = parseHttpError(error);
  const unsupported = isHomeChannelUnsupportedError(error);
  if (unsupported) {
    return {
      status,
      code: "unsupported_kernel",
      message: OLD_KERNEL_HOME_CHANNEL_MESSAGE,
      unsupported: true,
    };
  }

  let detail: unknown = undefined;
  if (rawBody) {
    try {
      const parsed = JSON.parse(rawBody) as { detail?: unknown };
      detail = parsed && typeof parsed === "object" && "detail" in parsed ? parsed.detail : parsed;
    } catch {
      detail = rawBody;
    }
  }

  // Structured object detail from Core home_channels.py (e.g. 409 channel_unreachable).
  if (detail && typeof detail === "object" && !Array.isArray(detail)) {
    const structured = HomeChannelErrorDetail.safeParse(detail);
    if (structured.success) {
      const { code, reachability, reasons } = structured.data;
      if (code === "channel_unreachable") {
        const reasonSummary = formatUnreachableReasons(reasons);
        return {
          status,
          code,
          message: reasonSummary
            ? `该目标的三项能力均不可用，无法设为默认通知频道（${reasonSummary}）。`
            : "该目标的三项能力均不可用，无法设为默认通知频道。",
          unsupported: false,
          reachability,
          reasons,
        };
      }
      if (code === "unknown_channel") {
        return {
          status,
          code,
          message: "该对话或话题不在当前档案的可选频道中，请刷新列表后重试。",
          unsupported: false,
        };
      }
      if (code === "invalid_platform") {
        return {
          status,
          code,
          message: "当前平台标识无效或暂不受支持。",
          unsupported: false,
        };
      }
      if (code === "unexpected_body") {
        return {
          status,
          code,
          message: "清空请求格式不正确，请刷新页面后重试。",
          unsupported: false,
        };
      }
      if (code === "redirected_profile_state") {
        return {
          status,
          code,
          message: "当前档案目录或配置文件状态异常，出于安全限制已拒绝写入。",
          unsupported: false,
        };
      }
      if (code === "invalid_channel") {
        return {
          status,
          code,
          message: "频道标识包含不支持的字符，无法保存。",
          unsupported: false,
        };
      }
      if (code) {
        return {
          status,
          code,
          message: `操作未完成（${code}）。`,
          unsupported: false,
          reachability,
          reasons,
        };
      }
    }
  }

  // FastAPI validation array detail (typically HTTP 422).
  if (Array.isArray(detail)) {
    const summary = extractValidationSummary(detail);
    return {
      status,
      code: "validation_error",
      message: summary ? `请求参数校验未通过：${summary}` : "请求参数格式不正确，请检查后重试。",
      unsupported: false,
    };
  }

  // Plain string detail from Core or FastAPI middleware.
  if (typeof detail === "string" && detail.trim()) {
    const text = detail.trim();
    if (isProfileNotFoundDetail(text)) {
      return {
        status,
        code: "profile_not_found",
        message: "目标档案不存在或已被移除，请刷新档案列表后重试。",
        unsupported: false,
      };
    }
    if (text === "profile_scope_mismatch" || status === 401 || status === 403) {
      return {
        status,
        code: text === "profile_scope_mismatch" ? "profile_scope_mismatch" : "forbidden",
        message: "当前档案鉴权不匹配，请重新切换档案或刷新页面后再试。",
        unsupported: false,
      };
    }
    if (status === 503) {
      return {
        status,
        code: "service_unavailable",
        message: `内核当前无法读写默认通知频道配置（${text}），请稍后重试。`,
        unsupported: false,
      };
    }
    return {
      status,
      code: null,
      message: text,
      unsupported: false,
    };
  }

  if (status === 401 || status === 403) {
    return {
      status,
      code: "forbidden",
      message: "当前档案鉴权失败，请刷新页面后重试。",
      unsupported: false,
    };
  }
  if (status === 503) {
    return {
      status,
      code: "service_unavailable",
      message: "内核当前无法完成默认通知频道读取或写入，请稍后重试。",
      unsupported: false,
    };
  }

  return {
    status,
    code: null,
    message: rawBody || "默认通知频道请求失败，请稍后重试。",
    unsupported: false,
  };
}

/**
 * Strict per-platform allowlist of credential, allowlist, and legacy Home env keys
 * owned exclusively by each integration.
 *
 * Core's `/api/messaging/platforms` catalog merges prefix-discovered fields from sibling
 * integrations (e.g. `WECOM_CALLBACK_*` under `wecom`, `QQ_STT_API_KEY` under `qqbot`).
 * Intersecting this explicit allowlist against `platformInfo.env_vars` guarantees we
 * never send HTTP 400 undeclared keys AND never delete another integration's secrets.
 */
const PLATFORM_CLEAR_ENV_ALLOWLIST: Record<ImOnboardingPlatform, readonly string[]> = {
  feishu: [
    "FEISHU_APP_ID",
    "FEISHU_APP_SECRET",
    "FEISHU_ENCRYPT_KEY",
    "FEISHU_VERIFICATION_TOKEN",
    "FEISHU_ALLOW_ALL_USERS",
    "FEISHU_ALLOWED_USERS",
    "FEISHU_HOME_CHANNEL",
    "FEISHU_HOME_CHANNEL_NAME",
    "FEISHU_HOME_CHANNEL_THREAD_ID",
  ],
  weixin: [
    "WEIXIN_ACCOUNT_ID",
    "WEIXIN_TOKEN",
    "WEIXIN_BASE_URL",
    "WEIXIN_CDN_BASE_URL",
    "WEIXIN_ALLOW_ALL_USERS",
    "WEIXIN_ALLOWED_USERS",
    "WEIXIN_GROUP_ALLOWED_USERS",
    "WEIXIN_HOME_CHANNEL",
    "WEIXIN_HOME_CHANNEL_NAME",
    "WEIXIN_HOME_CHANNEL_THREAD_ID",
  ],
  dingtalk: [
    "DINGTALK_CLIENT_ID",
    "DINGTALK_CLIENT_SECRET",
    "DINGTALK_ALLOW_ALL_USERS",
    "DINGTALK_ALLOWED_USERS",
    "DINGTALK_HOME_CHANNEL",
    "DINGTALK_HOME_CHANNEL_NAME",
    "DINGTALK_HOME_CHANNEL_THREAD_ID",
  ],
  wecom: [
    "WECOM_BOT_ID",
    "WECOM_SECRET",
    "WECOM_ALLOW_ALL_USERS",
    "WECOM_ALLOWED_USERS",
    "WECOM_GROUP_ALLOWED_USERS",
    "WECOM_HOME_CHANNEL",
    "WECOM_HOME_CHANNEL_NAME",
    "WECOM_HOME_CHANNEL_THREAD_ID",
  ],
  qqbot: [
    "QQ_APP_ID",
    "QQ_CLIENT_SECRET",
    "QQ_ALLOW_ALL_USERS",
    "QQ_ALLOWED_USERS",
    "QQ_GROUP_ALLOWED_USERS",
    "QQ_HOME_CHANNEL",
    "QQ_HOME_CHANNEL_NAME",
    "QQ_HOME_CHANNEL_THREAD_ID",
    "QQBOT_HOME_CHANNEL",
    "QQBOT_HOME_CHANNEL_NAME",
    "QQBOT_HOME_CHANNEL_THREAD_ID",
  ],
  telegram: [
    "TELEGRAM_BOT_TOKEN",
    "TELEGRAM_ALLOWED_USERS",
    "TELEGRAM_ALLOW_ALL_USERS",
    "TELEGRAM_PROXY",
    "TELEGRAM_REQUIRE_MENTION",
    "TELEGRAM_WEBHOOK_SECRET",
    "TELEGRAM_HOME_CHANNEL",
    "TELEGRAM_HOME_CHANNEL_NAME",
    "TELEGRAM_HOME_CHANNEL_THREAD_ID",
  ],
};

const PLATFORM_MINIMAL_REQUIRED_KEYS: Record<ImOnboardingPlatform, readonly string[]> = {
  feishu: ["FEISHU_APP_ID", "FEISHU_APP_SECRET"],
  weixin: ["WEIXIN_ACCOUNT_ID", "WEIXIN_TOKEN"],
  dingtalk: ["DINGTALK_CLIENT_ID", "DINGTALK_CLIENT_SECRET"],
  wecom: ["WECOM_BOT_ID", "WECOM_SECRET"],
  qqbot: ["QQ_APP_ID", "QQ_CLIENT_SECRET"],
  telegram: ["TELEGRAM_BOT_TOKEN"],
};

/**
 * Computes the safe `clear_env` list for `PUT /api/messaging/platforms/{platform}`.
 *
 * Strictly intersects the platform's own explicit allowlist with `platformInfo.env_vars`
 * (never auto-sweeping unknown `required` / `is_password` fields from sibling integrations).
 */
export function resolvePlatformClearEnvKeys(
  platform: ImOnboardingPlatform,
  platformInfo?: MessagingPlatformInfo | null,
): string[] {
  const allowlist = PLATFORM_CLEAR_ENV_ALLOWLIST[platform];
  const declared = platformInfo?.env_vars ?? [];
  if (declared.length === 0) {
    return [...PLATFORM_MINIMAL_REQUIRED_KEYS[platform]];
  }
  const declaredKeys = new Set(declared.map((item) => item.key));
  return allowlist.filter((key) => declaredKeys.has(key));
}
