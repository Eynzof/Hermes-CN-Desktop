import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import {
  AiCronIcon,
  AiTurboIcon,
  ChatDeleteIcon,
  ChatPauseIcon,
  ChatPlayIcon,
  ChatSearchIcon,
  ChatStopIcon,
  CtrlPlusIcon,
  ImRefreshIcon,
  SysClockIcon,
  SysSuccessIcon,
  SysWarnIcon,
} from "@hermes/icons";
import type { CronJob } from "@hermes/protocol";
import { Button, IconButton, LoadingState, Select, StatusDot } from "@hermes/shared-ui";
import { useActiveProfileName, useProfiles } from "@/hooks/use-profiles";
import {
  cronEnvironment,
  cronJobProfile,
  useCancelCronRun,
  useCreateCronJob,
  useUpdateCronJob,
  useCronAction,
  useCronJobs,
  useCronRuns,
  useDeleteCronJob,
  usePendingCronActions,
  useRefreshActiveCronJob,
} from "@/hooks/use-cron";
import { useUnseenCronJobs } from "@/hooks/use-cron-results";
import { cronJobKey } from "@/lib/cron-results";
import { stripMarkdownPreview } from "@/lib/strip-markdown-preview";
import { useConfirm } from "@/lib/use-confirm";
import { activeCronRun, canScheduleCronJob, formatTime, relativeTime } from "@/components/cron/cron-display";
import { RunHistory } from "@/components/cron/run-history";
import { deliveryLabel, DeliveryTarget } from "@/components/cron/delivery-target";
import { SectionShell } from "./section-shell";
import s from "./cron.module.css";

type StatusFilter = "all" | "active" | "paused" | "error" | "completed";
type FeedbackTone = "ok" | "info" | "error";

interface Feedback {
  tone: FeedbackTone;
  message: string;
}

const STATUS_FILTERS: Array<{ value: StatusFilter; label: string }> = [
  { value: "all", label: "全部" },
  { value: "active", label: "已启用" },
  { value: "paused", label: "已暂停" },
  { value: "error", label: "出错" },
  { value: "completed", label: "已完成" },
];

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function titleOf(job: CronJob): string {
  return text(job.name) || text(job.prompt).slice(0, 80) || text(job.script).slice(0, 80) || job.id;
}

function promptPreview(job: CronJob): string {
  return text(job.prompt) || (text(job.script) ? `脚本：${text(job.script)}` : "没有任务描述");
}

function scheduleDisplay(job: CronJob): string {
  const schedule = job.schedule;
  if (text(job.schedule_display)) return text(job.schedule_display);
  if (typeof schedule === "string") return text(schedule) || "未设置";
  if (schedule && typeof schedule === "object") {
    return text(schedule.display) || text(schedule.expr) || text(schedule.value) || "未设置";
  }
  return "未设置";
}

function jobState(job: CronJob): string {
  if (job.state === "running" && !activeCronRun(job, [])) return job.enabled ? "scheduled" : "paused";
  if (!job.enabled && job.state === "scheduled") return "paused";
  return text(job.state) || (job.enabled ? "scheduled" : "paused");
}

function isPaused(job: CronJob): boolean {
  const state = jobState(job);
  return state === "paused" || (!job.enabled && state !== "completed" && state !== "error");
}

function statusLabel(job: CronJob): string {
  const state = jobState(job);
  if (state === "scheduled") return "计划中";
  if (state === "paused") return "已暂停";
  if (state === "running") return "执行中";
  if (state === "completed") return "已完成";
  if (state === "error") return "出错";
  return job.enabled ? "已启用" : "已暂停";
}

function statusTone(job: CronJob): "ok" | "warn" | "err" | "neutral" | "live" {
  const state = jobState(job);
  if (state === "running") return "live";
  if (state === "scheduled") return "ok";
  if (state === "paused") return "warn";
  if (state === "error") return "err";
  return "neutral";
}

function resultLine(job: CronJob): string {
  const status = text(job.last_status);
  if (!status) return "还没有运行过";
  if (status === "ok") return "上次运行成功";
  if (status === "blocked_config") return "上次运行被配置检查拦截";
  if (status === "cancelled") return "上次运行已取消";
  if (status === "error") return `上次运行失败${text(job.last_error) ? `：${text(job.last_error)}` : ""}`;
  return `上次运行：${status}`;
}

function actionError(error: unknown): string {
  return error instanceof Error ? error.message : String(error || "请求失败");
}

function matchesStatus(job: CronJob, filter: StatusFilter): boolean {
  if (filter === "all") return true;
  const state = jobState(job);
  if (filter === "active") return job.enabled && state !== "paused" && state !== "completed" && state !== "error";
  if (filter === "paused") return isPaused(job);
  if (filter === "error") return state === "error" || text(job.last_status) === "error";
  return state === "completed";
}

export function CronRoute() {
  const jobsQuery = useCronJobs();
  const profilesQuery = useProfiles();
  const activeProfile = useActiveProfileName();
  const createJob = useCreateCronJob();
  const updateJob = useUpdateCronJob();
  const deleteJob = useDeleteCronJob();
  const cronAction = useCronAction({ followUp: true });
  const { confirm } = useConfirm();

  const [query, setQuery] = useState("");
  const [profileFilter, setProfileFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [searchParams, setSearchParams] = useSearchParams();
  const linkedJob = searchParams.get("job");
  const [selectedKey, setSelectedKey] = useState<string | null>(linkedJob);
  const { unseen, markSeen } = useUnseenCronJobs();
  const [showCreate, setShowCreate] = useState(false);
  const [editingJob, setEditingJob] = useState<CronJob | null>(null);
  const [newContinuity, setNewContinuity] = useState(false);
  const [newMonitorUrl, setNewMonitorUrl] = useState("");
  const [newProfile, setNewProfile] = useState(activeProfile || "default");
  const [newName, setNewName] = useState("");
  const [newSchedule, setNewSchedule] = useState("");
  const [newPrompt, setNewPrompt] = useState("");
  const [newDeliver, setNewDeliver] = useState("local");
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [receipts, setReceipts] = useState<Record<string, Feedback | undefined>>({});
  const visibleFeedback = feedback ?? (!showCreate && selectedKey ? receipts[selectedKey] : undefined);
  const latestRequests = useRef(new Map<string, Promise<CronJob>>());

  const jobs = jobsQuery.data ?? [];
  const profiles = profilesQuery.data ?? [];

  useEffect(() => {
    if (!newProfile) setNewProfile(activeProfile || "default");
  }, [activeProfile, newProfile]);

  const filteredJobs = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return jobs.filter((job) => {
      const profile = cronJobProfile(job);
      if (profileFilter !== "all" && profile !== profileFilter) return false;
      if (!matchesStatus(job, statusFilter)) return false;
      if (!needle) return true;
      return [titleOf(job), promptPreview(job), scheduleDisplay(job), profile, job.id]
        .join("\n")
        .toLowerCase()
        .includes(needle);
    });
  }, [jobs, profileFilter, query, statusFilter]);

  // 从通知或状态栏点进来：选中那个任务，并清掉可能把它挡住的筛选。
  useEffect(() => {
    if (!linkedJob) return;
    setQuery("");
    setProfileFilter("all");
    setStatusFilter("all");
    setSelectedKey(linkedJob);
    setSearchParams({}, { replace: true });
  }, [linkedJob, setSearchParams]);

  useEffect(() => {
    if (filteredJobs.length === 0) {
      if (!jobsQuery.isFetching) setSelectedKey(null);
      return;
    }
    if (!selectedKey) {
      setSelectedKey(cronJobKey(filteredJobs[0]));
      return;
    }
    if (!filteredJobs.some((job) => cronJobKey(job) === selectedKey) && !jobsQuery.isFetching) {
      setSelectedKey(cronJobKey(filteredJobs[0]));
    }
  }, [filteredJobs, jobsQuery.isFetching, selectedKey]);

  const selectedJob = useMemo(() => {
    if (!selectedKey) return null;
    return filteredJobs.find((job) => cronJobKey(job) === selectedKey) ?? null;
  }, [filteredJobs, selectedKey]);

  const unseenKeys = useMemo(() => new Set(unseen.map(cronJobKey)), [unseen]);
  useEffect(() => {
    if (selectedJob) markSeen([selectedJob]);
  }, [markSeen, selectedJob]);

  const runsQuery = useCronRuns(selectedJob, 30);
  const refetchCronData = useCallback(() => {
    void jobsQuery.refetch();
    if (selectedJob) void runsQuery.refetch();
  }, [jobsQuery, runsQuery, selectedJob]);

  const openCreate = () => {
    setEditingJob(null);
    setNewProfile(activeProfile || "default");
    setNewName("");
    setNewSchedule("");
    setNewPrompt("");
    setNewDeliver("local");
    setNewContinuity(false);
    setNewMonitorUrl("");
    setShowCreate(true);
  };

  const openEdit = (job: CronJob) => {
    setEditingJob(job);
    setNewProfile(cronJobProfile(job));
    setNewName(job.name ?? "");
    setNewSchedule(scheduleDisplay(job));
    setNewPrompt(job.prompt ?? "");
    setNewDeliver(job.deliver || "local");
    setNewContinuity((job.context_from ?? []).some((ref) => ref.toLowerCase() === "self"));
    setNewMonitorUrl(job.monitor_url ?? "");
    setShowCreate(true);
  };

  const handleCreate = () => {
    const schedule = newSchedule.trim();
    const prompt = newPrompt.trim();
    if (!schedule || (!prompt && !editingJob?.no_agent && !editingJob?.skills)) {
      setFeedback({ tone: "error", message: "请填写运行计划和任务内容。" });
      return;
    }
    const monitorUrl = newMonitorUrl.trim();
    if (monitorUrl && !/^https?:\/\//i.test(monitorUrl)) {
      setFeedback({ tone: "error", message: "监控网址需要以 http:// 或 https:// 开头。" });
      return;
    }
    const refs = (editingJob?.context_from ?? []).filter((ref) => ref.toLowerCase() !== "self");
    if (newContinuity) refs.push("self");
    const updates = {
      name: newName.trim(), prompt, deliver: newDeliver,
      context_from: refs, monitor_url: monitorUrl || null,
    };
    const callbacks = {
      onSuccess: (job: CronJob) => {
        setShowCreate(false);
        setEditingJob(null);
        setProfileFilter("all");
        setSelectedKey(`${newProfile}:${job.id}`);
        setFeedback({ tone: "ok", message: `已${editingJob ? "保存" : "创建"}定时任务「${titleOf(job)}」。` });
      },
      onError: (err: unknown) => setFeedback({ tone: "error", message: `保存定时任务失败：${actionError(err)}` }),
    };
    if (editingJob) {
      updateJob.mutate({
        id: editingJob.id, profile: newProfile,
        updates: { ...updates, ...(schedule !== scheduleDisplay(editingJob) ? { schedule } : {}) },
      }, callbacks);
    } else {
      createJob.mutate({ ...updates, schedule, profile: newProfile }, callbacks);
    }
  };

  const handleAction = async (job: CronJob, action: "pause" | "resume" | "trigger") => {
    const key = cronJobKey(job);
    // mutate callbacks only follow the last submission. Keep a receipt for
    // each job, without letting a slow trigger overwrite a subsequent pause.
    const request = cronAction.mutateAsync({ id: job.id, profile: cronJobProfile(job), action });
    latestRequests.current.set(key, request);
    setFeedback(null);
    setReceipts(current => ({ ...current, [key]: undefined }));
    let receipt: Feedback;
    try {
      const updated = await request;
      if (action === "trigger") {
        receipt = {
          tone: "info",
          message: isPaused(job)
            ? `已恢复后续计划，并已触发「${titleOf(job)}」立即运行。`
            : `已触发「${titleOf(job)}」立即运行，运行历史会自动刷新。`,
        };
      } else {
        receipt = { tone: "ok", message: `${action === "pause" ? "已暂停" : "已恢复"}「${titleOf(updated)}」的后续计划。` };
      }
    } catch (err) {
      const label = action === "pause" ? "暂停" : action === "resume" ? "恢复" : "运行";
      receipt = { tone: "error", message: `${label}定时任务失败：${actionError(err)}` };
    }
    if (latestRequests.current.get(key) !== request) return;
    latestRequests.current.delete(key);
    setReceipts(current => ({ ...current, [key]: receipt }));
  };

  const handleDelete = async (job: CronJob) => {
    const confirmed = await confirm({
      title: "删除定时任务",
      body: `确定删除定时任务「${titleOf(job)}」吗？删除后无法恢复。`,
      confirmLabel: "删除",
      danger: true,
    });
    if (!confirmed) return;
    deleteJob.mutate(
      { id: job.id, profile: cronJobProfile(job) },
      {
        onSuccess: () => {
          setFeedback({ tone: "ok", message: `已删除定时任务「${titleOf(job)}」。` });
          setSelectedKey(key => key === cronJobKey(job) ? null : key);
        },
        onError: (err) => setFeedback({ tone: "error", message: `删除定时任务失败：${actionError(err)}` }),
      },
    );
  };

  const activeCount = jobs.filter((job) => matchesStatus(job, "active")).length;
  const errorCount = jobs.filter((job) => matchesStatus(job, "error")).length;
  const showEmptyPrimary = jobs.length === 0 && !showCreate && !selectedJob;

  return (
    <SectionShell title="定时任务" sub={jobsQuery.isError ? "加载定时任务失败" : `${jobs.length} 个任务 · ${activeCount} 个已启用${errorCount ? ` · ${errorCount} 个出错` : ""}`}>
      <div className={s.pageGrid}>
        <aside className={s.listPane} aria-label="定时任务列表">
          <div className={s.panelHeader}>
            <div className={s.listHeaderTitle}>
              <span className={s.panelTitle}>任务列表</span>
              <span className={s.panelCount}>{jobs.length}</span>
            </div>
            <div className={s.listHeaderActions}>
              <IconButton variant="outline" size="sm" aria-label="刷新任务与运行记录" title="刷新任务与运行记录" disabled={jobsQuery.isFetching || runsQuery.isFetching} onClick={refetchCronData}><ImRefreshIcon size={16} /></IconButton>
              {showEmptyPrimary ? (
                <IconButton variant="ghost" size="sm" aria-label="新建定时任务" title="新建定时任务" onClick={openCreate}><CtrlPlusIcon size={16} /></IconButton>
              ) : (
                <Button variant="solid" tone="accent" size="sm" aria-label="新建任务" leadingIcon={<CtrlPlusIcon size={12} />} onClick={openCreate}>新建</Button>
              )}
            </div>
          </div>
          <div className={s.searchBox}>
            <ChatSearchIcon size={16} />
            <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索任务名称、内容或档案…" />
          </div>
          <div className={s.filters}>
            <Select value={profileFilter} onChange={(event) => setProfileFilter(event.target.value)} aria-label="按档案筛选">
              <option value="all">全部档案</option>
              {profiles.map((profile) => (
                <option key={profile.name} value={profile.name}>{profile.name === "default" ? "default" : profile.name}</option>
              ))}
            </Select>
            <Select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value as StatusFilter)} aria-label="按状态筛选">
              {STATUS_FILTERS.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
            </Select>
          </div>

          {jobsQuery.isLoading ? <LoadingState variant="block" label="正在加载定时任务…" /> : null}
          {jobsQuery.isError ? (
            <div className={s.errorState} role="alert">
              <div>加载定时任务失败：{actionError(jobsQuery.error)}</div>
              <Button variant="outline" size="sm" disabled={jobsQuery.isFetching} onClick={() => void jobsQuery.refetch()} style={{ marginTop: 8 }}>
                {jobsQuery.isFetching ? "重试中…" : "重试"}
              </Button>
            </div>
          ) : null}
          {!jobsQuery.isLoading && !jobsQuery.isError && filteredJobs.length === 0 ? (
            <div className={s.empty}>没有匹配的定时任务。</div>
          ) : null}

          <div className={s.jobList}>
            {filteredJobs.map((job) => {
              const selected = selectedJob ? cronJobKey(job) === cronJobKey(selectedJob) : false;
              return (
                <button
                  key={cronJobKey(job)}
                  type="button"
                  className={s.jobRow}
                  data-selected={selected ? "true" : undefined}
                  onClick={() => setSelectedKey(cronJobKey(job))}
                >
                  <span className={s.jobRowTop}>
                    <span className={s.jobTitle}>{titleOf(job)}</span>
                    {unseenKeys.has(cronJobKey(job)) ? <span className={s.newResult}>新结果</span> : null}
                    <StatusDot tone={statusTone(job)} />
                  </span>
                  <span className={s.jobMeta}>{scheduleDisplay(job)}</span>
                  <span className={s.jobMeta}>{cronJobProfile(job)} · 上次 {relativeTime(job.last_run_at ?? job.last_run)}</span>
                </button>
              );
            })}
          </div>
        </aside>

        <main className={s.detailPane} aria-label="定时任务详情">
          {visibleFeedback && (
            <div className={s.feedback} data-tone={visibleFeedback.tone}>{visibleFeedback.message}</div>
          )}

          {showCreate ? (
            <CreateJobPanel
              profiles={profiles.map((profile) => profile.name)}
              activeProfile={activeProfile || "default"}
              profile={newProfile}
              name={newName}
              schedule={newSchedule}
              prompt={newPrompt}
              deliver={newDeliver}
              editing={Boolean(editingJob)}
              continuity={newContinuity}
              monitorUrl={newMonitorUrl}
              monitoringDisabled={Boolean(editingJob?.no_agent || editingJob?.monitor_script)}
              onContinuity={setNewContinuity}
              onMonitorUrl={setNewMonitorUrl}
              creating={createJob.isPending || updateJob.isPending}
              onProfile={(profile) => {
                setNewProfile(profile);
                setNewDeliver("local");
              }}
              onName={setNewName}
              onSchedule={setNewSchedule}
              onPrompt={setNewPrompt}
              onDeliver={setNewDeliver}
              onCancel={() => setShowCreate(false)}
              onSubmit={handleCreate}
            />
          ) : selectedJob ? (
            <JobDetail
              key={cronJobKey(selectedJob)}
              job={selectedJob}
              active={activeCronRun(selectedJob, runsQuery.data ?? [])}
              onPauseResume={() => handleAction(selectedJob, isPaused(selectedJob) ? "resume" : "pause")}
              onTrigger={() => handleAction(selectedJob, "trigger")}
              onDelete={() => handleDelete(selectedJob)}
              onEdit={() => openEdit(selectedJob)}
            />
          ) : (
            <div className={s.detailEmpty}>
              <AiCronIcon size={28} />
              <h2>选择或创建一个定时任务</h2>
              <p>这里会显示任务的设置、内容和最近的运行情况。</p>
              <button type="button" className={s.primaryButton} onClick={openCreate}>新建任务</button>
            </div>
          )}
        </main>

        <RunHistory
          key={linkedJob ? `notification:${linkedJob}` : selectedKey}
          job={selectedJob}
          jobTitle={selectedJob ? titleOf(selectedJob) : undefined}
          query={runsQuery}
        />
      </div>
    </SectionShell>
  );
}

interface CreateJobPanelProps {
  profiles: string[];
  activeProfile: string;
  profile: string;
  name: string;
  schedule: string;
  prompt: string;
  deliver: string;
  creating: boolean;
  editing: boolean;
  continuity: boolean;
  monitorUrl: string;
  monitoringDisabled: boolean;
  onContinuity: (value: boolean) => void;
  onMonitorUrl: (value: string) => void;
  onProfile: (value: string) => void;
  onName: (value: string) => void;
  onSchedule: (value: string) => void;
  onPrompt: (value: string) => void;
  onDeliver: (value: string) => void;
  onCancel: () => void;
  onSubmit: () => void;
}

function CreateJobPanel(props: CreateJobPanelProps) {
  const profileOptions = [...new Set([...props.profiles, props.profile || props.activeProfile])];
  return (
    <section className={s.card}>
      <div className={s.cardHeader}>
        <div>
          <h1>{props.editing ? "编辑定时任务" : "新建定时任务"}</h1>
          <p>任务内容要写完整、不依赖上下文，Hermes 会按设定的时间自动执行。</p>
        </div>
      </div>
      <div className={s.formGrid}>
        <label className={s.field}>
          <span>档案</span>
          <Select disabled={props.editing} value={props.profile || props.activeProfile} onChange={(event) => props.onProfile(event.target.value)}>
            {profileOptions.map((profile) => <option key={profile} value={profile}>{profile}</option>)}
          </Select>
        </label>
        <DeliveryTarget profile={props.profile} value={props.deliver} onChange={props.onDeliver} />
        <label className={s.field}>
          <span>名称（可选）</span>
          <input value={props.name} onChange={(event) => props.onName(event.target.value)} placeholder="例如：每日 SEO 巡检" />
        </label>
        <label className={s.field}>
          <span>运行计划</span>
          <input value={props.schedule} onChange={(event) => props.onSchedule(event.target.value)} placeholder="0 9 * * *" />
        </label>
        <label className={`${s.field} ${s.fieldFull}`}>
          <span>任务内容</span>
          <textarea aria-label="任务内容" value={props.prompt} onChange={(event) => props.onPrompt(event.target.value)} placeholder="写清楚每次要做什么、做到什么程度、结果怎么汇报…" />
        </label>
      </div>
      <div className={s.formGrid}>
        <label className={`${s.field} ${s.fieldFull}`}>
          <span>运行记忆</span>
          <Select aria-label="运行记忆" value={props.continuity ? "on" : "off"} onChange={(event) => props.onContinuity(event.target.value === "on")}>
            <option value="off">每次独立执行</option>
            <option value="on">延续上次运行</option>
          </Select>
          <small>开启后会参考上次的结果，适合持续跟进的任务，也能避免重复汇报。</small>
        </label>
        <label className={`${s.field} ${s.fieldFull}`}>
          <span>监控网页（可选）</span>
          <input aria-label="监控网页（可选）" type="url" value={props.monitorUrl} disabled={props.monitoringDisabled} onChange={(event) => props.onMonitorUrl(event.target.value)} placeholder="https://example.com/updates" />
          <small>{props.monitoringDisabled ? "这个任务以脚本方式运行，不支持网页监控。" : "只在网页内容有变化时才让 Hermes 处理，没变化时不会调用模型。"}</small>
        </label>
      </div>
      <div className={s.formActions}>
        <button type="button" className={s.secondaryButton} onClick={props.onCancel} disabled={props.creating}>取消</button>
        <button type="button" className={s.primaryButton} onClick={props.onSubmit} disabled={props.creating}>{props.creating ? "保存中…" : props.editing ? "保存修改" : "创建任务"}</button>
      </div>
    </section>
  );
}

interface JobDetailProps {
  job: CronJob;
  active: ReturnType<typeof activeCronRun>;
  onPauseResume: () => void;
  onTrigger: () => void;
  onDelete: () => void;
  onEdit: () => void;
}

function JobDetail({ job, active, onPauseResume, onTrigger, onDelete, onEdit }: JobDetailProps) {
  const paused = isPaused(job);
  const schedulable = canScheduleCronJob(job);
  const { triggering, changingSchedule, deleting } = usePendingCronActions(job);
  const busy = triggering || changingSchedule || deleting;
  const cancel = useCancelCronRun(job, active);
  useRefreshActiveCronJob(job, triggering || Boolean(active));
  return (
    <section className={s.card}>
      <div className={s.cardHeader}>
        <div className={s.cardHeaderTop}>
          <div className={s.breadcrumb}>自动化 / {cronJobProfile(job)}</div>
          <div className={s.detailActions}>
            <span className={s.statusBadge} data-tone={active ? "live" : statusTone(job)}>
              {active ? "执行中" : statusLabel(job)}
            </span>
            <button type="button" className={s.secondaryButton} onClick={onEdit} disabled={busy}>编辑</button>
            {schedulable && (
              <button type="button" className={s.secondaryButton} onClick={onPauseResume} disabled={changingSchedule || deleting}
                title={paused ? "只恢复后续计划，不立即运行" : "暂停后续计划，不停止本次运行"}>
                {paused ? <ChatPlayIcon size={16} /> : <ChatPauseIcon size={16} />}{paused ? "恢复" : active || triggering ? "暂停后续计划" : "暂停"}
              </button>
            )}
            {active ? (
              <button type="button" className={s.secondaryButton} title="只停止这次执行，后续计划不变"
                onClick={cancel.stop} disabled={cancel.disabled}>
                <ChatStopIcon size={16} />停止本次
              </button>
            ) : schedulable && (
              <button type="button" className={s.primaryButton} disabled={busy}
                onClick={() => { cancel.reset(); onTrigger(); }}>
                <AiTurboIcon size={16} />{paused ? "恢复并立即运行" : "立即运行"}
              </button>
            )}
            <button type="button" className={s.dangerButton} onClick={onDelete} disabled={busy}><ChatDeleteIcon size={16} /> 删除</button>
          </div>
        </div>
        {cancel.message && (
          <div role="status" className={s.feedback} data-tone={cancel.error ? "error" : "info"}>{cancel.message}</div>
        )}
        {schedulable && (paused || text(job.paused_reason)) && (
          <div className={s.feedback}>
            {text(job.paused_reason) && <strong>暂停原因：{job.paused_reason}</strong>}
            {paused && <div>触发已暂停任务会同时恢复后续计划。只想恢复计划，请点「恢复」。</div>}
          </div>
        )}
        <div className={s.titleBlock}>
          <h1>{titleOf(job)}</h1>
          <p>{stripMarkdownPreview(promptPreview(job), 180)}</p>
        </div>
      </div>

      <div className={s.statsGrid}>
        <InfoTile icon={<AiCronIcon size={16} />} label="运行计划" value={scheduleDisplay(job)} />
        <InfoTile icon={<SysClockIcon size={16} />} label="下次运行" value={formatTime(job.next_run_at ?? job.next_run)} />
        <InfoTile icon={<SysSuccessIcon size={16} />} label="上次运行" value={formatTime(job.last_run_at ?? job.last_run)} />
        <InfoTile icon={<SysWarnIcon size={16} />} label="上次结果" value={resultLine(job)} tone={text(job.last_status) === "error" ? "err" : "neutral"} />
      </div>

      <div className={s.detailGrid}>
        <div className={s.detailItem}><span>运行环境</span><strong>{cronEnvironment()}</strong></div>
        <div className={s.detailItem}><span>档案</span><strong>{cronJobProfile(job)}</strong></div>
        <div className={s.detailItem}><span>发送目标</span><strong>{deliveryLabel(text(job.deliver))}</strong></div>
        <div className={s.detailItem}><span>任务 ID</span><strong>{job.id}</strong></div>
      </div>

      <div className={s.detailGrid}>
        <div className={s.detailItem}><span>运行记忆</span><strong>{(job.context_from ?? []).some((ref) => ref.toLowerCase() === "self") ? "延续上次运行" : "每次独立执行"}</strong></div>
        {job.monitor_url ? <div className={s.detailItem}><span>变化监控</span><strong>{job.monitor_url}</strong></div> : null}
      </div>

      {text(job.last_error) ? <div className={s.lastError}>{job.last_error}</div> : null}

      <section className={s.promptCard}>
        <div className={s.promptHeader}>任务内容</div>
        <pre>{text(job.prompt) || text(job.script) || "（没有任务描述）"}</pre>
      </section>
    </section>
  );
}

function InfoTile({ icon, label, value, tone = "neutral" }: { icon: React.ReactNode; label: string; value: string; tone?: "neutral" | "err" }) {
  return (
    <div className={s.infoTile} data-tone={tone}>
      <span className={s.infoIcon}>{icon}</span>
      <span className={s.infoText}>
        <span>{label}</span>
        <strong>{value}</strong>
      </span>
    </div>
  );
}
