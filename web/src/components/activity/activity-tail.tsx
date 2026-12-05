import { useMemo } from "react";
import { LoaderCircle, UserRound } from "lucide-react";
import { formatSpan, tailView, turnStartedAt, type ActivityEvent, type TailView } from "@/lib/activity";
import { useNow, useSteadyActivity } from "@/lib/activity/use-steady-activity";
import { useTurnPhase } from "@/stores/turn-phase";
import { TransitionText } from "./activity-line";
import s from "./activity-tail.module.css";

/** 尾部右边的计时：重试/限流时倒数，其余是这个阶段已经过了多久。只有它每秒重渲染。 */
function TailTimer({ view }: { view: TailView }) {
  const now = useNow(view.since !== undefined || view.countdownTo !== undefined ? 1000 : null);
  if (view.countdownTo !== undefined && view.countdownTo > now) {
    return <span className={s.meta}>{formatSpan(Math.ceil((view.countdownTo - now) / 1000) * 1000)}后重试</span>;
  }
  if (view.since === undefined) return null;
  const ms = now - view.since;
  return <span className={s.meta}>{ms >= 1000 ? formatSpan(ms) : ""}</span>;
}

export interface ActivityTailProps {
  events: readonly ActivityEvent[];
  /** gateway session id：读 Core 报的回合阶段（turn.phase）。 */
  sessionId?: string | null;
}

/**
 * 执行历史最底下「进行中的尾部」（规格 §2.2）：`正在思考…`、`正在输出…`、
 * `已发送请求，等待模型响应`、`正在执行工具`，右边实时计时。说法见 lib/activity/tail.ts。
 */
export function ActivityTail({ events, sessionId }: ActivityTailProps) {
  const step = useSteadyActivity(events);
  const phase = useTurnPhase(sessionId);
  const fallback = useMemo(() => turnStartedAt(events) ?? undefined, [events]);
  const view = tailView(step, phase, fallback);
  const waiting = view.tone === "waiting";
  return (
    <li className={s.tail} data-tone={view.tone} data-motion="enter">
      <span className={s.icon} aria-hidden="true">
        {waiting ? <UserRound size={16} /> : <LoaderCircle className={s.spin} size={16} />}
      </span>
      <span className={s.body} role="status" aria-live="polite">
        <TransitionText text={view.text} className={s.text} />
        <TailTimer view={view} />
      </span>
    </li>
  );
}
