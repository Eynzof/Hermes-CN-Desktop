/**
 * 会话回放：按「内核落库行」的结构生成实时事件和历史快照，喂给真正的 reducer 和合并函数。
 * 结构可以来自手写剧本，也可以来自脱敏后的真实会话；正文一律是按行号合成的假文字。
 */
import type { GatewayEvent, HermesUIMessage, MessagesResponse, SessionMessage } from "@hermes/protocol";
import { parseGatewayFrameParams } from "@/lib/gateway-client";
import { createEmptyChatRuntime, reduceGatewayEvent, type ChatSessionRuntime } from "@/stores/chat";
import type { UiTurnStats } from "@/lib/ui-store";

export interface RowShape {
  id: number;
  role: string;
  /** 正文长度，0 表示没有正文。 */
  len: number;
  /** 推理长度。 */
  rlen?: number;
  calls?: { id: string; name: string }[] | null;
  call_id?: string | null;
  tool?: string | null;
  finish?: string | null;
  turn?: string | null;
  kind?: string | null;
  /** 相对会话开始的秒数。 */
  at: number;
}

export const SESSION = "gw-replay";
const PERSISTENT = "20260101_000000_replay";
const T0 = 1_800_000_000;

/** 每行都不同的合成正文，长度不影响结论，截到够辨认即可。 */
export function textOf(row: RowShape): string {
  if (!row.len) return "";
  if (row.kind === "process_complete") return `[IMPORTANT: Background process demo-${row.id} completed.]`;
  return `第${row.id}行合成正文` + "字".repeat(Math.min(row.len, 40));
}

const reasoningOf = (row: RowShape) => (row.rlen ? `第${row.id}行合成推理` : "");

/** 数据库在第 `upto` 行（含）落库时的历史接口返回。`openTurn` 是还没结束的回合。 */
export function historyAt(
  rows: RowShape[],
  upto: number,
  openTurn: string | null,
  kernel: "labels-open-turn" | "labels-at-end" | "no-ids",
): MessagesResponse {
  const asks = new Map<string, number>();
  const prompted = promptedTurns(rows);
  const messages = rows.filter((row) => row.id <= upto).map((row): SessionMessage => {
    const labelled = kernel !== "no-ids" && row.turn && (kernel === "labels-open-turn" || row.turn !== openTurn);
    const askIndex = row.role === "user" && !row.kind && row.turn ? (asks.get(row.turn) ?? 0) : 0;
    if (row.role === "user" && !row.kind && row.turn) asks.set(row.turn, askIndex + 1);
    const messageId = row.role === "user"
      ? (row.kind ? `${row.turn}:user:${row.id}` : askIndex ? `${row.turn}:user:${askIndex}` : `${row.turn}:user`)
      : `${row.turn}:assistant`;
    return {
      id: row.id,
      session_id: PERSISTENT,
      role: row.role,
      content: textOf(row),
      timestamp: T0 + row.at,
      ...(row.rlen ? { reasoning: reasoningOf(row) } : {}),
      ...(row.calls ? { tool_calls: row.calls.map((call) => ({ id: call.id, function: { name: call.name, arguments: "{}" } })) } : {}),
      ...(row.call_id ? { tool_call_id: row.call_id, tool_name: row.tool ?? "tool" } : {}),
      ...(row.finish ? { finish_reason: row.finish } : {}),
      ...(row.kind ? { display_kind: row.kind } : {}),
      turn_id: labelled ? row.turn : null,
      message_id: labelled ? messageId : null,
      client_message_id: labelled && messageId === `${row.turn}:user` && prompted.has(row.turn!) ? clientIdOf(row.turn!) : null,
      ...(kernel === "labels-open-turn" ? { turn_open: labelled ? row.turn === openTurn : null } : {}),
    } as unknown as SessionMessage;
  });
  return { session_id: PERSISTENT, messages };
}

export const clientIdOf = (turn: string) => `cm-${turn}`;

/** 由用户提问开始的回合（其余是后台进程通知触发的）。 */
function promptedTurns(rows: RowShape[]): Set<string> {
  const seen = new Set<string>();
  const prompted = new Set<string>();
  for (const row of rows) {
    if (!row.turn || seen.has(row.turn)) continue;
    seen.add(row.turn);
    if (row.role === "user" && !row.kind) prompted.add(row.turn);
  }
  return prompted;
}

export interface Step {
  /** 这一步之后数据库里最后一行的行号。 */
  row: number;
  at: number;
  event?: GatewayEvent;
  /** 用户在界面上发出的一句话（乐观显示）。 */
  prompt?: { text: string; turn: string };
  steer?: string;
  openTurn: string | null;
  completes?: string;
}

/** 一段会话的完整时间线：每个事件一步。 */
export function timelineOf(rows: RowShape[], ids = true): Step[] {
  const steps: Step[] = [];
  const prompted = promptedTurns(rows);
  const toolNames = new Map(rows.filter((r) => r.call_id).map((r) => [r.call_id!, r.tool ?? "tool"]));
  const lastOfTurn = new Map<string, number>();
  rows.forEach((row) => { if (row.turn) lastOfTurn.set(row.turn, row.id); });
  let seq = 0;
  let current: string | null = null;
  const event = (row: RowShape, type: string, payload: Record<string, unknown>, turn: string | null) => ({
    row: row.id,
    at: row.at,
    openTurn: type === "message.complete" ? null : turn,
    // 和真实客户端走同一个入口：外层的编号和序号要原样留下。
    event: parseGatewayFrameParams({
      type,
      session_id: SESSION,
      ...(ids ? { seq: ++seq, session_seq: seq } : {}),
      ...(ids && turn ? { turn_id: turn, message_id: `${turn}:assistant` } : {}),
      ...(ids && turn && prompted.has(turn) ? { client_message_id: clientIdOf(turn) } : {}),
      payload: ids && turn && type === "message.start" ? { ...payload, turn_id: turn } : payload,
    }),
  });
  for (const row of rows) {
    const turn: string | null = row.turn ?? current;
    if (row.role === "user") {
      if (turn !== current) {
        current = turn;
        if (!row.kind) steps.push({ row: row.id, at: row.at, openTurn: turn, prompt: { text: textOf(row), turn: turn! } });
        steps.push(event(row, "message.start", {}, turn));
      } else {
        steps.push({ row: row.id, at: row.at, openTurn: turn, steer: textOf(row) });
      }
      continue;
    }
    if (row.role === "tool") {
      const before = { ...row, id: row.id };
      steps.push(event(before, "tool.complete", { tool_id: row.call_id, name: row.tool, summary: textOf(row) }, turn));
      continue;
    }
    const pre = { ...row, id: row.id - 1 };
    if (row.rlen) steps.push(event(pre, "reasoning.delta", { text: reasoningOf(row) }, turn));
    const text = textOf(row);
    if (text) {
      steps.push(event(pre, "message.delta", { text: text.slice(0, 6) }, turn));
      steps.push(event(pre, "message.delta", { text: text.slice(6) }, turn));
      if (row.calls) steps.push(event(pre, "message.interim", { text }, turn));
    }
    for (const call of row.calls ?? []) {
      // 实时事件给的是真正执行的工具名；落库的调用行可能只写着包装名 tool_call。
      steps.push(event(row, "tool.start", { tool_id: call.id, name: toolNames.get(call.id) ?? call.name }, turn));
    }
    if (lastOfTurn.get(turn ?? "") === row.id && !row.calls) {
      steps.push({ ...event(row, "message.complete", { text, status: "complete" }, turn), completes: turn ?? undefined });
    }
  }
  return steps;
}

export function statsFrom(runtime: ChatSessionRuntime, stats: UiTurnStats[]): UiTurnStats[] {
  const assistants = runtime.messages.filter((m) => m.role === "assistant");
  const last = assistants.at(-1);
  if (!last || last.status === "streaming") return stats;
  return [...stats, {
    id: `${PERSISTENT}:${last.id}`,
    sessionId: PERSISTENT,
    clientMessageId: last.id,
    turnIndex: assistants.length,
    contentHash: "实时正文的哈希和落库的对不上",
    metadata: last.metadata,
    createdAt: Date.now(),
  } as unknown as UiTurnStats];
}

export function applyEvent(runtime: ChatSessionRuntime, step: Step): ChatSessionRuntime {
  return step.event ? reduceGatewayEvent(runtime, step.event, (T0 + step.at) * 1000) : runtime;
}

export const emptyRuntime = () => createEmptyChatRuntime(T0 * 1000);
export const clock = (step: Step) => (T0 + step.at) * 1000;
export type { HermesUIMessage };
