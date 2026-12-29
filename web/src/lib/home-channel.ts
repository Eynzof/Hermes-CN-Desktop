import {
  HOME_CHANNEL_CAPABILITY_KEYS,
  HomeChannelErrorDetail,
  type HomeChannelCandidate,
  type HomeChannelCapabilityKey,
  type HomeChannelMutationResponse,
  type HomeChannelReachability,
  type HomeChannelReasons,
  type HomeChannelSource,
  type ImPlatform,
  type MessagingPlatformInfo,
  type SetHomeChannelInput,
  type SetHomeChannelPayload,
} from "@hermes/protocol";

export const HOME_CHANNEL_CAPABILITY_LABELS: Record<HomeChannelCapabilityKey, string> = {
  cron: "定时任务投递",
  send_message: "主动发送",
  notices: "通知",
};

export const HOME_CHANNEL_REASON_LABELS: Record<string, string> = {
  home_unset: "尚未设置 Home 频道",
  shared_bot: "共享 Bot 不支持此能力",
  other_bot_owned: "当前档案自持其他 Bot，主动发送不能借用默认 Bot",
  no_matching_route: "没有匹配本会话和话题的有效路由",
  primary_bot_unavailable: "默认档案的 Bot 不可用",
  not_configured: "当前档案缺少可用的平台配置",
  adapter_offline: "当前档案的适配器不在线",
  different_bot: "会话属于其他 Bot 或已路由到其他档案",
  different_profile: "会话属于其他 Bot 或已路由到其他档案",
};

export const OLD_KERNEL_HOME_CHANNEL_MESSAGE =
  "当前内核版本暂不支持桌面端配置 Home 频道，升级内核后可用。";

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
        text: `${verb}，网关正在处理热更新（连接中，不代表外部 IM 已送达）。`,
      };
    }
    return {
      tone: "ok",
      text: `${verb}，已通知运行中的网关热更新（仅表示配置生效，不保证外部 IM 最终送达）。`,
    };
  }

  return {
    tone: "warn",
    text: detail
      ? `${verb}，本次未收到网关热生效确认（${detail}），必要时请重启网关。`
      : `${verb}，本次未收到网关热生效确认，重启网关后将按新配置生效。`,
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
            ? `该目标的三项能力均不可达，无法设为 Home 频道（${reasonSummary}）。`
            : "该目标的三项能力均不可达，无法设为 Home 频道。",
          unsupported: false,
          reachability,
          reasons,
        };
      }
      if (code === "unknown_channel") {
        return {
          status,
          code,
          message: "该会话或话题不在当前档案的可选频道中，请刷新列表后重试。",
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
          message: "请求格式不符合要求：清空操作不能携带请求体。",
          unsupported: false,
        };
      }
      if (code === "redirected_profile_state") {
        return {
          status,
          code,
          message: "当前档案目录或配置文件包含符号链接或重定向，出于安全限制已拒绝写入。",
          unsupported: false,
        };
      }
      if (code === "invalid_channel") {
        return {
          status,
          code,
          message: "频道标识包含不支持的字符或变量插值，无法保存。",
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
        message: `内核当前无法读写 Home 频道配置（${text}），请稍后重试。`,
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
      message: "内核当前无法完成 Home 频道读取或写入，请稍后重试。",
      unsupported: false,
    };
  }

  return {
    status,
    code: null,
    message: rawBody || "Home 频道请求失败，请稍后重试。",
    unsupported: false,
  };
}

/**
 * Canonical credential, allowlist, and legacy Home env keys to clear when
 * disabling/disconnecting a platform via `PUT /api/messaging/platforms/{platform}`.
 */
const PLATFORM_CLEAR_ENV_CANDIDATES: Record<ImPlatform, readonly string[]> = {
  feishu: [
    "FEISHU_APP_ID",
    "FEISHU_APP_SECRET",
    "FEISHU_ENCRYPT_KEY",
    "FEISHU_VERIFICATION_TOKEN",
    "FEISHU_ALLOWED_USERS",
    "FEISHU_ALLOW_ALL_USERS",
    "FEISHU_HOME_CHANNEL",
    "FEISHU_HOME_CHANNEL_NAME",
    "FEISHU_HOME_CHANNEL_THREAD_ID",
  ],
  weixin: [
    "WEIXIN_ACCOUNT_ID",
    "WEIXIN_TOKEN",
    "WEIXIN_BASE_URL",
    "WEIXIN_CDN_BASE_URL",
    "WEIXIN_ALLOWED_USERS",
    "WEIXIN_ALLOW_ALL_USERS",
    "WEIXIN_HOME_CHANNEL",
    "WEIXIN_HOME_CHANNEL_NAME",
    "WEIXIN_HOME_CHANNEL_THREAD_ID",
  ],
  dingtalk: [
    "DINGTALK_CLIENT_ID",
    "DINGTALK_CLIENT_SECRET",
    "DINGTALK_ALLOWED_USERS",
    "DINGTALK_ALLOW_ALL_USERS",
    "DINGTALK_HOME_CHANNEL",
    "DINGTALK_HOME_CHANNEL_NAME",
    "DINGTALK_HOME_CHANNEL_THREAD_ID",
  ],
  wecom: [
    "WECOM_BOT_ID",
    "WECOM_SECRET",
    "WECOM_ALLOWED_USERS",
    "WECOM_ALLOW_ALL_USERS",
    "WECOM_HOME_CHANNEL",
    "WECOM_HOME_CHANNEL_NAME",
    "WECOM_HOME_CHANNEL_THREAD_ID",
  ],
  qqbot: [
    "QQ_APP_ID",
    "QQ_CLIENT_SECRET",
    "QQ_ALLOWED_USERS",
    "QQ_GROUP_ALLOWED_USERS",
    "QQ_ALLOW_ALL_USERS",
    "QQBOT_HOME_CHANNEL",
    "QQBOT_HOME_CHANNEL_NAME",
    "QQBOT_HOME_CHANNEL_THREAD_ID",
    "QQ_HOME_CHANNEL",
    "QQ_HOME_CHANNEL_NAME",
    "QQ_HOME_CHANNEL_THREAD_ID",
  ],
};

const PLATFORM_MINIMAL_REQUIRED_KEYS: Record<ImPlatform, readonly string[]> = {
  feishu: ["FEISHU_APP_ID", "FEISHU_APP_SECRET"],
  weixin: ["WEIXIN_ACCOUNT_ID", "WEIXIN_TOKEN"],
  dingtalk: ["DINGTALK_CLIENT_ID", "DINGTALK_CLIENT_SECRET"],
  wecom: ["WECOM_BOT_ID", "WECOM_SECRET"],
  qqbot: ["QQ_APP_ID", "QQ_CLIENT_SECRET"],
};

/**
 * Computes the safe `clear_env` list for `PUT /api/messaging/platforms/{platform}`.
 *
 * Core rejects any `clear_env` key outside `entry["env_vars"]` with HTTP 400.
 * When `platformInfo.env_vars` is available, we intersect our clear candidates
 * (plus any required/password/home key the running Core exposes) against the
 * server's declared `env_vars`, guaranteeing compatibility across both `cn.16`
 * and `v1.0.9` (`8807c94c866`).
 */
export function resolvePlatformClearEnvKeys(
  platform: ImPlatform,
  platformInfo?: MessagingPlatformInfo | null,
): string[] {
  const candidates = PLATFORM_CLEAR_ENV_CANDIDATES[platform];
  const declared = platformInfo?.env_vars ?? [];
  if (declared.length === 0) {
    return [...PLATFORM_MINIMAL_REQUIRED_KEYS[platform]];
  }
  const declaredKeys = new Set(declared.map((item) => item.key));
  const out = new Set<string>();
  for (const key of candidates) {
    if (declaredKeys.has(key)) out.add(key);
  }
  for (const item of declared) {
    if (
      item.required ||
      item.is_password ||
      /_HOME_CHANNEL(?:_NAME|_THREAD_ID)?$/.test(item.key)
    ) {
      out.add(item.key);
    }
  }
  return Array.from(out);
}
