// P0-3 / P0-04 / H247 1.8：把内核 / 模型服务的原始错误翻译成用户能照着做的中文，
// 并为每类常见异常提供无死胡同的一键出口（最多 1 个主实心按钮 + 1 个次要文字链接）。
// 原文不丢：放在「详情」里，方便反馈问题。
import { stripAuthSessionExpiredPrefix } from "./error-normalizer";
import {
  isMacOsLocalNetworkChatError,
  MACOS_LOCAL_NETWORK_CHAT_HINT,
  MACOS_LOCAL_NETWORK_CHAT_TITLE,
  MACOS_LOCAL_NETWORK_SETTINGS_URL,
} from "./local-network-hint";
import type { HostOS } from "./runtime";

export const GENERIC_ERROR_TITLE = "这次回复出错了";

export type ErrorPresentationAction =
  | { kind: "open_macos_local_network_settings"; label: string; url: string }
  | { kind: "open_external"; label: string; url: string }
  | { kind: "navigate"; label: string; to: string }
  | { kind: "compress_session"; label: string; command: "/compress" }
  | { kind: "retry"; label: string };

export interface ErrorPresentation {
  /** 稳定错误签名，用于连续同类报错折叠（×N）。 */
  signature: string;
  /** 一句话：发生了什么。 */
  title: string;
  /** 下一步该怎么做。 */
  hint: string;
  /** 原始错误文本（与 title 不同时才有）。 */
  detail?: string;
  /** 重试有没有意义（配置类错误重试也没用）。 */
  retryable: boolean;
  /** 可选主引导动作（例如前往模型设置、压缩上下文或打开 macOS 本地网络设置）。 */
  action?: ErrorPresentationAction;
  /** 可选次要文字链接出口（确保主按钮不超过 1 个且无死胡同）。 */
  secondaryAction?: ErrorPresentationAction;
}

export interface PresentErrorOptions {
  os?: HostOS;
  isDesktop?: boolean;
  baseUrl?: string | null;
  /** Optional Core structured `failure_reason` key (dispatched before text regexes). */
  failureReason?: string | null;
}

interface Rule {
  id: string;
  test: RegExp;
  title: string;
  hint: string;
  retryable: boolean;
  action?: ErrorPresentationAction;
  secondaryAction?: ErrorPresentationAction;
}

const RULES: Rule[] = [
  {
    id: "repetition_loop",
    test: /repetition loop|response stopped\s*[—–-]\s*repetition detected|repetition detected/i,
    title: "模型输出陷入重复循环，已自动停止",
    hint: "可以重新发送消息，或切换模型后重试。",
    retryable: true,
    secondaryAction: { kind: "navigate", label: "前往模型设置", to: "/models" },
  },
  {
    id: "thinking_budget_exhausted",
    test: /thinking budget exhausted|exhausted its thinking budget/i,
    title: "模型思考额度已耗尽",
    hint: "本轮思考消耗了全部输出上限，未能输出正文。可以重试、调低思考深度或切换模型。",
    retryable: true,
    secondaryAction: { kind: "navigate", label: "前往模型设置", to: "/models" },
  },
  {
    id: "ambiguous_provider_model",
    test: /declared by multiple configured providers/i,
    title: "这个模型在多个服务商下都有配置",
    hint: "内核无法确定该用哪一个。请在输入框的模型选择里明确选一个服务商，再重新发送。",
    retryable: false,
    action: { kind: "navigate", label: "检查模型配置", to: "/models" },
  },
  {
    id: "missing_credentials",
    // Match Core zh.yaml:715 (`no_credentials`) and zh.yaml:717 (`launch_credentials_unavailable`)
    // BEFORE `network_connection_failed` so missing-key prompts route to `/models` instead of `/connection`.
    test: /no api key configured|missing api key|launch_credentials_unavailable|请使用\s*\/login\s*重新登录|无法再使用它开始时的\s*API\s*密钥|缺少.*API\s*密钥/i,
    title: "尚未配置模型服务的访问凭证",
    hint: "请前往「配置 → 模型」填写该服务商的 API Key，或在「账号订阅」重新登录订阅账号后再试。",
    retryable: false,
    action: { kind: "navigate", label: "配置 API Key", to: "/models" },
    secondaryAction: { kind: "navigate", label: "账号订阅", to: "/subscriptions" },
  },
  {
    id: "content_policy",
    test: /content[_ ]policy|content[_ ]filter|safety[_ ]?filter|guardrail|data_inspection_failed|data_policy_denied|provider_policy_blocked|output.*blocked|input.*blocked|moderation|refused by.*safety|inappropriate content|敏感内容|安全过滤|内容审查/i,
    title: "请求或回复触发了安全内容审查",
    hint: "模型服务的安全策略拦截了本次内容。请调整提问表述后重试，或切换其他模型。",
    retryable: false,
    action: { kind: "navigate", label: "切换模型设置", to: "/models" },
  },
  {
    id: "insufficient_balance",
    test: /(?:^|(?:http(?:\s+status)?|status(?:\s+code)?|error\s+code|code)\s*[:=]?\s*)402\b|insufficient[_ ](balance|quota|credit)|credit balance is too low|spend limit|plan limit|free tier|exceeded your current quota|余额不足|余额或配额已用尽|欠费|额度不足|用量上限|payment required/i,
    title: "模型服务的余额或额度不足",
    hint: "请充值、调整订阅套餐额度，或切换其他模型后重新发送。",
    retryable: false,
    action: { kind: "navigate", label: "查看账号订阅", to: "/subscriptions" },
    secondaryAction: { kind: "navigate", label: "切换其他模型", to: "/models" },
  },
  {
    id: "invalid_api_key",
    test: /(?:^|(?:http(?:\s+status)?|status(?:\s+code)?|error\s+code|code)\s*[:=]?\s*)401\b|unauthori[sz]ed|invalid[_ ]api[_ ]key|incorrect api key|authentication (?:failed|error|required)|api key not valid|登录已过期，或\s*API\s*密钥有误|鉴权失败|密钥无效/i,
    title: "模型服务拒绝了 API Key",
    hint: "请前往「配置 → 模型」检查该服务商的 API Key 是否正确、是否过期。",
    retryable: false,
    action: { kind: "navigate", label: "检查 API Key", to: "/models" },
    secondaryAction: { kind: "navigate", label: "账号订阅", to: "/subscriptions" },
  },
  {
    id: "forbidden_region",
    test: /(?:^|(?:http(?:\s+status)?|status(?:\s+code)?|error\s+code|code)\s*[:=]?\s*)403\b|unsupported_country_region_territory|country, region, or territory not supported|region.*not supported|geo[- ]?block|firewall|cdn.*block|access denied|地区不支持|无权访问/i,
    title: "当前账号或所在地区无权访问该模型服务",
    hint: "请检查账号权限、模型白名单，或切换网络代理节点后重试。",
    retryable: false,
    action: { kind: "navigate", label: "检查连接与代理", to: "/connection" },
    secondaryAction: { kind: "navigate", label: "切换其他模型", to: "/models" },
  },
  {
    id: "ssl_cert_error",
    test: /ssl_cert_verification|certificate_verify_failed|self[_ ]signed certificate|unable to verify the first certificate|unable to get local issuer certificate|tls handshake|cert.*expired|ssl.*error|证书校验失败/i,
    title: "网络代理或 SSL 证书校验失败",
    hint: "请检查系统代理、VPN 或防火墙的 HTTPS 证书配置，调整后重试。",
    retryable: true,
    secondaryAction: { kind: "navigate", label: "检查连接与代理", to: "/connection" },
  },
  {
    id: "unsupported_capability",
    test: /does not support (?:tools|function calling|images|vision|multimodal|reasoning|system)|image input.*not supported|vision.*not supported|tool[s]? (?:use|calling).*not supported/i,
    title: "当前模型不支持本次请求的能力",
    hint: "例如该模型不支持图片输入或工具调用。请移除不兼容的附件，或切换支持该能力的模型后重试。",
    retryable: false,
    action: { kind: "navigate", label: "切换模型设置", to: "/models" },
  },
  {
    id: "invalid_request_format",
    test: /role alternation|roles must alternate|invalid_request_error|malformed request|(?:^|(?:http(?:\s+status)?|status(?:\s+code)?|error\s+code|code)\s*[:=]?\s*)400\b.*bad request/i,
    title: "请求格式不被当前模型接受",
    hint: "可能由于对话消息顺序或参数不兼容导致。可以执行 /compress 压缩上下文，或新开一个会话后重试。",
    retryable: false,
    action: { kind: "compress_session", label: "压缩上下文 (/compress)", command: "/compress" },
    secondaryAction: { kind: "navigate", label: "新开对话", to: "/new" },
  },
  {
    id: "session_busy",
    test: /session busy|already running a turn|gateway is running a turn in this chat/i,
    title: "当前会话正在处理上一条消息",
    hint: "请等待当前回复完成，或先点击停止后再发送。",
    retryable: true,
    secondaryAction: { kind: "navigate", label: "查看运行状态", to: "/health" },
  },
  {
    id: "session_store_corrupt",
    test: /session store is corrupt|database disk image is malformed/i,
    title: "会话数据库文件受损",
    hint: "请先导出诊断包备份本地数据目录，再新建会话或排查磁盘状态。",
    retryable: false,
    action: { kind: "navigate", label: "导出诊断包", to: "/debug" },
    secondaryAction: { kind: "navigate", label: "新开对话", to: "/new" },
  },
  {
    id: "session_store_busy",
    test: /session store is busy|database is locked|sqlite.*busy/i,
    title: "会话存储正忙",
    hint: "另一个操作正在写入会话记录，稍等片刻后重试即可。",
    retryable: true,
    secondaryAction: { kind: "navigate", label: "查看诊断", to: "/debug" },
  },
  {
    id: "storage_unavailable",
    test: /session storage is unavailable|会话存储暂时不可用|no space left on device|disk full/i,
    title: "无法写入会话存储",
    hint: "请检查磁盘剩余空间与数据目录读写权限后重试。",
    retryable: false,
    action: { kind: "navigate", label: "打开高级诊断", to: "/debug" },
  },
  {
    id: "rate_limit",
    test: /(?:^|(?:http(?:\s+status)?|status(?:\s+code)?|error\s+code|code)\s*[:=]?\s*)429\b|rate[_ ]?limit|too many requests|quota exceeded|请求过于频繁|限流/i,
    title: "请求太频繁，被模型服务限流了",
    hint: "稍等一会儿再重试，或者换一个模型。",
    retryable: true,
    secondaryAction: { kind: "navigate", label: "配置回退模型链", to: "/models" },
  },
  {
    id: "context_length_exceeded",
    // Includes Core zh.yaml:692 (`context_overflow`: "这段对话已经太长，我无法一次读完")
    test: /context[_ ]length|maximum context|context window|too many tokens|prompt is too long|这段对话已经太长|无法一次读完|上下文.*(超|过长|已满)/i,
    title: "对话超出了模型的上下文长度",
    hint: "可以用 /compress 压缩上下文后重试，或者新开一个会话。",
    retryable: false,
    action: { kind: "compress_session", label: "压缩上下文 (/compress)", command: "/compress" },
    secondaryAction: { kind: "navigate", label: "新开对话", to: "/new" },
  },
  {
    id: "model_not_found",
    test: /(?:^|(?:http(?:\s+status)?|status(?:\s+code)?|error\s+code|code)\s*[:=]?\s*)404\b|model[_ ]not[_ ]found|unknown model|no such model|模型不存在|\bmodel\b[^.\n]{0,120}\b(?:does not exist|is(?:n't| not)\s+(?:available|loaded))\b|['"`][^'"`\n]{1,160}['"`]\s+is(?:n't| not)\s+available\s+on\b|\bis not loaded\b/i,
    title: "找不到这个模型",
    hint: "检查模型名称是否正确，或在模型选择里换一个。",
    retryable: false,
    action: { kind: "navigate", label: "前往模型设置", to: "/models" },
  },
  {
    id: "empty_or_truncated_stream",
    test: /empty response|model returned empty|no choices|stream_max_lifetime|closed the stream|unexpected eof|prematurely closed|response was truncated|output truncated/i,
    title: "模型返回为空或响应流提前中断",
    hint: "可以直接重试；如果反复出现，建议拆分任务或切换其他模型。",
    retryable: true,
    secondaryAction: { kind: "navigate", label: "切换模型设置", to: "/models" },
  },
  {
    id: "turn_inactivity_timeout",
    test: /turn timed out after \d+s of inactivity/i,
    title: "本轮回复长时间无进展，已自动超时停止",
    hint: "可以直接重试；若任务耗时较长，建议拆分为更小的步骤。",
    retryable: true,
    secondaryAction: { kind: "navigate", label: "查看运行状态", to: "/health" },
  },
  {
    id: "request_timeout",
    test: /timed? ?out|timeout|deadline exceeded|超时/i,
    title: "模型响应超时",
    hint: "可以直接重试；如果反复超时，检查网络和代理，或换一个更快的模型。",
    retryable: true,
    secondaryAction: { kind: "navigate", label: "检查连接与代理", to: "/connection" },
  },
  {
    id: "network_connection_failed",
    test: /econnrefused|econnreset|enotfound|ehostunreach|no route to host|errno\s*65\b|os error 65\b|connection (refused|reset|error|aborted)|network error|networkerror|failed to fetch|getaddrinfo|连接失败|无法连接/i,
    title: "连不上模型服务",
    hint: "检查网络、代理设置和服务地址，然后重试。",
    retryable: true,
    secondaryAction: { kind: "navigate", label: "检查连接与代理", to: "/connection" },
  },
  {
    id: "server_unavailable",
    // Context-anchored 5xx matcher: avoids false positives on prose like "max 512 tokens" or "port 5000".
    test: /(?:^|(?:http(?:\s+status)?|status(?:\s+code)?|error\s+code|code)\s*[:=]?\s*)5\d\d\b|overloaded|暂时过载|bad gateway|service unavailable|internal server error|server error|服务不可用/i,
    title: "模型服务暂时不可用",
    hint: "通常是服务商那边临时故障，稍后重试即可。",
    retryable: true,
    secondaryAction: { kind: "navigate", label: "配置回退模型链", to: "/models" },
  },
  {
    id: "gateway_disconnected",
    test: /^连接已断开$|(?:gateway|websocket).*(?:disconnect|clos|not connected|connection failed)|gateway link closed/i,
    title: "与内核的连接断开了",
    hint: "连接恢复后可以重试这条消息。",
    retryable: true,
    secondaryAction: { kind: "navigate", label: "查看内核状态", to: "/health" },
  },
];

const FAILURE_REASON_TO_RULE_ID: Record<string, string> = {
  repetition_loop: "repetition_loop",
  thinking_budget_exhausted: "thinking_budget_exhausted",
  no_credentials: "missing_credentials",
  launch_credentials_unavailable: "missing_credentials",
  content_policy: "content_policy",
  data_policy_denied: "content_policy",
  provider_policy_blocked: "content_policy",
  guardrail_blocked: "content_policy",
  quota_exceeded: "insufficient_balance",
  usage_limit: "insufficient_balance",
  usage_limit_resets: "insufficient_balance",
  invalid_api_key: "invalid_api_key",
  auth_failed: "invalid_api_key",
  rate_limited: "rate_limit",
  context_overflow: "context_length_exceeded",
  server_context_rejection: "context_length_exceeded",
  model_not_found: "model_not_found",
  stream_dropped_tool_call: "empty_or_truncated_stream",
  turn_inactivity_timeout: "turn_inactivity_timeout",
  unreachable: "network_connection_failed",
  connection_unknown: "network_connection_failed",
  overloaded: "server_unavailable",
  provider_kept_failing: "server_unavailable",
  session_storage_unavailable: "storage_unavailable",
  session_storage_unavailable_disk: "storage_unavailable",
  history_unavailable: "session_store_corrupt",
};

export function presentError(
  raw: string | undefined | null,
  options?: PresentErrorOptions,
): ErrorPresentation {
  const { authExpired, text } = stripAuthSessionExpiredPrefix(raw ?? "");
  if (authExpired) {
    return {
      signature: "auth_session_expired",
      title: "远程登录状态已过期，请重新登录",
      hint: "请前往「高级 → 引擎与连接 → 连接与访问」重新验证登录后再试。",
      detail: text || undefined,
      retryable: false,
      action: { kind: "navigate", label: "检查连接与访问", to: "/connection" },
    };
  }
  if (isMacOsLocalNetworkChatError(text, options)) {
    return {
      signature: "macos_local_network_permission",
      title: MACOS_LOCAL_NETWORK_CHAT_TITLE,
      hint: MACOS_LOCAL_NETWORK_CHAT_HINT,
      detail: text || undefined,
      retryable: true,
      action: {
        kind: "open_macos_local_network_settings",
        label: "打开本地网络设置",
        url: MACOS_LOCAL_NETWORK_SETTINGS_URL,
      },
    };
  }
  const structuredRuleId = options?.failureReason
    ? FAILURE_REASON_TO_RULE_ID[options.failureReason.trim()]
    : undefined;
  const rule =
    (structuredRuleId ? RULES.find((candidate) => candidate.id === structuredRuleId) : undefined) ??
    RULES.find((candidate) => candidate.test.test(text));
  if (rule) {
    return {
      signature: rule.id,
      title: rule.title,
      hint: rule.hint,
      detail: text || undefined,
      retryable: rule.retryable,
      ...(rule.action ? { action: rule.action } : {}),
      ...(rule.secondaryAction ? { secondaryAction: rule.secondaryAction } : {}),
    };
  }
  const normalizedFallback = text.toLowerCase().replace(/\s+/g, " ").slice(0, 120);
  return {
    signature: `generic:${normalizedFallback || "unknown"}`,
    title: GENERIC_ERROR_TITLE,
    hint: "可以重试；如果反复出现，展开详情把原始错误反馈给我们。",
    detail: text || undefined,
    retryable: true,
    secondaryAction: { kind: "navigate", label: "导出诊断", to: "/debug" },
  };
}

/** Explicit turn-domain alias for `presentError` (LLM reply failures only; never use for REST/IPC ops). */
export const classifyTurnError = presentError;

/** Stable signature for consecutive identical error folding (`×N`). */
export function errorNoticeSignature(
  raw: string | undefined | null,
  options?: PresentErrorOptions,
): string {
  return presentError(raw, options).signature;
}
