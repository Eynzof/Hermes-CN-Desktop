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
  return REASON_TEXT[reason] ?? reason;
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
