import type {
  CadenceOptionKey,
  GoalGateSnapshot,
  GoalSnapshot,
  HeartbeatSnapshot,
  LoopSnapshot,
  WaitBarrierTarget,
  WaitBarrierUntil,
} from "@/lib/session-control-rpc";

export type ControlVisualState = "running" | "loop" | "waiting" | "paused" | "blocked" | "done";

export interface CadenceOption {
  key: CadenceOptionKey;
  label: string;
  seconds: number;
}

export const CADENCE_OPTIONS: readonly CadenceOption[] = [
  { key: "off", label: "关闭", seconds: 0 },
  { key: "60", label: "1 分钟", seconds: 60 },
  { key: "300", label: "5 分钟", seconds: 300 },
  { key: "900", label: "15 分钟", seconds: 900 },
  { key: "1800", label: "30 分钟", seconds: 1800 },
  { key: "self_paced", label: "自适应", seconds: 0 },
];

export const LOOP_ONLY_CADENCE_OPTIONS: readonly CadenceOption[] = CADENCE_OPTIONS.filter(
  (opt) => opt.key !== "off",
);

export function formatCountdownClock(remainingSeconds: number): string {
  const clamped = Math.max(0, Math.ceil(remainingSeconds));
  const hours = Math.floor(clamped / 3600);
  const minutes = Math.floor((clamped % 3600) / 60);
  const seconds = clamped % 60;
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
  }
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

export function formatIntervalLabel(seconds: number, mode?: string): string {
  if (mode === "self_paced") return "自适应";
  if (!Number.isFinite(seconds) || seconds <= 0) return "未开启";
  if (seconds % 3600 === 0) return `${seconds / 3600} 小时`;
  if (seconds % 60 === 0) return `${seconds / 60} 分钟`;
  return `${Math.round(seconds)} 秒`;
}

export function resolveCadenceKey(
  loop: LoopSnapshot | null,
  heartbeat: HeartbeatSnapshot | null,
): CadenceOptionKey | null {
  if (loop && loop.status !== "done") {
    if (loop.mode === "self_paced") return "self_paced";
    if (loop.interval_seconds === 60) return "60";
    if (loop.interval_seconds === 300) return "300";
    if (loop.interval_seconds === 900) return "900";
    if (loop.interval_seconds === 1800) return "1800";
    return null;
  }
  if (heartbeat) {
    if (heartbeat.interval_seconds === 60) return "60";
    if (heartbeat.interval_seconds === 300) return "300";
    if (heartbeat.interval_seconds === 900) return "900";
    if (heartbeat.interval_seconds === 1800) return "1800";
    return null;
  }
  return "off";
}

export function resolveGoalVisualState(goal: GoalSnapshot): {
  state: ControlVisualState;
  label: string;
} {
  if (goal.status === "done") return { state: "done", label: "已完成" };
  if (goal.status === "paused") {
    if (goal.last_verdict === "blocked") {
      return { state: "blocked", label: "等待处理" };
    }
    return { state: "paused", label: "已暂停" };
  }
  if (goal.wait_barrier) return { state: "waiting", label: "等待中" };
  return { state: "running", label: "推进中" };
}

export function resolveGoalProgressPct(goal: GoalSnapshot): number {
  if (goal.status === "done") return 100;
  if (goal.max_turns <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((goal.turns_used / goal.max_turns) * 100)));
}

export function resolveLoopProgressPct(loop: LoopSnapshot): number {
  if (loop.status === "done") return 100;
  const cap = loop.times > 0 ? loop.times : loop.max_ticks;
  if (cap <= 0) return loop.ticks_fired > 0 ? 35 : 10;
  return Math.max(4, Math.min(100, Math.round((loop.ticks_fired / cap) * 100)));
}

export function computeWaitBarrierRemainingSec(
  barrier: WaitBarrierUntil | WaitBarrierTarget | null | undefined,
  nowSec: number,
): number | null {
  if (!barrier || barrier.type !== "until") return null;
  return Math.max(0, Math.ceil(barrier.until_at - nowSec));
}

export function computeLoopRemainingSec(loop: LoopSnapshot | null, nowSec: number): number | null {
  if (!loop || loop.status !== "active" || loop.awaiting_response || loop.deferred_by_goal) {
    return null;
  }
  if (loop.next_due_at > 0) {
    return Math.max(0, Math.ceil(loop.next_due_at - nowSec));
  }
  const base = loop.last_fired_at || loop.created_at;
  const delay = loop.current_delay || loop.interval_seconds;
  if (base > 0 && delay > 0) {
    return Math.max(0, Math.ceil(base + delay - nowSec));
  }
  return null;
}

export function computeHeartbeatRemainingSec(
  heartbeat: HeartbeatSnapshot | null,
  nowSec: number,
): number | null {
  if (!heartbeat || heartbeat.status !== "active" || heartbeat.interval_seconds <= 0) {
    return null;
  }
  const base = heartbeat.last_fired_at || heartbeat.created_at;
  if (base <= 0) return heartbeat.interval_seconds;
  return Math.max(0, Math.ceil(base + heartbeat.interval_seconds - nowSec));
}

export function formatWaitBarrierText(
  barrier: WaitBarrierUntil | WaitBarrierTarget,
  nowSec: number,
): string {
  const suffix = barrier.reason?.trim() ? `：${barrier.reason.trim()}` : "";
  if (barrier.type === "until") {
    const remaining = computeWaitBarrierRemainingSec(barrier, nowSec) ?? 0;
    return `定时等待（剩余 ${formatCountdownClock(remaining)}）${suffix}`;
  }
  if (barrier.type === "pid") {
    return `等待进程 PID ${barrier.target}${suffix}`;
  }
  return `等待关联会话 ${barrier.target}${suffix}`;
}

export function formatGateStatus(gate: GoalGateSnapshot): {
  tone: "ok" | "err" | "pending";
  label: string;
} {
  if (gate.last_exit_code === 0) {
    return { tone: "ok", label: "已通过" };
  }
  if (typeof gate.last_exit_code === "number") {
    return { tone: "err", label: `未通过 (${gate.last_exit_code})` };
  }
  return { tone: "pending", label: "待验证" };
}

export function formatPausedReason(reason: string | null | undefined): string {
  const trimmed = reason?.trim() ?? "";
  if (!trimmed) return "";
  if (trimmed === "user-paused") {
    return "已手动暂停，可调整子目标或确认状态后继续推进。";
  }
  if (trimmed === "budget-exhausted" || trimmed === "max-turns") {
    return "已达到当前最大推进轮次上限，确认进展后可继续推进。";
  }
  return trimmed;
}
