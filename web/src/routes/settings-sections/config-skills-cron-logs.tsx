import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { formatOperationError } from "@/lib/error-normalizer";
import { ImRefreshIcon } from "@hermes/icons";
import { Alert, Button, Input, LoadingState, StatusDot } from "@hermes/shared-ui";
import type { CronJob } from "@hermes/protocol";
import { useConfig, useConfigSchema, useSaveConfig } from "@/hooks/use-config";
import { useSkills, useToggleSkill } from "@/hooks/use-skills";
import { cronJobProfile, useCronAction, useCronJobs, useCreateCronJob, useDeleteCronJob } from "@/hooks/use-cron";
import { useLogs } from "@/hooks/use-logs";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { buildNestedConfigUpdate, mergeConfigUpdate } from "@/lib/config-update";
import { translateConfigField } from "@/lib/config-translations";
import { isRequiredCoreSkill, requiredSkillLockReason } from "@/lib/required-skills";
import { resolveSkillCategory, translateCategory, translateSkill } from "@/lib/skill-translations";
import s from "../settings.module.css";
import {
  CATEGORY_CN,
  ConfigFieldRow,
  FieldRow,
  FilterGroup,
  getNestedValue,
  groupBy,
  type SettingsSectionProps,
} from "./shared";

const CONFIG_SEARCH_PREVIEW_LIMIT = 50;

export function ConfigSection({ showHeading = true }: SettingsSectionProps) {
  const profile = useActiveProfileName();
  const { data: config } = useConfig();
  const { data: schema } = useConfigSchema();
  const saveConfig = useSaveConfig();
  const saveLanguageConfig = useSaveConfig(undefined, { preserveLanguage: true });
  const [activeCategory, setActiveCategory] = useState("");
  const [searchQuery, setSearchQuery] = useState("");

  const [showAllMatches, setShowAllMatches] = useState(false);
  const fieldListRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (showAllMatches) {
      const firstNewRow = fieldListRef.current?.children[CONFIG_SEARCH_PREVIEW_LIMIT];
      firstNewRow?.querySelector<HTMLElement>("button, input, select")?.focus();
    }
  }, [showAllMatches]);

  const categories = useMemo(() => {
    if (!schema) return [];
    return schema.category_order.length > 0
      ? schema.category_order
      : [...new Set(Object.values(schema.fields).map((f) => f.category))];
  }, [schema]);

  const categoryCounts = useMemo(() => {
    if (!schema) return {} as Record<string, number>;
    const counts: Record<string, number> = {};
    for (const f of Object.values(schema.fields)) {
      counts[f.category] = (counts[f.category] || 0) + 1;
    }
    return counts;
  }, [schema]);

  useEffect(() => {
    if (categories.length > 0 && !activeCategory) setActiveCategory(categories[0]);
  }, [categories, activeCategory]);

  if (!config || !schema) return <LoadingState variant="block" label="正在加载配置…" />;

  const isSearching = searchQuery.trim().length > 0;
  const lowerSearch = searchQuery.toLowerCase();

  const displayFields = isSearching
    ? Object.entries(schema.fields).filter(([key, f]) => {
        const label = key.split(".").pop()?.replace(/_/g, " ") ?? key;
        return key.toLowerCase().includes(lowerSearch)
          || label.toLowerCase().includes(lowerSearch)
          || f.description.toLowerCase().includes(lowerSearch)
          || translateConfigField(key, f.description).toLowerCase().includes(lowerSearch)
          || (CATEGORY_CN[f.category] ?? f.category).toLowerCase().includes(lowerSearch);
      })
    : Object.entries(schema.fields).filter(([, f]) => f.category === activeCategory);

  const visibleFields = isSearching && !showAllMatches
    ? displayFields.slice(0, CONFIG_SEARCH_PREVIEW_LIMIT)
    : displayFields;

  return (
    <div>
      {showHeading && <h2 className={s.heading}>高级参数</h2>}
      <p className={s.desc}>
        本页直接展示内核原始配置参数，仅供高级排查使用；常用设置请在左侧导航对应页面中调整。当前共 {Object.keys(schema.fields).length} 项、{categories.length} 类，修改后点击右侧“保存”生效。
      </p>

      <div style={{ marginBottom: 12 }}>
        <Input
          placeholder="搜索配置项…"
          value={searchQuery}
          onChange={(e) => {
            setSearchQuery(e.target.value);
            setShowAllMatches(false);
          }}
        />
      </div>

      {!isSearching && (
        <div className={s.configTabs} role="tablist" aria-label="配置分类">
          {categories.map((cat) => (
            <button
              key={cat}
              type="button"
              className={s.configTab}
              data-active={cat === activeCategory}
              role="tab"
              aria-selected={cat === activeCategory}
              onClick={() => setActiveCategory(cat)}
            >
              {CATEGORY_CN[cat] ?? cat}
              <span className={s.configTabCount}>{categoryCounts[cat] || 0}</span>
            </button>
          ))}
        </div>
      )}

      {isSearching && (
        <div className={s.modelsLabel}>找到 {displayFields.length} 项</div>
      )}

      <div ref={fieldListRef} style={{ marginTop: 8 }}>
        {visibleFields.map(([key, field]) => (
          <ConfigFieldRow
            key={`${profile}:${key}`}
            fieldKey={key}
            field={field}
            value={getNestedValue(config, key)}
            onSave={(val) => {
              if (key === "display.language") {
                saveLanguageConfig.mutate(buildNestedConfigUpdate(key, val));
                return;
              }
              saveConfig.mutate(mergeConfigUpdate(config, buildNestedConfigUpdate(key, val)));
            }}
            showCategory={isSearching}
          />
        ))}
        {displayFields.length === 0 && (
          <div className={s.desc}>{isSearching ? `没有找到与“${searchQuery}”相关的配置项。` : "这个分类下还没有配置项。"}</div>
        )}
      </div>
      {visibleFields.length < displayFields.length && (
        <Button variant="outline" onClick={() => setShowAllMatches(true)}>
          显示剩余 {displayFields.length - visibleFields.length} 项
        </Button>
      )}
    </div>
  );
}

/* ── Skills ───────────────────────────────────────────────────────────── */

export function SkillsSection() {
  const { data: skills, isLoading, isFetching, isError, error, refetch } = useSkills();
  const toggleSkill = useToggleSkill();
  const [filter, setFilter] = useState("");
  const refreshButton = (
    <Button variant="outline" type="button" onClick={() => void refetch()} loading={isFetching} leadingIcon={<ImRefreshIcon size={12} />}>
      刷新
    </Button>
  );

  if (isLoading) return <LoadingState variant="block" label="正在加载技能…" />;
  if (isError) {
    return (
      <div>
        <div className={s.sectionTitleRow}>{refreshButton}</div>
        <p className={s.desc}>{formatOperationError(error, "加载技能")}</p>
      </div>
    );
  }
  if (!skills) return null;

  const filtered = filter
    ? skills.filter((sk) => sk.name.includes(filter) || sk.description.includes(filter) || (sk.category ?? "").includes(filter))
    : skills;

  const grouped = groupBy(filtered, (sk) => resolveSkillCategory(sk.name, sk.category));

  return (
    <div>
      <div className={s.sectionTitleRow}>{refreshButton}</div>
      <p className={s.desc}>共 {skills.length} 个技能，启用或停用后立即生效。</p>
      <div style={{ marginBottom: 16 }}>
        <Input placeholder="搜索技能…" value={filter} onChange={(e) => setFilter(e.target.value)} />
      </div>
      {skills.length === 0 && <div className={s.desc}>还没有安装任何技能。如果你确定装过，请检查 Hermes 主目录下的 skills 文件夹。</div>}
      {skills.length > 0 && filtered.length === 0 && <div className={s.desc}>没有匹配的技能。</div>}
      {Object.entries(grouped).map(([category, items]) => (
        <div key={category} style={{ marginBottom: 16 }}>
          <div className={s.modelsLabel}>{translateCategory(category)} ({items.length})</div>
          {items.map((sk) => {
            const required = isRequiredCoreSkill(sk);
            const tr = translateSkill(sk.name, sk.description);
            const lockReason = required ? requiredSkillLockReason(sk.name) : undefined;
            return (
              <div key={sk.name} className={s.row}>
                <div className={s.rowLeft}>
                  <div className={s.rowLabel}>{tr.displayName}</div>
                  <div className={s.rowSub}>{tr.description}</div>
                </div>
                <div className={s.rowRight}>
                  <button
                    type="button"
                    className={s.toggle}
                    data-on={required || sk.enabled}
                    disabled={required}
                    title={lockReason}
                    aria-label={required ? `${tr.displayName}（系统必选，不可停用）` : sk.enabled ? "停用" : "启用"}
                    onClick={() => {
                      if (required) return;
                      toggleSkill.mutate({ name: sk.name, enabled: !sk.enabled });
                    }}
                  >
                    <span className={s.toggleThumb} />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}

/* ── Cron Jobs ───────────────────────────────────────────────────────── */

function cronText(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function cronScheduleDisplay(job: CronJob): string {
  const schedule = job.schedule;
  if (cronText(job.schedule_display)) return cronText(job.schedule_display);
  if (typeof schedule === "string") return cronText(schedule) || "未设置";
  if (schedule && typeof schedule === "object") {
    return cronText(schedule.display) || cronText(schedule.expr) || cronText(schedule.value) || "未设置";
  }
  return "未设置";
}

function cronTitle(job: CronJob): string {
  return cronText(job.name) || cronText(job.prompt).slice(0, 60) || cronText(job.script).slice(0, 60) || job.id;
}

function cronPromptPreview(job: CronJob): string {
  return cronText(job.prompt) || (cronText(job.script) ? `脚本：${cronText(job.script)}` : "没有任务描述");
}

function cronState(job: CronJob): string {
  return cronText(job.state) || (job.enabled ? "scheduled" : "paused");
}

function cronStateLabel(job: CronJob): string {
  const state = cronState(job);
  if (state === "scheduled") return "计划中";
  if (state === "paused") return "已暂停";
  if (state === "running") return "执行中";
  if (state === "completed") return "已完成";
  if (state === "error") return "出错";
  return job.enabled ? "已启用" : "已暂停";
}

function cronResultLine(job: CronJob): string | null {
  const status = cronText(job.last_status);
  if (!status) return null;
  if (status === "ok") return "上次结果：成功";
  if (status === "error") return `上次结果：失败${cronText(job.last_error) ? ` · ${cronText(job.last_error)}` : ""}`;
  return `上次结果：${status}`;
}

function cronIsPaused(job: CronJob): boolean {
  return !job.enabled || cronState(job) === "paused";
}

function formatCronTime(value: string | number | null | undefined): string {
  if (value == null) return "—";
  const date = typeof value === "number"
    ? new Date(value < 1_000_000_000_000 ? value * 1000 : value)
    : new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString();
}

function cronActionError(error: unknown): string {
  return formatOperationError(error);
}

type CronFeedback = {
  tone: "ok" | "info" | "error";
  message: string;
};

export function CronSection() {
  const { data: jobs, isLoading, isError, error, refetch } = useCronJobs();
  const activeProfile = useActiveProfileName();
  const createJob = useCreateCronJob();
  const deleteJob = useDeleteCronJob();
  const cronAction = useCronAction();
  const [showNew, setShowNew] = useState(false);
  const [newName, setNewName] = useState("");
  const [newSchedule, setNewSchedule] = useState("");
  const [newPrompt, setNewPrompt] = useState("");
  const [feedback, setFeedback] = useState<CronFeedback | null>(null);
  const refreshTimersRef = useRef<number[]>([]);

  const clearQueuedRefreshes = useCallback(() => {
    refreshTimersRef.current.forEach((id) => window.clearTimeout(id));
    refreshTimersRef.current = [];
  }, []);

  const queueFollowUpRefreshes = useCallback(() => {
    clearQueuedRefreshes();
    refreshTimersRef.current = [2_000, 8_000, 30_000, 65_000].map((delay) =>
      window.setTimeout(() => void refetch(), delay),
    );
  }, [clearQueuedRefreshes, refetch]);

  useEffect(() => clearQueuedRefreshes, [clearQueuedRefreshes]);

  const handleCreate = () => {
    if (!newSchedule || !newPrompt) return;
    createJob.mutate(
      { name: newName || undefined, schedule: newSchedule, prompt: newPrompt, profile: activeProfile || "default" },
      {
        onSuccess: (job) => {
          setShowNew(false);
          setNewName("");
          setNewSchedule("");
          setNewPrompt("");
          setFeedback({ tone: "ok", message: `已创建定时任务「${cronTitle(job)}」。` });
        },
        onError: (err) => setFeedback({ tone: "error", message: `创建定时任务失败：${cronActionError(err)}` }),
      },
    );
  };

  const handleCronAction = (job: CronJob, action: "pause" | "resume" | "trigger") => {
    cronAction.mutate(
      { id: job.id, profile: cronJobProfile(job), action },
      {
        onSuccess: (updated) => {
          if (action === "trigger") {
            setFeedback({
              tone: "info",
              message: `已触发「${cronTitle(updated)}」，会在下一轮调度时执行，通常 1 分钟内能看到结果。`,
            });
            queueFollowUpRefreshes();
            return;
          }
          setFeedback({
            tone: "ok",
            message: `${action === "pause" ? "已暂停" : "已恢复"}「${cronTitle(updated)}」。`,
          });
        },
        onError: (err) => {
          const actionLabel = action === "pause" ? "暂停" : action === "resume" ? "恢复" : "运行";
          setFeedback({ tone: "error", message: `${actionLabel}定时任务失败：${cronActionError(err)}` });
        },
      },
    );
  };

  const handleDelete = (job: CronJob) => {
    deleteJob.mutate({ id: job.id, profile: cronJobProfile(job) }, {
      onSuccess: () => setFeedback({ tone: "ok", message: `已删除定时任务「${cronTitle(job)}」。` }),
      onError: (err) => setFeedback({ tone: "error", message: `删除定时任务失败：${cronActionError(err)}` }),
    });
  };

  return (
    <div>
      <p className={s.desc}>Hermes 会按设定的时间自动执行这些任务。</p>
      {feedback && (
        <Alert className={s.cronFeedback} tone={feedback.tone} size="sm">
          {feedback.message}
        </Alert>
      )}
      {isLoading && <LoadingState variant="block" label="正在加载定时任务…" />}
      {isError && (
        <div className={s.providerDetail} style={{ marginTop: 12 }}>
          <div className={s.desc}>{formatOperationError(error, "加载定时任务")}</div>
          <Button variant="outline" onClick={() => void refetch()}>重试</Button>
        </div>
      )}
      {!isLoading && !isError && jobs && jobs.length === 0 && !showNew && <div className={s.desc}>还没有定时任务。</div>}
      {!isError && jobs?.map((job) => {
        const paused = cronIsPaused(job);
        return (
          <div key={`${job.profile ?? "default"}:${job.id}`} className={s.row}>
            <div className={s.rowLeft}>
              <div className={s.rowLabel}>{cronTitle(job)}</div>
              <div className={s.rowSub}>{cronScheduleDisplay(job)} · {cronPromptPreview(job).slice(0, 60)}</div>
              <div className={s.rowSub}>下次：{formatCronTime(job.next_run_at ?? job.next_run)} · 上次：{formatCronTime(job.last_run_at ?? job.last_run)}</div>
              {cronResultLine(job) && <div className={s.rowSub}>{cronResultLine(job)}</div>}
            </div>
            <div className={s.rowRight} style={{ gap: 8 }}>
              <span className={s.statusBadge} data-on={!paused}>{cronStateLabel(job)}</span>
              <Button variant="outline" disabled={cronAction.isPending || deleteJob.isPending} onClick={() => handleCronAction(job, paused ? "resume" : "pause")}>
                {paused ? "恢复" : "暂停"}
              </Button>
              <Button variant="outline" disabled={cronAction.isPending || deleteJob.isPending} onClick={() => handleCronAction(job, "trigger")}>立即运行</Button>
              <Button variant="outline" tone="danger" disabled={cronAction.isPending || deleteJob.isPending} onClick={() => handleDelete(job)}>删除</Button>
            </div>
          </div>
        );
      })}
      {showNew ? (
        <div className={s.providerDetail} style={{ marginTop: 12 }}>
          <FieldRow label="名称（可选）" value={newName} onChange={setNewName} />
          <FieldRow label="Cron 表达式" value={newSchedule} onChange={setNewSchedule} placeholder="0 9 * * *" />
          <FieldRow label="任务内容" value={newPrompt} onChange={setNewPrompt} placeholder="写下每次要让 Hermes 做的事…" />
          <div className={s.providerActions}>
            <Button variant="solid" tone="accent" onClick={handleCreate} disabled={createJob.isPending}>创建</Button>
            <Button variant="outline" onClick={() => setShowNew(false)} disabled={createJob.isPending}>取消</Button>
          </div>
        </div>
      ) : (
        <Button variant="solid" tone="accent" style={{ marginTop: 12 }} onClick={() => setShowNew(true)}>＋ 新建定时任务</Button>
      )}
    </div>
  );
}

/* ── Logs ─────────────────────────────────────────────────────────────── */

const LOG_FILES = ["agent", "errors", "gateway"] as const;
const LOG_LEVELS = ["ALL", "DEBUG", "INFO", "WARNING", "ERROR"] as const;
const LOG_COMPONENTS = ["all", "gateway", "agent", "tools", "cli", "cron"] as const;
const LOG_LINE_COUNTS = [50, 100, 200, 500] as const;

function classifyLine(line: string): "error" | "warning" | "debug" | "info" {
  const upper = line.toUpperCase();
  if (upper.includes("ERROR") || upper.includes("CRITICAL") || upper.includes("FATAL")) return "error";
  if (upper.includes("WARNING") || upper.includes("WARN")) return "warning";
  if (upper.includes("DEBUG")) return "debug";
  return "info";
}

export function LogsSection() {
  const [file, setFile] = useState<string>("agent");
  const [level, setLevel] = useState<string>("ALL");
  const [component, setComponent] = useState<string>("all");
  const [lineCount, setLineCount] = useState<number>(100);
  const [autoRefresh, setAutoRefresh] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const { data, isLoading, refetch } = useLogs(file, lineCount, level, component, { live: autoRefresh });

  useEffect(() => {
    if (data && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [data]);

  return (
    <div>
      <div className={s.filterBar}>
        <FilterGroup label="文件">
          {LOG_FILES.map((f) => (
            <button key={f} type="button" className={s.segmentBtn} data-active={f === file} onClick={() => setFile(f)}>{f}</button>
          ))}
        </FilterGroup>
        <FilterGroup label="级别">
          {LOG_LEVELS.map((l) => (
            <button key={l} type="button" className={s.segmentBtn} data-active={l === level} onClick={() => setLevel(l)}>{l}</button>
          ))}
        </FilterGroup>
        <FilterGroup label="组件">
          {LOG_COMPONENTS.map((c) => (
            <button key={c} type="button" className={s.segmentBtn} data-active={c === component} onClick={() => setComponent(c)}>{c}</button>
          ))}
        </FilterGroup>
        <FilterGroup label="行数">
          {LOG_LINE_COUNTS.map((n) => (
            <button key={n} type="button" className={s.segmentBtn} data-active={n === lineCount} onClick={() => setLineCount(n)}>{n}</button>
          ))}
        </FilterGroup>
      </div>

      <div className={s.logToolbar}>
        <label className={s.autoRefreshLabel}>
          <button type="button" className={s.toggle} data-on={autoRefresh} onClick={() => setAutoRefresh(!autoRefresh)}>
            <span className={s.toggleThumb} />
          </button>
          <span>自动刷新</span>
          {autoRefresh && <StatusDot tone="success" />}
        </label>
        <Button variant="outline" onClick={() => void refetch()} loading={isLoading}>
          刷新
        </Button>
      </div>

      <div className={s.logBlock} ref={scrollRef} style={{ maxHeight: "calc(100vh - 340px)", minHeight: 300 }}>
        {data?.lines.map((line, i) => {
          const cls = classifyLine(line);
          return <div key={i} className={`${s.logLine} ${s[`logLine_${cls}`] ?? ""}`}>{line}</div>;
        })}
        {data && data.lines.length === 0 && <div className={s.logLine}>（暂无日志）</div>}
        {!data && isLoading && <LoadingState variant="block" label="正在加载日志…" />}
      </div>
    </div>
  );
}
