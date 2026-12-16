/**
 * 智能体之间互发的消息，在对话里认出来，画成带署名的卡片。
 *
 * 内核的格式（`tools/message_agent_tool.py`、`bots/dm_delivery.py`）：
 * - 收到的一方：常驻对话里多一条 user 消息，开头是 `Message from 🤖 <名字> (@<handle>): `；
 *   不需要回复的带 `[no reply needed]`。
 * - 发出的一方：对方回完后，后台投递进程结束，内核往发送方的对话里放一条后台进程完成通知，
 *   命令是 `… -m bots.dm_delivery …`，输出是一行 JSON：`{"outcome", "reply", "status", …}`。
 *   这条通知在界面上本来显示成「后台进程通知：…」。
 */

export interface TeammateIncoming {
  kind: "incoming";
  name: string;
  handle: string;
  body: string;
  /** 对方说了不用回。 */
  notifyOnly: boolean;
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

export function parseTeammateReply(text: string | null | undefined): TeammateReply | null {
  const value = text ?? "";
  if (!value.includes("bots.dm_delivery")) return null;
  const output = deliveryOutput(value);
  if (!output) return null;
  const outcome = str(output.outcome);
  const reply = str(output.reply);
  const handle =
    outcome.match(/^@([A-Za-z0-9_.:/-]+)/)?.[1]
    ?? value.match(/hermes -p ([A-Za-z0-9_-]+)\s*(?:\n|$)/)?.[1]
    ?? "";
  const failed = output.status !== "settled" || !!str(output.error);
  return { kind: "reply", handle, reply, failed, outcome: outcome || str(output.error) };
}
