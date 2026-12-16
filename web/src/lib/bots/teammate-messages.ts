/**
 * 智能体之间互发的消息，在对话里认出来，画成带署名的卡片。
 *
 * 内核的格式（`tools/message_agent_tool.py`、`bots/dm_delivery.py`）：
 * - 收到的一方：常驻对话里多一条 user 消息，开头是 `Message from 🤖 <名字> (@<handle>): `；
 *   不需要回复的带 `[no reply needed]`。
 * - 发出的一方：对方回完后，后台投递进程结束，内核往发送方的对话里放一条后台进程完成通知，
 *   命令是 `… -m bots.dm_delivery …`，输出是一行 JSON：`{"outcome", "reply", "status", …}`。
 *   这条通知在界面上本来显示成「后台进程通知：…」。
 * - 一次发给几个智能体时（`message_agent` 的 target 写成 "a,b"，`bots/dm_coordination.py`），
 *   等全部回完只有一条通知，命令带 `--fan-out`，输出是
 *   `{"outcome", "replies": [{"to": "@a", "status", "reply" | "error" | "detail"}, …], "settled", "of"}`。
 * 认不出的格式返回 null，按原来的「后台进程通知」显示，不当成失败。
 */

export interface TeammateIncoming {
  kind: "incoming";
  name: string;
  handle: string;
  body: string;
  /** 对方说了不用回。 */
  notifyOnly: boolean;
}

/** 一次发给几个智能体，全部回完后的那条通知：每个智能体一份。 */
export interface TeammateReplies {
  kind: "replies";
  replies: TeammateReply[];
}

export interface TeammateReply {
  kind: "reply";
  /** 回复的智能体，不带 @。认不出来时为空。 */
  handle: string;
  reply: string;
  /** 没收到回复（对方出错、超时、没送到）。 */
  failed: boolean;
  /** 内核给的一句话结果，英文，失败时展示在详情里。 */
  outcome: string;
}

const NO_REPLY_MARKER = "[no reply needed]";
const INCOMING_RE = /^Message from 🤖 (.+?) \(@([A-Za-z0-9_.:/-]+)\): ([\s\S]*)$/;

export function parseTeammateIncoming(text: string | null | undefined): TeammateIncoming | null {
  const match = (text ?? "").trim().match(INCOMING_RE);
  if (!match) return null;
  const rawBody = match[3] ?? "";
  const notifyOnly = rawBody.includes(NO_REPLY_MARKER);
  return {
    kind: "incoming",
    name: match[1]!.trim(),
    handle: match[2]!,
    body: rawBody.replace(NO_REPLY_MARKER, "").trim(),
    notifyOnly,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function str(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** 后台进程通知里 `Output:` 之后那段 JSON。 */
function deliveryOutput(text: string): Record<string, unknown> | null {
  const at = text.lastIndexOf("Output:");
  if (at < 0) return null;
  const raw = text.slice(at + "Output:".length).trim().replace(/\]\s*$/, "").trim();
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const parsed: unknown = JSON.parse(raw.slice(start, end + 1));
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

const HANDLE_RE = /^@([A-Za-z0-9_.:/-]+)/;
const NOT_YET = new Set(["queued", "claimed", "pending"]);

/** 多人通知里一个智能体的结果。内核把每人的 outcome 去掉了，这里按状态补一句（和内核的说法一致）。 */
function fanOutEntry(entry: Record<string, unknown>): TeammateReply {
  const status = str(entry.status);
  const reply = str(entry.reply);
  const why = str(entry.error) || str(entry.detail);
  const outcome =
    status === "settled" ? (reply ? "answered." : "finished its turn without replying.")
    : status === "cancelled" ? "never answered: the request was cancelled."
    : NOT_YET.has(status) ? `never answered within the wait. ${why}`.trim()
    : `never answered: ${why || "the delivery failed"}`;
  return {
    kind: "reply",
    handle: str(entry.to).match(HANDLE_RE)?.[1] ?? "",
    reply,
    failed: status !== "settled" || !!str(entry.error),
    outcome,
  };
}

export function parseTeammateReply(text: string | null | undefined): TeammateReply | TeammateReplies | null {
  const value = text ?? "";
  if (!value.includes("bots.dm_delivery")) return null;
  const output = deliveryOutput(value);
  if (!output) return null;
  if (Array.isArray(output.replies)) {
    const replies = output.replies.filter(isRecord).map(fanOutEntry);
    return replies.length ? { kind: "replies", replies } : null;
  }
  // 没有 status 的不是一次投递的结果（格式变了或别的输出），按普通通知显示。
  if (typeof output.status !== "string") return null;
  const outcome = str(output.outcome);
  const reply = str(output.reply);
  const handle =
    outcome.match(HANDLE_RE)?.[1]
    ?? value.match(/hermes -p ([A-Za-z0-9_-]+)\s*(?:\n|$)/)?.[1]
    ?? "";
  const failed = output.status !== "settled" || !!str(output.error);
  return { kind: "reply", handle, reply, failed, outcome: outcome || str(output.error) };
}
