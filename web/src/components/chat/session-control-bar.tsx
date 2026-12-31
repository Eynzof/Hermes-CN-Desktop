import { useEffect, useState, type FormEvent } from "react";
import { CtrlCloseIcon } from "@hermes/icons";
import type { SessionControlController } from "@/hooks/use-session-control";
import { GoalControlUnit } from "./session-control-goal-unit";
import {
  HeartbeatOnlyControlUnit,
  LoopOnlyControlUnit,
} from "./session-control-cadence-unit";
import s from "./session-control-bar.module.css";

export interface SessionControlBarProps {
  controller: SessionControlController | null | undefined;
  scopeKey?: string;
  disabled?: boolean;
  defaultExpanded?: boolean;
}

function useLiveNowSec(active: boolean): number {
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    if (!active) return;
    setNowSec(Math.floor(Date.now() / 1000));
    const timer = window.setInterval(() => {
      setNowSec(Math.floor(Date.now() / 1000));
    }, 1_000);
    return () => window.clearInterval(timer);
  }, [active]);
  return nowSec;
}

export function SessionControlBar({
  controller,
  scopeKey,
  disabled = false,
  defaultExpanded = false,
}: SessionControlBarProps) {
  const effectiveScopeKey = scopeKey ?? controller?.scopeKey ?? "";
  const [trackedScopeKey, setTrackedScopeKey] = useState(effectiveScopeKey);
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [confirmStop, setConfirmStop] = useState(false);
  const [newSubgoal, setNewSubgoal] = useState("");

  // Synchronously reset local UI state (armed stop confirmation, subgoal draft, drawer)
  // when switching directly from one non-empty session to another.
  if (effectiveScopeKey !== trackedScopeKey) {
    setTrackedScopeKey(effectiveScopeKey);
    setExpanded(defaultExpanded);
    setConfirmStop(false);
    setNewSubgoal("");
  }

  const snapshot = controller?.snapshot ?? null;
  const goal = snapshot?.goal ?? null;
  const loop = snapshot?.loop ?? null;
  const heartbeat = snapshot?.heartbeat ?? null;

  useEffect(() => {
    if (!goal && !loop && !heartbeat) {
      setExpanded(defaultExpanded);
      setConfirmStop(false);
      setNewSubgoal("");
    }
  }, [defaultExpanded, goal, heartbeat, loop]);

  const needsLiveClock = Boolean(
    (goal?.status === "active" && goal.wait_barrier?.type === "until") ||
      (loop?.status === "active" && !loop.awaiting_response && !loop.deferred_by_goal) ||
      (heartbeat?.status === "active" && heartbeat.interval_seconds > 0),
  );
  const nowSec = useLiveNowSec(needsLiveClock);

  if (!controller || !controller.hasControl || !snapshot) {
    return null;
  }

  const busy = disabled || Boolean(controller.busyAction);
  const feedbackStrip =
    controller.error ? (
      <div className={s.feedback} data-tone="error" role="alert">
        <span className={s.feedbackText}>{controller.error}</span>
        <button
          type="button"
          className={s.ctrlBtn}
          data-variant="ghost"
          onClick={controller.clearError}
          aria-label="关闭错误提示"
        >
          <CtrlCloseIcon aria-hidden="true" />
          <span>关闭</span>
        </button>
      </div>
    ) : controller.feedback ? (
      <div className={s.feedback} role="status">
        <span className={s.feedbackText}>{controller.feedback}</span>
        <button
          type="button"
          className={s.ctrlBtn}
          data-variant="ghost"
          onClick={controller.dismissFeedback}
          aria-label="关闭提示"
        >
          <CtrlCloseIcon aria-hidden="true" />
          <span>关闭</span>
        </button>
      </div>
    ) : null;

  const handleAddSubgoal = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = newSubgoal.trim();
    if (!trimmed || busy) return;
    const ok = await controller.addSubgoal(trimmed);
    if (ok) setNewSubgoal("");
  };

  const toggleExpand = () => {
    setExpanded((prev) => !prev);
    setConfirmStop(false);
  };

  if (goal) {
    return (
      <div className={s.root} data-testid="session-control-bar">
        {feedbackStrip}
        <GoalControlUnit
          goal={goal}
          loop={loop}
          heartbeat={heartbeat}
          nowSec={nowSec}
          expanded={expanded}
          confirmStop={confirmStop}
          newSubgoal={newSubgoal}
          busy={busy}
          controller={controller}
          onToggleExpand={toggleExpand}
          onConfirmStopChange={setConfirmStop}
          onNewSubgoalChange={setNewSubgoal}
          onSubmitSubgoal={handleAddSubgoal}
        />
      </div>
    );
  }

  if (loop) {
    return (
      <div className={s.root} data-testid="session-control-bar">
        {feedbackStrip}
        <LoopOnlyControlUnit
          loop={loop}
          nowSec={nowSec}
          expanded={expanded}
          confirmStop={confirmStop}
          busy={busy}
          controller={controller}
          onToggleExpand={toggleExpand}
          onConfirmStopChange={setConfirmStop}
        />
      </div>
    );
  }

  if (heartbeat) {
    return (
      <div className={s.root} data-testid="session-control-bar">
        {feedbackStrip}
        <HeartbeatOnlyControlUnit
          heartbeat={heartbeat}
          nowSec={nowSec}
          expanded={expanded}
          confirmStop={confirmStop}
          busy={busy}
          controller={controller}
          onToggleExpand={toggleExpand}
          onConfirmStopChange={setConfirmStop}
        />
      </div>
    );
  }

  return null;
}
