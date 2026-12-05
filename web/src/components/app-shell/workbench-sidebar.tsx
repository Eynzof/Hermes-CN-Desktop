import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAtomValue, useSetAtom } from "jotai";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate, useLocation } from "react-router-dom";
import { Popover } from "@hermes/shared-ui";
import { Check, Folder, ListFilter, MessageSquare, MoreHorizontal, SquarePen } from "lucide-react";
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
  findRuntimeForSession,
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
import s from "./workbench-sidebar.module.css";

/** 左栏一次取的会话数；更早的在「对话历史」里。 */
const SIDEBAR_SESSION_LIMIT = 50;
/** 运行中那一行的文字至少停留这么久才换下一句（still.fail 的 700ms）。 */
const STEADY_MIN_MS = 700;

function KanbanQuickIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect x="2.2" y="2.4" width="11.6" height="11.2" rx="0" stroke="currentColor" strokeWidth="1.3" />
      <path d="M6 4.8v6.4M10 4.8v6.4" stroke="currentColor" strokeWidth="1.1" strokeLinecap="round" />
      <rect x="3.8" y="4.5" width="2.2" height="3" rx="0" fill="currentColor" opacity="0.8" />
      <rect x="6.9" y="4.5" width="2.2" height="4.8" rx="0" fill="currentColor" opacity="0.58" />
      <rect x="10" y="4.5" width="2.2" height="2.6" rx="0" fill="currentColor" opacity="0.72" />
    </svg>
  );
}

/**
 * 运行中那一行的状态文字：每一句至少显示 STEADY_MIN_MS 才被下一句换掉，
 * 中间一闪而过的步骤直接跳过。
 * TODO(activity-panel)：<ActivityLine> / useSteadyActivity 合并后换成它们。
 */
function useSteadyText(text: string, minMs = STEADY_MIN_MS): string {
  const [shown, setShown] = useState(text);
  const shownAt = useRef(Date.now());
  useEffect(() => {
    if (text === shown) return;
    const wait = Math.max(0, shownAt.current + minMs - Date.now());
    const timer = window.setTimeout(() => {
      shownAt.current = Date.now();
      setShown(text);
    }, wait);
    return () => window.clearTimeout(timer);
  }, [minMs, shown, text]);
  return shown;
}

/** 会话行的第二行。运行中时是占位的活动插槽，以后由 <ActivityLine> 填充。 */
function SessionStatusLine({ status }: { status: SessionRowStatus }) {
  const text = useSteadyText(status.text);
  return (
    <span className={s.statusLine} data-kind={status.kind} data-activity-slot={status.running ? "true" : undefined}>
      {status.lead ? <span className={s.statusLead}>{status.lead}</span> : null}
      {status.lead ? <span className={s.statusSep}>{status.kind === "waiting" ? " · " : "："}</span> : null}
      <span className={s.statusText}>{status.running ? text : status.text}</span>
    </span>
  );
}

interface SessionRowProps {
  session: SessionSummary;
  status: SessionRowStatus;
  active: boolean;
  timeLabel: string;
  projectName?: string;
  pinned: boolean;
  enter: boolean;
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
  active,
  timeLabel,
  projectName,
  pinned,
  enter,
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
      data-motion={enter ? "enter" : undefined}
      data-session-id={session.id}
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
        <SessionStatusLine status={status} />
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
}: {
  value: SessionFilter;
  counts: Partial<Record<SessionFilter, number>>;
  onChange: (value: SessionFilter) => void;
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
}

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
      const runtime = findRuntimeForSession(session.id, runtimeBySession);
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
      return { session, status: deriveRowStatus({ session, runtime, running, unread, lastReply }) };
    });
  }, [activeSessionId, messagesCacheVersion, profile, queryClient, runtimeBySession, seenState, sessions]);

  const visibleRows = useMemo(
    () => rows.filter((row) => matchesFilter(filter, row.status, Boolean(row.session.archived))),
    [filter, rows],
  );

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

  // 只给挂载后新出现的行做进入动画，首屏和切换筛选不动。
  const knownIdsRef = useRef<Set<string> | null>(null);
  const enteringIds = useMemo(() => {
    const known = knownIdsRef.current;
    if (!known) return new Set<string>();
    return new Set(visibleRows.map((row) => row.session.id).filter((id) => !known.has(id)));
  }, [visibleRows]);
  useEffect(() => {
    knownIdsRef.current = new Set(visibleRows.map((row) => row.session.id));
  }, [visibleRows]);
  useEffect(() => {
    knownIdsRef.current = null;
  }, [filter]);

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
      active={sessionIdMatches(row.session.id, activeSessionId)}
      timeLabel={rowTimeLabel(lastActivitySec(row.session), now)}
      projectName={projectNameBySessionId.get(row.session.id)}
      pinned={pinnedSessionIds.has(row.session.id)}
      enter={enteringIds.has(row.session.id)}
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
        <SessionFilterMenu value={filter} counts={filterCounts} onChange={setFilter} />
      </div>

      <nav className={s.quickNav} aria-label="工作台">
        <button
          type="button"
          className={s.navItem}
          data-active={location.pathname.startsWith("/history") ? "true" : undefined}
          onClick={() => navigate("/history")}
        >
          <MessageSquare size={16} aria-hidden="true" />
          <span className={s.navLabel}>对话历史</span>
        </button>
        <button
          type="button"
          className={s.navItem}
          data-active={location.pathname.startsWith("/projects") ? "true" : undefined}
          onClick={() => navigate("/projects")}
        >
          <Folder size={16} aria-hidden="true" />
          <span className={s.navLabel}>项目</span>
        </button>
        <button
          type="button"
          className={s.navItem}
          data-active={location.pathname.startsWith("/kanban") ? "true" : undefined}
          onClick={() => navigate("/kanban")}
        >
          <KanbanQuickIcon />
          <span className={s.navLabel}>看板</span>
        </button>
        {filter === "all"
          ? pinnedProjects.map((proj) => {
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
            })
          : null}
      </nav>

      {filter !== "all" ? (
        <div className={s.filterBar}>
          <span>{filterLabel}</span>
          <button type="button" className={s.filterClear} onClick={() => setFilter("all")}>
            显示全部
          </button>
        </div>
      ) : null}

      <div className={s.scrollY}>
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
