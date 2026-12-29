import type { ReactNode } from "react";
import {
  AiCronIcon,
  AiTurboIcon,
  ChatDeleteIcon,
  ChatStopIcon,
  CtrlCloseIcon,
  SysClockIcon,
  SysSuccessIcon,
  SysWarnIcon,
} from "@hermes/icons";
import type { CronJob } from "@hermes/protocol";
import {
  Alert,
  Badge,
  Button,
  CopyButton,
  Drawer,
  IconButton,
  Input,
  LoadingState,
  Select,
  Switch,
  Tabs,
  Textarea,
} from "@hermes/shared-ui";
import {
  cronEnvironment,
  cronJobProfile,
  usePendingCronActions,
  useRefreshActiveCronJob,
  type useCronRuns,
} from "@/hooks/use-cron";
import { cronJobKey } from "@/lib/cron-results";
import {
  canScheduleCronJob,
  catchUpLabel,
  formatTime,
  humanizeSchedule,
  isContinuityEnabled,
  isPaused,
  lastStatusBadge,
  statusLabel,
  statusTone,
  text,
  titleOf,
} from "./cron-display";
import { CronScheduleBuilder } from "./cron-schedule-builder";
import { formatTimezoneLabel, resolveActiveTimezone, type CronCatchUpChoice } from "./cron-schedule-preview";
import { deliveryLabel, DeliveryTarget } from "./delivery-target";
import { RunHistory } from "./run-history";
import s from "@/routes/cron.module.css";

export type CronDrawerMode = "detail" | "form";
export type CronDrawerTab = "detail" | "runs";

export interface CronFeedback {
  tone: "ok" | "info" | "error";
  message: string;
}

export interface CronFormState {
  profile: string;
  name: string;
  schedule: string;
  prompt: string;
  deliver: string;
  continuity: boolean;
  monitorUrl: string;
  timezone: string;
  catchUp: CronCatchUpChoice;
}

export interface CronCancelView {
  disabled: boolean;
  message?: string;
  error?: boolean;
}

interface CronJobDrawerProps {
  open: boolean;
  mode: CronDrawerMode;
  tab: CronDrawerTab;
  job: CronJob | null;
  jobsLoading: boolean;
  active: ReturnType<typeof import("./cron-display").activeCronRun>;
  cancel: CronCancelView;
  runsQuery: ReturnType<typeof useCronRuns>;
  historyResetSeq: number;
  feedback?: CronFeedback;
  onDismissFeedback: () => void;
  onClose: () => void;
  onTabChange: (tab: CronDrawerTab) => void;
  onPauseResume: (job: CronJob) => void;
  onTrigger: (job: CronJob) => void;
  onStop: (job: CronJob, active: ReturnType<typeof import("./cron-display").activeCronRun>) => void;
  onDelete: (job: CronJob) => void;
  onEdit: (job: CronJob) => void;
  form: CronFormState;
  editingJob: CronJob | null;
  profiles: string[];
  activeProfile: string;
  saving: boolean;
  onFormChange: (patch: Partial<CronFormState>) => void;
  onCancelForm: () => void;
  onSubmitForm: () => void;
}

function feedbackAlertTone(tone: CronFeedback["tone"]): "success" | "info" | "danger" {
  if (tone === "ok") return "success";
  if (tone === "error") return "danger";
  return "info";
}

function stateBadgeTone(job: CronJob, active: boolean): "live" | "success" | "warning" | "danger" | "neutral" {
  if (active) return "live";
  const tone = statusTone(job);
  if (tone === "ok") return "success";
  if (tone === "warn") return "warning";
  if (tone === "err") return "danger";
  return "neutral";
}

export function CronJobDrawer(props: CronJobDrawerProps) {
  const { open, mode, job, saving, jobsLoading } = props;
  const showForm = mode === "form";

  return (
    <Drawer.Root open={open} onOpenChange={(next) => { if (!next) props.onClose(); }}>
      <Drawer.Portal>
        <Drawer.Overlay />
        <Drawer.Content
          side="right"
          size="lg"
          className={s.drawerContent}
          onEscapeKeyDown={(event) => {
            if (showForm && saving) event.preventDefault();
          }}
          onPointerDownOutside={(event) => {
            if (showForm && saving) event.preventDefault();
          }}
          onInteractOutside={(event) => {
            if (showForm && saving) event.preventDefault();
          }}
        >
          {showForm ? (
            <DrawerFormView
              form={props.form}
              editingJob={props.editingJob}
              profiles={props.profiles}
              activeProfile={props.activeProfile}
              saving={saving}
              feedback={props.feedback}
              onDismissFeedback={props.onDismissFeedback}
              onFormChange={props.onFormChange}
              onCancel={props.onCancelForm}
              onSubmit={props.onSubmitForm}
            />
          ) : job ? (
            <DrawerDetailView
              key={cronJobKey(job)}
              job={job}
              active={props.active}
              cancel={props.cancel}
              tab={props.tab}
              runsQuery={props.runsQuery}
              historyResetSeq={props.historyResetSeq}
              feedback={props.feedback}
              onDismissFeedback={props.onDismissFeedback}
              onTabChange={props.onTabChange}
              onPauseResume={() => props.onPauseResume(job)}
              onTrigger={() => props.onTrigger(job)}
              onStop={() => props.onStop(job, props.active)}
              onDelete={() => props.onDelete(job)}
              onEdit={() => props.onEdit(job)}
            />
          ) : (
            <>
              <Drawer.Header className={s.drawerHeader}>
                <div className={s.drawerHeaderTop}>
                  <Drawer.Title className={s.drawerTitle}>定时任务</Drawer.Title>
                  <Drawer.Close asChild>
                    <IconButton variant="ghost" size="sm" aria-label="关闭抽屉">
                      <CtrlCloseIcon size={16} />
                    </IconButton>
                  </Drawer.Close>
                </div>
                <Drawer.Description className={s.drawerSub}>
                  {jobsLoading ? "正在加载任务详情…" : "未找到对应的定时任务。"}
                </Drawer.Description>
              </Drawer.Header>
              <Drawer.Body className={s.drawerBody} data-scroll-region="true">
                {jobsLoading ? <LoadingState variant="block" label="正在加载定时任务…" /> : null}
              </Drawer.Body>
            </>
          )}
        </Drawer.Content>
      </Drawer.Portal>
    </Drawer.Root>
  );
}

interface DrawerDetailViewProps {
  job: CronJob;
  active: ReturnType<typeof import("./cron-display").activeCronRun>;
  cancel: CronCancelView;
  tab: CronDrawerTab;
  runsQuery: ReturnType<typeof useCronRuns>;
  historyResetSeq: number;
  feedback?: CronFeedback;
  onDismissFeedback: () => void;
  onTabChange: (tab: CronDrawerTab) => void;
  onPauseResume: () => void;
  onTrigger: () => void;
  onStop: () => void;
  onDelete: () => void;
  onEdit: () => void;
}

function DrawerDetailView({
  job,
  active,
  cancel,
  tab,
  runsQuery,
  historyResetSeq,
  feedback,
  onDismissFeedback,
  onTabChange,
  onPauseResume,
  onTrigger,
  onStop,
  onDelete,
  onEdit,
}: DrawerDetailViewProps) {
  const paused = isPaused(job);
  const schedulable = canScheduleCronJob(job);
  const { triggering, changingSchedule, deleting } = usePendingCronActions(job);
  const busy = triggering || changingSchedule || deleting;
  useRefreshActiveCronJob(job, triggering || Boolean(active));

  const title = titleOf(job);
  const profile = cronJobProfile(job);
  const deliverId = text(job.deliver) || "local";
  const deliverText = deliveryLabel(deliverId);
  const deliverSummary = deliverId === "local" ? deliverText : `投递至 ${deliverText}`;
  const schedule = humanizeSchedule(job);
  const lastRunRaw = job.last_run_at ?? job.last_run;
  const lastBadge = lastStatusBadge(job);
  const runsCount = runsQuery.isSuccess ? runsQuery.data.length : undefined;

  return (
    <>
      <Drawer.Header className={s.drawerHeader}>
        <div className={s.drawerHeaderTop}>
          <div className={s.drawerTitleGroup}>
            <Badge tone={stateBadgeTone(job, Boolean(active))} size="sm">
              {active ? "执行中" : statusLabel(job)}
            </Badge>
            <Drawer.Title className={s.drawerTitle}>{title}</Drawer.Title>
          </div>
          <Drawer.Close asChild>
            <IconButton variant="ghost" size="sm" aria-label="关闭抽屉">
              <CtrlCloseIcon size={16} />
            </IconButton>
          </Drawer.Close>
        </div>
        <Drawer.Description className={s.drawerSub}>
          {profile} · {deliverSummary}
        </Drawer.Description>

        <div className={s.drawerActions}>
          {schedulable ? (
            <label className={s.switchControl} title={paused ? "只恢复后续计划，不立即运行" : "暂停后续计划，不停止本次运行"}>
              <Switch
                size="sm"
                checked={!paused}
                disabled={changingSchedule || deleting}
                aria-label={paused ? "恢复" : active || triggering ? "暂停后续计划" : "暂停"}
                onCheckedChange={() => onPauseResume()}
              />
              <span className={s.switchLabel}>{paused ? "已暂停" : "已启用"}</span>
            </label>
          ) : null}

          <div className={s.drawerActionButtons}>
            {active ? (
              <Button
                variant="soft"
                tone="danger"
                size="sm"
                leadingIcon={<ChatStopIcon size={12} />}
                title="只停止这次执行，后续计划不变"
                onClick={onStop}
                disabled={cancel.disabled}
              >
                停止本次
              </Button>
            ) : schedulable ? (
              <Button
                variant="solid"
                tone="accent"
                size="sm"
                leadingIcon={<AiTurboIcon size={12} />}
                title={paused ? "立即执行一次，并恢复后续计划" : "立即执行一次"}
                disabled={busy}
                onClick={onTrigger}
              >
                {paused ? "恢复并立即运行" : "立即运行"}
              </Button>
            ) : null}
            <Button variant="outline" size="sm" onClick={onEdit} disabled={busy}>
              编辑
            </Button>
            <Button
              variant="outline"
              tone="danger"
              size="sm"
              leadingIcon={<ChatDeleteIcon size={12} />}
              onClick={onDelete}
              disabled={busy}
            >
              删除
            </Button>
          </div>
        </div>
      </Drawer.Header>

      <Drawer.Body className={s.drawerBody} data-scroll-region="true">
        <div className={s.drawerAlerts}>
          {feedback ? (
            <Alert
              tone={feedbackAlertTone(feedback.tone)}
              size="sm"
              layout="inline"
              actions={
                <Button variant="ghost" size="xs" onClick={onDismissFeedback}>知道了</Button>
              }
            >
              {feedback.message}
            </Alert>
          ) : null}
          {cancel.message ? (
            <Alert tone={cancel.error ? "danger" : "info"} size="sm" role="status">
              {cancel.message}
            </Alert>
          ) : null}
        </div>

        <Tabs.Root value={tab} onValueChange={(next) => onTabChange(next as CronDrawerTab)} variant="underline">
          <Tabs.List className={s.drawerTabsList}>
            <Tabs.Trigger value="detail" className={s.drawerTab}>任务详情</Tabs.Trigger>
            <Tabs.Trigger value="runs" className={s.drawerTab}>
              运行记录{runsCount !== undefined ? ` (${runsCount})` : ""}
            </Tabs.Trigger>
          </Tabs.List>

          <Tabs.Content value="detail" className={s.drawerTabContent}>
            {schedulable && text(job.paused_reason) ? (
              <Alert tone="warning" size="sm">
                已暂停：{job.paused_reason}
              </Alert>
            ) : null}
            {text(job.last_error) ? (
              <Alert tone="danger" size="sm">{job.last_error}</Alert>
            ) : null}

            <div className={s.statsGrid}>
              <InfoTile
                icon={<AiCronIcon size={16} />}
                label="运行计划"
                value={schedule.label}
                sub={schedule.label !== schedule.raw ? schedule.raw : undefined}
              />
              <InfoTile
                icon={<SysClockIcon size={16} />}
                label="下次运行"
                value={formatTime(job.next_run_at ?? job.next_run)}
              />
              <InfoTile
                icon={<SysSuccessIcon size={16} />}
                label="上次运行"
                value={lastRunRaw ? formatTime(lastRunRaw) : "未运行"}
              />
              <InfoTile
                icon={<SysWarnIcon size={16} />}
                label="上次结果"
                value={lastBadge ? <Badge tone={lastBadge.tone} size="sm">{lastBadge.label}</Badge> : "未运行"}
                tone={lastBadge?.tone === "danger" ? "err" : "neutral"}
              />
            </div>

            <section className={s.promptCard}>
              <div className={s.promptHeader}>任务内容</div>
              <pre>{text(job.prompt) || text(job.script) || "（没有任务描述）"}</pre>
            </section>

            <section className={s.settingsSection}>
              <div className={s.settingsHeading}>运行设置</div>
              <div className={s.settingsList}>
                <div className={s.settingRow}>
                  <span className={s.settingLabel}>发送目标</span>
                  <span className={s.settingValue}>{deliverText}</span>
                </div>
                <div className={s.settingRow}>
                  <span className={s.settingLabel}>运行记忆</span>
                  <span className={s.settingValue}>
                    {isContinuityEnabled(job) ? "延续上次运行" : "每次独立执行"}
                  </span>
                </div>
                <div className={s.settingRow}>
                  <span className={s.settingLabel}>任务时区</span>
                  <span className={s.settingValue}>
                    {text(job.timezone)
                      ? formatTimezoneLabel(text(job.timezone))
                      : `跟随档案默认（${formatTimezoneLabel(resolveActiveTimezone(null))}）`}
                  </span>
                </div>
                <div className={s.settingRow}>
                  <span className={s.settingLabel}>错过执行</span>
                  <span className={s.settingValue}>{catchUpLabel(job)}</span>
                </div>
                {job.monitor_url ? (
                  <div className={s.settingRow}>
                    <span className={s.settingLabel}>变化监控</span>
                    <span className={s.settingValue}>{job.monitor_url}</span>
                  </div>
                ) : null}
              </div>
            </section>

            <footer className={s.drawerFooterMeta}>
              <span className={s.metaPair}>
                <span>运行环境</span>
                <strong>{cronEnvironment()}</strong>
              </span>
              <span className={s.metaSep} aria-hidden="true">·</span>
              <span className={s.metaPair}>
                <span>档案</span>
                <strong>{profile}</strong>
              </span>
              <span className={s.metaSep} aria-hidden="true">·</span>
              <span className={s.metaPair}>
                <span>ID</span>
                <strong className={s.metaMono}>{job.id}</strong>
                <CopyButton text={job.id} size="xs" variant="ghost" aria-label="复制任务 ID">
                  复制
                </CopyButton>
              </span>
            </footer>
          </Tabs.Content>

          <Tabs.Content value="runs" className={s.drawerTabContent}>
            <RunHistory key={`${cronJobKey(job)}:${historyResetSeq}`} job={job} query={runsQuery} />
          </Tabs.Content>
        </Tabs.Root>
      </Drawer.Body>
    </>
  );
}

interface DrawerFormViewProps {
  form: CronFormState;
  editingJob: CronJob | null;
  profiles: string[];
  activeProfile: string;
  saving: boolean;
  feedback?: CronFeedback;
  onDismissFeedback: () => void;
  onFormChange: (patch: Partial<CronFormState>) => void;
  onCancel: () => void;
  onSubmit: () => void;
}

function DrawerFormView({
  form,
  editingJob,
  profiles,
  activeProfile,
  saving,
  feedback,
  onDismissFeedback,
  onFormChange,
  onCancel,
  onSubmit,
}: DrawerFormViewProps) {
  const editing = Boolean(editingJob);
  const monitoringDisabled = Boolean(editingJob?.no_agent || editingJob?.monitor_script);
  const profileOptions = [...new Set([...profiles, form.profile || activeProfile])];

  return (
    <>
      <Drawer.Header className={s.drawerHeader}>
        <div className={s.drawerHeaderTop}>
          <Drawer.Title className={s.drawerTitle}>{editing ? "编辑定时任务" : "新建定时任务"}</Drawer.Title>
          <Drawer.Close asChild>
            <IconButton variant="ghost" size="sm" aria-label="关闭抽屉" disabled={saving}>
              <CtrlCloseIcon size={16} />
            </IconButton>
          </Drawer.Close>
        </div>
        <Drawer.Description className={s.drawerSub}>
          写清楚每次要做什么和汇报方式，执行时不依赖历史对话。
        </Drawer.Description>
      </Drawer.Header>

      <Drawer.Body className={s.drawerBody} data-scroll-region="true">
        {feedback ? (
          <div className={s.drawerAlerts}>
            <Alert
              tone={feedbackAlertTone(feedback.tone)}
              size="sm"
              layout="inline"
              actions={
                <Button variant="ghost" size="xs" onClick={onDismissFeedback}>知道了</Button>
              }
            >
              {feedback.message}
            </Alert>
          </div>
        ) : null}

        <div className={s.formGrid}>
          <label className={s.field}>
            <span className={s.fieldLabel}>档案</span>
            <Select
              aria-label="档案"
              disabled={editing}
              value={form.profile || activeProfile}
              onChange={(event) => onFormChange({ profile: event.target.value, deliver: "local" })}
            >
              {profileOptions.map((profile) => (
                <option key={profile} value={profile}>{profile}</option>
              ))}
            </Select>
          </label>
          <DeliveryTarget
            profile={form.profile}
            value={form.deliver}
            onChange={(deliver) => onFormChange({ deliver })}
          />
          <label className={`${s.field} ${s.fieldFull}`}>
            <span className={s.fieldLabel}>名称（可选）</span>
            <Input
              aria-label="名称（可选）"
              value={form.name}
              onChange={(event) => onFormChange({ name: event.target.value })}
              placeholder="例如：每日 SEO 巡检"
            />
          </label>
          <div className={`${s.field} ${s.fieldFull}`}>
            <CronScheduleBuilder
              key={editingJob ? cronJobKey(editingJob) : "new"}
              schedule={form.schedule}
              timezone={form.timezone}
              onScheduleChange={(schedule) => onFormChange({ schedule })}
              onTimezoneChange={(timezone) => onFormChange({ timezone })}
            />
          </div>

          <label className={`${s.field} ${s.fieldFull}`}>
            <span className={s.fieldLabel}>任务内容</span>
            <Textarea
              aria-label="任务内容"
              className={s.promptTextarea}
              value={form.prompt}
              onChange={(event) => onFormChange({ prompt: event.target.value })}
              placeholder="写清楚每次要做什么、做到什么程度、结果怎么汇报…"
            />
          </label>

          <label className={s.field}>
            <span className={s.fieldLabel}>运行记忆</span>
            <Select
              aria-label="运行记忆"
              value={form.continuity ? "on" : "off"}
              onChange={(event) => onFormChange({ continuity: event.target.value === "on" })}
            >
              <option value="off">每次独立执行</option>
              <option value="on">延续上次运行</option>
            </Select>
            <small className={s.fieldHint}>参考上次执行结果，适合持续跟进。</small>
          </label>

          <label className={s.field}>
            <span className={s.fieldLabel}>错过执行策略</span>
            <Select
              aria-label="错过执行策略"
              value={form.catchUp}
              onChange={(event) => onFormChange({ catchUp: event.target.value as CronCatchUpChoice })}
            >
              <option value="default">跟随默认（周期任务合并补跑一次，单次任务跳过）</option>
              <option value="true">离线错过时补跑一次</option>
              <option value="false">跳过错过的执行</option>
            </Select>
            <small className={s.fieldHint}>休眠或重启导致错过计划时，恢复后按此策略处理。</small>
          </label>

          <label className={`${s.field} ${s.fieldFull}`}>
            <span className={s.fieldLabel}>监控网页（可选）</span>
            <Input
              aria-label="监控网页（可选）"
              type="url"
              value={form.monitorUrl}
              disabled={monitoringDisabled}
              onChange={(event) => onFormChange({ monitorUrl: event.target.value })}
              placeholder="https://example.com/updates"
            />
            <small className={s.fieldHint}>
              {monitoringDisabled
                ? "这个任务以脚本方式运行，不支持网页监控。"
                : "仅在网页内容变化时执行，无变化不消耗模型。"}
            </small>
          </label>
        </div>
      </Drawer.Body>

      <Drawer.Footer>
        <Button variant="outline" size="md" onClick={onCancel} disabled={saving}>
          取消
        </Button>
        <Button variant="solid" tone="accent" size="md" onClick={onSubmit} disabled={saving}>
          {saving ? "保存中…" : editing ? "保存修改" : "创建任务"}
        </Button>
      </Drawer.Footer>
    </>
  );
}

function InfoTile({
  icon,
  label,
  value,
  sub,
  tone = "neutral",
}: {
  icon: ReactNode;
  label: string;
  value: ReactNode;
  sub?: string;
  tone?: "neutral" | "err";
}) {
  return (
    <div className={s.infoTile} data-tone={tone}>
      <span className={s.infoIcon}>{icon}</span>
      <span className={s.infoText}>
        <span className={s.infoLabel}>{label}</span>
        <strong className={s.infoValue}>{value}</strong>
        {sub ? <span className={s.infoSub}>{sub}</span> : null}
      </span>
    </div>
  );
}
