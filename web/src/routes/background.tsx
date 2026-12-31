import { formatShortcut } from "@/lib/shortcut-keys";
import { useMemo, useState } from "react";
import { formatOperationError } from "@/lib/error-normalizer";
import { useAtomValue } from "jotai";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "react-router-dom";
import {
  AiTurboIcon,
  ImChatBubbleIcon,
  ImDesktopIcon,
  ImGatewayIcon,
  ImRefreshIcon,
  ImResetIcon,
  NavExternalIcon,
  NavKanbanIcon,
  SysActivityIcon,
  SysClockIcon,
  SysPowerIcon,
  SysShieldOkIcon,
  UiSlidersIcon,
} from "@hermes/icons";
import { Button } from "@hermes/shared-ui";
import { ContentActionStrip } from "@/components/page-layout/content-action-strip";
import { EngineTabs } from "@/components/app-shell/advanced-hub-tabs";
import { SectionShell } from "./section-shell";
import { useStatus } from "@/hooks/use-status";
import { useCronJobs } from "@/hooks/use-cron";
import { useAutostart } from "@/hooks/use-autostart";
import { useGatewayRestartAction } from "@/hooks/use-gateway-restart";
import {
  useBackgroundService,
  useSaveBackgroundSettings,
  useWakeReconnect,
} from "@/hooks/use-background-service";
import {
  DEFAULT_BACKGROUND_SETTINGS,
  formatCronScheduleText,
  formatTimestampLabel,
  getCloseBehaviorOptions,
  imPlatformLabel,
  imPlatformRoute,
  mergeGatewayPlatforms,
  platformHealthTone,
  platformStateLabel,
  wakeReasonLabel,
  watchdogPhaseLabel,
} from "@/lib/background-service";
import { boardKey, boardsKey, fetchBoards, kanbanRest, useKanbanScope } from "@/lib/kanban/api";
import type { KanbanBoard } from "@/lib/kanban/types";
import type { CloseWindowBehavior } from "@/lib/runtime";
import { detectHostOS, runtime } from "@/lib/runtime";
import { chatSessionSummaryMapAtom } from "@/lib/session-activity";
import s from "./background.module.css";

const DEFAULT_BOARD = "default";

function connectionModeLabel(mode: string | undefined): string {
  if (mode === "local") return "本地服务";
  if (mode === "remote") return "远程服务";
  if (mode === "managed") return "内置内核";
  return "外部 Hermes";
}

function ToggleChoice({
  value,
  disabled,
  onChange,
  onLabel = "开启",
  offLabel = "关闭",
}: {
  value: boolean;
  disabled?: boolean;
  onChange: (next: boolean) => void;
  onLabel?: string;
  offLabel?: string;
}) {
  return (
    <div className={s.segmented} role="radiogroup">
      <button
        type="button"
        role="radio"
        aria-checked={!value}
        className={s.segBtn}
        data-active={!value ? "true" : undefined}
        disabled={disabled}
        onClick={() => {
          if (value) onChange(false);
        }}
      >
        {offLabel}
      </button>
      <button
        type="button"
        role="radio"
        aria-checked={value}
        className={s.segBtn}
        data-active={value ? "true" : undefined}
        disabled={disabled}
        onClick={() => {
          if (!value) onChange(true);
        }}
      >
        {onLabel}
      </button>
    </div>
  );
}

export function BackgroundRoute() {
  const navigate = useNavigate();
  const hostOs = detectHostOS();
  const isManaged = runtime.isManaged();
  const {
    supported: bridgeSupported,
    data: snapshot,
    isFetching: snapshotFetching,
    refetch: refetchSnapshot,
  } = useBackgroundService();
  const { data: status, isFetching: statusFetching, refetch: refetchStatus } = useStatus();
  const { data: cronJobs = [], isFetching: cronFetching, refetch: refetchCron } = useCronJobs({ watch: true });
  const autostart = useAutostart();
  const gatewayRestart = useGatewayRestartAction();
  const saveSettings = useSaveBackgroundSettings();
  const wakeReconnect = useWakeReconnect();
  const chatSummaries = useAtomValue(chatSessionSummaryMapAtom);
  const kanbanScope = useKanbanScope();

  const [actionNotice, setActionNotice] = useState<{ tone: "ok" | "error"; text: string } | null>(null);

  const boardsQuery = useQuery({
    queryKey: boardsKey(kanbanScope),
    queryFn: fetchBoards,
    staleTime: 30_000,
    retry: false,
  });
  const hasKanbanTasks = boardsQuery.data?.boards.some((b) => b.slug === DEFAULT_BOARD && (b.total ?? 0) > 0) ?? false;
  // The empty slug follows the kernel's current board, which can differ from the default.
  const boardQuery = useQuery({
    queryKey: boardKey(kanbanScope, DEFAULT_BOARD, false),
    queryFn: () => kanbanRest<KanbanBoard>(`/board?board=${DEFAULT_BOARD}`),
    enabled: hasKanbanTasks,
    staleTime: 20_000,
    retry: false,
  });

  const settings = snapshot?.settings ?? DEFAULT_BACKGROUND_SETTINGS;
  const sleepGuard = snapshot?.sleepGuard;
  const dashboard = snapshot?.dashboard;
  const gateway = snapshot?.gateway;

  const platforms = useMemo(
    () => mergeGatewayPlatforms(gateway?.platforms, status?.gateway_platforms),
    [gateway?.platforms, status?.gateway_platforms],
  );

  const enabledCronJobs = useMemo(
    () => cronJobs.filter((job) => job.enabled),
    [cronJobs],
  );
  const pausedCronCount = Math.max(0, cronJobs.length - enabledCronJobs.length);

  const liveSessions = useMemo(() => {
    return Object.entries(chatSummaries)
      .filter(([, summary]) => summary.running || summary.streamStatus === "streaming" || summary.streamStatus === "connecting")
      .map(([sessionId, summary]) => ({
        sessionId,
        status: summary.streamStatus,
        statusMessage: summary.preview || "正在后台回复…",
        updatedAt: summary.startedAt ?? 0,
      }));
  }, [chatSummaries]);

  const kanbanRunningTasks = useMemo(() => {
    const running = boardQuery.data?.columns.find((col) => col.name === "running")?.tasks ?? [];
    const ready = boardQuery.data?.columns.find((col) => col.name === "ready")?.tasks ?? [];
    return { running, ready };
  }, [boardQuery.data]);

  const kernelActivities = snapshot?.activities ?? [];
  const activeTaskCount =
    enabledCronJobs.length +
    Math.max(liveSessions.length, kernelActivities.length) +
    kanbanRunningTasks.running.length;

  const gatewayRunning = Boolean(gateway?.running ?? status?.gateway_running);
  const watchdogInfo = watchdogPhaseLabel(gateway?.watchdogPhase ?? (gatewayRunning ? "running" : "off"));
  const dashboardRunning = dashboard ? dashboard.running : Boolean(status);
  const overallTone = dashboard?.supervisorPaused || gateway?.watchdogPhase === "paused"
    ? "error"
    : dashboardRunning
      ? "ok"
      : "warn";
  const overallLabel = dashboard?.supervisorPaused
    ? "内核自动重启已暂停"
    : gateway?.watchdogPhase === "paused"
      ? "网关重连已暂停"
      : gatewayRunning
        ? "后台运行中"
        : dashboardRunning
          ? "内核在线 · 待命"
          : "正在连接后台服务";

  const refreshing = snapshotFetching || statusFetching || cronFetching;

  const handleRefreshAll = async () => {
    setActionNotice(null);
    await Promise.allSettled([
      refetchSnapshot(),
      refetchStatus(),
      refetchCron(),
      boardsQuery.refetch(),
      ...(hasKanbanTasks ? [boardQuery.refetch()] : []),
    ]);
  };

  const handleWakeReconnect = async () => {
    setActionNotice(null);
    try {
      const res = await wakeReconnect.mutateAsync();
      setActionNotice({
        tone: "ok",
        text: res.coreWakeAcknowledged
          ? "已唤醒后台守护并通知内核立即重连消息平台。"
          : "已唤醒后台守护与内核巡检并开始重连。",
      });
    } catch (error) {
      setActionNotice({
        tone: "error",
        text: formatOperationError(error, "唤醒重连", "connection"),
      });
    }
  };

  const handleSavePatch = async (patch: Parameters<typeof saveSettings.mutateAsync>[0]) => {
    setActionNotice(null);
    try {
      await saveSettings.mutateAsync(patch);
    } catch (error) {
      setActionNotice({
        tone: "error",
        text: formatOperationError(error, "保存后台设置"),
      });
    }
  };

  const dashboardPortText = dashboard?.port
    ? `127.0.0.1:${dashboard.port}`
    : status
      ? "已连接"
      : "未就绪";

  return (
    <SectionShell
      title="后台服务"
      sub={overallLabel}
      tabs={<EngineTabs active="background" />}
    >
      <div className={s.stack}>
        <ContentActionStrip
          className={s.actionStrip}
          lead="管理后台常驻、消息网关保活、定时任务与防休眠策略；关闭主窗口默认保持后台运行。"
          actions={(
            <>
              <Button
                variant="outline"
                size="md"
                leadingIcon={<AiTurboIcon size={16} />}
                disabled={!bridgeSupported || wakeReconnect.isPending}
                onClick={() => void handleWakeReconnect()}
              >
                {wakeReconnect.isPending ? "唤醒中…" : "立即唤醒重连"}
              </Button>
              <Button
                variant="outline"
                size="md"
                leadingIcon={<ImResetIcon size={16} />}
                disabled={!isManaged || gatewayRestart.busy}
                onClick={() => void gatewayRestart.restart()}
              >
                {gatewayRestart.busy ? "重启中…" : gatewayRunning ? "重启网关" : "启动网关"}
              </Button>
              <Button
                variant="outline"
                size="md"
                leadingIcon={<ImRefreshIcon size={16} />}
                disabled={refreshing}
                onClick={() => void handleRefreshAll()}
              >
                刷新
              </Button>
            </>
          )}
        />
        {/* 1. 后台运行状态总览卡 */}
        <section className={s.card} aria-label="后台运行状态总览">
          <div className={s.cardHeader}>
            <div className={s.cardTitleWrap}>
              <span className={s.cardIcon} aria-hidden="true">
                <ImGatewayIcon size={20} />
              </span>
              <div>
                <h2 className={s.cardTitle}>后台运行状态总览</h2>
                <p className={s.cardSub}>
                  查看内置内核、消息网关守护与电源防休眠的当前状态。
                </p>
              </div>
            </div>
            <span className={s.pill} data-tone={overallTone}>
              <span className={s.dot} data-tone={overallTone} />
              {overallLabel}
            </span>
          </div>

          {actionNotice ? (
            <div className={s.feedback} data-tone={actionNotice.tone} role="status">
              {actionNotice.text}
            </div>
          ) : null}

          {gatewayRestart.message ? (
            <div
              className={s.feedback}
              data-tone={gatewayRestart.phase === "error" ? "error" : "ok"}
              role="status"
            >
              {gatewayRestart.message}
            </div>
          ) : null}

          <div className={s.metricsGrid}>
            {/* Tile 1: Dashboard */}
            <article className={s.metricTile}>
              <div className={s.tileHead}>
                <span className={s.tileLabel}>
                  <ImDesktopIcon size={16} /> 内置内核
                </span>
                <span className={s.pill} data-tone={dashboardRunning ? "ok" : "error"}>
                  <span className={s.dot} data-tone={dashboardRunning ? "ok" : "error"} />
                  {dashboardRunning ? "运行中" : "未连接"}
                </span>
              </div>
              <div className={s.tileValue}>{dashboardPortText}</div>
              <dl className={s.kvList}>
                <div>
                  <dt>运行模式</dt>
                  <dd>{isManaged ? "内置内核" : connectionModeLabel(dashboard?.connectionMode)}</dd>
                </div>
                <div>
                  <dt>内核版本</dt>
                  <dd>{dashboard?.kernelVersion || status?.version || "—"}</dd>
                </div>
                <div>
                  <dt>自动重启次数</dt>
                  <dd>{dashboard?.autoRestartCount ?? 0} 次</dd>
                </div>
              </dl>
              {dashboard?.lastError ? (
                <p className={s.tileError}>{dashboard.lastError}</p>
              ) : null}
            </article>

            {/* Tile 2: Message Gateway & Guard */}
            <article className={s.metricTile}>
              <div className={s.tileHead}>
                <span className={s.tileLabel}>
                  <SysActivityIcon size={16} /> 消息网关
                </span>
                <span className={s.pill} data-tone={watchdogInfo.tone}>
                  <span className={s.dot} data-tone={watchdogInfo.tone} />
                  {watchdogInfo.label}
                </span>
              </div>
              <div className={s.tileValue}>
                {gatewayRunning ? "在线运行中" : "当前待命"}
              </div>
              <p className={s.tileHint}>{watchdogInfo.detail}</p>
              <dl className={s.kvList}>
                <div>
                  <dt>上次唤醒重连</dt>
                  <dd>
                    {gateway?.lastWakeAtMs
                      ? `${formatTimestampLabel(gateway.lastWakeAtMs)} · ${wakeReasonLabel(gateway.lastWakeReason)}`
                      : "尚无唤醒记录"}
                  </dd>
                </div>
              </dl>
            </article>

            {/* Tile 3: Sleep Guard */}
            <article className={s.metricTile}>
              <div className={s.tileHead}>
                <span className={s.tileLabel}>
                  <SysPowerIcon size={16} /> 电源与防休眠
                </span>
                <span
                  className={s.pill}
                  data-tone={sleepGuard?.idleSleepPrevented ? "warn" : sleepGuard?.appNapGuarded ? "ok" : "idle"}
                >
                  <span
                    className={s.dot}
                    data-tone={sleepGuard?.idleSleepPrevented ? "warn" : sleepGuard?.appNapGuarded ? "ok" : "idle"}
                  />
                  {sleepGuard?.idleSleepPrevented
                    ? "防休眠生效中"
                    : sleepGuard?.appNapGuarded
                      ? "后台保活已开启"
                      : "常规节能"}
                </span>
              </div>
              <div className={s.tileValue}>
                {sleepGuard?.idleSleepPrevented
                  ? `${sleepGuard.activeReasons.length || 1} 项保活生效`
                  : "允许正常息屏休眠"}
              </div>
              <p className={s.tileHint}>
                {sleepGuard?.activeReasons.length
                  ? `当前原因：${sleepGuard.activeReasons.join("、")}`
                  : hostOs === "macos"
                    ? "默认防止系统后台限频影响定时任务，不干扰电脑正常休眠。"
                    : "有活跃任务或启用插电 7×24 主机模式时自动开启防休眠。"}
              </p>
            </article>
          </div>

          {/* Connected messaging channels strip */}
          <div className={s.channelStrip}>
            <div className={s.channelStripHead}>
              <span className={s.subHeading}>消息平台连接状态</span>
              <Link to="/im/feishu" className={s.textLink}>
                配置消息接入 <NavExternalIcon size={12} />
              </Link>
            </div>
            {platforms.length === 0 ? (
              <p className={s.emptyInline}>
                暂未接入飞书、微信、企业微信、钉钉、QQ 或 Telegram。接入后将自动保持后台在线。
              </p>
            ) : (
              <div className={s.channelPills}>
                {platforms.map((platform) => {
                  const tone = platformHealthTone(platform.state);
                  return (
                    <button
                      key={platform.id}
                      type="button"
                      className={s.channelChip}
                      data-tone={tone}
                      title={platform.errorMessage || `${imPlatformLabel(platform.id)}：${platformStateLabel(platform.state)}`}
                      onClick={() => navigate(imPlatformRoute(platform.id))}
                    >
                      <span className={s.dot} data-tone={tone} />
                      <span className={s.channelName}>{imPlatformLabel(platform.id)}</span>
                      <span className={s.channelState}>{platformStateLabel(platform.state)}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </section>

        {/* 2. 后台运行中任务清单 */}
        <section className={s.card} aria-label="后台运行中任务清单">
          <div className={s.cardHeader}>
            <div className={s.cardTitleWrap}>
              <span className={s.cardIcon} aria-hidden="true">
                <SysClockIcon size={20} />
              </span>
              <div>
                <h2 className={s.cardTitle}>后台运行中任务清单</h2>
                <p className={s.cardSub}>
                  关闭主窗口后以下定时任务、活跃对话与看板任务会继续在后台自动执行。
                </p>
              </div>
            </div>
            <span className={s.countPill}>{activeTaskCount} 项托管中</span>
          </div>

          <div className={s.taskColumns}>
            {/* Sub-block A: Enabled Cron Jobs */}
            <div className={s.taskPanel}>
              <div className={s.taskPanelHead}>
                <div className={s.taskPanelTitle}>
                  <SysClockIcon size={16} />
                  <span>定时任务</span>
                  <span className={s.miniBadge}>{enabledCronJobs.length} 启用</span>
                  {pausedCronCount > 0 ? (
                    <span className={s.miniBadgeMuted}>{pausedCronCount} 已暂停</span>
                  ) : null}
                </div>
                <Link to="/cron" className={s.textLink}>
                  管理定时任务 <NavExternalIcon size={12} />
                </Link>
              </div>

              {enabledCronJobs.length === 0 ? (
                <div className={s.emptyBlock}>
                  <p>当前没有启用中的定时任务。</p>
                  <Button variant="outline" size="sm" onClick={() => navigate("/cron")}>
                    前往创建定时任务
                  </Button>
                </div>
              ) : (
                <ul className={s.taskList}>
                  {enabledCronJobs.map((job) => {
                    const lastTone =
                      job.last_status === "error" || job.last_status === "failed"
                        ? "error"
                        : job.last_status === "success" || job.last_status === "ok"
                          ? "ok"
                          : "idle";
                    return (
                      <li key={`${job.profile ?? "default"}:${job.id}`} className={s.taskRow}>
                        <div className={s.taskRowMain}>
                          <Link to={`/cron?job=${encodeURIComponent(`${job.profile ?? "default"}:${job.id}`)}`} className={s.taskName}>
                            {job.name?.trim() || job.prompt?.slice(0, 48) || job.id}
                          </Link>
                          <div className={s.taskMeta}>
                            <span>{formatCronScheduleText(job)}</span>
                            <span>·</span>
                            <span>下次执行：{formatTimestampLabel(job.next_run_at ?? job.next_run)}</span>
                          </div>
                        </div>
                        <span className={s.pill} data-tone={lastTone}>
                          {job.last_status === "success" || job.last_status === "ok"
                            ? "上次成功"
                            : job.last_status === "error" || job.last_status === "failed"
                              ? "上次异常"
                              : "等待调度"}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>

            {/* Sub-block B: Active Background Conversations & Kanban Tasks */}
            <div className={s.taskPanel}>
              <div className={s.taskPanelHead}>
                <div className={s.taskPanelTitle}>
                  <ImChatBubbleIcon size={16} />
                  <span>活跃后台对话与看板任务</span>
                  <span className={s.miniBadge}>
                    {Math.max(liveSessions.length, kernelActivities.length) + kanbanRunningTasks.running.length} 进行中
                  </span>
                </div>
                <Link to="/kanban" className={s.textLink}>
                  查看看板 <NavExternalIcon size={12} />
                </Link>
              </div>

              {liveSessions.length === 0 &&
              kernelActivities.length === 0 &&
              kanbanRunningTasks.running.length === 0 &&
              kanbanRunningTasks.ready.length === 0 ? (
                <div className={s.emptyBlock}>
                  <p>当前没有正在流式执行的后台对话或看板任务。</p>
                  <span className={s.emptySub}>
                    发起长任务对话或看板派单后可放心关闭窗口，完成时将通过系统通知提醒你。
                  </span>
                </div>
              ) : (
                <ul className={s.taskList}>
                  {liveSessions.map((session) => (
                    <li key={`live-${session.sessionId}`} className={s.taskRow}>
                      <div className={s.taskRowMain}>
                        <Link to={`/tasks/${encodeURIComponent(session.sessionId)}`} className={s.taskName}>
                          活跃对话 · {session.sessionId.slice(0, 14)}
                        </Link>
                        <div className={s.taskMeta}>{session.statusMessage}</div>
                      </div>
                      <span className={s.pill} data-tone="warn">
                        <span className={s.dot} data-tone="warn" />
                        执行中
                      </span>
                    </li>
                  ))}
                  {kernelActivities
                    .filter((act) => !liveSessions.some((live) => live.sessionId === act.sessionId))
                    .map((activity) => (
                      <li key={`act-${activity.id}`} className={s.taskRow}>
                        <div className={s.taskRowMain}>
                          <span className={s.taskName}>
                            {activity.kind === "cron" ? "后台定时任务执行" : "后台 Agent 回合"}
                            {activity.sessionId ? ` · ${activity.sessionId.slice(0, 12)}` : ""}
                          </span>
                          <div className={s.taskMeta}>PID {activity.pid}</div>
                        </div>
                        <span className={s.pill} data-tone="warn">
                          <span className={s.dot} data-tone="warn" />
                          运行中
                        </span>
                      </li>
                    ))}
                  {kanbanRunningTasks.running.map((task) => (
                    <li key={`kanban-run-${task.id}`} className={s.taskRow}>
                      <div className={s.taskRowMain}>
                        <Link to="/kanban" className={s.taskName}>
                          <NavKanbanIcon size={12} /> {task.title}
                        </Link>
                        <div className={s.taskMeta}>看板任务 · 运行中</div>
                      </div>
                      <span className={s.pill} data-tone="ok">运行中</span>
                    </li>
                  ))}
                  {kanbanRunningTasks.ready.slice(0, 3).map((task) => (
                    <li key={`kanban-ready-${task.id}`} className={s.taskRow}>
                      <div className={s.taskRowMain}>
                        <Link to="/kanban" className={s.taskName}>
                          <NavKanbanIcon size={12} /> {task.title}
                        </Link>
                        <div className={s.taskMeta}>看板任务 · 排队就绪</div>
                      </div>
                      <span className={s.pill} data-tone="idle">就绪</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </section>

        {/* 3. 后台保活与电源设置卡 */}
        <section className={s.card} aria-label="后台保活与电源设置">
          <div className={s.cardHeader}>
            <div className={s.cardTitleWrap}>
              <span className={s.cardIcon} aria-hidden="true">
                <UiSlidersIcon size={20} />
              </span>
              <div>
                <h2 className={s.cardTitle}>后台保活与电源设置</h2>
                <p className={s.cardSub}>
                  控制关闭窗口行为、开机静默自启、系统防休眠与唤醒重连策略。
                </p>
              </div>
            </div>
            <span className={s.pill} data-tone="ok">
              <SysShieldOkIcon size={12} /> 默认保护消息网关与定时任务
            </span>
          </div>

          <div className={s.settingsGroup}>
            {/* Close window / daemon mode */}
            <div className={s.settingBlock}>
              <div className={s.settingRowHead}>
                <div className={s.settingLabel}>关闭主窗口与退出行为</div>
                <p className={s.settingSub}>
                  默认保持后台常驻，确保关掉窗口或按 {hostOs === "macos" ? formatShortcut("Q", { os: hostOs }) : "×"} 不会意外中断飞书、微信、钉钉、QQ 与定时任务。
                </p>
              </div>
              <div className={s.behaviorGrid} role="radiogroup" aria-label="关闭主窗口行为">
                {getCloseBehaviorOptions(hostOs).map((option) => {
                  const selected = settings.closeBehavior === option.value;
                  return (
                    <button
                      key={option.value}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      className={s.behaviorOption}
                      data-active={selected ? "true" : undefined}
                      disabled={!bridgeSupported || saveSettings.isPending}
                      onClick={() => {
                        if (!selected) {
                          void handleSavePatch({ closeBehavior: option.value as CloseWindowBehavior });
                        }
                      }}
                    >
                      <span className={s.behaviorTitle}>{option.label}</span>
                      <span className={s.behaviorDesc}>{option.description}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Autostart (two-way synced with tray) */}
            <div className={s.settingRow}>
              <div className={s.settingCopy}>
                <div className={s.settingLabel}>开机静默自启到后台托盘</div>
                <p className={s.settingSub}>
                  {autostart.note || "登录系统后自动在后台启动内核与消息网关，不弹出主窗口，并与状态栏菜单实时同步。"}
                </p>
              </div>
              <ToggleChoice
                value={autostart.enabled}
                disabled={!autostart.supported || Boolean(autostart.note && !autostart.enabled)}
                onChange={(next) => void autostart.setEnabled(next)}
              />
            </div>

            {/* App Nap */}
            <div className={s.settingRow}>
              <div className={s.settingCopy}>
                <div className={s.settingLabel}>防后台限频保护</div>
                <p className={s.settingSub}>
                  防止系统降低后台定时任务和消息连接的调度频率（仍允许电脑正常息屏和闲置休眠）。
                </p>
              </div>
              <ToggleChoice
                value={settings.preventAppNap}
                disabled={!bridgeSupported || saveSettings.isPending}
                onChange={(next) => void handleSavePatch({ preventAppNap: next })}
              />
            </div>

            {/* Active work sleep guard */}
            <div className={s.settingRow}>
              <div className={s.settingCopy}>
                <div className={s.settingLabel}>任务与更新期间自动防休眠</div>
                <p className={s.settingSub}>
                  检测到活跃对话、看板任务或软件更新下载时临时阻止系统休眠，结束后立即恢复。
                </p>
              </div>
              <ToggleChoice
                value={settings.preventSleepDuringWork}
                disabled={!bridgeSupported || saveSettings.isPending}
                onChange={(next) => void handleSavePatch({ preventSleepDuringWork: next })}
              />
            </div>

            {/* 7x24 AC Gateway host mode */}
            <div className={s.settingRow}>
              <div className={s.settingCopy}>
                <div className={s.settingLabel}>插电且消息网关运行时持续防休眠（7×24 主机模式）</div>
                <p className={s.settingSub}>
                  适合将 Mac / Windows 电脑作为常在线个人助手主机使用；拔掉电源切换电池后会自动恢复正常休眠。
                </p>
              </div>
              <ToggleChoice
                value={settings.preventSleepOnAcGateway}
                disabled={!bridgeSupported || saveSettings.isPending}
                onChange={(next) => void handleSavePatch({ preventSleepOnAcGateway: next })}
              />
            </div>

            {/* Wake & network reconnect */}
            <div className={s.settingRow}>
              <div className={s.settingCopy}>
                <div className={s.settingLabel}>合盖唤醒与断网自动重连消息网关</div>
                <p className={s.settingSub}>
                  系统从睡眠唤醒或网络恢复在线时，立即重连飞书、微信、钉钉、QQ 等消息平台。
                </p>
              </div>
              <ToggleChoice
                value={settings.wakeReconnectEnabled}
                disabled={!bridgeSupported || saveSettings.isPending}
                onChange={(next) => void handleSavePatch({ wakeReconnectEnabled: next })}
              />
            </div>

            {/* Confirm before quit */}
            <div className={s.settingRow}>
              <div className={s.settingCopy}>
                <div className={s.settingLabel}>退出前二次确认</div>
                <p className={s.settingSub}>
                  在有活跃任务或消息网关在线时，点击「停止后台服务并完全退出」前先弹出确认提示。
                </p>
              </div>
              <ToggleChoice
                value={settings.confirmBeforeQuit}
                disabled={!bridgeSupported || saveSettings.isPending}
                onChange={(next) => void handleSavePatch({ confirmBeforeQuit: next })}
              />
            </div>
          </div>

          <div className={s.cardFooter}>
            <span className={s.footerHint}>
              如需彻底停止内置内核、消息网关与全部定时任务，可在状态栏托盘菜单或此处执行完全退出。
            </span>
            <Button
              variant="outline"
              tone="danger"
              size="sm"
              disabled={!bridgeSupported}
              onClick={() => void window.hermesDesktop?.backgroundRequestQuit?.()}
            >
              <SysPowerIcon size={16} />
              停止后台服务并完全退出
            </Button>
          </div>
        </section>
      </div>
    </SectionShell>
  );
}
