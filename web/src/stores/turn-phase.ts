import { useMemo } from "react";
import { atom, useAtomValue } from "jotai";
import { selectAtom } from "jotai/utils";
import type { GatewayEvent } from "@hermes/protocol";

// 回合阶段（Core P-096 `turn.phase`）。Core 在首个 token 之前、重试等待、
// 上下文压缩这些长时间没有别的事件的时候报告阶段，text 是 Core 给的中文短句：
// 连接模型中 / 等待首个 token / 正在生成 / 重试第 N 次（原因），X 秒后 /
// 被限流，X 秒后重试 / 上下文压缩中。
//
// 独立 store，按 gateway session id 存（和 chat store 的 key 相同），回合结束时清掉。
// 旧 runtime 不发 turn.phase，这里就一直是 null，消费方应当回落到原有显示。

export type TurnPhaseName =
  | "connecting"
  | "waiting_first_token"
  | "streaming"
  | "retrying"
  | "rate_limited"
  | "compacting"
  | (string & {});

export interface TurnPhase {
  phase: TurnPhaseName;
  /** Core 给的中文短句，可以直接显示。 */
  text: string;
  /** 本地收到事件的时间（ms），用于显示「已等待 N 秒」。 */
  since: number;
  /** Core 侧时间戳（秒）。 */
  at?: number;
  model?: string;
  attempt?: number;
  maxAttempts?: number;
  /** 重试倒计时起点（秒），配合 since 计算剩余时间。 */
  retryInS?: number;
  reason?: string;
}

export type TurnPhaseBySession = Readonly<Record<string, TurnPhase>>;

/** 收到这些事件说明回合结束，清掉阶段。 */
const TURN_END_EVENTS: ReadonlySet<string> = new Set([
  "message.complete",
  "error",
  "gateway.disconnected",
]);

const str = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);
const num = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isFinite(v) ? v : undefined;

/** 纯函数：返回原对象表示没有变化。 */
export function reduceTurnPhase(
  state: TurnPhaseBySession,
  event: GatewayEvent,
  now = Date.now(),
): TurnPhaseBySession {
  const sid = event.session_id;
  if (event.type === "turn.phase") {
    if (!sid) return state;
    const p = (event.payload ?? {}) as Record<string, unknown>;
    const phase = str(p.phase);
    if (!phase) return state;
    const next: TurnPhase = {
      phase,
      text: str(p.text) ?? phase,
      since: now,
      at: num(p.at),
      model: str(p.model),
      attempt: num(p.attempt),
      maxAttempts: num(p.max_attempts),
      retryInS: num(p.retry_in_s),
      reason: str(p.reason),
    };
    return { ...state, [sid]: next };
  }
  if (event.type === "message.start" || TURN_END_EVENTS.has(event.type)) {
    if (event.type === "gateway.disconnected") return Object.keys(state).length ? {} : state;
    if (!sid || !(sid in state)) return state;
    const { [sid]: _drop, ...rest } = state;
    return rest;
  }
  return state;
}

export const turnPhaseBySessionAtom = atom<TurnPhaseBySession>({});

/** 网关事件入口：每个事件调用一次，无关事件直接跳过。 */
export const routeTurnPhaseGatewayEventAtom = atom(null, (get, set, event: GatewayEvent) => {
  const prev = get(turnPhaseBySessionAtom);
  const next = reduceTurnPhase(prev, event);
  if (next !== prev) set(turnPhaseBySessionAtom, next);
});

/**
 * 当前回合阶段；没有（旧 runtime、回合已结束、还没开始）时返回 null。
 * 只在该会话的阶段变化时重渲染。
 */
export function useTurnPhase(sessionId: string | null | undefined): TurnPhase | null {
  const selected = useMemo(
    () => selectAtom(turnPhaseBySessionAtom, (s) => (sessionId ? s[sessionId] ?? null : null)),
    [sessionId],
  );
  return useAtomValue(selected);
}
