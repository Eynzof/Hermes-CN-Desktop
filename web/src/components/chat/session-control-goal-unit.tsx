import type { FormEvent } from "react";
import {
  ChatDeleteIcon,
  ChatPauseIcon,
  ChatPlayIcon,
  ChatStopIcon,
  CtrlChevronDownIcon,
  CtrlChevronUpIcon,
  CtrlCloseIcon,
  DocChecklistIcon,
  ImRefreshIcon,
  SysActivityIcon,
  SysClockIcon,
  SysShieldAlertIcon,
  SysShieldOkIcon,
  SysWarnIcon,
} from "@hermes/icons";
import type { SessionControlController } from "@/hooks/use-session-control";
import type {
  GoalSnapshot,
  HeartbeatSnapshot,
  LoopSnapshot,
} from "@/lib/session-control-rpc";
import {
  CADENCE_OPTIONS,
  computeHeartbeatRemainingSec,
  computeLoopRemainingSec,
  computeWaitBarrierRemainingSec,
  formatCountdownClock,
  formatGateStatus,
  formatIntervalLabel,
  formatPausedReason,
  formatWaitBarrierText,
  resolveCadenceKey,
  resolveGoalProgressPct,
  resolveGoalVisualState,
} from "./session-control-format";
import s from "./session-control-bar.module.css";
import d from "./session-control-drawer.module.css";

export interface GoalControlUnitProps {
  goal: GoalSnapshot;
  loop: LoopSnapshot | null;
  heartbeat: HeartbeatSnapshot | null;
  nowSec: number;
  expanded: boolean;
  confirmStop: boolean;
  newSubgoal: string;
  busy: boolean;
  controller: SessionControlController;
  onToggleExpand: () => void;
  onConfirmStopChange: (next: boolean) => void;
  onNewSubgoalChange: (next: string) => void;
  onSubmitSubgoal: (event: FormEvent) => Promise<void>;
}

export function GoalControlUnit({
  goal,
  loop,
  heartbeat,
  nowSec,
  expanded,
  confirmStop,
  newSubgoal,
  busy,
  controller,
  onToggleExpand,
  onConfirmStopChange,
  onNewSubgoalChange,
  onSubmitSubgoal,
}: GoalControlUnitProps) {
  const { state, label } = resolveGoalVisualState(goal);
  const progressPct = resolveGoalProgressPct(goal);
  const waitSec = computeWaitBarrierRemainingSec(goal.wait_barrier, nowSec);
  const loopSec = computeLoopRemainingSec(loop, nowSec);
  const hbSec = computeHeartbeatRemainingSec(heartbeat, nowSec);
  const activeCadenceKey = resolveCadenceKey(loop, heartbeat);

  if (goal.status === "done" && !expanded) {
    const summaryParts = [`共推进 ${goal.turns_used} 轮`];
    if (goal.subgoals.length > 0) summaryParts.push(`${goal.subgoals.length} 项子目标`);
    if (goal.last_reason?.trim()) summaryParts.push(goal.last_reason.trim());

    return (
      <div className={s.doneCard} data-testid="goal-done-card">
        <div className={s.doneCardRow}>
          <div className={s.doneCardMain}>
            <div className={s.doneCardTop}>
              <span className={s.stateBadge} data-state="done">
                <span className={s.statusDot} data-state="done" aria-hidden="true" />
                {label}
              </span>
              <span className={s.doneCardTitle} title={goal.title}>
                {goal.title}
              </span>
            </div>
            <div className={`${s.doneCardSummary} ${s.tabular}`}>{summaryParts.join(" · ")}</div>
          </div>
          <div className={s.doneCardActions}>
            <button type="button" className={s.ctrlBtn} onClick={onToggleExpand} disabled={busy}>
              查看清单
            </button>
            <button
              type="button"
              className={s.ctrlBtn}
              data-variant="primary"
              onClick={() => void controller.resumeGoal()}
              disabled={busy}
            >
              <ImRefreshIcon aria-hidden="true" />
              <span>重新激活</span>
            </button>
            <button
              type="button"
              className={s.ctrlBtn}
              data-variant="ghost"
              onClick={() => void controller.clearGoal()}
              disabled={busy}
            >
              <CtrlCloseIcon aria-hidden="true" />
              <span>清除</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!expanded) {
    const cadenceBadgeText =
      waitSec !== null
        ? formatCountdownClock(waitSec)
        : loop?.status === "active"
          ? loop.deferred_by_goal
            ? "等待目标"
            : loop.awaiting_response
              ? "巡检中"
              : loopSec !== null
                ? formatCountdownClock(loopSec)
                : formatIntervalLabel(loop.interval_seconds, loop.mode)
          : loop?.status === "paused"
            ? "循环暂停"
            : heartbeat?.status === "active" && hbSec !== null
              ? formatCountdownClock(hbSec)
              : heartbeat?.status === "paused"
                ? "心跳暂停"
                : null;

    return (
      <div className={s.collapsedBar} data-testid="goal-collapsed-bar">
        <div className={s.barLeft}>
          <span className={s.stateBadge} data-state={state}>
            <span className={s.statusDot} data-state={state} aria-hidden="true" />
            {label}
          </span>
          <button
            type="button"
            className={s.barTitleBtn}
            onClick={onToggleExpand}
            title={goal.title}
          >
            {goal.title}
          </button>
        </div>

        <div className={`${s.barMeta} ${s.tabular}`}>
          {goal.subgoals.length > 0 ? (
            <span className={s.metaChip} title="子目标数量">
              <DocChecklistIcon aria-hidden="true" />
              <span>{goal.subgoals.length} 项</span>
            </span>
          ) : null}
          <span className={s.metaChip} title="当前推进轮次">
            第 {goal.turns_used}/{goal.max_turns} 轮
          </span>
          {cadenceBadgeText ? (
            <span className={s.metaChip} title="节拍或等待倒计时">
              {waitSec !== null ? <SysClockIcon aria-hidden="true" /> : <SysActivityIcon aria-hidden="true" />}
              <span>{cadenceBadgeText}</span>
            </span>
          ) : null}
        </div>

        <span className={s.barSep} aria-hidden="true" />

        <div className={s.barActions}>
          {confirmStop ? (
            <>
              <button
                type="button"
                className={s.ctrlBtn}
                data-variant="danger-solid"
                disabled={busy}
                onClick={() => {
                  onConfirmStopChange(false);
                  void controller.clearGoal();
                }}
              >
                确认停止
              </button>
              <button
                type="button"
                className={s.ctrlBtn}
                data-variant="ghost"
                disabled={busy}
                onClick={() => onConfirmStopChange(false)}
              >
                取消
              </button>
            </>
          ) : (
            <>
              {goal.wait_barrier && goal.status === "active" ? (
                <button
                  type="button"
                  className={s.ctrlBtn}
                  data-variant="primary"
                  disabled={busy}
                  onClick={() => void controller.unwaitGoal()}
                >
                  <span>解除等待</span>
                </button>
              ) : null}
              {goal.status === "active" ? (
                <button
                  type="button"
                  className={s.ctrlBtn}
                  disabled={busy}
                  onClick={() => void controller.pauseGoal()}
                >
                  <ChatPauseIcon aria-hidden="true" />
                  <span>暂停</span>
                </button>
              ) : (
                <button
                  type="button"
                  className={s.ctrlBtn}
                  data-variant="primary"
                  disabled={busy}
                  onClick={() => void controller.resumeGoal()}
                >
                  <ChatPlayIcon aria-hidden="true" />
                  <span>继续</span>
                </button>
              )}
              <button
                type="button"
                className={s.ctrlBtn}
                data-variant="danger"
                disabled={busy}
                onClick={() => onConfirmStopChange(true)}
              >
                <ChatStopIcon aria-hidden="true" />
                <span>停止</span>
              </button>
              <button
                type="button"
                className={s.ctrlBtn}
                disabled={busy}
                onClick={onToggleExpand}
                aria-expanded={false}
              >
                <span>展开</span>
                <CtrlChevronUpIcon aria-hidden="true" />
              </button>
            </>
          )}
        </div>

        <div className={s.barProgressTrack} aria-hidden="true" />
        <div
          className={s.barProgressFill}
          data-testid="control-progress-fill"
          data-state={state}
          style={{ width: `${progressPct}%` }}
          aria-hidden="true"
        />
      </div>
    );
  }

  const pausedNoticeText =
    goal.status === "paused"
      ? formatPausedReason(goal.paused_reason) ||
        (goal.last_verdict === "blocked" && goal.last_reason?.trim() ? goal.last_reason.trim() : "")
      : "";

  const cadenceStatusText =
    loop && loop.status !== "done"
      ? loop.status === "paused"
        ? `循环已暂停 · 设定间隔 ${formatIntervalLabel(loop.interval_seconds, loop.mode)}`
        : loop.deferred_by_goal
          ? `等待当前目标推进完后唤醒 · 间隔 ${formatIntervalLabel(loop.interval_seconds, loop.mode)}`
          : loop.awaiting_response
            ? `正在执行第 ${loop.ticks_fired + 1} 次巡检…`
            : `下次唤醒 ${loopSec !== null ? formatCountdownClock(loopSec) : "--:--"} · 已巡检 ${loop.ticks_fired} 次`
      : heartbeat
        ? heartbeat.status === "paused"
          ? `心跳已暂停 · 间隔 ${formatIntervalLabel(heartbeat.interval_seconds)}`
          : `下次唤醒 ${hbSec !== null ? formatCountdownClock(hbSec) : "--:--"} · 已触发 ${heartbeat.fire_count} 次`
        : "未开启周期唤醒";

  const stopCondition = loop?.until.trim() || goal.contract.stop_when?.trim() || "";
  const cadencePrompt = loop?.prompt.trim() || heartbeat?.prompt.trim() || "";

  return (
    <div className={d.drawer} data-testid="goal-expanded-drawer">
      <div className={d.drawerHead}>
        <div className={d.drawerHeadMain}>
          <div className={`${d.drawerHeadMeta} ${s.tabular}`}>
            <span className={s.stateBadge} data-state={state}>
              <span className={s.statusDot} data-state={state} aria-hidden="true" />
              {label}
            </span>
            <span className={s.metaChip}>
              第 {goal.turns_used} / {goal.max_turns} 轮
            </span>
            {goal.gates.map((gate, idx) => {
              const gateStatus = formatGateStatus(gate);
              return (
                <span
                  key={`${gate.command}-${idx}`}
                  className={`${s.metaChip} ${s.mono}`}
                  data-tone={gateStatus.tone === "pending" ? undefined : gateStatus.tone}
                  title={`质量门禁：${gate.command}（尝试 ${gate.attempts}/${gate.max_retries}）`}
                >
                  {gateStatus.tone === "err" ? (
                    <SysShieldAlertIcon aria-hidden="true" />
                  ) : (
                    <SysShieldOkIcon aria-hidden="true" />
                  )}
                  <span>
                    {gate.command} · {gateStatus.label}
                  </span>
                </span>
              );
            })}
          </div>

          <h3 className={d.drawerTitle}>{goal.title}</h3>

          {goal.wait_barrier && goal.status === "active" ? (
            <div className={d.noticeBanner} role="status">
              <div className={d.noticeBannerMain}>
                <SysClockIcon aria-hidden="true" />
                <span>{formatWaitBarrierText(goal.wait_barrier, nowSec)}</span>
              </div>
              <button
                type="button"
                className={s.ctrlBtn}
                data-variant="primary"
                disabled={busy}
                onClick={() => void controller.unwaitGoal()}
              >
                解除等待
              </button>
            </div>
          ) : null}

          {pausedNoticeText ? (
            <div
              className={d.noticeBanner}
              data-tone={state === "blocked" ? "blocked" : undefined}
              role="status"
            >
              <div className={d.noticeBannerMain}>
                <SysWarnIcon aria-hidden="true" />
                <span>{pausedNoticeText}</span>
              </div>
            </div>
          ) : null}
        </div>

        <div className={d.drawerHeadActions}>
          {confirmStop ? (
            <>
              <button
                type="button"
                className={s.ctrlBtn}
                data-variant="danger-solid"
                disabled={busy}
                onClick={() => {
                  onConfirmStopChange(false);
                  void controller.clearGoal();
                }}
              >
                确认停止目标
              </button>
              <button
                type="button"
                className={s.ctrlBtn}
                data-variant="ghost"
                disabled={busy}
                onClick={() => onConfirmStopChange(false)}
              >
                取消
              </button>
            </>
          ) : goal.status === "done" ? (
            <>
              <button
                type="button"
                className={s.ctrlBtn}
                data-variant="primary"
                disabled={busy}
                onClick={() => void controller.resumeGoal()}
              >
                <ImRefreshIcon aria-hidden="true" />
                <span>重新激活</span>
              </button>
              <button
                type="button"
                className={s.ctrlBtn}
                data-variant="ghost"
                disabled={busy}
                onClick={() => void controller.clearGoal()}
              >
                <CtrlCloseIcon aria-hidden="true" />
                <span>清除</span>
              </button>
              <button
                type="button"
                className={s.ctrlBtn}
                disabled={busy}
                onClick={onToggleExpand}
                aria-expanded
              >
                <span>收起</span>
                <CtrlChevronDownIcon aria-hidden="true" />
              </button>
            </>
          ) : (
            <>
              {goal.status === "active" ? (
                <button
                  type="button"
                  className={s.ctrlBtn}
                  disabled={busy}
                  onClick={() => void controller.pauseGoal()}
                >
                  <ChatPauseIcon aria-hidden="true" />
                  <span>暂停</span>
                </button>
              ) : (
                <button
                  type="button"
                  className={s.ctrlBtn}
                  data-variant="primary"
                  disabled={busy}
                  onClick={() => void controller.resumeGoal()}
                >
                  <ChatPlayIcon aria-hidden="true" />
                  <span>继续推进</span>
                </button>
              )}
              <button
                type="button"
                className={s.ctrlBtn}
                data-variant="danger"
                disabled={busy}
                onClick={() => onConfirmStopChange(true)}
              >
                <ChatStopIcon aria-hidden="true" />
                <span>停止</span>
              </button>
              <button
                type="button"
                className={s.ctrlBtn}
                disabled={busy}
                onClick={onToggleExpand}
                aria-expanded
              >
                <span>收起</span>
                <CtrlChevronDownIcon aria-hidden="true" />
              </button>
            </>
          )}
        </div>
      </div>

      <div className={d.drawerSection}>
        <div className={d.sectionHead}>
          <div className={`${d.sectionTitleGroup} ${s.tabular}`}>
            <span className={d.sectionTitle}>子目标清单</span>
            <span className={d.sectionCount}>{goal.subgoals.length} 项</span>
            <span className={d.miniProgress} aria-hidden="true">
              <span
                className={d.miniProgressFill}
                data-state={state}
                style={{ width: `${progressPct}%` }}
              />
            </span>
          </div>
          {goal.status !== "done" && goal.subgoals.length > 1 ? (
            <button
              type="button"
              className={s.ctrlBtn}
              data-variant="ghost"
              disabled={busy}
              onClick={() => void controller.clearSubgoals()}
            >
              清空全部
            </button>
          ) : null}
        </div>

        {goal.subgoals.length > 0 ? (
          <div className={d.subgoalList} role="list" aria-label="子目标清单">
            {goal.subgoals.map((text, idx) => (
              <div key={`${idx}-${text}`} className={d.subgoalItem} role="listitem">
                <span className={`${d.subgoalOrdinal} ${s.tabular}`}>{idx + 1}</span>
                <span className={d.subgoalText}>{text}</span>
                {goal.status !== "done" ? (
                  <button
                    type="button"
                    className={d.rowIconBtn}
                    disabled={busy}
                    onClick={() => void controller.removeSubgoal(idx + 1)}
                    aria-label={`删除第 ${idx + 1} 项子目标`}
                    title="删除此子目标"
                  >
                    <ChatDeleteIcon aria-hidden="true" />
                  </button>
                ) : null}
              </div>
            ))}
          </div>
        ) : (
          <div className={d.subgoalEmpty}>暂无补充子目标，可在下方随时追加验收细项。</div>
        )}

        {goal.status !== "done" ? (
          <form className={d.subgoalAddForm} onSubmit={(ev) => void onSubmitSubgoal(ev)}>
            <input
              type="text"
              className={d.subgoalAddInput}
              value={newSubgoal}
              onChange={(ev) => onNewSubgoalChange(ev.target.value)}
              placeholder="新增子目标，按回车添加…"
              disabled={busy}
              aria-label="新增子目标"
            />
            <button
              type="submit"
              className={s.ctrlBtn}
              data-size="md"
              disabled={busy || !newSubgoal.trim()}
            >
              添加
            </button>
          </form>
        ) : null}
      </div>

      {goal.status !== "done" ? (
        <div className={d.drawerCadence}>
          <div className={d.cadenceRow}>
            <div className={d.cadenceInfo}>
              <span className={d.cadenceLabel}>
                <SysActivityIcon aria-hidden="true" />
                <span>心跳节拍</span>
              </span>
              <span className={`${d.cadenceMeta} ${s.tabular}`}>{cadenceStatusText}</span>
            </div>

            <div className={d.cadenceControls}>
              {loop && loop.status !== "done" ? (
                <button
                  type="button"
                  className={s.ctrlBtn}
                  disabled={busy}
                  onClick={() =>
                    void (loop.status === "paused"
                      ? controller.resumeLoop()
                      : controller.pauseLoop())
                  }
                >
                  {loop.status === "paused" ? "恢复循环" : "暂停循环"}
                </button>
              ) : heartbeat ? (
                <button
                  type="button"
                  className={s.ctrlBtn}
                  disabled={busy}
                  onClick={() =>
                    void (heartbeat.status === "paused"
                      ? controller.resumeHeartbeat()
                      : controller.pauseHeartbeat())
                  }
                >
                  {heartbeat.status === "paused" ? "恢复心跳" : "暂停心跳"}
                </button>
              ) : null}

              <div className={d.segmented} role="group" aria-label="心跳间隔设置">
                {CADENCE_OPTIONS.map((opt) => (
                  <button
                    key={opt.key}
                    type="button"
                    className={d.segBtn}
                    data-active={activeCadenceKey === opt.key}
                    aria-pressed={activeCadenceKey === opt.key}
                    disabled={busy}
                    onClick={() => void controller.setCadence(opt.key)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {stopCondition || cadencePrompt || goal.contract.verification ? (
            <div className={d.cadenceDetail}>
              {goal.contract.verification ? (
                <span className={d.cadenceDetailItem}>
                  <strong>验收标准：</strong>
                  <span>{goal.contract.verification}</span>
                </span>
              ) : null}
              {stopCondition ? (
                <span className={d.cadenceDetailItem}>
                  <strong>停止条件：</strong>
                  <span>{stopCondition}</span>
                </span>
              ) : null}
              {cadencePrompt ? (
                <span className={d.cadenceDetailItem}>
                  <strong>心跳检查：</strong>
                  <span>{cadencePrompt}</span>
                </span>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
