import { useEffect } from "react";
import type { CronJob } from "@hermes/protocol";
import { ChatPlayIcon, ChatStopIcon } from "@hermes/icons";
import { Badge, Button, IconButton, StatusDot, Switch } from "@hermes/shared-ui";
import { cronJobProfile, useCancelCronRun, usePendingCronActions } from "@/hooks/use-cron";
import { cronJobKey } from "@/lib/cron-results";
import { stripMarkdownPreview } from "@/lib/strip-markdown-preview";
import {
  canScheduleCronJob,
  formatTime,
  humanizeSchedule,
  isPaused,
  lastStatusBadge,
  promptPreview,
  statusLabel,
  statusTone,
  text,
  titleOf,
} from "./cron-display";
import { deliveryLabel } from "./delivery-target";
import s from "@/routes/cron.module.css";

interface CronJobRowProps {
  job: CronJob;
  selected: boolean;
  unseen: boolean;
  active: { id?: string | null } | null;
  onOpenDetail: () => void;
  onOpenRuns: () => void;
  onPauseResume: () => void;
  onTrigger: () => void;
  onStopNotice: (key: string, feedback: { tone: "info" | "error"; message: string }) => void;
}

export function CronJobRow({
  job,
  selected,
  unseen,
  active,
  onOpenDetail,
  onOpenRuns,
  onPauseResume,
  onTrigger,
  onStopNotice,
}: CronJobRowProps) {
  const key = cronJobKey(job);
  const title = titleOf(job);
  const paused = isPaused(job);
  const schedulable = canScheduleCronJob(job);
  const { triggering, changingSchedule, deleting } = usePendingCronActions(job);
  const busy = triggering || changingSchedule || deleting;
  const cancel = useCancelCronRun(job, active);

  useEffect(() => {
    if (!cancel.message) return;
    onStopNotice(key, { tone: cancel.error ? "error" : "info", message: cancel.message });
  }, [cancel.error, cancel.message, key, onStopNotice]);
  const schedule = humanizeSchedule(job);
  const profile = cronJobProfile(job);
  const deliver = deliveryLabel(text(job.deliver));
  const summary = stripMarkdownPreview(promptPreview(job), 120);
  const nextRun = formatTime(job.next_run_at ?? job.next_run);
  const lastBadge = lastStatusBadge(job);
  const dotTone = active ? "live" : statusTone(job);
  const badgeTone = active
    ? "live"
    : dotTone === "ok"
      ? "success"
      : dotTone === "warn"
        ? "warning"
        : dotTone === "err"
          ? "danger"
          : "neutral";

  return (
    <div
      role="listitem"
      className={s.listRow}
      data-selected={selected ? "true" : undefined}
    >
      <div className={s.rowPrimary}>
        <button
          type="button"
          className={s.rowMainButton}
          onClick={onOpenDetail}
          aria-label={`查看 ${title} 详情`}
        >
          <span className={s.rowTitleLine}>
            <StatusDot tone={dotTone} size="sm" />
            <span className={s.rowTitle}>{title}</span>
          </span>
          <span className={s.rowSummary}>{summary}</span>
        </button>
        {unseen ? (
          <button
            type="button"
            className={s.newResultButton}
            onClick={onOpenRuns}
            aria-label={`查看 ${title} 的新结果`}
          >
            新结果
          </button>
        ) : null}
      </div>

      <button type="button" className={s.rowCellButton} onClick={onOpenDetail} title={schedule.raw}>
        <span className={s.cellLabel}>计划</span>
        <span className={s.cellValue}>{schedule.label}</span>
      </button>

      <button type="button" className={s.rowCellButton} onClick={onOpenDetail}>
        <span className={s.cellLabel}>档案 / 投递</span>
        <span className={s.cellValue}>{profile} · {deliver}</span>
      </button>

      <button type="button" className={s.rowCellButton} onClick={onOpenDetail}>
        <span className={s.cellLabel}>下次运行</span>
        <span className={s.cellValue}>{nextRun}</span>
        <span className={s.cellSub}>
          {lastBadge ? `上次${lastBadge.label}` : "未运行"}
        </span>
      </button>

      <div className={s.rowActions}>
        <Badge tone={badgeTone} size="sm">{active ? "执行中" : statusLabel(job)}</Badge>
        {schedulable ? (
          <Switch
            size="sm"
            checked={!paused}
            disabled={changingSchedule || deleting}
            aria-label={`启停 ${title}`}
            title={paused ? "只恢复后续计划，不立即运行" : "暂停后续计划，不停止本次运行"}
            onCheckedChange={() => onPauseResume()}
          />
        ) : null}
        {active ? (
          <Button
            variant="soft"
            tone="danger"
            size="xs"
            leadingIcon={<ChatStopIcon size={12} />}
            aria-label={`停止 ${title}`}
            title="只停止这次执行，后续计划不变"
            disabled={cancel.disabled}
            onClick={cancel.stop}
          >
            停止
          </Button>
        ) : schedulable ? (
          <IconButton
            variant="outline"
            size="sm"
            aria-label={paused ? `恢复并立即运行 ${title}` : `立即运行 ${title}`}
            title={paused ? "恢复并立即运行" : "立即运行"}
            disabled={busy}
            onClick={() => {
              cancel.reset();
              onTrigger();
            }}
          >
            <ChatPlayIcon size={12} />
          </IconButton>
        ) : null}
      </div>
    </div>
  );
}
