// 状态行的 React 绑定：事件 → 防抖后的「正在做什么」。聊天底部和会话列表共用。
// 计时（「· 21 秒」）不在这里刷新：只有真正显示计时的那个组件每秒重渲染。

import { useEffect, useMemo, useRef, useState } from "react";
import { activitySteps, steady, turnStartedAt, type SteadyOptions, type SteadyState, type SteadyStep } from "./steady";
import type { ActivityEvent } from "./types";

function sameStep(a: SteadyStep | null, b: SteadyStep | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.key === b.key &&
    a.text === b.text &&
    a.endedAt === b.endedAt &&
    a.important === b.important &&
    a.waiting === b.waiting &&
    a.tool === b.tool &&
    a.stage === b.stage &&
    a.said === b.said
  );
}

/** 状态行要显示的东西：防抖后的那一步，加上本回合开始的时间（计时从这里算）。 */
export interface SteadyActivity extends SteadyStep {
  /** 本回合开始的时间戳（ms）。 */
  sinceMs: number;
}

/**
 * 当前回合防抖后正在显示的那一步；回合不在进行时为 null。
 * 每步至少显示 700ms、常规步骤合并、重要步骤保证轮到，规则见 steady()。
 */
export function useSteadyActivity(
  events: readonly ActivityEvent[] | undefined,
  options: SteadyOptions = {},
): SteadyActivity | null {
  const steps = useMemo(() => activitySteps(events ?? []), [events]);
  const since = useMemo(() => turnStartedAt(events ?? []), [events]);
  const stateRef = useRef<SteadyState | null>(null);
  const stepsRef = useRef(steps);
  const { minMs, maxLagMs } = options;
  const [shown, setShown] = useState<SteadyStep | null>(() => {
    const result = steady(null, steps, Date.now(), { minMs, maxLagMs });
    stateRef.current = result.state;
    return result.shown;
  });

  useEffect(() => {
    stepsRef.current = steps;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const run = () => {
      const result = steady(stateRef.current, stepsRef.current, Date.now(), { minMs, maxLagMs });
      stateRef.current = result.state;
      setShown((prev) => (sameStep(prev, result.shown) ? prev : result.shown));
      if (result.nextCheckInMs !== null) timer = setTimeout(run, result.nextCheckInMs);
    };
    run();
    return () => {
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [steps, minMs, maxLagMs]);

  return useMemo(() => (shown ? { ...shown, sinceMs: since ?? shown.startedAt } : null), [shown, since]);
}

/** 每 intervalMs 刷新一次的当前时间；intervalMs 为 null 时不走（静止的条目不计时）。 */
export function useNow(intervalMs: number | null): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (intervalMs === null) return undefined;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}
