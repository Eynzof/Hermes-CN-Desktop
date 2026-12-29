// 新内核（官方 v0.23 起）的「服务端 → 客户端」JSON-RPC 请求适配。
//
// 旧内核（cn.27 及更早）用成对的事件 + RPC 问用户：`clarify.request` 事件 →
// `clarify.respond`，`sudo.request` → `sudo.respond {password}`，
// `secret.request` → `secret.respond {value}`，过期发 `*.expire`。
// 新内核删掉了这些 `*.respond`，改为服务端直接发一帧带 `id`/`method` 的
// JSON-RPC 请求（`tui_gateway/server_requests.py`），客户端用同 id 的
// response 帧作答；撤回时发 `request.cancel {id, method, reason}` 事件。
// 客户端必须先在本连接上声明 `client.capabilities {server_requests: true}`，
// 否则服务端直接当作「没人能答」：提问、sudo、密钥输入都会立刻失败。
//
// 这里把新协议翻译回界面已经认识的旧事件形状，界面层不用分两套写法；
// 应答时按 request_id 判断走哪套协议（服务端请求的 id 形如 `srq-xxxxxxxxxxxx`）。

import { ownerKey, type SessionOwner, type Frame } from "@hermes/gateway-client";
import type { GatewayEvent } from "@hermes/protocol";

/** 服务端请求帧：有 `id` 和 `method`（且不是通知用的 `event`）。 */
export interface ServerRequestFrame {
  id: string;
  method: string;
  params: Record<string, unknown>;
}

/** 已收到、还没答完的服务端请求。 */
export interface OpenServerRequest {
  id: string;
  method: string;
  sessionId: string;
  /** approval 用审批队列自己的 request_id 作答（`approval.respond` 不变），撤回时按它清卡片。 */
  approvalRequestId?: string;
}

/** 客户端没有对应处理器时回的 JSON-RPC 错误码；服务端会立刻把这次请求当作无人应答。 */
export const METHOD_NOT_FOUND = -32601;

export function isServerRequestFrame(frame: unknown): frame is ServerRequestFrame {
  if (!frame || typeof frame !== "object") return false;
  const f = frame as Record<string, unknown>;
  return typeof f.method === "string" && f.method !== "event" && typeof f.id === "string" && !("result" in f) && !("error" in f);
}

/** 服务端请求 id 的形状（`srq-` + 12 位十六进制）。旧内核的 request_id 是 8 位十六进制。 */
export function looksLikeServerRequestId(id: unknown): id is string {
  return typeof id === "string" && id.startsWith("srq-");
}

function str(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function withoutSessionId(params: Record<string, unknown>): Record<string, unknown> {
  const { session_id: _sessionId, ...rest } = params;
  return rest;
}

/** 断线重连回放（`open_requests`）里，已锁定的批量提问答案：null 表示跳过，界面按已答处理。 */
function lockedAnswers(value: unknown): Record<string, string> | undefined {
  if (!value || typeof value !== "object") return undefined;
  const out: Record<string, string> = {};
  for (const [qid, answer] of Object.entries(value as Record<string, unknown>)) {
    if (typeof answer === "string") out[qid] = answer;
    else if (answer === null) out[qid] = "";
  }
  return out;
}

/** `clarify` 请求 → 界面认识的 `clarify.request` 载荷（批量形状）。 */
export function clarifyPayloadFromRequest(id: string, params: Record<string, unknown>): Record<string, unknown> {
  const answers = lockedAnswers(params.answers);
  return {
    request_id: id,
    questions: Array.isArray(params.questions) ? params.questions : [],
    ...(answers && Object.keys(answers).length ? { answers } : {}),
  };
}

/**
 * 把一条服务端请求翻译成界面事件。返回 null 表示 Desktop 没有这类请求的处理器，
 * 调用方应回 METHOD_NOT_FOUND，让工具立刻拿到失败而不是干等到超时。
 */
export function translateServerRequest(request: ServerRequestFrame): { event: GatewayEvent; open: OpenServerRequest } | null {
  const params = request.params && typeof request.params === "object" ? request.params : {};
  const sessionId = str(params.session_id) ?? "";
  const open: OpenServerRequest = { id: request.id, method: request.method, sessionId };
  const event = (type: string, payload: Record<string, unknown>) =>
    ({ type, session_id: sessionId, payload }) as unknown as GatewayEvent;

  switch (request.method) {
    case "clarify":
      // 插件命令的 ask_choice 带 owner，Desktop 不跑插件命令，照常显示。
      return { event: event("clarify.request", clarifyPayloadFromRequest(request.id, params)), open };
    case "approval": {
      const approvalRequestId = str(params.request_id);
      if (!approvalRequestId) return null;
      return {
        event: event("approval.request", withoutSessionId(params)),
        open: { ...open, approvalRequestId },
      };
    }
    case "sudo":
      return { event: event("sudo.request", { request_id: request.id, command: str(params.command) ?? "" }), open };
    case "secret":
      return {
        event: event("secret.request", {
          request_id: request.id,
          env_var: str(params.env_var) ?? "",
          prompt: str(params.prompt) ?? "",
          ...(params.metadata && typeof params.metadata === "object" ? { metadata: params.metadata } : {}),
        }),
        open,
      };
    default:
      // terminal.read / preview.* / window.read / tour / theme.* / setup_beat / vault.* /
      // display.install.sudo：Desktop 没有对应界面（旧内核下也从未应答过）。
      return null;
  }
}

/** `request.cancel` → 界面认识的过期事件；不认识的方法返回 null。 */
export function expireEventForCancel(open: OpenServerRequest | undefined, cancelled: { id: string; method: string; sessionId: string }): GatewayEvent | null {
  const method = open?.method ?? cancelled.method;
  const sessionId = open?.sessionId || cancelled.sessionId;
  const event = (type: string, payload: Record<string, unknown>) =>
    ({ type, session_id: sessionId, payload }) as unknown as GatewayEvent;
  switch (method) {
    case "clarify":
      return event("clarify.expire", { request_id: cancelled.id });
    case "sudo":
      return event("sudo.expire", { request_id: cancelled.id });
    case "secret":
      return event("secret.expire", { request_id: cancelled.id });
    case "approval":
      return open?.approvalRequestId ? event("approval.expire", { request_id: open.approvalRequestId }) : null;
    default:
      return null;
  }
}

/**
 * 旧协议的应答 RPC → 新协议的做法。
 * - `respond`：直接回 response 帧（sudo、secret、整组跳过提问）。
 * - `lock`：批量提问逐题锁定，改调 `clarify.lock`（最后一题锁定时服务端自己结束这次请求）。
 */
export type LegacyAnswer =
  | { kind: "respond"; id: string; result: Record<string, unknown>; reply: Record<string, unknown> }
  | { kind: "lock"; params: Record<string, unknown> };

export function translateLegacyAnswer(method: string, params: Record<string, unknown>): LegacyAnswer | null {
  const id = params.request_id;
  if (!looksLikeServerRequestId(id)) return null;
  switch (method) {
    case "clarify.respond": {
      const questionId = str(params.question_id);
      const answer = params.answer;
      if (questionId) {
        return {
          kind: "lock",
          params: {
            request_id: id,
            question_id: questionId,
            answer: typeof answer === "string" || answer === null ? answer : "",
            ...(str(params.profile)?.trim() ? { profile: params.profile } : {}),
          },
        };
      }
      // 没有 question_id：用户发了新消息，整组提问跳过（已锁定的答案服务端保留）。
      return { kind: "respond", id, result: { outcome: "cancelled" }, reply: { status: "ok" } };
    }
    case "sudo.respond":
      return { kind: "respond", id, result: { value: str(params.password) ?? "" }, reply: { status: "ok" } };
    case "secret.respond":
      return { kind: "respond", id, result: { value: str(params.value) ?? "" }, reply: { status: "ok" } };
    default:
      return null;
  }
}

// v0.23 的 clarify 工具会把第一个选项改成 "xxx (Recommended)"（tools/clarify_tool.py），
// 答案传回时内核自己会去掉这个后缀。卡片上只把它显示成中文，提交的值保持原样。
const RECOMMENDED_SUFFIX_RE = /\s*\(Recommended\)\s*$/i;

export function clarifyChoiceLabel(choice: string): string {
  return RECOMMENDED_SUFFIX_RE.test(choice) ? `${choice.replace(RECOMMENDED_SUFFIX_RE, "")}（推荐）` : choice;
}

export function legacyRequests(result: unknown) {
  const record = result as Frame | undefined;
  const requests = Array.isArray(record?.open_requests) ? record.open_requests.filter(isServerRequestFrame) : [];
  const clarify = requests.find(request => request.method === "clarify");
  if (record && clarify && record.pending_clarify == null) {
    record.pending_clarify = clarifyPayloadFromRequest(clarify.id, clarify.params ?? {});
  }
  return requests;
}

export class ServerRequestCards {
  private readonly cards = new Map<string, { open: OpenServerRequest; owner?: SessionOwner }>();
  constructor(private readonly emit: (event: GatewayEvent) => void) {}
  remember(open: OpenServerRequest, owner?: SessionOwner) {
    this.cards.set(JSON.stringify([owner ? ownerKey(owner) : null, open.id]), { open, owner });
  }
  clear() { this.cards.clear(); }
  delete(id: string) {
    for (const [key, card] of this.cards) if (card.open.id === id) this.cards.delete(key);
  }
  cancel(frame: Frame) {
    const { id, method } = (frame.payload ?? {}) as Frame;
    if (typeof id !== "string") return;
    const card = [...this.cards.values()].find(c => c.open.id === id &&
      (!frame.profile || !c.owner || c.owner.profile_id === frame.profile));
    this.delete(id);
    const expire = expireEventForCancel(card?.open, {
      id, method: String(method ?? ""), sessionId: String(frame.session_id ?? ""),
    });
    if (expire) this.emit({ ...expire, profile: card?.owner?.profile_id ?? frame.profile,
      replay_epoch: frame.replay_epoch, subscription_id: frame.subscription_id } as GatewayEvent);
  }
}
