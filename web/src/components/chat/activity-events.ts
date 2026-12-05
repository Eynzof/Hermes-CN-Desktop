// 聊天消息 → 右侧「执行历史」面板的 ActivityEvent[]（规格 §7）。
//
// 输入是聊天栏渲染用的同一份归一消息（mergeHermesUIMessages 的结果），所以
// 面板和聊天永远对得上。纯函数，只看消息本身：
// - 用户消息 → user；回复途中的补充（steer part）→ user + steer。
// - 推理 → reasoning；正文 → assistant_text，回合最后一段（后面没有工具/补充，
//   且已经说完）记 final，其余是 Agent 边干边说的叙述。
// - 工具 → tool；错误提示 → state "error"。
// id 优先用 Core 的稳定 message_id（P0-2 之后才有），没有就退回客户端 id。

import type { HermesUIMessage } from "@hermes/protocol";
import { summarizeTurn, type ActivityEvent, type ToolEvent } from "@/lib/activity";

type Part = HermesUIMessage["parts"][number];
type ToolPart = Extract<Part, { type: "tool" }>;

function stableMessageKey(message: HermesUIMessage): string {
  const stable = message.metadata?.messageId;
  return typeof stable === "string" && stable ? stable : message.id;
}

function resultText(part: ToolPart): string | undefined {
  if (part.errorText) return part.errorText;
  const output = part.output;
  if (typeof output === "string") return output;
  if (output !== undefined && output !== null) {
    try {
      return JSON.stringify(output);
    } catch {
      return String(output);
    }
  }
  return part.preview || undefined;
}

function toolStatus(state: ToolPart["state"]): ToolEvent["status"] {
  if (state === "error") return "error";
  if (state === "done") return "ok";
  return "running";
}

/** 这条消息里「最终回复」从哪一个 part 开始：最后一个工具 / 补充之后的正文。 */
function finalTextStart(parts: readonly Part[]): number {
  let start = 0;
  parts.forEach((part, index) => {
    if (part.type === "tool" || part.type === "steer") start = index + 1;
  });
  return start;
}

export function toActivityEvents(messages: readonly HermesUIMessage[]): ActivityEvent[] {
  const events: ActivityEvent[] = [];
  let clock = 0;
  // 时间单调不减：历史行只有秒级时间戳，同一秒里的多个 part 按出现顺序 +1ms。
  const tick = (at: number | undefined): number => {
    const base = typeof at === "number" && Number.isFinite(at) ? at : clock;
    clock = Math.max(base, clock + (events.length > 0 ? 1 : 0));
    return clock;
  };

  // 每个回合最后一条 assistant 消息才有「最终回复」。
  const lastAssistantOfTurn = new Set<string>();
  let pendingAssistant: string | null = null;
  for (const message of messages) {
    if (message.role === "user") {
      if (pendingAssistant) lastAssistantOfTurn.add(pendingAssistant);
      pendingAssistant = null;
    } else if (message.role === "assistant") {
      pendingAssistant = message.id;
    }
  }
  if (pendingAssistant) lastAssistantOfTurn.add(pendingAssistant);

  for (const message of messages) {
    const key = stableMessageKey(message);
    if (message.role === "user") {
      const text = message.parts
        .flatMap((part) => (part.type === "text" ? [part.text] : []))
        .join("\n")
        .trim();
      events.push({ kind: "user", id: `${key}:user`, at: tick(message.createdAt), text });
      continue;
    }

    if (message.role === "system") {
      message.parts.forEach((part, index) => {
        if (part.type === "notice" && part.level === "error") {
          events.push({ kind: "state", id: `${key}:${index}`, at: tick(message.createdAt), state: "error", detail: part.text });
        }
      });
      continue;
    }

    const finished = message.status !== "streaming";
    const finalStart = lastAssistantOfTurn.has(message.id) && finished ? finalTextStart(message.parts) : Infinity;
    let sawError = false;
    message.parts.forEach((part, index) => {
      const id = `${key}:${index}`;
      switch (part.type) {
        case "text":
          if (part.text.trim()) {
            events.push({ kind: "assistant_text", id, at: tick(message.createdAt), text: part.text, final: index >= finalStart });
          }
          return;
        case "reasoning":
          if (part.text.trim()) events.push({ kind: "reasoning", id, at: tick(message.createdAt), text: part.text });
          return;
        case "steer":
          events.push({ kind: "user", id, at: tick(message.createdAt), text: part.text, steer: true });
          return;
        case "tool": {
          const at = tick(part.startedAt ?? message.createdAt);
          const durationMs =
            typeof part.startedAt === "number" && typeof part.completedAt === "number" && part.completedAt >= part.startedAt
              ? part.completedAt - part.startedAt
              : undefined;
          const result = resultText(part);
          const description = (part as { description?: unknown }).description;
          events.push({
            kind: "tool",
            id: `tool:${part.toolCallId}`,
            at,
            name: part.name,
            args: part.input,
            status: toolStatus(part.state),
            ...(typeof description === "string" && description ? { description } : {}),
            ...(result !== undefined ? { result } : {}),
            ...(durationMs !== undefined ? { durationMs } : {}),
          });
          return;
        }
        case "notice":
          if (part.level === "error") {
            sawError = true;
            events.push({ kind: "state", id, at: tick(message.createdAt), state: "error", detail: part.text });
          }
          return;
        default:
          return;
      }
    });
    if (message.status === "error" && !sawError) {
      events.push({ kind: "state", id: `${key}:error`, at: tick(message.createdAt), state: "error" });
    }
  }
  return events;
}

/** 执行历史里的事件 id → 它所在的聊天消息 id（「在对话中定位」用）。 */
export function activityEventMessageIds(messages: readonly HermesUIMessage[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const message of messages) {
    const key = stableMessageKey(message);
    out.set(`${key}:user`, message.id);
    out.set(`${key}:error`, message.id);
    message.parts.forEach((part, index) => {
      out.set(part.type === "tool" ? `tool:${part.toolCallId}` : `${key}:${index}`, message.id);
    });
  }
  return out;
}

export interface TurnActivitySummary {
  /** `用时 2 分 13 秒 · 运行 5 条命令`。 */
  text: string;
  /** 面板打开时滚到的事件 id（这一回合的第一个事件）。 */
  focusId: string;
}

/**
 * 聊天栏里每个已结束回合末尾那一行：按回合最后一条 assistant 消息的 id 索引。
 * 回合里没有被收进面板的内容（工具、推理、叙述）时不出这一行。
 */
export function turnActivitySummaries(messages: readonly HermesUIMessage[]): Map<string, TurnActivitySummary> {
  const out = new Map<string, TurnActivitySummary>();
  const turns: HermesUIMessage[][] = [];
  let current: HermesUIMessage[] = [];
  for (const message of messages) {
    if (message.role === "user" && current.length > 0) {
      turns.push(current);
      current = [];
    }
    current.push(message);
  }
  if (current.length > 0) turns.push(current);

  for (const turn of turns) {
    const last = [...turn].reverse().find((message) => message.role === "assistant");
    if (!last || last.status === "streaming") continue;
    const events = toActivityEvents(turn);
    const hidden = events.some(
      (event) => event.kind === "tool" || event.kind === "reasoning" || (event.kind === "assistant_text" && !event.final),
    );
    if (!hidden) continue;
    const summary = summarizeTurn(events);
    if (!summary.text) continue;
    out.set(last.id, { text: summary.text, focusId: events[0].id });
  }
  return out;
}
