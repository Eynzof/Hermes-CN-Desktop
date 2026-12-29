import { redactSummary } from "@/lib/debug-redact";
import { GENERIC_ERROR_TITLE, presentError, type PresentErrorOptions } from "@/lib/error-presentation";
import { GatewayRpcError } from "@/lib/gateway-client";
import { humanizeGatewayError } from "@/lib/gateway-result";

/**
 * 成员回合失败 / 群暂停的原因码（Core `bots/failure_reasons.py` 与
 * `gateway/hosted_room_discussion.py`）翻成中文。没收录的原因码原样显示。
 */
const REASON_TEXT: Record<string, string> = {
  runtime_offline: "这个身份的运行环境不在线",
  queued_expired: "排队太久，已过期",
  delivery_timeout: "等待回复超时",
  agent_blocked: "被安全策略拦下",
  cancelled: "已取消",
  provider_auth_or_access: "模型服务鉴权失败，请检查 API Key",
  provider_quota_limit: "模型服务额度或余额不足",
  provider_rate_limit: "模型服务限流，请稍后再试",
  provider_server_error: "模型服务出错",
  context_overflow: "上下文太长，超出模型上限",
  missing_config: "这个身份还没配置模型",
  model_unavailable: "模型不可用",
  target_scope_unresolved: "读不到这个身份的配置",
  unknown: "未知错误",
  member_unavailable: "成员没有回应",
  silent_round: "大家都没有新的补充",
  max_rounds: "讨论轮数到上限",
  max_messages: "发言条数到上限",
  stopped: "已停止",
  user_stop: "你停止了讨论",
  // 内核 cn.5 起这一轮会先排队等 TA 启动好，最多等 2 分钟；还没好才算失败。
  runtime_draining: "TA 一直没启动好，稍后再发一次",
  // 内核 cn.5：群聊服务接管这个群时 TA 正在回答，这一轮的结果不确定，不会自动重跑。
  handoff_interrupted: "群聊服务接管这个群时 TA 正在回答，结果不确定",
  // 内核 cn.5：这条消息所在的讨论读不了前面的聊天记录，内核把它结束了。
  history_unreadable: "接不上前面的聊天记录",
};

/** 只翻收录了的原因码；没收录的返回空串（不把英文报错原样显示出来）。 */
export function knownReasonText(reason: unknown): string {
  return typeof reason === "string" ? (REASON_TEXT[reason.trim()] ?? "") : "";
}

/**
 * 内核 cn.4 接不上「群聊服务接管这个群之前」开始的话题（`message.member authority epoch does
 * not match the room`）：独立后端建的群在网关起来后移交给网关，epoch 变大，旧话题里的事件
 * 就过不了校验。
 */
/** 重试时内核说已经没有要重试的了（群已经不卡了）。 */
export function isNothingToRetry(error: unknown): boolean {
  const text = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  return /no retryable room task/i.test(text);
}

export function isHandoffMismatch(error: unknown): boolean {
  return typeof error === "string" && /authority epoch does not match/i.test(error);
}

export function groupReasonText(reason: unknown): string {
  if (typeof reason !== "string" || !reason.trim()) return "";
  return REASON_TEXT[reason.trim()] ?? reason.trim();
}

const MAX_GROUP_REASON_LENGTH = 220;

const FREE_TIER_REFUSAL_RE =
  /free tier|insufficient[_ ](?:balance|quota|credit)|credit balance|余额不足|额度不足/i;
const CORE_MODEL_UNAVAILABLE_RE =
  /\bmodel\s+['"`]([^'"`\n]+)['"`]\s+is(?:n't| not)\s+available(?:\s+on\s+([^.\n]+?))?(?=\s*(?:\.|$|\n))/i;
const QUOTED_MODEL_UNAVAILABLE_RE =
  /^['"`]([^'"`\n]+)['"`]\s+is(?:n't| not)\s+available(?:\s+on\s+([^.\n]+?))?(?=\s*(?:\.|$|\n))/i;
const PROVIDER_MODEL_UNAVAILABLE_RE =
  /(?:\bthe\s+)?\bmodel\s+['"`]([^'"`\n]+)['"`]\s+(?:is\s+not\s+(?:loaded|available|found)|does\s+not\s+exist|not\s+found|was\s+not\s+found)/i;
const BOILERPLATE_UNAVAILABLE_RE =
  /^(?:model\s+)?['"`][^'"`\n]+['"`]\s+is(?:n't| not)\s+available(?:\s+on\s+[^.\n]+)?\.?$/i;

const PROVIDER_DETAIL_SPLIT_RE = /(?:(?:\r?\n)+|\.\s+)(?:Provider said|Details)\s*:\s*/i;
const LEADING_PROVIDER_LABEL_RE = /^(?:Provider said|Details)\s*:\s*/i;

const CLI_GUIDANCE_PATTERNS: ReadonlyArray<RegExp> = [
  /\s*Pick (?:a different|another)(?: model)? with \/model(?:\s*\([^)]*\))?(?:,\s*or check the details in `[^`]+`)?\.?/gi,
  /\s*Run (?:\/model|`hermes [^`]+`)[^.\n]*\.?/gi,
  /\s*(?:Start a clean session with \/new|Switch models with \/model|Send \/retry)[^.\n]*\.?/gi,
  /\s*To avoid this in future,\s*add a backup provider with `hermes [^`]+`\.?/gi,
  /\s*Update it in Settings[^.\n]*`hermes [^`]+`[^.\n]*\.?/gi,
  /\s*Sign in again:\s*`[^`]+`\.?/gi,
  /,?\s*or (?:switch|try|run|use|pick|check)[^.\n]*(?:\/model|\/new|\/compress|\/retry|`hermes [^`]+`|logs\/agent\.log)[^.\n]*\.?/gi,
  /,?\s*or\s+\/model\s+to\s+switch\.?/gi,
];

function isUnknownSentinel(value: string): boolean {
  return value.toLowerCase() === "unknown";
}

function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function stripTrailingChinesePeriod(text: string): string {
  return text.replace(/。+$/, "");
}

function truncateGroupReason(text: string, max = MAX_GROUP_REASON_LENGTH): string {
  const singleLine = collapseWhitespace(text);
  const chars = Array.from(singleLine);
  if (chars.length <= max) return singleLine;
  return `${chars.slice(0, max - 1).join("").trimEnd()}…`;
}

function splitProviderDetail(text: string): { lead: string; providerDetail: string } {
  const match = PROVIDER_DETAIL_SPLIT_RE.exec(text);
  if (match) {
    return {
      lead: text.slice(0, match.index).trim(),
      providerDetail: text.slice(match.index + match[0].length).trim(),
    };
  }
  if (LEADING_PROVIDER_LABEL_RE.test(text)) {
    return {
      lead: "",
      providerDetail: text.replace(LEADING_PROVIDER_LABEL_RE, "").trim(),
    };
  }
  return { lead: text.trim(), providerDetail: "" };
}

function stripCliGuidance(text: string): string {
  let cleaned = text;
  for (const pattern of CLI_GUIDANCE_PATTERNS) {
    cleaned = cleaned.replace(pattern, "");
  }
  return collapseWhitespace(cleaned);
}

const MODEL_CONFIG_FAILURE_REASON_CODES = new Set([
  "missing_config", "model_unavailable", "provider_auth_or_access",
  "provider_quota_limit", "provider_rate_limit", "provider_server_error", "context_overflow",
]);

const NON_MODEL_FAILURE_REASON_CODES = new Set([
  "cancelled", "user_stop", "stopped", "max_rounds", "max_messages", "silent_round",
  "queued_expired", "delivery_timeout", "runtime_offline", "runtime_draining",
  "handoff_interrupted", "history_unreadable", "agent_blocked", "member_unavailable",
]);

const TLS_OR_CERT_ERROR_RE =
  /\b(?:ssl_cert_verification|certificate_verify_failed|self[_ -]?signed certificate|unable to verify the first certificate|unable to get local issuer certificate|tls handshake|ssl[_ ]?error)\b|cert(?:ificate)?[^\n]{0,40}expired|证书校验失败/i;

const NON_MODEL_CONTEXT_RE =
  /\b(?:approval|approved|policy|sandbox|attachment|file|path|directory|filesystem|permission denied)\b|审批|附件|安全策略|权限不足/i;

const DIRECT_MODEL_CONFIG_ERROR_RE =
  /\bmodel\b[^\n]{0,160}\b(?:is(?:n't| not)\s+(?:loaded|available|found|supported|valid)|does\s+not\s+exist|not\s+found|not\s+loaded|unavailable|deprecated|invalid)\b|\b(?:model[_ ]not[_ ]found|unknown\s+model|invalid\s+model|no\s+such\s+model|currently\s+serving|missing[_ ]config|invalid[_ ]api[_ ]key|incorrect\s+api\s+key|missing\s+api\s+key|no\s+api\s+key(?:\s+configured)?|api\s+key\s+not\s+valid|launch_credentials_unavailable|unsupported_country_region_territory|rate[_ ]?limit(?:ed|_exceeded)?|too\s+many\s+requests|quota\s+exceeded|insufficient[_ ](?:balance|quota|credit)|credit\s+balance|payment\s+required|invalid\s+provider|unknown\s+provider|provider\s+not\s+configured|invalid\s+endpoint|declared\s+by\s+multiple\s+configured\s+providers|does\s+not\s+support\s+(?:tools|function\s+calling|images|vision|multimodal|reasoning))\b|模型[^。\n]{0,40}(?:不可用|不存在|未加载|无效|未配置|还没配置|不支持)|鉴权失败|密钥无效|拒绝了\s*API\s*Key|尚未配置模型服务|余额不足|额度不足|欠费|限流|请求过于频繁|模型配置|当前模型不支持/i;

const HTTP_AUTH_OR_QUOTA_RE =
  /\bhttp\s*(?:401|402|429)\b|\b(?:401\s+unauthori[sz]ed|402\s+payment\s+required|429\s+too\s+many\s+requests)\b/i;

const CONTEXTUAL_HTTP_OR_AUTH_RE =
  /\b(?:http\s*)?(?:403|404)\b|\b(?:unauthori[sz]ed|forbidden|authentication\s*(?:failed|error)|access\s+denied)\b/i;

const MODEL_ENDPOINT_CONTEXT_RE =
  /\b(?:model|provider|api|key|token|credential|auth|endpoint|base[_ ]?url|region|territory|chat\/completions|responses|openai|anthropic|claude|gemini|deepseek|ollama|vllm|lmstudio|openrouter)\b|模型|服务商|接口|地区|账号/i;

/** 判断成员回合失败是否由模型 / 鉴权 / 限流 / 端点等模型配置问题引起，复用 H191 模型不可用规则并排除附件 404、审批拒绝与 TLS 错误。 */
export function isModelConfigFailure(reasonCode?: string, errorText?: string): boolean {
  const code = (reasonCode ?? "").trim().toLowerCase();
  if (code) {
    if (MODEL_CONFIG_FAILURE_REASON_CODES.has(code)) return true;
    if (NON_MODEL_FAILURE_REASON_CODES.has(code)) return false;
  }
  const text = (errorText ?? "").trim();
  if (!text || TLS_OR_CERT_ERROR_RE.test(text)) return false;
  if (
    CORE_MODEL_UNAVAILABLE_RE.test(text) ||
    QUOTED_MODEL_UNAVAILABLE_RE.test(text) ||
    PROVIDER_MODEL_UNAVAILABLE_RE.test(text) ||
    DIRECT_MODEL_CONFIG_ERROR_RE.test(text)
  ) {
    return true;
  }
  if (NON_MODEL_CONTEXT_RE.test(text)) return false;
  if (HTTP_AUTH_OR_QUOTA_RE.test(text)) return true;
  const stripped = text.replace(LEADING_PROVIDER_LABEL_RE, "");
  return CONTEXTUAL_HTTP_OR_AUTH_RE.test(stripped) && MODEL_ENDPOINT_CONTEXT_RE.test(stripped);
}

function extractUnavailableModel(text: string): { model: string; provider?: string } | null {
  if (FREE_TIER_REFUSAL_RE.test(text)) return null;
  for (const pattern of [CORE_MODEL_UNAVAILABLE_RE, QUOTED_MODEL_UNAVAILABLE_RE]) {
    const match = pattern.exec(text);
    if (match?.[1]) {
      return {
        model: match[1].trim(),
        provider: match[2]?.trim() || undefined,
      };
    }
  }
  const providerMatch = PROVIDER_MODEL_UNAVAILABLE_RE.exec(text);
  if (providerMatch?.[1]) {
    return { model: providerMatch[1].trim() };
  }
  return null;
}

/**
 * 将群聊事件里的原始错误文本脱敏、清理不适用于桌面端的 CLI 文案，并翻译成
 * 适合单行 notice 胶囊展示的简明中文主因与关键上下文。
 */
export function formatGroupErrorReason(
  raw: unknown,
  options?: PresentErrorOptions,
): string {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim();
  if (!trimmed || isUnknownSentinel(trimmed)) return "";

  const known = knownReasonText(trimmed);
  if (known) return known;

  const redacted = redactSummary(trimmed);
  for (const [pattern, text] of ERROR_PATTERNS) {
    if (pattern.test(redacted)) {
      return truncateGroupReason(stripTrailingChinesePeriod(text));
    }
  }

  const { lead, providerDetail } = splitProviderDetail(redacted);
  const cleanLead = stripCliGuidance(lead);
  const cleanProvider = stripCliGuidance(providerDetail);
  const detail = cleanProvider || cleanLead || collapseWhitespace(redacted);

  const unavailable = extractUnavailableModel(redacted);
  if (unavailable) {
    const head = `模型 '${unavailable.model}' 不可用`;
    if (cleanProvider) {
      return truncateGroupReason(`${head}：${cleanProvider}`);
    }
    if (cleanLead && !BOILERPLATE_UNAVAILABLE_RE.test(cleanLead)) {
      return truncateGroupReason(`${head}：${cleanLead}`);
    }
    if (unavailable.provider) {
      return truncateGroupReason(`${head}（${collapseWhitespace(unavailable.provider)}）`);
    }
    return truncateGroupReason(head);
  }

  const presented = presentError(redacted, options);
  if (presented.action?.kind === "open_macos_local_network_settings") {
    return truncateGroupReason(`${presented.title}：${stripTrailingChinesePeriod(presented.hint)}`);
  }
  if (presented.title !== GENERIC_ERROR_TITLE) {
    if (detail && detail !== presented.title) {
      return truncateGroupReason(`${presented.title}：${detail}`);
    }
    return truncateGroupReason(presented.title);
  }

  return truncateGroupReason(detail);
}

/**
 * 解析群聊事件（turn.failed / turn.deferred / member.unavailable 等）的展示原因：
 * - 已知且非 `unknown` 的 `reason_code` 直接按词表翻译；
 * - `reason_code` 为空或 `unknown` 时，优先从 `reason` / `error` 提取并翻译真实错误，
 *   绝不让 `"未知错误"` 覆盖非空错误文本；
 * - 仅在没有更具体错误文本时才回退到 `"未知错误"`。
 */
export function resolveGroupEventReason(
  payload: Record<string, unknown>,
  options?: PresentErrorOptions,
): string {
  const code = typeof payload.reason_code === "string" ? payload.reason_code.trim() : "";
  if (code && !isUnknownSentinel(code)) return groupReasonText(code);

  const rawReason = typeof payload.reason === "string" ? payload.reason.trim() : "";
  if (rawReason && !isUnknownSentinel(rawReason)) {
    return knownReasonText(rawReason) || formatGroupErrorReason(rawReason, options);
  }

  const rawError = typeof payload.error === "string" ? payload.error.trim() : "";
  if (rawError && !isUnknownSentinel(rawError)) {
    return knownReasonText(rawError) || formatGroupErrorReason(rawError, options);
  }

  return (
    groupReasonText(isUnknownSentinel(code) ? "unknown" : code) ||
    groupReasonText(isUnknownSentinel(rawReason) ? "unknown" : rawReason) ||
    groupReasonText(isUnknownSentinel(rawError) ? "unknown" : rawError)
  );
}

/** 内核常见的英文报错，换成用户看得懂的中文。 */
const ERROR_PATTERNS: ReadonlyArray<[RegExp, string]> = [
  [/group chat worker is unavailable|hosted room driver is unavailable/i, "群聊服务没有运行，请重启 Hermes 后再试。"],
  [/this group chat turn exceeded its configured time limit/i, "本轮群聊回复超过设定时限，已自动停止。"],
  [/the member could not be reached.*retry disband/i, "暂时无法联系该成员，请待其在线后重试解散群聊。"],
  [/members must contain between/i, "一个群需要 2～6 个成员。"],
  [/is not local to this gateway|profile '.*' is unavailable/i, "有成员身份不在这台电脑上，可能已被删除。"],
  [/member handles must be unique/i, "成员名字重复了。"],
  [/room is disbanded/i, "这个群已经解散。"],
  [/hosted room not found/i, "找不到这个群，可能已经解散了。"],
  [/only the hermes gateway that owns this group chat can discard/i, "这个群由本机直接托管，不能丢弃，请用「重试」。"],
  [/room approval is no longer pending/i, "这条审批已经结束了（可能已超时或被停止）。"],
  [/user payload must contain text/i, "消息不能为空。"],
  [/user payload text must be a bounded string/i, "消息太长了。"],
  [/managed by another gateway/i, "这个群由另一个 Hermes 网关管理，这里不能修改。"],
  [/already used every continue/i, "这轮讨论的「继续」次数已经用完了。"],
  [/discussion is not paused/i, "这轮讨论已经不在暂停状态。"],
  [/room kept changing/i, "群里刚有新动静，请再点一次「继续」。"],
  [/no retryable room task/i, "这条任务已经不需要重试了。"],
  [/expected_revision|revision mismatch|stale revision/i, "群信息刚被别处修改过，请刷新后再试。"],
];

/** 内核说这个群不存在（`groups.state` 不返回已解散的群，解散后也是这个错误）。 */
export function isGroupNotFound(error: unknown): boolean {
  if (!error) return false;
  if (error instanceof GatewayRpcError && error.code === 4114) return true;
  return /hosted room not found/i.test(error instanceof Error ? error.message : String(error));
}

/** 内核不认识 `groups.*` 方法：内核太旧，不支持群聊。其他错误（连不上、超时）不算。 */
export function isGroupsUnsupported(error: unknown): boolean {
  if (!error) return false;
  if (error instanceof GatewayRpcError && error.code === -32601) return true;
  return /unknown method|method not found/i.test(error instanceof Error ? error.message : String(error));
}

export function groupErrorText(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error ?? "");
  for (const [pattern, text] of ERROR_PATTERNS) {
    if (pattern.test(raw)) return text;
  }
  return humanizeGatewayError(error);
}

export const ROUTING_LABELS: Record<"everyone" | "lead" | "auto", { title: string; hint: string }> = {
  lead: {
    title: "组长统筹",
    hint: "未 @ 人时先由组长拆解并指派给相关成员回答，适合评审与决策。",
  },
  auto: {
    title: "智能分配",
    hint: "未 @ 人时由辅助模型自动挑选最匹配的成员回应，适合日常多专家问答。",
  },
  everyone: {
    title: "全员轮流",
    hint: "未 @ 人时所有成员依次发表意见并互相补充，适合头脑风暴与并行调研。",
  },
};
