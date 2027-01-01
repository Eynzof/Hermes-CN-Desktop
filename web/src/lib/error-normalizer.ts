import { JsonRpcGatewayError } from "@hermes/gateway-client";
import { debugBus } from "./debug-bus";
import { GatewayRpcError } from "./gateway-client-types";
import { HttpError, httpStatusOf, parseHttpErrorBody } from "./http-error";
import type { TauriIpcError } from "./tauri-bridge-parts/ipc-helpers";

export type ErrorDomain = "turn" | "operation" | "connection";

export interface OperationErrorContext {
  /** Strictly required domain so operation/connection errors never fall into LLM turn rules. */
  domain: "operation" | "connection";
  /** Short Chinese action verb phrase, e.g. `"保存配置"`, `"导出备份"`, `"删除技能"`. */
  action?: string;
  /** Optional explicit fallback title when `action` is omitted. */
  fallbackTitle?: string;
  /** Optional explicit next-step guidance. */
  fallbackHint?: string;
}

export interface NormalizedOperationError {
  code?: string;
  status?: number;
  title: string;
  hint?: string;
  /** Sanitized raw technical text for collapsible diagnostic disclosure (never shown in OS notifications). */
  detail?: string;
  retryable: boolean;
  authExpired?: boolean;
}

const CJK_RE = /[\u4e00-\u9fff]/;
const AUTH_SESSION_EXPIRED_PREFIX_RE = /^AUTH_SESSION_EXPIRED:\s*/i;
const TECHNICAL_TAIL_RE =
  // copy-allow: detect raw HTTP wire prefixes so they never pass through as safe Chinese UI copy
  /(?:Traceback \(most recent call last\)|\n\s*at\s+\S+\s*\(|os error \d+|exit status:\s*\d+|\{"detail"\s*:|^HTTP\s+\d{3}\s*:|AUTH_SESSION_EXPIRED:)/i;

/** Strip the load-bearing wire marker `AUTH_SESSION_EXPIRED:` at display time while flagging expiry. */
export function stripAuthSessionExpiredPrefix(raw: string): { authExpired: boolean; text: string } {
  const trimmed = raw.trim();
  if (AUTH_SESSION_EXPIRED_PREFIX_RE.test(trimmed)) {
    return {
      authExpired: true,
      text: trimmed.replace(AUTH_SESSION_EXPIRED_PREFIX_RE, "").trim(),
    };
  }
  return { authExpired: false, text: trimmed };
}

/**
 * True only when `text` is already user-safe Chinese copy free of stack traces,
 * raw JSON envelopes, HTTP wire prefixes, and Rust/OS English error tails.
 */
export function isSafeChineseUserCopy(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || !CJK_RE.test(trimmed)) return false;
  if (TECHNICAL_TAIL_RE.test(trimmed)) return false;
  return true;
}

interface ExtractedErrorCarriers {
  httpStatus: number | null;
  httpDetail?: string;
  httpErrorCode?: string;
  ipcCode?: string;
  ipcRawDetail?: string;
  rpcCode?: number;
  rpcReason?: string;
  rpcDetail?: string;
  isAbort: boolean;
  isTimeout: boolean;
  isZod: boolean;
  rawMessage: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function extractErrorCarriers(error: unknown): ExtractedErrorCarriers {
  const isError = error instanceof Error;
  const rawMessage = isError
    ? error.message
    : typeof error === "string"
      ? error
      : isRecord(error) && typeof error.message === "string"
        ? error.message
        : String(error ?? "");

  const name = isError ? error.name : isRecord(error) && typeof error.name === "string" ? error.name : "";
  const isAbort = name === "AbortError" || rawMessage.trim() === "操作已取消。";
  const isZod =
    name === "ZodError" ||
    (isRecord(error) && error.name === "ZodError" && Array.isArray((error as { issues?: unknown }).issues));

  let httpStatus = httpStatusOf(error);
  let httpDetail: string | undefined;
  let httpErrorCode: string | undefined;
  if (error instanceof HttpError) {
    httpDetail = error.detail;
    httpErrorCode = error.errorCode;
  } else if (httpStatus !== null) {
    const colon = rawMessage.indexOf(":");
    if (colon !== -1) {
      const parsed = parseHttpErrorBody(rawMessage.slice(colon + 1));
      httpDetail = parsed.detail;
      httpErrorCode = parsed.errorCode;
    }
  }

  let ipcCode: string | undefined;
  let ipcRawDetail: string | undefined;
  let isTimeout = name === "TimeoutError";
  if (isRecord(error)) {
    const ipc = error as Partial<TauriIpcError>;
    if (typeof ipc.code === "string" && ipc.code.trim()) {
      ipcCode = ipc.code.trim();
    }
    if (isRecord(ipc.details)) {
      if (ipc.details.timeout === true) isTimeout = true;
      if (typeof ipc.details.raw === "string" && ipc.details.raw.trim()) {
        ipcRawDetail = ipc.details.raw.trim();
      }
    }
  }

  let rpcCode: number | undefined;
  let rpcReason: string | undefined;
  let rpcDetail: string | undefined;
  if (error instanceof GatewayRpcError || error instanceof JsonRpcGatewayError) {
    rpcCode = error.code;
    if (isRecord(error.data)) {
      if (typeof error.data.reason === "string") {
        rpcReason = error.data.reason;
      }
      if (typeof error.data.detail === "string" && error.data.detail.trim()) {
        rpcDetail = error.data.detail.trim();
      }
    }
  }

  if (httpStatus === 408 || httpStatus === 504) isTimeout = true;

  return {
    httpStatus,
    httpDetail,
    httpErrorCode,
    ipcCode,
    ipcRawDetail,
    rpcCode,
    rpcReason,
    rpcDetail,
    isAbort,
    isTimeout,
    isZod,
    rawMessage: rawMessage.trim(),
  };
}

const SNAKE_CODE_MESSAGES: Record<string, { title: string; hint?: string; retryable: boolean }> = {
  // Network proxy & software update codes
  proxy_invalid_config: {
    title: "网络代理配置已损坏",
    hint: "请前往「高级 → 引擎与连接 → 连接与访问」恢复默认代理设置。",
    retryable: false,
  },
  proxy_read_failed: {
    title: "读取网络代理配置失败",
    hint: "请检查数据目录读写权限后重试。",
    retryable: true,
  },
  proxy_client_unavailable: {
    title: "网络代理初始化失败",
    hint: "请检查代理地址和端口配置后重试。",
    retryable: true,
  },
  proxy_busy: {
    title: "网络代理正在更新中",
    hint: "请稍候片刻再重试。",
    retryable: true,
  },
  version_client_unavailable: {
    title: "更新检查网络组件初始化失败",
    hint: "请检查网络代理配置后重试。",
    retryable: true,
  },
  // Remote config refresh codes
  manifest_revision_rollback: {
    title: "云端配置版本校验未通过",
    hint: "已保留当前本地配置，请稍后重试。",
    retryable: true,
  },
  signed_required_module_fetch_failed: {
    title: "拉取服务商预设清单失败",
    hint: "已继续使用本地内置预设，请检查网络后重试。",
    retryable: true,
  },
  all_modules_fetch_failed: {
    title: "拉取云端配置失败",
    hint: "已继续使用本地内置预设，请稍后重试。",
    retryable: true,
  },
  remote_config_refresh_failed: {
    title: "刷新云端预设失败",
    hint: "已继续使用本地内置预设，请稍后重试。",
    retryable: true,
  },
  aborted_by_reset: {
    title: "配置刷新已重置",
    retryable: true,
  },
  // Canonical gateway refusal reasons
  runtime_draining: {
    title: "内核正在重启或切换中",
    hint: "请稍候几秒后重试。",
    retryable: true,
  },
  revision_conflict: {
    title: "数据刚刚在其他窗口被修改",
    hint: "请刷新页面获取最新状态后重试。",
    retryable: true,
  },
  stale_generation: {
    title: "当前连接状态已更新",
    hint: "请等待连接恢复后重试。",
    retryable: true,
  },
  generation_conflict: {
    title: "当前连接状态已更新",
    hint: "请等待连接恢复后重试。",
    retryable: true,
  },
  admission_conflict: {
    title: "请求正在处理中，请勿重复提交",
    retryable: true,
  },
  unknown_execution: {
    title: "对应的任务已结束或不存在",
    retryable: false,
  },
  unknown_delivery: {
    title: "该消息投递记录已失效",
    retryable: false,
  },
  route_mismatch: {
    title: "当前对话的模型设置已变化",
    hint: "请先确认当前模型后再试。",
    retryable: false,
  },
  profile_scope_mismatch: {
    title: "当前档案已切换，操作已取消",
    hint: "请刷新当前页面后重试。",
    retryable: false,
  },
  owner_unavailable: {
    title: "当前内核暂未接管此任务",
    hint: "请检查连接状态后重试。",
    retryable: true,
  },
  queue_full: {
    title: "待发送队列已满",
    hint: "请等待当前任务完成后再试。",
    retryable: true,
  },
  oneshot_busy: {
    title: "当前正在执行另一项操作",
    hint: "请稍候片刻再试。",
    retryable: true,
  },
  session_not_found: {
    title: "找不到该对话，可能已被删除或内核已重启",
    retryable: false,
  },
  model_resolution_failed: {
    title: "无法切换到所选模型",
    hint: "请前往「模型」或「订阅」检查服务商配置与 API 密钥。",
    retryable: false,
  },
};

function resolveModelResolutionHint(detail?: string): string {
  const text = (detail ?? "").trim();
  if (!text) {
    return "请前往「模型」或「订阅」检查服务商配置与 API 密钥。";
  }
  if (
    /not connected|no api key|has no credentials|missing api key|api key.{0,30}(?:missing|required|not configured)|needs a nous account or an api key|no login|credentials?.{0,30}(?:not configured|missing|unavailable)/i.test(
      text,
    )
  ) {
    return "该服务商尚未配置 API 密钥或完成登录授权，请前往「模型」或「订阅」完成配置。";
  }
  if (
    /unknown provider|provider.{0,50}not (?:found|configured|recognized)|(?:unable|failed) to resolve.{0,30}provider/i.test(
      text,
    )
  ) {
    return "找不到对应的服务商，请前往「模型」检查服务商配置或名称。";
  }
  if (/generation model|cannot be used for chat|not a chat model/i.test(text)) {
    return "所选模型不支持对话模式，请改选支持聊天的模型。";
  }
  if (/declared by multiple|ambiguous alias|matches multiple/i.test(text)) {
    return "所选模型匹配到多个服务商，请明确指定对应服务商后重试。";
  }
  if (/server isn't running|not running|turned off|connection refused|econnrefused/i.test(text)) {
    return "本地模型服务未启动或暂不可达，请确认服务已运行后重试。";
  }
  if (isSafeChineseUserCopy(text)) {
    return text;
  }
  return "请前往「模型」或「订阅」检查服务商配置与 API 密钥。";
}

const TRANSPORT_PHRASE_RULES: ReadonlyArray<{
  test: RegExp;
  title: string;
  hint?: string;
  retryable: boolean;
}> = [
  {
    test: /remote_config_mirror_timeout/i,
    title: "连接预设配置镜像超时",
    hint: "已继续使用本地内置预设，请检查网络或代理后重试。",
    retryable: true,
  },
  {
    test: /desktop ipc bridge unavailable/i,
    title: "桌面端本地通道尚未就绪",
    hint: "请稍候片刻或重启应用后重试。",
    retryable: true,
  },
  {
    test: /backend version mismatch/i,
    title: "桌面端与内核版本不匹配",
    hint: "请前往「高级 → 引擎与连接 → 内核管理」升级或重装内置内核。",
    retryable: false,
  },
  {
    test: /backend version unavailable/i,
    title: "暂无法连接内核校验版本",
    hint: "请确认内置内核或外部内核已正常启动后重试。",
    retryable: true,
  },
  {
    test: /(?:gateway|websocket) not connected|gateway link closed|websocket closed|websocket connection lost|connection closed|connection lost/i,
    title: "尚未连接到内核，正在重连",
    hint: "请等待连接恢复后重试。",
    retryable: true,
  },
  {
    test: /websocket connection failed/i,
    title: "无法连接到内核服务",
    hint: "请确认内核正常运行后重试。",
    retryable: true,
  },
  {
    test: /websocket heartbeat acknowledgement timed out|websocket stalled|gateway ipc timed out|websocket connection timeout|request timed out/i,
    title: "连接内核超时",
    hint: "请稍后重试，或检查内核运行状态。",
    retryable: true,
  },
  {
    test: /stale (?:session )?(?:generation|owner)|session owner changed|stale history cursor|stale outbox version/i,
    title: "当前对话或档案状态已更新",
    hint: "请刷新后重试。",
    retryable: true,
  },
  {
    test: /oversize gateway frame|malformed gateway frame|gateway frame gap|gateway poll cursor mismatch|gateway poll made no progress|repeated replay gaps|invalid (?:history|transcript) page|could not validate paged session snapshot/i,
    title: "与内核同步数据出现异常",
    hint: "请刷新对话或重新连接后重试。",
    retryable: true,
  },
  {
    test: /gateway send queue full/i,
    title: "当前发送队列已满",
    hint: "请稍候片刻再试。",
    retryable: true,
  },
  {
    test: /server request is no longer available|server request owner mismatch/i,
    title: "该确认请求已过期或已完成",
    retryable: false,
  },
  {
    test: /mutation refused|invalid (?:mutation|admission) receipt|missing branch receipt|outbox transaction aborted|session\.mutate retry exhausted|session resume refused/i,
    title: "当前操作未能提交到内核",
    hint: "请刷新对话后重试。",
    retryable: true,
  },
  {
    test: /database is locked|sqlite.*busy|session store is busy/i,
    title: "对话存储正忙",
    hint: "请稍等片刻后重试。",
    retryable: true,
  },
  {
    test: /failed to fetch|load failed|network ?error|econnrefused|econnreset|enotfound|ehostunreach/i,
    title: "网络连接失败",
    hint: "请检查内核运行状态、网络或代理设置后重试。",
    retryable: true,
  },
];

const REST_DETAIL_PHRASE_RULES: ReadonlyArray<{
  test: RegExp;
  reason: string;
  retryable: boolean;
}> = [
  { test: /already exists/i, reason: "同名项已存在，请更换名称后重试", retryable: false },
  { test: /not found or expired/i, reason: "操作会话不存在或已过期，请重新发起", retryable: true },
  { test: /not found/i, reason: "找不到目标项目，可能已被删除或移动", retryable: false },
  { test: /provided by plugin .* cannot be modified/i, reason: "该项由插件内置提供，无法直接修改", retryable: false },
  { test: /too many reveal requests/i, reason: "查看明文次数过于频繁，请稍后再试", retryable: true },
  { test: /too many .* oauth flows/i, reason: "同时进行的授权流程过多，请先完成或取消已有授权", retryable: true },
  { test: /oauth authentication required|no token found/i, reason: "尚未完成授权登录，请先授权后再试", retryable: false },
  { test: /oauth session profile mismatch/i, reason: "授权会话与当前档案不匹配，请重新发起授权", retryable: true },
  { test: /device code expired/i, reason: "授权验证码已过期，请重新发起登录", retryable: true },
  { test: /does not support device-code flow/i, reason: "该服务商暂不支持设备码登录方式", retryable: false },
  { test: /file too large|image is too large/i, reason: "文件体积超出上限，请压缩后再试", retryable: false },
  { test: /unsupported media type/i, reason: "不支持该文件或图片格式", retryable: false },
  { test: /access to sensitive files is not allowed/i, reason: "出于安全限制，不允许访问敏感系统文件", retryable: false },
  { test: /web access can only be changed from the hermes app on this computer/i, reason: "远程网页访问设置只能在宿主机桌面端本地修改", retryable: false },
  { test: /state\.db corrupt/i, reason: "本地会话数据库受损，请先导出诊断包备份数据", retryable: false },
  { test: /job is already running/i, reason: "该定时任务正在运行中，请稍后再试", retryable: true },
  { test: /base_url must include scheme and host/i, reason: "服务地址格式不正确，请包含 http:// 或 https:// 与主机名", retryable: false },
  { test: /permission denied|access denied/i, reason: "没有足够权限完成此操作", retryable: false },
  { test: /unknown method|method not found/i, reason: "当前连接的内核版本暂不支持此功能，请升级内核", retryable: false },
  { test: /working directory does not exist/i, reason: "所选工作目录不存在，请重新选择", retryable: false },
];

function statusSummary(status: number): { reason: string; retryable: boolean } {
  switch (status) {
    case 400:
    case 422:
      return { reason: "提交的内容或参数格式无效，请检查后重试", retryable: false };
    case 401:
      return { reason: "身份验证未通过或登录已过期，请重新登录", retryable: false };
    case 403:
      return { reason: "当前没有执行该操作的权限", retryable: false };
    case 404:
      return { reason: "找不到对应资源，或当前内核版本暂不支持此功能", retryable: false };
    case 405:
    case 501:
      return { reason: "当前内核版本暂不支持此功能，请升级内核后再试", retryable: false };
    case 408:
    case 504:
      return { reason: "请求超时，请检查网络或内核状态后重试", retryable: true };
    case 409:
      return { reason: "状态发生冲突，请刷新页面后重试", retryable: true };
    case 413:
      return { reason: "内容或文件体积超出限制", retryable: false };
    case 429:
      return { reason: "操作过于频繁，请稍候片刻再试", retryable: true };
    default:
      if (status >= 500) {
        return { reason: "服务暂时不可用，请稍后重试", retryable: true };
      }
      return { reason: "请求未能完成，请稍后重试", retryable: true };
  }
}

function withActionPrefix(action: string | undefined, reason: string): string {
  if (!action) return reason;
  const clean = action.trim().replace(/[：:。.!！]+$/, "");
  if (!clean) return reason;
  if (reason.startsWith(clean)) return reason;
  return `${clean}失败：${reason}`;
}

/** Localize remote-config internal refresh reasons into concise Chinese for UI status banners. */
export function localizeRemoteConfigReason(reason: string | undefined | null): string {
  const trimmed = (reason ?? "").trim();
  if (!trimmed) return "刷新云端预设失败，已继续使用本地内置预设。";
  const direct = SNAKE_CODE_MESSAGES[trimmed];
  if (direct) return direct.hint ? `${direct.title}，${direct.hint}` : direct.title;
  if (/^remote_config_mirror_timeout/i.test(trimmed)) {
    return "连接预设配置镜像超时，已继续使用本地内置预设。";
  }
  if (isSafeChineseUserCopy(trimmed)) return trimmed;
  return "刷新云端预设失败，已继续使用本地内置预设。";
}

/**
 * Normalize REST, Tauri IPC, Rust, and non-turn RPC failures into user-safe Chinese.
 *
 * Strictly separate from LLM turn-failure rules (`presentError` / `classifyTurnError`)
 * so a 404/500 on config save or file ops is never mislabelled as a model provider error.
 */
export function classifyOperationError(
  error: unknown,
  ctx: OperationErrorContext,
): NormalizedOperationError {
  const carriers = extractErrorCarriers(error);
  const { authExpired, text: strippedMessage } = stripAuthSessionExpiredPrefix(carriers.rawMessage);
  const rawDetail =
    carriers.ipcRawDetail || carriers.httpDetail || carriers.rpcDetail || strippedMessage || undefined;

  if (carriers.isAbort) {
    return { code: "aborted", title: "操作已取消", retryable: false };
  }

  if (authExpired || carriers.ipcCode === "auth_session_expired") {
    return {
      code: "auth_session_expired",
      title: "远程登录状态已过期，请重新登录",
      hint: "请前往「高级 → 引擎与连接 → 连接与访问」重新验证登录。",
      detail: rawDetail,
      retryable: false,
      authExpired: true,
    };
  }

  // 1. Direct snake_case code / RPC reason / IPC code lookup
  const codeCandidates = [
    carriers.rpcReason,
    carriers.httpErrorCode,
    carriers.ipcCode,
    strippedMessage,
  ].filter((c): c is string => typeof c === "string" && c.trim().length > 0);

  for (const candidate of codeCandidates) {
    const code = candidate.trim();
    const mapped = SNAKE_CODE_MESSAGES[code];
    if (mapped) {
      const hint =
        code === "model_resolution_failed"
          ? resolveModelResolutionHint(carriers.rpcDetail ?? carriers.httpDetail)
          : mapped.hint;
      return {
        code,
        status: carriers.httpStatus ?? undefined,
        title: ctx.action ? withActionPrefix(ctx.action, mapped.title) : mapped.title,
        hint,
        detail: rawDetail,
        retryable: mapped.retryable,
      };
    }
  }

  // 2. JSON-RPC method not found (-32601)
  if (carriers.rpcCode === -32601) {
    return {
      code: "method_not_found",
      title: withActionPrefix(ctx.action, "当前连接的内核版本暂不支持此功能"),
      hint: "请升级内置内核或更新外部内核后再试。",
      detail: rawDetail,
      retryable: false,
    };
  }

  // 3. Structured Tauri IPC codes when message itself is technical/unlocalized
  if (carriers.ipcCode) {
    if (carriers.ipcCode === "dashboard_unreachable") {
      return {
        code: carriers.ipcCode,
        title: withActionPrefix(ctx.action, "无法连接到内核服务"),
        hint: "请确认内置内核或外部内核正在运行。",
        detail: rawDetail,
        retryable: true,
      };
    }
    if (carriers.ipcCode === "proxy_error" && carriers.isTimeout) {
      return {
        code: "proxy_timeout",
        title: withActionPrefix(ctx.action, "请求超时"),
        hint: "请稍后重试，或检查网络与内核状态。",
        detail: rawDetail,
        retryable: true,
      };
    }
    if (isSafeChineseUserCopy(strippedMessage)) {
      return {
        code: carriers.ipcCode,
        title: strippedMessage,
        detail: carriers.ipcRawDetail,
        retryable: true,
      };
    }
  }

  // 4. Structured HTTP status + high-frequency Core REST detail mapping (never turn-provider rules)
  if (carriers.httpStatus !== null) {
    const detailText = carriers.httpDetail ?? "";
    if (detailText && isSafeChineseUserCopy(detailText)) {
      return {
        code: carriers.httpErrorCode ?? `http_${carriers.httpStatus}`,
        status: carriers.httpStatus,
        title: withActionPrefix(ctx.action, detailText),
        detail: rawDetail,
        retryable: carriers.httpStatus >= 500 || carriers.httpStatus === 429 || carriers.httpStatus === 408,
      };
    }
    for (const rule of REST_DETAIL_PHRASE_RULES) {
      if (detailText && rule.test.test(detailText)) {
        return {
          code: carriers.httpErrorCode ?? `http_${carriers.httpStatus}`,
          status: carriers.httpStatus,
          title: withActionPrefix(ctx.action, rule.reason),
          detail: rawDetail,
          retryable: rule.retryable,
        };
      }
    }
    const summary = statusSummary(carriers.httpStatus);
    return {
      code: carriers.httpErrorCode ?? `http_${carriers.httpStatus}`,
      status: carriers.httpStatus,
      title: withActionPrefix(ctx.action, summary.reason),
      detail: rawDetail,
      retryable: summary.retryable,
    };
  }

  // 5. Known client/transport/connection English error phrases
  for (const rule of TRANSPORT_PHRASE_RULES) {
    if (rule.test.test(strippedMessage)) {
      return {
        title: ctx.action ? withActionPrefix(ctx.action, rule.title) : rule.title,
        hint: rule.hint,
        detail: rawDetail,
        retryable: rule.retryable,
      };
    }
  }

  // 6. Zod schema mismatch
  if (carriers.isZod) {
    debugBus.push({
      type: "gateway",
      level: "error",
      summary: `${ctx.action ?? "请求"} 响应格式解析失败`,
      payload: { raw: strippedMessage },
    });
    return {
      code: "schema_mismatch",
      title: withActionPrefix(ctx.action, "返回数据格式不兼容"),
      hint: "请确认桌面端与内核均为匹配版本后重试。",
      detail: rawDetail,
      retryable: false,
    };
  }

  // 7. Generic timeout
  if (carriers.isTimeout) {
    return {
      code: "timeout",
      title: withActionPrefix(ctx.action, "请求超时"),
      hint: "请稍后重试。",
      detail: rawDetail,
      retryable: true,
    };
  }

  // 8. Pass through clean Chinese copy (no stack trace / raw JSON / OS English tails)
  if (isSafeChineseUserCopy(strippedMessage)) {
    return {
      title: strippedMessage,
      detail: carriers.ipcRawDetail,
      retryable: true,
    };
  }

  // 9. Fail closed to Chinese — never leak raw English sentences into primary UI
  if (rawDetail) {
    debugBus.push({
      type: ctx.domain === "connection" ? "gateway" : "rest",
      level: "error",
      summary: `${ctx.action ?? "操作"} 遇到未分类异常`,
      payload: { raw: rawDetail.slice(0, 600) },
    });
  }
  const fallbackTitle = ctx.action
    ? `${ctx.action.trim().replace(/[：:。.!！]+$/, "")}失败，请稍后重试`
    : (ctx.fallbackTitle ?? "操作失败，请稍后重试");
  return {
    title: fallbackTitle,
    hint: ctx.fallbackHint,
    detail: rawDetail,
    retryable: true,
  };
}

/** Convenience formatter returning a single clean Chinese sentence for toasts/inline alerts. */
export function formatOperationError(
  error: unknown,
  actionOrFallback?: string,
  domain: "operation" | "connection" = "operation",
): string {
  const isFallbackSentence = Boolean(actionOrFallback && /(?:失败|出错|无法)/.test(actionOrFallback));
  const normalized = classifyOperationError(error, {
    domain,
    action: actionOrFallback && !isFallbackSentence ? actionOrFallback : undefined,
    fallbackTitle: actionOrFallback && isFallbackSentence ? actionOrFallback : undefined,
  });
  return normalized.title;
}
