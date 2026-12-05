// 执行历史最底下「进行中的尾部」（规格 §2.2）：
// `正在思考…`、`正在输出…`、`已发送请求，等待模型响应`、`正在执行工具`，并实时计时。
// 和聊天底部那一行（§3，「正在运行 pnpm check」）不同：时间线里正在跑的那一步已经能看到，
// 尾部只说现在处在哪个阶段。工具自带说明时用说明，不显示命令原文。

import type { SteadyStep } from "./steady";

/** Core 的 turn.phase（@/stores/turn-phase 的 TurnPhase 的子集）。 */
export interface TailPhase {
  phase: string;
  text: string;
  since: number;
  retryInS?: number;
}

export interface TailView {
  text: string;
  /** 计时起点（ms）：这个阶段开始的时间。没有就不计时。 */
  since?: number;
  /** 重试/限流时倒数到这个时间（ms）。 */
  countdownTo?: number;
  tone: "running" | "waiting" | "retrying";
}

const REQUEST_TEXT = "已发送请求，等待模型响应";

/**
 * Core 的重试原话自带秒数（「被限流，12 秒后重试」「重试第 2 次（超时），5 秒后」），
 * 旁边再倒数就会出现「12 秒后重试 · 还剩 10 秒」两个数对不上。倒计时的时候把原话里的秒数去掉，
 * 只留「被限流」「重试第 2 次（超时）」，秒数由倒计时给。去完是空串时保留原话。
 */
export function withoutDelay(text: string): string {
  const out = text.replace(/[，,]?\s*\d+(?:\.\d+)?\s*秒后(?:重试)?\s*$/u, "").trim();
  return out || text;
}
const WAITING_PHASES = new Set(["connecting", "waiting_first_token"]);
const RETRY_PHASES = new Set(["retrying", "rate_limited"]);

function stepView(step: SteadyStep): TailView {
  switch (step.stage) {
    case "request":
      return { text: REQUEST_TEXT, since: step.startedAt, tone: "running" };
    case "output":
      return { text: "正在输出…", since: step.startedAt, tone: "running" };
    case "tool":
      return { text: step.said ? step.text : "正在执行工具", since: step.startedAt, tone: "running" };
    case "waiting":
      return { text: step.text, tone: "waiting" };
    case "compacting":
      return { text: "正在压缩上下文…", since: step.startedAt, tone: "running" };
    case "thinking":
    default:
      return { text: "正在思考…", since: step.startedAt, tone: "running" };
  }
}

/**
 * 尾部显示什么。phase 是 Core 报的回合阶段（没有就传 null）：首个 token 之前算「已发送请求」，
 * 重试/限流用 Core 的原话加倒计时，压缩算「正在压缩上下文…」；正在跑工具或在等用户时以步骤为准。
 */
export function tailView(step: SteadyStep | null, phase: TailPhase | null, fallbackSince?: number): TailView {
  const toolRunning = step?.stage === "tool" && step.endedAt === undefined;
  const usePhase = phase !== null && phase.phase !== "streaming" && !toolRunning && step?.stage !== "waiting";
  if (usePhase) {
    if (WAITING_PHASES.has(phase.phase)) return { text: REQUEST_TEXT, since: phase.since, tone: "running" };
    if (phase.phase === "compacting") return { text: "正在压缩上下文…", since: phase.since, tone: "running" };
    if (RETRY_PHASES.has(phase.phase)) {
      const counting = phase.retryInS !== undefined;
      return {
        text: counting ? withoutDelay(phase.text) : phase.text,
        since: phase.since,
        ...(counting ? { countdownTo: phase.since + phase.retryInS! * 1000 } : {}),
        tone: "retrying",
      };
    }
    return { text: phase.text, since: phase.since, tone: "running" };
  }
  if (step) return stepView(step);
  return { text: REQUEST_TEXT, ...(fallbackSince !== undefined ? { since: fallbackSince } : {}), tone: "running" };
}
