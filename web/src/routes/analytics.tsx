import { useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { ImRefreshIcon, SysAnalyticsIcon, SysGaugeIcon } from "@hermes/icons";
import { Button, LoadingState, PageTabs, type PageTabItem } from "@hermes/shared-ui";
import { SectionShell } from "./section-shell";
import { ContentActionStrip } from "@/components/page-layout/content-action-strip";
import { useAnalytics } from "@/hooks/use-analytics";
import { useActiveProfileName, useProfiles } from "@/hooks/use-profiles";
import { useRuntimeInfo } from "@/hooks/use-runtime-update";
import { useStatus } from "@/hooks/use-status";
import { sessionRoute } from "@/lib/session-profile";
import {
  buildAnalyticsPerformanceViewModel,
  buildAnalyticsViewModel,
  describeAnalyticsError,
  type AnalyticsDailyPoint,
  type AnalyticsKpiView,
  type AnalyticsPerformanceModelView,
  type AnalyticsPerformanceSessionView,
  type AnalyticsPerformanceViewModel,
  type AnalyticsTopSessionView,
} from "@/lib/analytics";
import { versionLabel } from "@/lib/build-info";
import { formatDurationMs, formatTokPerSec, formatTokens, relativeTime } from "@/lib/format";
import { runtime } from "@/lib/runtime";
import { getUiTurnStatsWindow, type UiTurnStats } from "@/lib/ui-store";
import { recordFeatureUsed } from "@/lib/telemetry-features";
import {
  CachePerformanceChart,
  ModelTokenChart,
  TokenTrendChart,
} from "./analytics-charts";
import { ModelSpeedTrendChart } from "@/components/analytics/model-speed-trend-chart";
import s from "./analytics.module.css";

const PERIODS = [
  { value: 7, label: "7 天" },
  { value: 30, label: "30 天" },
  { value: 90, label: "90 天" },
] as const;

const TOP_SESSIONS_PAGE_SIZE = 8;
const DAILY_PAGE_SIZE = 10;
const PERFORMANCE_SAMPLE_PAGE_SIZE = 10;

type PageItem = number | "ellipsis-left" | "ellipsis-right";
type AnalyticsTab = "overview" | "performance";

function visiblePageItems(page: number, totalPages: number): PageItem[] {
  if (totalPages <= 7) return Array.from({ length: totalPages }, (_, index) => index + 1);

  const pages = new Set<number>([1, totalPages]);
  const start = Math.max(2, page - 1);
  const end = Math.min(totalPages - 1, page + 1);

  if (page <= 3) {
    for (let next = 2; next <= 4; next += 1) pages.add(next);
  } else if (page >= totalPages - 2) {
    for (let next = totalPages - 3; next <= totalPages - 1; next += 1) pages.add(next);
  } else {
    for (let next = start; next <= end; next += 1) pages.add(next);
  }

  const sorted = [...pages].filter((item) => item >= 1 && item <= totalPages).sort((a, b) => a - b);
  const items: PageItem[] = [];
  sorted.forEach((item, index) => {
    const previous = sorted[index - 1];
    if (previous && item - previous > 1) items.push(previous === 1 ? "ellipsis-left" : "ellipsis-right");
    items.push(item);
  });
  return items;
}

function formatPercent(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "上期为 0";
  const abs = Math.abs(value);
  if (abs < 0.1) return "持平";
  return `${value > 0 ? "+" : ""}${abs >= 100 ? value.toFixed(0) : value.toFixed(1)}%`;
}

function formatRate(value: number | null): string {
  if (value == null || !Number.isFinite(value)) return "—";
  return `${(value * 100).toFixed(value >= 0.1 ? 1 : 2)}%`;
}

function formatInteger(value: number): string {
  if (!Number.isFinite(value)) return "—";
  return new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 0 }).format(Math.round(value));
}

function formatNullableDuration(value: number | null): string {
  return value == null ? "—" : formatDurationMs(value);
}

function formatNullableSpeed(value: number | null): string {
  return value == null ? "—" : `${formatTokPerSec(value)} tok/s`;
}

function formatKpiValue(kpi: AnalyticsKpiView): string {
  if (kpi.key === "tokens" || kpi.key === "avgTokens") return formatTokens(kpi.value);
  return formatInteger(kpi.value);
}

function kpiSubLabel(kpi: AnalyticsKpiView): string {
  if (kpi.changePercent === 0) return "与上期持平";
  if (kpi.changePercent === null) return kpi.value > 0 ? "上期为 0" : "暂无上期数据";
  return `比上期 ${formatPercent(kpi.changePercent)}`;
}

function KpiCard({ kpi }: { kpi: AnalyticsKpiView }) {
  const tone = kpi.changePercent == null || kpi.changePercent === 0
    ? "flat"
    : kpi.changePercent > 0
      ? "up"
      : "down";
  return (
    <div className={s.kpiCard}>
      <div className={s.kpiLabel}>{kpi.label}</div>
      <div className={s.kpiValue}>{formatKpiValue(kpi)}</div>
      <div className={s.kpiSub} data-tone={tone}>{kpiSubLabel(kpi)}</div>
    </div>
  );
}

function PerformanceKpiCard({ label, value, sub }: { label: string; value: string; sub: string }) {
  return (
    <div className={s.kpiCard}>
      <div className={s.kpiLabel}>{label}</div>
      <div className={s.kpiValue}>{value}</div>
      <div className={s.kpiSub}>{sub}</div>
    </div>
  );
}

function usePagedRows<T>(rows: T[], pageSize: number) {
  const [page, setPage] = useState(1);
  const totalPages = Math.max(1, Math.ceil(rows.length / pageSize));

  useEffect(() => {
    setPage((current) => Math.min(Math.max(1, current), totalPages));
  }, [totalPages]);

  const start = rows.length === 0 ? 0 : (page - 1) * pageSize;
  const end = Math.min(rows.length, start + pageSize);
  const pageRows = useMemo(() => rows.slice(start, end), [rows, start, end]);

  return {
    page,
    setPage,
    totalPages,
    pageRows,
    from: rows.length === 0 ? 0 : start + 1,
    to: end,
    total: rows.length,
  };
}

function PaginationControls({
  page,
  totalPages,
  from,
  to,
  total,
  onPageChange,
}: {
  page: number;
  totalPages: number;
  from: number;
  to: number;
  total: number;
  onPageChange: (page: number) => void;
}) {
  if (total <= 0) return null;
  const pageItems = visiblePageItems(page, totalPages);
  return (
    <div className={s.pagination}>
      <span>{`显示 ${from}-${to} / ${total} · 第 ${page} / ${totalPages} 页`}</span>
      <div className={s.paginationButtons}>
        <button type="button" disabled={page <= 1} onClick={() => onPageChange(page - 1)}>上一页</button>
        <div className={s.pageNumbers} aria-label="分页页码">
          {pageItems.map((item) => {
            if (typeof item !== "number") return <span key={item} className={s.pageEllipsis}>…</span>;
            return (
              <button
                key={item}
                type="button"
                aria-current={item === page ? "page" : undefined}
                data-active={item === page ? "true" : undefined}
                onClick={() => onPageChange(item)}
              >
                {item}
              </button>
            );
          })}
        </div>
        <button type="button" disabled={page >= totalPages} onClick={() => onPageChange(page + 1)}>下一页</button>
      </div>
    </div>
  );
}

const ANALYTICS_TAB_ITEMS: readonly PageTabItem<AnalyticsTab>[] = [
  { value: "overview", label: "用量概览", icon: <SysAnalyticsIcon size={16} /> },
  { value: "performance", label: "性能指标", icon: <SysGaugeIcon size={16} /> },
];

function parseAnalyticsTab(raw: string | null): AnalyticsTab {
  return raw === "performance" ? "performance" : "overview";
}

function TopSessionsTable({ sessions, onOpen }: { sessions: AnalyticsTopSessionView[]; onOpen: (id: string) => void }) {
  const pager = usePagedRows(sessions, TOP_SESSIONS_PAGE_SIZE);
  return (
    <section className={s.panel}>
      <div className={s.panelHeader}>
        <div>
          <h2>用量最高的对话</h2>
          <p>按 Token 总量排序，方便找出这段时间最耗 Token 的对话。</p>
        </div>
      </div>
      {sessions.length === 0 ? (
        <div className={s.emptyPanel}>还没有对话记录。</div>
      ) : (
        <>
          <div className={s.tableWrap}>
            <table className={s.table}>
              <thead>
                <tr>
                  <th>对话</th>
                  <th>模型</th>
                  <th>时间</th>
                  <th>输入</th>
                  <th>输出</th>
                  <th>总量</th>
                  <th>API</th>
                </tr>
              </thead>
              <tbody>
                {pager.pageRows.map((session) => (
                  <tr key={session.sessionId} onClick={() => onOpen(session.sessionId)}>
                    <td>
                      <div className={s.sessionTitle}>{session.title}</div>
                      <div className={s.sessionId}>{session.sessionId}</div>
                    </td>
                    <td>
                      <div className={s.modelName}>{session.model}</div>
                      <div className={s.muted}>{session.provider}</div>
                    </td>
                    <td>{relativeTime(session.startedAt)}</td>
                    <td>{formatTokens(session.inputTokens)}</td>
                    <td>{formatTokens(session.outputTokens)}</td>
                    <td>{formatTokens(session.totalTokens)}</td>
                    <td>{formatInteger(session.apiCalls)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <PaginationControls {...pager} onPageChange={pager.setPage} />
        </>
      )}
    </section>
  );
}

function DailyTable({ daily }: { daily: AnalyticsDailyPoint[] }) {
  const rows = useMemo(() => [...daily].reverse(), [daily]);
  const pager = usePagedRows(rows, DAILY_PAGE_SIZE);
  return (
    <section className={s.panel}>
      <div className={s.panelHeader}>
        <div>
          <h2>每日明细</h2>
          <p>按天列出 Token、缓存读写、推理 Token、对话数和 API 调用次数，最新的排在前面。</p>
        </div>
      </div>
      <div className={s.tableWrap}>
        <table className={s.table}>
          <thead>
            <tr>
              <th>日期</th>
              <th>输入</th>
              <th>输出</th>
              <th>缓存读</th>
              <th>缓存写</th>
              <th>推理</th>
              <th>总量</th>
              <th>对话</th>
              <th>API</th>
            </tr>
          </thead>
          <tbody>
            {pager.pageRows.map((day) => (
              <tr key={day.day}>
                <td>{day.day}</td>
                <td>{formatTokens(day.inputTokens)}</td>
                <td>{formatTokens(day.outputTokens)}</td>
                <td>{formatTokens(day.cacheReadTokens)}</td>
                <td>{formatTokens(day.cacheWriteTokens)}</td>
                <td>{formatTokens(day.reasoningTokens)}</td>
                <td>{formatTokens(day.totalTokens)}</td>
                <td>{formatInteger(day.sessions)}</td>
                <td>{formatInteger(day.apiCalls)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <PaginationControls {...pager} onPageChange={pager.setPage} />
    </section>
  );
}

function PerformanceModelTable({ models }: { models: AnalyticsPerformanceModelView[] }) {
  return (
    <section className={s.panel}>
      <div className={s.panelHeader}>
        <div>
          <h2>模型性能</h2>
          <p>根据桌面端的采样，统计各模型的首字延迟（TTFT）和输出速度。</p>
        </div>
      </div>
      {models.length === 0 ? (
        <div className={s.emptyPanel}>还没有采样数据。</div>
      ) : (
        <div className={s.tableWrap}>
          <table className={s.table}>
            <thead>
              <tr>
                <th>模型</th>
                <th>采样</th>
                <th>TTFT P50</th>
                <th>TTFT P95</th>
                <th>速度 P50</th>
                <th>速度 P95</th>
              </tr>
            </thead>
            <tbody>
              {models.slice(0, 12).map((model) => (
                <tr key={model.id}>
                  <td>
                    <div className={s.modelName}>{model.model}</div>
                    <div className={s.muted}>{model.provider}</div>
                  </td>
                  <td>{formatInteger(model.samples)}</td>
                  <td>{formatNullableDuration(model.p50TtftMs)}</td>
                  <td>{formatNullableDuration(model.p95TtftMs)}</td>
                  <td>{formatNullableSpeed(model.p50TokPerSec)}</td>
                  <td>{formatNullableSpeed(model.p95TokPerSec)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function PerformanceSessionTable({ sessions, onOpen }: { sessions: AnalyticsPerformanceSessionView[]; onOpen: (id: string) => void }) {
  const pager = usePagedRows(sessions, PERFORMANCE_SAMPLE_PAGE_SIZE);
  return (
    <section className={s.panel}>
      <div className={s.panelHeader}>
        <div>
          <h2>速度采样</h2>
          <p>最近几次回复的首字延迟、耗时和输出速度。</p>
        </div>
      </div>
      {sessions.length === 0 ? (
        <div className={s.emptyPanel}>还没有采样数据。</div>
      ) : (
        <>
          <div className={s.tableWrap}>
            <table className={s.table}>
              <thead>
                <tr>
                  <th>对话</th>
                  <th>模型</th>
                  <th>TTFT</th>
                  <th>耗时</th>
                  <th>输出</th>
                  <th>输出速度</th>
                  <th>时间</th>
                </tr>
              </thead>
              <tbody>
                {pager.pageRows.map((row, index) => (
                  <tr key={`${row.sessionId}-${row.completedAt ?? index}`} onClick={() => onOpen(row.sessionId)}>
                    <td><div className={s.sessionId}>{row.sessionId}</div></td>
                    <td>
                      <div className={s.modelName}>{row.model}</div>
                      <div className={s.muted}>{row.provider}</div>
                    </td>
                    <td>{formatNullableDuration(row.ttftMs)}</td>
                    <td>{formatNullableDuration(row.durationMs)}</td>
                    <td>{formatTokens(row.outputTokens)}</td>
                    <td>{formatNullableSpeed(row.tokPerSec)}</td>
                    <td>{row.completedAt ? relativeTime(row.completedAt / 1000) : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <PaginationControls {...pager} onPageChange={pager.setPage} />
        </>
      )}
    </section>
  );
}

function PerformancePanel({
  perf,
  turnStats,
  statsLoading,
  onOpen,
}: {
  perf: AnalyticsPerformanceViewModel;
  turnStats: UiTurnStats[];
  statsLoading: boolean;
  onOpen: (id: string) => void;
}) {
  return (
    <>
      <div className={s.kpiGrid}>
        <PerformanceKpiCard
          label="缓存命中率"
          value={formatRate(perf.cacheHitRate)}
          sub={`读 ${formatTokens(perf.cacheReadTokens)} / 写 ${formatTokens(perf.cacheWriteTokens)}`}
        />
        <PerformanceKpiCard
          label="TTFT P50"
          value={formatNullableDuration(perf.p50TtftMs)}
          sub={perf.ttftSamples > 0 ? `${formatInteger(perf.ttftSamples)} 次首字延迟采样` : statsLoading ? "正在读取采样…" : "还没有采样"}
        />
        <PerformanceKpiCard
          label="速度 P50"
          value={formatNullableSpeed(perf.p50TokPerSec)}
          sub={perf.speedSamples > 0 ? `${formatInteger(perf.speedSamples)} 次速度采样` : statsLoading ? "正在读取采样…" : "还没有采样"}
        />
        <PerformanceKpiCard
          label="TTFT P95"
          value={formatNullableDuration(perf.p95TtftMs)}
          sub={`平均 ${formatNullableDuration(perf.avgTtftMs)} · 平均速度 ${formatNullableSpeed(perf.avgTokPerSec)}`}
        />
      </div>

      <ModelSpeedTrendChart turnStats={turnStats} loading={statsLoading} />
      <CachePerformanceChart daily={perf.daily} />
      <PerformanceModelTable models={perf.models} />
      <PerformanceSessionTable sessions={perf.sessions} onOpen={onOpen} />
    </>
  );
}

function PeriodSwitch({ days, onChange }: { days: number; onChange: (days: number) => void }) {
  return (
    <div className={s.periodSwitch} role="radiogroup" aria-label="统计周期">
      {PERIODS.map((period) => (
        <button
          key={period.value}
          type="button"
          role="radio"
          aria-checked={days === period.value}
          data-active={days === period.value ? "true" : undefined}
          onClick={() => onChange(period.value)}
        >
          {period.label}
        </button>
      ))}
    </div>
  );
}

function AnalyticsLoading() {
  return <LoadingState variant="page" label="正在加载数据分析…" />;
}

export function AnalyticsRoute() {
  const [days, setDays] = useState(30);
  const [searchParams, setSearchParams] = useSearchParams();
  const activeProfile = useActiveProfileName();
  const profilesQuery = useProfiles();
  const profileNames = useMemo(() => {
    const unique = Array.from(
      new Set((profilesQuery.data ?? []).map((p) => p.name.trim()).filter(Boolean)),
    );
    if (unique.length <= 1) return unique;
    if (!unique.includes(activeProfile)) unique.unshift(activeProfile);
    return unique;
  }, [activeProfile, profilesQuery.data]);
  const [profileOverride, setProfileOverride] = useState<string | null>(null);
  const selectedProfile =
    profileOverride && profileNames.includes(profileOverride) ? profileOverride : activeProfile;
  const selectedProfileLabel = selectedProfile === "default" ? "默认档案" : selectedProfile;
  const showProfileScope = profileNames.length > 1 || selectedProfile !== "default";
  const activeTab = parseAnalyticsTab(searchParams.get("tab"));
  const setActiveTab = (next: AnalyticsTab) => {
    recordFeatureUsed("analytics_local");
    const params = new URLSearchParams(searchParams);
    if (next === "overview") params.delete("tab");
    else params.set("tab", next);
    setSearchParams(params, { replace: true });
  };
  const [turnStats, setTurnStats] = useState<UiTurnStats[]>([]);
  const [statsLoading, setStatsLoading] = useState(false);
  const [statsReloadKey, setStatsReloadKey] = useState(0);
  const query = useAnalytics(days, selectedProfile);
  const { data: status } = useStatus();
  const { data: runtimeInfo } = useRuntimeInfo();
  const navigate = useNavigate();
  const openSession = (id: string) => navigate(sessionRoute(id, selectedProfile));

  useEffect(() => {
    setProfileOverride(null);
  }, [activeProfile]);
  const currentKernelVersion = runtime.isManaged()
    ? runtimeInfo?.current?.runtimeVersion ?? runtimeInfo?.current?.kernelVersion ?? status?.version ?? null
    : status?.version ?? null;
  const errorView = useMemo(
    () => (query.isError ? describeAnalyticsError(query.error, { currentKernelVersion }) : null),
    [query.isError, query.error, currentKernelVersion],
  );
  const vm = useMemo(() => query.data ? buildAnalyticsViewModel(query.data) : null, [query.data]);
  const perf = useMemo(() => vm ? buildAnalyticsPerformanceViewModel(vm, turnStats) : null, [vm, turnStats]);
  const subtitle = vm
    ? `${vm.periodDays} 天 · ${formatTokens(vm.totals.total_tokens)} Token · ${formatInteger(vm.totals.total_api_calls)} 次 API 调用`
    : "查看 Token 用量、对话、API 调用、缓存和模型性能。";

  useEffect(() => {
    if (!query.data) {
      setTurnStats([]);
      return;
    }
    let cancelled = false;
    const sinceMs = Date.now() - days * 86400 * 1000;
    setStatsLoading(true);
    void getUiTurnStatsWindow({ sinceMs, limit: 20_000 })
      .then((rows) => {
        if (!cancelled) setTurnStats(rows);
      })
      .finally(() => {
        if (!cancelled) setStatsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [days, query.data, query.dataUpdatedAt, statsReloadKey]);

  const refreshAll = () => {
    setStatsReloadKey((value) => value + 1);
    void query.refetch();
  };

  return (
    <SectionShell
      title="数据分析"
      sub={subtitle}
      tabs={(
        <PageTabs
          aria-label="数据分析视图"
          items={ANALYTICS_TAB_ITEMS}
          value={activeTab}
          onValueChange={setActiveTab}
        />
      )}
    >
      <div className={s.page} data-tour="analytics-overview">
        <ContentActionStrip
          className={s.actionStrip}
          lead={
            vm
              ? `统计范围：${showProfileScope ? `档案「${selectedProfileLabel}」· ` : ""}最近 ${vm.periodDays} 天 · 包含 Token 用量、对话分布、缓存命中率与模型性能。`
              : `${showProfileScope ? `当前档案「${selectedProfileLabel}」· ` : ""}按时间范围查看 Token 用量、对话分布、缓存命中率与模型性能。`
          }
          actions={(
            <>
              {profileNames.length > 1 ? (
                <select
                  className={s.profileSelect}
                  aria-label="按档案筛选"
                  value={selectedProfile}
                  onChange={(event) => {
                    recordFeatureUsed("analytics_local");
                    setProfileOverride(event.target.value);
                  }}
                >
                  {profileNames.map((name) => (
                    <option key={name} value={name}>
                      {name === "default" ? "默认档案" : name}
                    </option>
                  ))}
                </select>
              ) : null}
              <PeriodSwitch days={days} onChange={(next) => { recordFeatureUsed("analytics_local"); setDays(next); }} />
              <Button
                variant="outline"
                size="md"
                onClick={refreshAll}
                loading={query.isFetching || statsLoading}
                leadingIcon={<ImRefreshIcon size={16} />}
              >
                刷新
              </Button>
            </>
          )}
        />
        {query.isLoading ? (
          <AnalyticsLoading />
        ) : errorView ? (
          <div className={s.stateCard} data-tone="error" data-error-kind={errorView.kind} role="alert">
            <SysAnalyticsIcon size={24} className={s.stateCardIcon} />
            <div className={s.stateCardBody}>
              <strong>{errorView.title}</strong>
              <p>{errorView.message}</p>
              {errorView.kind === "outdated_kernel" && (
                <div className={s.versionMeta}>
                  <span>
                    当前内核版本：
                    <code>{errorView.currentKernelVersion ? versionLabel(errorView.currentKernelVersion) : "未知"}</code>
                  </span>
                  <span>
                    所需最低内核版本：
                    <code>{errorView.requiredKernelVersion ? versionLabel(errorView.requiredKernelVersion) : "未知"}</code>
                  </span>
                </div>
              )}
              {errorView.detail && errorView.kind !== "outdated_kernel" && (
                <p className={s.errorDetail}>
                  <code>{errorView.detail}</code>
                </p>
              )}
              <div className={s.stateCardActions}>
                {errorView.showKernelManagementAction && (
                  <Button variant="solid" tone="accent" size="sm" onClick={() => navigate("/kernel")}>
                    前往内核管理
                  </Button>
                )}
                <Button variant="outline" size="sm" onClick={refreshAll}>
                  重试
                </Button>
              </div>
            </div>
          </div>
        ) : vm ? (
          vm.isEmpty ? (
            <div className={s.stateCard}>
              <SysAnalyticsIcon size={24} />
              <div>
                <strong>这段时间还没有用量</strong>
                <p>
                  {showProfileScope
                    ? `当前档案「${selectedProfileLabel}」在最近 ${vm.periodDays} 天内暂无记录，可切换右上角档案或开始对话后查看。`
                    : "开始对话后，这里会显示 Token 用量、API 调用、缓存和模型性能。"}
                </p>
              </div>
            </div>
          ) : (
            activeTab === "overview" ? (
              <>
                <div className={s.kpiGrid}>
                  {vm.kpis.map((kpi) => <KpiCard key={kpi.key} kpi={kpi} />)}
                </div>

                <div className={s.mainGrid}>
                  <TokenTrendChart daily={vm.daily} />
                  <ModelTokenChart models={vm.models} />
                </div>

                <TopSessionsTable sessions={vm.topSessions} onOpen={openSession} />
                <DailyTable daily={vm.daily} />
              </>
            ) : perf ? (
              <PerformancePanel perf={perf} turnStats={turnStats} statsLoading={statsLoading} onOpen={openSession} />
            ) : null
          )
        ) : null}
      </div>
    </SectionShell>
  );
}
