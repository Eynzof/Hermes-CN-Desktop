import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { AiCronIcon, ChatSearchIcon, CtrlPlusIcon, ImRefreshIcon } from "@hermes/icons";
import type { CronJob } from "@hermes/protocol";
import {
  Alert,
  Button,
  EmptyState,
  IconButton,
  LoadingState,
  SegmentedControl,
  Select,
} from "@hermes/shared-ui";
import { useActiveProfileName, useProfiles } from "@/hooks/use-profiles";
import {
  cronJobProfile,
  useCreateCronJob,
  useCronAction,
  useCronJobs,
  useCronRuns,
  useDeleteCronJob,
  useUpdateCronJob,
} from "@/hooks/use-cron";
import { useUnseenCronJobs } from "@/hooks/use-cron-results";
import { cronJobKey } from "@/lib/cron-results";
import { useConfirm } from "@/lib/use-confirm";
import {
  CRON_STATUS_FILTERS,
  actionError,
  activeCronRun,
  humanizeSchedule,
  isContinuityEnabled,
  isPaused,
  matchesStatus,
  promptPreview,
  rawScheduleExpr,
  titleOf,
  type CronStatusFilter,
} from "@/components/cron/cron-display";
import {
  CronJobDrawer,
  type CronDrawerMode,
  type CronDrawerTab,
  type CronFeedback,
  type CronFormState,
} from "@/components/cron/cron-job-drawer";
import { CronJobRow } from "@/components/cron/cron-job-row";
import { SectionShell } from "./section-shell";
import s from "./cron.module.css";

function emptyForm(profile: string): CronFormState {
  return {
    profile,
    name: "",
    schedule: "",
    prompt: "",
    deliver: "local",
    continuity: false,
    monitorUrl: "",
  };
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
  const [statusFilter, setStatusFilter] = useState<CronStatusFilter>("all");
  const [searchParams, setSearchParams] = useSearchParams();
  const linkedJob = searchParams.get("job");

  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [lastSavedJob, setLastSavedJob] = useState<CronJob | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerMode, setDrawerMode] = useState<CronDrawerMode>("detail");
  const [drawerTab, setDrawerTab] = useState<CronDrawerTab>("detail");
  const [historyResetSeq, setHistoryResetSeq] = useState(0);

  const { unseen, markSeen } = useUnseenCronJobs();
  const [editingJob, setEditingJob] = useState<CronJob | null>(null);
  const [form, setForm] = useState<CronFormState>(() => emptyForm(activeProfile || "default"));
  const [feedback, setFeedback] = useState<CronFeedback | null>(null);
  const [receipts, setReceipts] = useState<Record<string, CronFeedback | undefined>>({});
  const [inlineReceiptKey, setInlineReceiptKey] = useState<string | null>(null);
  const latestRequests = useRef(new Map<string, Promise<CronJob>>());
  const selectedKeyRef = useRef<string | null>(selectedKey);
  selectedKeyRef.current = selectedKey;

  const jobs = jobsQuery.data ?? [];
  const profiles = profilesQuery.data ?? [];

  useEffect(() => {
    if (!form.profile) {
      setForm((prev) => ({ ...prev, profile: activeProfile || "default" }));
    }
  }, [activeProfile, form.profile]);

  const statusCounts = useMemo(() => {
    const base = profileFilter === "all"
      ? jobs
      : jobs.filter((job) => cronJobProfile(job) === profileFilter);
    return {
      all: base.length,
      active: base.filter((job) => matchesStatus(job, "active")).length,
      paused: base.filter((job) => matchesStatus(job, "paused")).length,
      error: base.filter((job) => matchesStatus(job, "error")).length,
      completed: base.filter((job) => matchesStatus(job, "completed")).length,
    };
  }, [jobs, profileFilter]);

  const filteredJobs = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return jobs.filter((job) => {
      const profile = cronJobProfile(job);
      if (profileFilter !== "all" && profile !== profileFilter) return false;
      if (!matchesStatus(job, statusFilter)) return false;
      if (!needle) return true;
      return [
        titleOf(job),
        promptPreview(job),
        rawScheduleExpr(job),
        humanizeSchedule(job).label,
        profile,
        job.id,
      ]
        .join("\n")
        .toLowerCase()
        .includes(needle);
    });
  }, [jobs, profileFilter, query, statusFilter]);

  // 从通知、状态栏或后台运行页深链进入：清除筛选、打开对应抽屉并切到运行记录 Tab。
  useEffect(() => {
    if (!linkedJob) return;
    setQuery("");
    setProfileFilter("all");
    setStatusFilter("all");
    setSelectedKey(linkedJob);
    setDrawerMode("detail");
    setDrawerTab("runs");
    setDrawerOpen(true);
    setHistoryResetSeq((seq) => seq + 1);
    setFeedback(null);
    setSearchParams({}, { replace: true });
  }, [linkedJob, setSearchParams]);

  const selectedJob = useMemo(() => {
    if (!selectedKey) return null;
    const live = jobs.find((job) => cronJobKey(job) === selectedKey);
    if (live) return live;
    if (lastSavedJob && cronJobKey(lastSavedJob) === selectedKey) return lastSavedJob;
    return null;
  }, [jobs, lastSavedJob, selectedKey]);

  // 仅当用户主动打开某任务抽屉（或深链直达）时才标记已读，避免进页浏览误清首条未读。
  const unseenKeys = useMemo(() => new Set(unseen.map(cronJobKey)), [unseen]);
  useEffect(() => {
    if (drawerOpen && drawerMode === "detail" && selectedJob) {
      markSeen([selectedJob]);
    }
  }, [drawerMode, drawerOpen, markSeen, selectedJob]);

  const runsQuery = useCronRuns(drawerOpen && drawerMode === "detail" ? selectedJob : null, 30);
  const selectedActive = useMemo(
    () => (selectedJob ? activeCronRun(selectedJob, runsQuery.data ?? []) : null),
    [runsQuery.data, selectedJob],
  );

  // Support ↑ / ↓ switching between tasks while the detail drawer is open.
  useEffect(() => {
    if (!drawerOpen || drawerMode !== "detail" || filteredJobs.length <= 1) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
      const target = event.target as HTMLElement | null;
      if (target) {
        const tag = target.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable) return;
        if (target.closest('[role="tab"], [role="switch"], [role="radiogroup"]')) return;
      }
      const idx = filteredJobs.findIndex((job) => cronJobKey(job) === selectedKey);
      if (idx < 0) return;
      const nextIdx = event.key === "ArrowDown"
        ? (idx + 1) % filteredJobs.length
        : (idx - 1 + filteredJobs.length) % filteredJobs.length;
      const nextJob = filteredJobs[nextIdx];
      if (!nextJob) return;
      event.preventDefault();
      setSelectedKey(cronJobKey(nextJob));
      setFeedback(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [drawerMode, drawerOpen, filteredJobs, selectedKey]);

  const refetchCronData = useCallback(() => {
    void jobsQuery.refetch();
    if (drawerOpen && drawerMode === "detail" && selectedJob) void runsQuery.refetch();
  }, [drawerMode, drawerOpen, jobsQuery, runsQuery, selectedJob]);

  const openJobDrawer = (job: CronJob, tab: CronDrawerTab) => {
    setSelectedKey(cronJobKey(job));
    setDrawerMode("detail");
    setDrawerTab(tab);
    setDrawerOpen(true);
    setFeedback(null);
    if (tab === "runs") setHistoryResetSeq((seq) => seq + 1);
  };

  const openCreate = () => {
    setEditingJob(null);
    setForm(emptyForm(activeProfile || "default"));
    setDrawerMode("form");
    setDrawerOpen(true);
    setFeedback(null);
  };

  const openEdit = (job: CronJob) => {
    setEditingJob(job);
    setSelectedKey(cronJobKey(job));
    setForm({
      profile: cronJobProfile(job),
      name: job.name ?? "",
      schedule: rawScheduleExpr(job),
      prompt: job.prompt ?? "",
      deliver: job.deliver || "local",
      continuity: isContinuityEnabled(job),
      monitorUrl: job.monitor_url ?? "",
    });
    setDrawerMode("form");
    setDrawerOpen(true);
    setFeedback(null);
  };

  const handleSubmitForm = () => {
    const schedule = form.schedule.trim();
    const prompt = form.prompt.trim();
    if (!schedule || (!prompt && !editingJob?.no_agent && !editingJob?.skills)) {
      setFeedback({ tone: "error", message: "请填写运行计划和任务内容。" });
      return;
    }
    const monitorUrl = form.monitorUrl.trim();
    if (monitorUrl && !/^https?:\/\//i.test(monitorUrl)) {
      setFeedback({ tone: "error", message: "监控网址需要以 http:// 或 https:// 开头。" });
      return;
    }
    const refs = (editingJob?.context_from ?? []).filter((ref) => ref.toLowerCase() !== "self");
    if (form.continuity) refs.push("self");
    const targetProfile = form.profile || activeProfile || "default";
    const updates = {
      name: form.name.trim(),
      prompt,
      deliver: form.deliver,
      context_from: refs,
      monitor_url: monitorUrl || null,
    };
    const callbacks = {
      onSuccess: (saved: CronJob) => {
        const normalized: CronJob = saved.profile || saved.profile_name
          ? saved
          : { ...saved, profile: targetProfile };
        setLastSavedJob(normalized);
        setEditingJob(null);
        setProfileFilter("all");
        setStatusFilter("all");
        setSelectedKey(cronJobKey(normalized));
        setDrawerMode("detail");
        setDrawerTab("detail");
        setDrawerOpen(true);
        setFeedback({ tone: "ok", message: `已${editingJob ? "保存" : "创建"}定时任务「${titleOf(normalized)}」。` });
      },
      onError: (err: unknown) => setFeedback({ tone: "error", message: `保存定时任务失败：${actionError(err)}` }),
    };
    if (editingJob) {
      updateJob.mutate({
        id: editingJob.id,
        profile: targetProfile,
        updates: { ...updates, ...(schedule !== rawScheduleExpr(editingJob) ? { schedule } : {}) },
      }, callbacks);
    } else {
      createJob.mutate({ ...updates, schedule, profile: targetProfile }, callbacks);
    }
  };

  const handleAction = async (job: CronJob, action: "pause" | "resume" | "trigger", fromRow = false) => {
    const key = cronJobKey(job);
    const request = cronAction.mutateAsync({ id: job.id, profile: cronJobProfile(job), action });
    latestRequests.current.set(key, request);
    setFeedback(null);
    if (fromRow) setInlineReceiptKey(key);
    setReceipts((current) => ({ ...current, [key]: undefined }));
    let receipt: CronFeedback;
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
    setReceipts((current) => ({ ...current, [key]: receipt }));
  };

  const handleStopNotice = useCallback((key: string, nextFeedback: { tone: "info" | "error"; message: string }) => {
    setFeedback(null);
    setInlineReceiptKey(key);
    setReceipts((current) => ({ ...current, [key]: nextFeedback }));
  }, []);

  const handleDelete = async (job: CronJob) => {
    const confirmed = await confirm({
      title: "删除定时任务",
      body: `确定删除定时任务「${titleOf(job)}」吗？删除后无法恢复。`,
      confirmLabel: "删除",
      danger: true,
    });
    if (!confirmed) return;
    const key = cronJobKey(job);
    deleteJob.mutate(
      { id: job.id, profile: cronJobProfile(job) },
      {
        onSuccess: () => {
          setFeedback({ tone: "ok", message: `已删除定时任务「${titleOf(job)}」。` });
          setLastSavedJob((prev) => (prev && cronJobKey(prev) === key ? null : prev));
          if (selectedKeyRef.current === key) {
            setSelectedKey(null);
            setDrawerOpen(false);
          }
        },
        onError: (err) => setFeedback({ tone: "error", message: `删除定时任务失败：${actionError(err)}` }),
      },
    );
  };

  const drawerFeedback = feedback ?? (drawerMode === "detail" && selectedKey ? receipts[selectedKey] : undefined);
  const pageFeedback = !drawerOpen
    ? (feedback ?? (inlineReceiptKey ? receipts[inlineReceiptKey] : undefined))
    : undefined;

  const activeCount = jobs.filter((job) => matchesStatus(job, "active")).length;
  const errorCount = jobs.filter((job) => matchesStatus(job, "error")).length;
  const hasActiveFilters = Boolean(query.trim()) || profileFilter !== "all" || statusFilter !== "all";
  const showEmptyPrimary = !jobsQuery.isLoading && !jobsQuery.isError && jobs.length === 0;

  const statusOptions = CRON_STATUS_FILTERS.map((item) => ({
    value: item.value,
    label: (
      <span className={s.segmentLabel}>
        <span>{item.label}</span>
        <span className={s.segmentCount}>{statusCounts[item.value]}</span>
      </span>
    ),
  }));

  return (
    <SectionShell
      title="定时任务"
      sub={jobsQuery.isError ? "加载定时任务失败" : `${jobs.length} 个任务 · ${activeCount} 个已启用${errorCount ? ` · ${errorCount} 个出错` : ""}`}
    >
      <div className={s.toolbar}>
        <div className={s.toolbarLeft}>
          <SegmentedControl
            ariaLabel="按状态筛选"
            size="md"
            value={statusFilter}
            options={statusOptions}
            onValueChange={setStatusFilter}
            className={s.statusFilter}
          />
          <Select
            aria-label="按档案筛选"
            value={profileFilter}
            onChange={(event) => setProfileFilter(event.target.value)}
            className={s.profileSelect}
            fullWidth={false}
          >
            <option value="all">全部档案</option>
            {profiles.map((profile) => (
              <option key={profile.name} value={profile.name}>{profile.name}</option>
            ))}
          </Select>
        </div>

        <div className={s.toolbarRight}>
          <div className={s.searchBox}>
            <ChatSearchIcon size={16} />
            <input
              aria-label="搜索任务"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜索任务名称、内容或计划…"
            />
          </div>
          <IconButton
            variant="outline"
            size="md"
            aria-label="刷新任务与运行记录"
            title="刷新任务与运行记录"
            disabled={jobsQuery.isFetching || runsQuery.isFetching}
            onClick={refetchCronData}
          >
            <ImRefreshIcon size={16} />
          </IconButton>
          {showEmptyPrimary ? (
            <IconButton variant="outline" size="md" aria-label="新建定时任务" title="新建定时任务" onClick={openCreate}>
              <CtrlPlusIcon size={16} />
            </IconButton>
          ) : (
            <Button
              variant="solid"
              tone="accent"
              size="md"
              leadingIcon={<CtrlPlusIcon size={12} />}
              onClick={openCreate}
            >
              新建任务
            </Button>
          )}
        </div>
      </div>

      {pageFeedback ? (
        <div className={s.pageNotice}>
          <Alert
            tone={pageFeedback.tone === "ok" ? "success" : pageFeedback.tone === "error" ? "danger" : "info"}
            size="sm"
            layout="inline"
            actions={
              <Button
                variant="ghost"
                size="xs"
                onClick={() => {
                  setFeedback(null);
                  if (inlineReceiptKey) {
                    setReceipts((current) => ({ ...current, [inlineReceiptKey]: undefined }));
                    setInlineReceiptKey(null);
                  }
                }}
              >
                知道了
              </Button>
            }
          >
            {pageFeedback.message}
          </Alert>
        </div>
      ) : null}

      {jobsQuery.isLoading ? (
        <LoadingState variant="block" label="正在加载定时任务…" />
      ) : jobsQuery.isError ? (
        <div className={s.errorBanner} role="alert">
          <div>加载定时任务失败：{actionError(jobsQuery.error)}</div>
          <Button
            variant="outline"
            size="sm"
            disabled={jobsQuery.isFetching}
            onClick={() => void jobsQuery.refetch()}
          >
            {jobsQuery.isFetching ? "重试中…" : "重试"}
          </Button>
        </div>
      ) : showEmptyPrimary ? (
        <div className={s.emptyCanvas}>
          <EmptyState
            icon={<AiCronIcon size={28} />}
            title="还没有定时任务"
            description="创建任务后，Hermes 会按计划自动执行并保留运行记录。"
            actions={
              <Button
                variant="solid"
                tone="accent"
                size="md"
                leadingIcon={<CtrlPlusIcon size={12} />}
                onClick={openCreate}
              >
                新建任务
              </Button>
            }
          />
        </div>
      ) : filteredJobs.length === 0 ? (
        <div className={s.emptyCanvas}>
          <EmptyState
            icon={<ChatSearchIcon size={24} />}
            title="没有匹配的定时任务"
            description="试试调整状态筛选、档案或搜索关键词。"
            actions={hasActiveFilters ? (
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setQuery("");
                  setProfileFilter("all");
                  setStatusFilter("all");
                }}
              >
                清除筛选
              </Button>
            ) : undefined}
          />
        </div>
      ) : (
        <div className={s.listCard}>
          <div className={s.listHeader} aria-hidden="true">
            <span>任务</span>
            <span>计划</span>
            <span>档案 / 投递</span>
            <span>下次运行</span>
            <span className={s.listHeaderRight}>状态与操作</span>
          </div>
          <div role="list" aria-label="定时任务列表" className={s.listBody}>
            {filteredJobs.map((job) => {
              const key = cronJobKey(job);
              const isSelected = drawerOpen && drawerMode === "detail" && selectedKey === key;
              return (
                <CronJobRow
                  key={key}
                  job={job}
                  selected={isSelected}
                  unseen={unseenKeys.has(key)}
                  active={isSelected ? selectedActive : activeCronRun(job, [])}
                  onOpenDetail={() => openJobDrawer(job, "detail")}
                  onOpenRuns={() => openJobDrawer(job, "runs")}
                  onPauseResume={() => void handleAction(job, isPaused(job) ? "resume" : "pause", true)}
                  onTrigger={() => void handleAction(job, "trigger", true)}
                  onStopNotice={handleStopNotice}
                />
              );
            })}
          </div>
        </div>
      )}

      <CronJobDrawer
        open={drawerOpen}
        mode={drawerMode}
        tab={drawerTab}
        job={selectedJob}
        active={selectedActive}
        runsQuery={runsQuery}
        historyResetSeq={historyResetSeq}
        feedback={drawerFeedback}
        onDismissFeedback={() => {
          setFeedback(null);
          if (selectedKey) setReceipts((current) => ({ ...current, [selectedKey]: undefined }));
        }}
        onClose={() => {
          setDrawerOpen(false);
          setEditingJob(null);
        }}
        onTabChange={(nextTab) => {
          setDrawerTab(nextTab);
          if (nextTab === "runs") setHistoryResetSeq((seq) => seq + 1);
        }}
        onPauseResume={(job) => void handleAction(job, isPaused(job) ? "resume" : "pause")}
        onTrigger={(job) => void handleAction(job, "trigger")}
        onDelete={(job) => void handleDelete(job)}
        onEdit={openEdit}
        form={form}
        editingJob={editingJob}
        profiles={profiles.map((profile) => profile.name)}
        activeProfile={activeProfile || "default"}
        saving={createJob.isPending || updateJob.isPending}
        onFormChange={(patch) => setForm((prev) => ({ ...prev, ...patch }))}
        onCancelForm={() => {
          if (editingJob) {
            setEditingJob(null);
            setDrawerMode("detail");
          } else {
            setDrawerOpen(false);
          }
          setFeedback(null);
        }}
        onSubmitForm={handleSubmitForm}
      />
    </SectionShell>
  );
}
