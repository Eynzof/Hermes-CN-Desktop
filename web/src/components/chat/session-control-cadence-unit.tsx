import {
  ChatPauseIcon,
  ChatPlayIcon,
  ChatStopIcon,
  CtrlChevronDownIcon,
  CtrlChevronUpIcon,
  SysActivityIcon,
  SysClockIcon,
  SysWarnIcon,
} from "@hermes/icons";
import type { SessionControlController } from "@/hooks/use-session-control";
import type { HeartbeatSnapshot, LoopSnapshot } from "@/lib/session-control-rpc";
import {
  CADENCE_OPTIONS,
  computeHeartbeatRemainingSec,
  computeLoopRemainingSec,
  formatCountdownClock,
  formatIntervalLabel,
  formatPausedReason,
  LOOP_ONLY_CADENCE_OPTIONS,
  resolveCadenceKey,
  resolveLoopProgressPct,
  type ControlVisualState,
} from "./session-control-format";
import s from "./session-control-bar.module.css";
import d from "./session-control-drawer.module.css";

export interface LoopOnlyControlUnitProps {
  loop: LoopSnapshot;
  nowSec: number;
  expanded: boolean;
  confirmStop: boolean;
  busy: boolean;
  controller: SessionControlController;
  onToggleExpand: () => void;
  onConfirmStopChange: (next: boolean) => void;
}

export function LoopOnlyControlUnit({
  loop,
  nowSec,
  expanded,
  confirmStop,
  busy,
  controller,
  onToggleExpand,
  onConfirmStopChange,
}: LoopOnlyControlUnitProps) {
  const isDone = loop.status === "done";
  const isPaused = loop.status === "paused";
  const stateKey: ControlVisualState = isDone ? "done" : isPaused ? "paused" : "loop";
  const stateLabel = isDone
    ? "已完成"
    : isPaused
      ? "循环暂停"
      : loop.awaiting_response
        ? "执行中"
        : "循环中";
  const remainingSec = computeLoopRemainingSec(loop, nowSec);
  const tickCap = loop.times > 0 ? loop.times : loop.max_ticks;
  const tickLabel = `已执行 ${loop.ticks_fired}${tickCap > 0 ? `/${tickCap}` : ""} 次`;
  const countdownText = isDone
    ? "已结束"
    : isPaused
      ? "已暂停"
      : loop.awaiting_response
        ? "本轮执行中"
        : remainingSec !== null
          ? `下轮 ${formatCountdownClock(remainingSec)}`
          : formatIntervalLabel(loop.interval_seconds, loop.mode);
  const progressPct = resolveLoopProgressPct(loop);
  const activeCadenceKey = resolveCadenceKey(loop, null);

  if (!expanded) {
    return (
      <div className={s.collapsedBar} data-testid="loop-collapsed-bar">
        <div className={s.barLeft}>
          <span className={s.stateBadge} data-state={stateKey}>
            <span className={s.statusDot} data-state={stateKey} aria-hidden="true" />
            {stateLabel}
          </span>
          <button
            type="button"
            className={s.barTitleBtn}
            onClick={onToggleExpand}
            title={loop.prompt}
          >
            {loop.prompt}
          </button>
        </div>

        <div className={`${s.barMeta} ${s.tabular}`}>
          <span className={s.metaChip}>
            <SysClockIcon aria-hidden="true" />
            <span>{countdownText}</span>
          </span>
          <span className={s.metaChip}>{tickLabel}</span>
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
                  void controller.stopLoop();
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
              {isPaused || isDone ? (
                <button
                  type="button"
                  className={s.ctrlBtn}
                  data-variant="primary"
                  disabled={busy}
                  onClick={() => void controller.resumeLoop()}
                >
                  <ChatPlayIcon aria-hidden="true" />
                  <span>恢复</span>
                </button>
              ) : (
                <button
                  type="button"
                  className={s.ctrlBtn}
                  disabled={busy}
                  onClick={() => void controller.pauseLoop()}
                >
                  <ChatPauseIcon aria-hidden="true" />
                  <span>暂停</span>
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
          data-state={stateKey}
          style={{ width: `${progressPct}%` }}
          aria-hidden="true"
        />
      </div>
    );
  }

  const noticeText = isPaused
    ? formatPausedReason(loop.paused_reason)
    : isDone
      ? loop.last_stop_reason?.trim() || ""
      : "";

  return (
    <div className={d.drawer} data-testid="loop-expanded-drawer">
      <div className={d.drawerHead}>
        <div className={d.drawerHeadMain}>
          <div className={`${d.drawerHeadMeta} ${s.tabular}`}>
            <span className={s.stateBadge} data-state={stateKey}>
              <span className={s.statusDot} data-state={stateKey} aria-hidden="true" />
              {stateLabel}
            </span>
            <span className={s.metaChip}>{tickLabel}</span>
            <span className={s.metaChip}>
              <SysClockIcon aria-hidden="true" />
              <span>{countdownText}</span>
            </span>
          </div>
          <h3 className={d.drawerTitle}>{loop.prompt}</h3>
          {noticeText ? (
            <div className={d.noticeBanner} role="status">
              <div className={d.noticeBannerMain}>
                <SysWarnIcon aria-hidden="true" />
                <span>{noticeText}</span>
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
                  void controller.stopLoop();
                }}
              >
                确认停止循环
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
              {isPaused || isDone ? (
                <button
                  type="button"
                  className={s.ctrlBtn}
                  data-variant="primary"
                  disabled={busy}
                  onClick={() => void controller.resumeLoop()}
                >
                  <ChatPlayIcon aria-hidden="true" />
                  <span>恢复</span>
                </button>
              ) : (
                <button
                  type="button"
                  className={s.ctrlBtn}
                  disabled={busy}
                  onClick={() => void controller.pauseLoop()}
                >
                  <ChatPauseIcon aria-hidden="true" />
                  <span>暂停</span>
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

      <div className={d.drawerCadence}>
        <div className={d.cadenceRow}>
          <div className={d.cadenceInfo}>
            <span className={d.cadenceLabel}>
              <SysActivityIcon aria-hidden="true" />
              <span>循环节拍</span>
            </span>
            <span className={d.cadenceMeta}>
              当前为 {formatIntervalLabel(loop.interval_seconds, loop.mode)}
            </span>
          </div>
          <div className={d.segmented} role="group" aria-label="循环间隔设置">
            {LOOP_ONLY_CADENCE_OPTIONS.map((opt) => (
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
        {loop.until.trim() ? (
          <div className={d.cadenceDetail}>
            <span className={d.cadenceDetailItem}>
              <strong>停止条件：</strong>
              <span>{loop.until.trim()}</span>
            </span>
          </div>
        ) : null}
      </div>
    </div>
  );
}

export interface HeartbeatOnlyControlUnitProps {
  heartbeat: HeartbeatSnapshot;
  nowSec: number;
  expanded: boolean;
  confirmStop: boolean;
  busy: boolean;
  controller: SessionControlController;
  onToggleExpand: () => void;
  onConfirmStopChange: (next: boolean) => void;
}

export function HeartbeatOnlyControlUnit({
  heartbeat,
  nowSec,
  expanded,
  confirmStop,
  busy,
  controller,
  onToggleExpand,
  onConfirmStopChange,
}: HeartbeatOnlyControlUnitProps) {
  const isPaused = heartbeat.status === "paused";
  const stateKey: ControlVisualState = isPaused ? "paused" : "loop";
  const stateLabel = isPaused ? "心跳暂停" : "心跳中";
  const remainingSec = computeHeartbeatRemainingSec(heartbeat, nowSec);
  const countdownText = isPaused
    ? "已暂停"
    : remainingSec !== null
      ? `下轮 ${formatCountdownClock(remainingSec)}`
      : formatIntervalLabel(heartbeat.interval_seconds);
  const activeCadenceKey = resolveCadenceKey(null, heartbeat);

  if (!expanded) {
    return (
      <div className={s.collapsedBar} data-testid="heartbeat-collapsed-bar">
        <div className={s.barLeft}>
          <span className={s.stateBadge} data-state={stateKey}>
            <span className={s.statusDot} data-state={stateKey} aria-hidden="true" />
            {stateLabel}
          </span>
          <button
            type="button"
            className={s.barTitleBtn}
            onClick={onToggleExpand}
            title={heartbeat.prompt}
          >
            {heartbeat.prompt}
          </button>
        </div>
        <div className={`${s.barMeta} ${s.tabular}`}>
          <span className={s.metaChip}>
            <SysClockIcon aria-hidden="true" />
            <span>{countdownText}</span>
          </span>
          <span className={s.metaChip}>已触发 {heartbeat.fire_count} 次</span>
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
                  void controller.clearHeartbeat();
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
              {isPaused ? (
                <button
                  type="button"
                  className={s.ctrlBtn}
                  data-variant="primary"
                  disabled={busy}
                  onClick={() => void controller.resumeHeartbeat()}
                >
                  <ChatPlayIcon aria-hidden="true" />
                  <span>恢复</span>
                </button>
              ) : (
                <button
                  type="button"
                  className={s.ctrlBtn}
                  disabled={busy}
                  onClick={() => void controller.pauseHeartbeat()}
                >
                  <ChatPauseIcon aria-hidden="true" />
                  <span>暂停</span>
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
      </div>
    );
  }

  return (
    <div className={d.drawer} data-testid="heartbeat-expanded-drawer">
      <div className={d.drawerHead}>
        <div className={d.drawerHeadMain}>
          <div className={`${d.drawerHeadMeta} ${s.tabular}`}>
            <span className={s.stateBadge} data-state={stateKey}>
              <span className={s.statusDot} data-state={stateKey} aria-hidden="true" />
              {stateLabel}
            </span>
            <span className={s.metaChip}>已触发 {heartbeat.fire_count} 次</span>
            <span className={s.metaChip}>
              <SysClockIcon aria-hidden="true" />
              <span>{countdownText}</span>
            </span>
          </div>
          <h3 className={d.drawerTitle}>{heartbeat.prompt}</h3>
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
                  void controller.clearHeartbeat();
                }}
              >
                确认停止心跳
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
              {isPaused ? (
                <button
                  type="button"
                  className={s.ctrlBtn}
                  data-variant="primary"
                  disabled={busy}
                  onClick={() => void controller.resumeHeartbeat()}
                >
                  <ChatPlayIcon aria-hidden="true" />
                  <span>恢复</span>
                </button>
              ) : (
                <button
                  type="button"
                  className={s.ctrlBtn}
                  disabled={busy}
                  onClick={() => void controller.pauseHeartbeat()}
                >
                  <ChatPauseIcon aria-hidden="true" />
                  <span>暂停</span>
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

      <div className={d.drawerCadence}>
        <div className={d.cadenceRow}>
          <div className={d.cadenceInfo}>
            <span className={d.cadenceLabel}>
              <SysActivityIcon aria-hidden="true" />
              <span>心跳节拍</span>
            </span>
            <span className={d.cadenceMeta}>
              当前每 {formatIntervalLabel(heartbeat.interval_seconds)} 唤醒一次
            </span>
          </div>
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
    </div>
  );
}
