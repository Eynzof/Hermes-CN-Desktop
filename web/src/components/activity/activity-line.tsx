import { useState, type ReactNode } from "react";
import { ChevronRight, Hand, LoaderCircle, Square } from "lucide-react";
import { formatSpan, withoutDelay, type ActivityEvent } from "@/lib/activity";
import { useNow, useSteadyActivity } from "@/lib/activity/use-steady-activity";
import { useTurnPhase, type TurnPhase } from "@/stores/turn-phase";
import s from "./activity-line.module.css";

/** 与上一段文字的公共前缀长度（按字符，不拆代理对）。 */
export function commonPrefixLength(a: string, b: string): number {
  const x = Array.from(a);
  const y = Array.from(b);
  let i = 0;
  while (i < x.length && i < y.length && x[i] === y[i]) i += 1;
  return x.slice(0, i).join("").length;
}

/**
 * 逐字过渡：文字切换时公共前缀原地不动，只有变了的后半段淡入。
 * 「正在运行 pnpm check」→「正在运行 pnpm build」只有 build 在动。
 */
export function TransitionText({ text, className }: { text: string; className?: string }) {
  const [state, setState] = useState({ text, prefix: text.length, version: 0 });
  if (state.text !== text) {
    // 渲染期间按新 props 派生状态（React 允许，且只会多渲染这一个组件）。
    setState({ text, prefix: commonPrefixLength(state.text, text), version: state.version + 1 });
  }
  const prefix = state.text === text ? state.prefix : commonPrefixLength(state.text, text);
  const head = text.slice(0, prefix);
  const tail = text.slice(prefix);
  return (
    <span className={className ?? s.text}>
      {head}
      {tail ? (
        <span key={state.version} className={state.version > 0 ? s.fresh : undefined}>
          {tail}
        </span>
      ) : null}
    </span>
  );
}

/** 只有这个小组件每秒重渲染；整行不动。 */
function Timer({ since }: { since: number }) {
  const now = useNow(1000);
  const ms = now - since;
  if (ms < 1000) return null;
  return (
    <span className={s.timer} aria-hidden="true">
      {" · "}
      {formatSpan(ms)}
    </span>
  );
}

const COUNTDOWN_PHASES = new Set(["retrying", "rate_limited"]);

/** 模型阶段的计时：重试/限流时倒数到下一次尝试，其余显示「已等待 N 秒」。 */
function PhaseTimer({ phase }: { phase: TurnPhase }) {
  const now = useNow(1000);
  if (COUNTDOWN_PHASES.has(phase.phase) && phase.retryInS !== undefined) {
    const left = phase.since + phase.retryInS * 1000 - now;
    if (left > 0) {
      return (
        <span className={s.timer} aria-hidden="true">
          {" · "}
          {formatSpan(Math.ceil(left / 1000) * 1000)}
          {"后重试"}
        </span>
      );
    }
  }
  const waited = now - phase.since;
  if (waited < 1000) return null;
  return (
    <span className={s.timer} aria-hidden="true">
      {" · 已等待 "}
      {formatSpan(waited)}
    </span>
  );
}

/**
 * 什么时候用 Core 报的回合阶段（连接中/等首个 token/重试/限流/压缩）而不是步骤：
 * 阶段存在且不是 streaming（正文已经在流，步骤更具体），并且眼下没有正在跑的工具。
 */
export function preferTurnPhase(
  phase: Pick<TurnPhase, "phase"> | null,
  step: { tool?: boolean; endedAt?: number; waiting?: boolean } | null,
): boolean {
  if (!phase || phase.phase === "streaming") return false;
  if (!step) return true;
  if (step.waiting) return false;
  return !(step.tool && step.endedAt === undefined);
}

export interface ActivityLineProps {
  /** 这个会话的事件（session-2 的适配器 toActivityEvents 给出）。 */
  events: readonly ActivityEvent[] | undefined;
  /** 回复是否在进行中。不传时看事件本身：回合没结束就算在进行。 */
  running?: boolean;
  /** 点这一行：打开右侧执行历史。 */
  onOpen?: () => void;
  /** 传了就在右边显示「停止」。 */
  onStop?: () => void;
  /** chat：聊天底部那一行（ui 13）；list：会话列表第二行（meta 12，单行截断、无图标）。 */
  variant?: "chat" | "list";
  /** 不在进行时显示的内容（会话列表里的结果摘要）；不传就什么都不渲染。 */
  idleText?: ReactNode;
  /**
   * gateway session id（和 chat store 的 key 相同）。传了就读 Core 报的回合阶段
   * （useTurnPhase）：首个 token 之前、重试、限流、压缩时显示「连接模型中 · 已等待 8 秒」。
   */
  sessionId?: string | null;
  className?: string;
}

/**
 * 一行稳定的状态：`◐ 正在运行 pnpm check · 21 秒`。
 * 防抖规则见 lib/activity/steady.ts：每步至少 700ms、常规步骤合并、重要步骤保证轮到。
 */
export function ActivityLine({
  events,
  running,
  onOpen,
  onStop,
  variant = "chat",
  idleText,
  sessionId,
  className,
}: ActivityLineProps) {
  const step = useSteadyActivity(events);
  const turnPhase = useTurnPhase(sessionId);
  const active = running ?? (step !== null || (turnPhase !== null && turnPhase.phase !== "streaming"));

  if (!active) {
    if (idleText === undefined || idleText === null || idleText === false) return null;
    return (
      <div className={[s.line, className].filter(Boolean).join(" ")} data-variant={variant} data-state="idle">
        <span className={s.text}>{idleText}</span>
      </div>
    );
  }

  const phase = preferTurnPhase(turnPhase, step) ? turnPhase : null;
  // 倒数时秒数由 PhaseTimer 给，原话里的「X 秒后」去掉，免得两个数对不上。
  const counting = phase !== null && COUNTDOWN_PHASES.has(phase.phase) && phase.retryInS !== undefined;
  const text = (counting ? withoutDelay(phase.text) : phase?.text) ?? step?.text ?? "正在处理";
  const waiting = !phase && step?.waiting === true;
  const since = step?.sinceMs;
  const state = waiting ? "waiting" : phase && COUNTDOWN_PHASES.has(phase.phase) ? "retrying" : "running";
  const icon =
    variant === "list" ? null : waiting ? (
      <Hand className={s.icon} size={16} aria-hidden="true" />
    ) : (
      <LoaderCircle className={`${s.icon} ${s.spin}`} size={16} aria-hidden="true" />
    );
  const body = (
    <>
      {icon}
      <TransitionText text={text} />
      {phase ? <PhaseTimer phase={phase} /> : !waiting && since !== undefined ? <Timer since={since} /> : null}
    </>
  );

  return (
    <div
      className={[s.line, className].filter(Boolean).join(" ")}
      data-variant={variant}
      data-state={state}
      data-phase={phase?.phase}
      role="status"
      aria-live="polite"
    >
      {onOpen ? (
        <button type="button" className={s.main} onClick={onOpen} title="打开执行历史">
          {body}
          {variant === "chat" ? <ChevronRight className={s.chevron} size={16} aria-hidden="true" /> : null}
        </button>
      ) : (
        <span className={s.main}>{body}</span>
      )}
      {onStop ? (
        <button type="button" className={s.stop} onClick={onStop}>
          <Square size={12} aria-hidden="true" />
          停止
        </button>
      ) : null}
    </div>
  );
}
