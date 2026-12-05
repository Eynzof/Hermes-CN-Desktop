import { useCallback, useEffect, useMemo, useState } from "react";
import { useAtomValue, useSetAtom } from "jotai";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate, useLocation } from "react-router-dom";
import { Popover } from "@hermes/shared-ui";
import { Check, Folder, History, ListFilter, MoreHorizontal, SquarePen } from "lucide-react";
import { ActivityLine } from "@/components/activity";
import { toActivityEvents } from "@/components/chat/activity-events";
import type { ActivityEvent } from "@/lib/activity";
import { chatRuntimeBySessionAtom } from "@/stores/chat";
import { activeSessionIdAtom } from "@/stores/ui";
import { useActiveProfileName } from "@/hooks/use-profiles";
import {
  prefetchSessionMessages,
  useArchiveSession,
  useDeleteSessions,
  useSessions,
} from "@/hooks/use-sessions";
import { useGateway } from "@/hooks/use-gateway";
import { useSessionBranch } from "@/hooks/use-session-branch";
import {
  findRuntimeEntryForSession,
  isSessionRunning,
  mergeLiveRuntimeSessions,
  sessionIdMatches,
} from "@/lib/session-activity";
import { sessionDisplayTitle } from "@/lib/session-title";
import {
  readPinnedSessionIds,
  readSessionTitleOverrides,
  subscribeSessionUiStateChanges,
  unpinSessions,
} from "@/lib/session-ui-state";
import { lastActivitySec } from "@/lib/sidebar-session-lists";
import {
  deriveRowStatus,
  groupSessionsByDay,
  lastAssistantText,
  lastAssistantTextFromLog,
  matchesFilter,
  rowTimeLabel,
  SESSION_FILTERS,
  type SessionFilter,
  type SessionRowStatus,
} from "@/lib/sidebar-rows";
import {
  ensureSessionSeenBaseline,
  isSessionUnread,
  markSessionSeen,
  readSessionSeenState,
  subscribeSessionSeenState,
} from "@/lib/session-read-state";
import {
  SessionDeleteModal,
  SessionBranchErrorModal,
  SessionExportErrorModal,
  SessionRenameModal,
  SessionRowMenu,
  useSessionRowActions,
  type UseSessionRowActions,
} from "@/components/session-actions";
import {
  readPinnedWorkspaceProjectPaths,
  readSessionWorkspaceMap,
  readWorkspaceProjects,
  subscribeWorkspaceChanges,
  unpinWorkspaceProjects,
  workspaceNameFromPath,
  type WorkspaceProject,
} from "@/lib/workspaces";
import type { SessionSummary } from "@hermes/protocol";
import { useListPresence, type PresencePhase } from "./use-list-presence";
import s from "./workbench-sidebar.module.css";

/** 左栏一次取的会话数；更早的在「对话历史」里。 */
const SIDEBAR_SESSION_LIMIT = 50;

/** 运行中那一行要的东西：该会话的活动事件和它在 chat store 里的 key（读 Core 报的回合阶段用）。 */
interface RowActivity {
  events: readonly ActivityEvent[];
  runtimeSessionId: string | null;
}

/**
 * 会话行的第二行。运行中交给 activity-panel 的 <ActivityLine variant="list">：
 * 说法、每步至少 700ms 的防抖、逐字过渡、重试/限流倒数都和聊天底部、执行历史一致。
 * 其余状态（待处理、出错、已完成、预览）由 deriveRowStatus 给出。
 */
function SessionStatusLine({ status, activity }: { status: SessionRowStatus; activity?: RowActivity }) {
  if (status.running) {
    return (
      <span className={s.statusLine} data-kind={status.kind} data-activity-slot="true">
        <ActivityLine
          variant="list"
          events={activity?.events ?? []}
          running
          sessionId={activity?.runtimeSessionId ?? null}
          className={s.activityLine}
        />
      </span>
    );
  }
  return (
    <span className={s.statusLine} data-kind={status.kind}>
      {status.lead ? <span className={s.statusLead}>{status.lead}</span> : null}
      {status.lead ? <span className={s.statusSep}>{status.kind === "waiting" ? " · " : "："}</span> : null}
      <span className={s.statusText}>{status.text}</span>
    </span>
  );
}

interface SessionRowProps {
  session: SessionSummary;
  status: SessionRowStatus;
  activity?: RowActivity;
  active: boolean;
  timeLabel: string;
  projectName?: string;
  pinned: boolean;
  /** 进出场动画（规格 §5.4）：新出现的行淡入上移，被删掉的行缩小淡出后再卸载。 */
  motion?: PresencePhase;
  onMotionEnd?: () => void;
  menuDisabled?: boolean;
  actions: UseSessionRowActions;
  onClick: () => void;
  onHover?: () => void;
  onBranch: () => void;
  branching?: boolean;
}

function SessionRow({
  session,
  status,
  activity,
  active,
  timeLabel,
  projectName,
  pinned,
  motion,
  onMotionEnd,
  menuDisabled = false,
  actions,
  onClick,
  onHover,
  onBranch,
  branching = false,
}: SessionRowProps) {
  const title = sessionDisplayTitle(session);
  const actionMenuDisabled = menuDisabled || actions.isDeleting || branching;
  return (
    // role=button (not a real <button>) so the "⋯" trigger can nest inside it.
    <div
      className={s.sessionRow}
      data-active={active ? "true" : undefined}
      data-unread={status.unread && !active ? "true" : undefined}
      data-motion={motion}
      data-session-id={session.id}
      aria-hidden={motion === "leave" ? true : undefined}
      inert={motion === "leave" ? true : undefined}
      onAnimationEnd={(event) => {
        // 只认这一行自己的进出场动画；里面的状态点、ActivityLine 的动画会冒泡上来。
        if (event.target === event.currentTarget) onMotionEnd?.();
      }}
      role="button"
      tabIndex={0}
      aria-current={active ? "page" : undefined}
      onClick={onClick}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onClick();
        }
      }}
      onMouseEnter={onHover}
      onFocus={onHover}
      title={projectName ? `${title}\n项目：${projectName}` : title}
    >
      <div className={s.rowTitle}>
        {status.dot ? (
          <span
            className={s.statusDot}
            data-dot={status.dot}
            data-motion={status.dot === "running" ? "breathe" : undefined}
            role="img"
            aria-label={
              status.dot === "running"
                ? "运行中"
                : status.dot === "waiting"
                  ? "等你处理"
                  : status.dot === "failed"
                    ? "出错"
                    : "有新回复"
            }
          />
        ) : null}
        <span className={s.titleText}>{title}</span>
        <span className={s.rowTime}>{timeLabel}</span>
      </div>
      <div className={s.rowSecond}>
        <SessionStatusLine status={status} activity={activity} />
        {projectName ? <span className={s.rowProject}>{projectName}</span> : null}
      </div>
      <Popover.Root
        open={!actionMenuDisabled && actions.openMenuId === session.id}
        onOpenChange={(open) => {
          actions.setOpenMenuId(open && !actionMenuDisabled ? session.id : null);
        }}
      >
        <Popover.Trigger asChild>
          <button
            type="button"
            className={s.rowMore}
            aria-label="对话操作"
            title={menuDisabled ? "对话进行中，暂时无法操作" : "对话操作"}
            disabled={actionMenuDisabled}
            onClick={(event) => event.stopPropagation()}
            onKeyDown={(event) => event.stopPropagation()}
          >
            <MoreHorizontal size={16} />
          </button>
        </Popover.Trigger>
        <SessionRowMenu
          pinned={pinned}
          disabled={actionMenuDisabled}
          onTogglePin={() => actions.togglePin(session.id)}
          onRename={() => actions.startRename(session)}
          onBranch={onBranch}
          onExport={() => void actions.handleExport(session)}
          onArchive={() => actions.handleArchive(session)}
          onDelete={() => actions.openDeleteDialog([session])}
        />
      </Popover.Root>
    </div>
  );
}

function SessionFilterMenu({
  value,
  counts,
  onChange,
  onOpenHistory,
}: {
  value: SessionFilter;
  counts: Partial<Record<SessionFilter, number>>;
  onChange: (value: SessionFilter) => void;
  onOpenHistory: () => void;
}) {
  const [open, setOpen] = useState(false);
  const current = SESSION_FILTERS.find((item) => item.value === value);
  const label = value === "all" ? "筛选对话" : `筛选对话：${current?.label ?? ""}`;
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          type="button"
          className={s.headerIconButton}
          data-active={value !== "all" ? "true" : undefined}
          aria-label={label}
          title={label}
        >
          <ListFilter size={16} />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content className={s.filterMenu} align="end" side="bottom" sideOffset={4} role="menu">
          {SESSION_FILTERS.map((item) => (
            <button
              key={item.value}
              type="button"
              role="menuitemradio"
              aria-checked={item.value === value}
              className={s.filterOption}
              data-selected={item.value === value ? "true" : undefined}
              onClick={() => {
                onChange(item.value);
                setOpen(false);
              }}
            >
              <span className={s.filterCheck}>{item.value === value ? <Check size={16} /> : null}</span>
              <span className={s.filterLabel}>{item.label}</span>
              {counts[item.value] ? <span className={s.filterCount}>{counts[item.value]}</span> : null}
            </button>
          ))}
          <div className={s.filterDivider} role="separator" />
          <button
            type="button"
            role="menuitem"
            className={s.filterOption}
            onClick={() => {
              setOpen(false);
              onOpenHistory();
            }}
          >
            <span className={s.filterCheck}>
              <History size={16} aria-hidden="true" />
            </span>
            <span className={s.filterLabel}>全部对话</span>
          </button>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** 会话消息缓存（react-query）有更新时递增，用来刷新"已完成：…"摘要。 */
function useSessionMessagesCacheVersion(): number {
  const queryClient = useQueryClient();
  const [version, setVersion] = useState(0);
  useEffect(
    () =>
      queryClient.getQueryCache().subscribe((event) => {
        if (event.type === "updated" && event.query.queryKey[0] === "session-messages") {
          setVersion((value) => value + 1);
        }
      }),
    [queryClient],
  );
  return version;
}

interface RowModel {
  session: SessionSummary;
  status: SessionRowStatus;
  activity?: RowActivity;
}

const rowKey = (row: RowModel) => row.session.id;

export function WorkbenchSidebar() {
  const navigate = useNavigate();
  const location = useLocation();
  const setActiveId = useSetAtom(activeSessionIdAtom);
  const runtimeBySession = useAtomValue(chatRuntimeBySessionAtom);
  const queryClient = useQueryClient();
  const profile = useActiveProfileName();
  const [filter, setFilter] = useState<SessionFilter>("all");
  const { data } = useSessions(SIDEBAR_SESSION_LIMIT, 0, { includeArchived: filter === "archived" });
  const archiveSession = useArchiveSession();
  const deleteSessions = useDeleteSessions();
  const { setSessionTitle, resumeSession } = useGateway();
  const sessionBranch = useSessionBranch();
  const [titleOverrides, setTitleOverrides] = useState(readSessionTitleOverrides);
  const [pinnedSessionIds, setPinnedSessionIds] = useState(readPinnedSessionIds);
  const [projects, setProjects] = useState<WorkspaceProject[]>(readWorkspaceProjects);
  const [pinnedProjectPaths, setPinnedProjectPaths] = useState(readPinnedWorkspaceProjectPaths);
  const [sessionWorkspaceMap, setSessionWorkspaceMap] = useState(readSessionWorkspaceMap);
  const [seenState, setSeenState] = useState(readSessionSeenState);
  const messagesCacheVersion = useSessionMessagesCacheVersion();

  useEffect(
    () =>
      subscribeSessionUiStateChanges(() => {
        setTitleOverrides(readSessionTitleOverrides());
        setPinnedSessionIds(readPinnedSessionIds());
      }),
    [],
  );
  useEffect(
    () =>
      subscribeWorkspaceChanges(() => {
        setProjects(readWorkspaceProjects());
        setPinnedProjectPaths(readPinnedWorkspaceProjectPaths());
        setSessionWorkspaceMap(readSessionWorkspaceMap());
      }),
    [],
  );
  useEffect(() => {
    setSeenState(ensureSessionSeenBaseline());
    return subscribeSessionSeenState(() => setSeenState(readSessionSeenState()));
  }, []);

  const sessions = useMemo(
    () =>
      mergeLiveRuntimeSessions(
        (data?.sessions ?? []).map((sess) => {
          const override = titleOverrides[sess.id];
          return override ? { ...sess, title: override } : sess;
        }),
        runtimeBySession,
      ),
    [data?.sessions, runtimeBySession, titleOverrides],
  );

  useEffect(() => {
    if (filter !== "all" || !data || data.total > sessions.length || pinnedSessionIds.size === 0) return;
    const liveIds = new Set(sessions.map((session) => session.id));
    const staleIds = Array.from(pinnedSessionIds).filter((id) => !liveIds.has(id));
    if (staleIds.length > 0) setPinnedSessionIds(unpinSessions(staleIds));
  }, [data, filter, pinnedSessionIds, sessions]);

  const activeSessionId = location.pathname.startsWith("/tasks/")
    ? decodeURIComponent(location.pathname.slice("/tasks/".length))
    : null;

  // 正在看的会话随它的活动一直标为已读；切走后再有新活动就显示蓝点。
  const activeLastActivity = useMemo(() => {
    if (!activeSessionId) return 0;
    const session = sessions.find((item) => sessionIdMatches(item.id, activeSessionId));
    return session ? lastActivitySec(session) : 0;
  }, [activeSessionId, sessions]);
  useEffect(() => {
    if (!activeSessionId) return;
    const session = sessions.find((item) => sessionIdMatches(item.id, activeSessionId));
    markSessionSeen(session?.id ?? activeSessionId, Math.max(Date.now(), activeLastActivity * 1000));
    // sessions 只用来解析 id；依赖活动时间即可。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSessionId, activeLastActivity]);

  const now = new Date();

  const rows = useMemo<RowModel[]>(() => {
    void messagesCacheVersion;
    return sessions.map((session) => {
      const entry = findRuntimeEntryForSession(session.id, runtimeBySession);
      const runtime = entry?.runtime;
      const running = isSessionRunning(session, runtimeBySession);
      const active = sessionIdMatches(session.id, activeSessionId);
      const unread =
        !running && !active && isSessionUnread(session.id, lastActivitySec(session) * 1000, seenState);
      let lastReply = runtime ? lastAssistantText(runtime.messages) : null;
      if (!lastReply) {
        const cached = queryClient.getQueryData<{ messages?: { role: string; content: unknown }[] }>([
          "session-messages",
          profile,
          session.id,
        ]);
        lastReply = cached?.messages ? lastAssistantTextFromLog(cached.messages) : null;
      }
      const status = deriveRowStatus({ session, runtime, running, unread, lastReply });
      // 只给运行中的行算事件；后台会话没有运行时就传空事件，由 ActivityLine 显示「正在处理」。
      const activity = status.running
        ? { events: entry ? toActivityEvents(entry.runtime.messages) : [], runtimeSessionId: entry?.runtimeSessionId ?? null }
        : undefined;
      return { session, status, activity };
    });
  }, [activeSessionId, messagesCacheVersion, profile, queryClient, runtimeBySession, seenState, sessions]);

  const filteredRows = useMemo(
    () => rows.filter((row) => matchesFilter(filter, row.status, Boolean(row.session.archived))),
    [filter, rows],
  );
  // 进出场动画只给「真的多了 / 少了一行」：首屏、数据刚到、切筛选、换档案都直接到位。
  const presence = useListPresence(filteredRows, rowKey, `${profile}|${filter}|${data ? "ready" : "loading"}`);
  const visibleRows = presence.items;

  const filterCounts = useMemo(() => {
    if (filter === "archived") return {};
    return {
      running: rows.filter((row) => matchesFilter("running", row.status, Boolean(row.session.archived))).length,
      attention: rows.filter((row) => matchesFilter("attention", row.status, Boolean(row.session.archived))).length,
    };
  }, [filter, rows]);

  const { pinnedRows, dayGroups } = useMemo(() => {
    const showPinned = filter === "all";
    const pinnedRows = showPinned
      ? Array.from(pinnedSessionIds).flatMap((id) => visibleRows.filter((row) => row.session.id === id))
      : [];
    const pinnedIds = new Set(pinnedRows.map((row) => row.session.id));
    const rowById = new Map(visibleRows.map((row) => [row.session.id, row]));
    const groups = groupSessionsByDay(
      visibleRows.filter((row) => !pinnedIds.has(row.session.id)).map((row) => row.session),
      now,
    ).map((group) => ({ ...group, rows: group.items.map((session) => rowById.get(session.id)!) }));
    return { pinnedRows, dayGroups: groups };
    // `now` changes every render; the day boundaries only matter when rows change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filter, pinnedSessionIds, visibleRows]);

  const pinnedProjects = useMemo(() => {
    const projectByPath = new Map(projects.map((project) => [project.path, project]));
    return Array.from(pinnedProjectPaths).flatMap((path) => {
      const project = projectByPath.get(path);
      return project ? [project] : [];
    });
  }, [pinnedProjectPaths, projects]);

  const projectNameBySessionId = useMemo(() => {
    const projectNameByPath = new Map(projects.map((project) => [project.path, project.name]));
    return new Map(
      Object.entries(sessionWorkspaceMap).flatMap(([sessionId, workspacePath]) => {
        const projectName = projectNameByPath.get(workspacePath) ?? workspaceNameFromPath(workspacePath);
        return projectName ? [[sessionId, projectName]] : [];
      }),
    );
  }, [projects, sessionWorkspaceMap]);

  useEffect(() => {
    if (pinnedProjectPaths.size === 0) return;
    const livePaths = new Set(projects.map((project) => project.path));
    const stalePaths = Array.from(pinnedProjectPaths).filter((path) => !livePaths.has(path));
    if (stalePaths.length > 0) setPinnedProjectPaths(unpinWorkspaceProjects(stalePaths));
  }, [pinnedProjectPaths, projects]);

  const goSession = (sess: SessionSummary) => {
    setActiveId(sess.id);
    navigate(`/tasks/${sess.id}`);
  };

  const hoverSession = (sess: SessionSummary) => {
    prefetchSessionMessages(queryClient, profile, sess.id);
  };

  const onSessionsDeleted = useCallback(
    (succeededIds: string[]) => {
      // If the session being viewed was deleted, leave its detail route so we
      // don't fall back to loading a now-missing session id.
      if (activeSessionId && succeededIds.includes(activeSessionId)) {
        setActiveId(null);
        navigate("/");
      }
    },
    [activeSessionId, navigate, setActiveId],
  );
  const rowActions = useSessionRowActions({
    deleteSessions: (ids) => deleteSessions.mutateAsync(ids),
    isDeleting: deleteSessions.isPending,
    setSessionTitle,
    resumeSession,
    archive: archiveSession.mutate,
    profile,
    onDeleted: onSessionsDeleted,
  });

  const renderRow = (row: RowModel) => (
    <SessionRow
      key={row.session.id}
      session={row.session}
      status={row.status}
      activity={row.activity}
      active={sessionIdMatches(row.session.id, activeSessionId)}
      timeLabel={rowTimeLabel(lastActivitySec(row.session), now)}
      projectName={projectNameBySessionId.get(row.session.id)}
      pinned={pinnedSessionIds.has(row.session.id)}
      motion={presence.phaseOf(row.session.id)}
      onMotionEnd={() => presence.settle(row.session.id)}
      menuDisabled={row.status.running}
      actions={rowActions}
      onClick={() => goSession(row.session)}
      onHover={() => hoverSession(row.session)}
      onBranch={() => void sessionBranch.branchSession(row.session)}
      branching={sessionBranch.branchingSessionId === row.session.id}
    />
  );

  const emptyText = SESSION_FILTERS.find((item) => item.value === filter)?.empty ?? "还没有对话";
  const filterLabel = SESSION_FILTERS.find((item) => item.value === filter)?.label;

  return (
    <aside className={s.sidebar}>
      <div className={s.header}>
        <button type="button" className={s.newTask} onClick={() => navigate("/")}>
          <SquarePen size={16} aria-hidden="true" />
          <span className={s.newTaskLabel}>新建对话</span>
        </button>
        <SessionFilterMenu
          value={filter}
          counts={filterCounts}
          onChange={setFilter}
          onOpenHistory={() => navigate("/history")}
        />
      </div>


      {filter !== "all" ? (
        <div className={s.filterBar}>
          <span>{filterLabel}</span>
          <button type="button" className={s.filterClear} onClick={() => setFilter("all")}>
            显示全部
          </button>
        </div>
      ) : null}

      <div className={s.scrollY}>
        {filter === "all" && pinnedProjects.length > 0 ? (
          <section className={s.group} aria-label="置顶项目">
            <h2 className={s.groupHeading}>项目</h2>
            <div className={s.projectList}>
              {pinnedProjects.map((proj) => {
                const target = `/projects/${encodeURIComponent(proj.path)}`;
                return (
                  <button
                    type="button"
                    key={proj.path}
                    className={s.navItem}
                    data-active={location.pathname === target ? "true" : undefined}
                    onClick={() => navigate(target)}
                    title={proj.path}
                  >
                    <Folder size={16} aria-hidden="true" />
                    <span className={s.navLabel}>{proj.name}</span>
                  </button>
                );
              })}
            </div>
          </section>
        ) : null}

        {pinnedRows.length > 0 ? (
          <section className={s.group} aria-label="置顶">
            <h2 className={s.groupHeading}>置顶</h2>
            {pinnedRows.map(renderRow)}
          </section>
        ) : null}

        {dayGroups.map((group) => (
          <section key={group.key} className={s.group} aria-label={group.label}>
            <h2 className={s.groupHeading}>{group.label}</h2>
            {group.rows.map(renderRow)}
          </section>
        ))}

        {pinnedRows.length === 0 && dayGroups.length === 0 ? <div className={s.empty}>{emptyText}</div> : null}

        {filter === "all" && data && data.total > sessions.length ? (
          <button type="button" className={s.moreLink} onClick={() => navigate("/history")}>
            查看全部 {data.total} 个对话
          </button>
        ) : null}
      </div>

      {rowActions.renamingSession ? (
        <SessionRenameModal
          value={rowActions.renameValue}
          saving={rowActions.renameSaving}
          error={rowActions.renameError}
          onChange={rowActions.setRenameValue}
          onClose={rowActions.closeRename}
          onSubmit={rowActions.submitRename}
        />
      ) : null}

      {rowActions.deleteTargets ? (
        <SessionDeleteModal
          sessions={rowActions.deleteTargets}
          deleting={rowActions.isDeleting}
          onClose={rowActions.closeDeleteDialog}
          onConfirm={rowActions.confirmDelete}
        />
      ) : null}

      {rowActions.exportError ? (
        <SessionExportErrorModal
          error={rowActions.exportError}
          onClose={rowActions.clearExportError}
        />
      ) : null}

      {sessionBranch.error ? (
        <SessionBranchErrorModal
          error={sessionBranch.error}
          onClose={sessionBranch.clearError}
        />
      ) : null}
    </aside>
  );
}
