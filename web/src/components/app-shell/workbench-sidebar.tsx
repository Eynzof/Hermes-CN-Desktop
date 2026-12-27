import { useCallback, useEffect, useMemo, useState } from "react";
import { useAtomValue, useSetAtom } from "jotai";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate, useLocation } from "react-router-dom";
import { Popover } from "@hermes/shared-ui";
import {
  ChatMoreIcon,
  NavAgentIcon,
  NavArtifactsIcon,
  NavGroupsIcon,
  NavHistoryIcon,
  NavKanbanIcon,
  NavNewChatIcon,
  NavProjectIcon,
} from "@hermes/icons";
import { cliDelegationsBySessionAtom } from "@/stores/cli-delegations";
import { subagentsBySessionAtom } from "@/stores/subagents";
import { activeSessionIdAtom } from "@/stores/ui";
import { useActiveProfileName } from "@/hooks/use-profiles";
import {
  prefetchSessionMessages,
  useAllProfilesSessions,
  useArchiveSession,
  useDeleteSessions,
} from "@/hooks/use-sessions";
import { sessionProfileOf, sessionRoute } from "@/lib/session-profile";
import { preloadRoute } from "@/lib/route-preload";
import { useGateway } from "@/hooks/use-gateway";
import { useSessionBranch } from "@/hooks/use-session-branch";
import {
  chatSessionSummaryMapAtom,
  deriveSessionVisualState,
  isSessionActiveStatus,
  isSessionRunningFromSummary,
  mergeLiveRuntimeSummaries,
  sessionIdMatches,
  type SessionVisualState,
} from "@/lib/session-activity";
import { SessionStatusIcon } from "@/components/session-status-icon";
import { sessionDisplayTitle } from "@/lib/session-title";
import {
  readPinnedSessionIds,
  readSessionTitleOverrides,
  subscribeSessionUiStateChanges,
  unpinSessions,
} from "@/lib/session-ui-state";
import { deriveSidebarSessionLists, lastActivitySec } from "@/lib/sidebar-session-lists";
import {
  SessionDeleteModal,
  SessionBranchErrorModal,
  SessionExportErrorModal,
  SessionRenameModal,
  SessionRowMenu,
  useSessionRowActions,
  type UseSessionRowActions,
} from "@/components/session-actions";
import type { SessionMoveTarget } from "@/components/session-actions/session-row-menu";
import {
  projectForWorkspace,
  readPinnedWorkspaceProjectPaths,
  readSessionWorkspaceMap,
  readWorkspaceProjects,
  subscribeWorkspaceChanges,
  unpinWorkspaceProjects,
  workspaceNameFromPath,
  workspaceProjectRoute,
  type WorkspaceProject,
} from "@/lib/workspaces";
import { useWorkspaceActions } from "@/hooks/use-workspace-actions";
import type { SessionSummary } from "@hermes/protocol";
import { AgentRosterSection } from "@/components/bots/agent-roster-section";
import { useAgents } from "@/hooks/use-agents";
import { BOT_CHAT_TITLE } from "@/lib/bots/roster";
import s from "./workbench-sidebar.module.css";

function relTime(unixSec: number, now: Date) {
  const d = new Date(unixSec * 1000);
  if (d.toDateString() === now.toDateString()) {
    return `${d.getHours().toString().padStart(2, "0")}:${d.getMinutes().toString().padStart(2, "0")}`;
  }
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

function elapsed(unixSec: number, now: Date) {
  const ms = now.getTime() - unixSec * 1000;
  if (ms < 60_000) return `${Math.floor(ms / 1000)}s`;
  if (ms < 3_600_000) {
    const m = Math.floor(ms / 60_000);
    const s = Math.floor((ms % 60_000) / 1000);
    return `${m}m ${s.toString().padStart(2, "0")}s`;
  }
  return `${Math.floor(ms / 3_600_000)}h`;
}

function modelShort(model: string | null | undefined) {
  if (!model) return "—";
  return model.replace(/^claude-/, "").replace(/-\d{8}$/, "");
}

function sidebarSessionMeta(
  session: SessionSummary,
  visualState: SessionVisualState,
  now: Date,
): string {
  switch (visualState.status) {
    case "needs_human":
      return visualState.pendingApprovalCount > 0
        ? `待人工确认 · ${visualState.pendingApprovalCount} 项审批`
        : "待人工确认 · 待确认";
    case "running":
      return `进行中 · ${modelShort(session.model)} · ${elapsed(session.started_at, now)}`;
    case "waiting":
      if (visualState.waitingTaskCount > 0) {
        return `后台等待中 · ${visualState.waitingTaskCount} 个子任务`;
      }
      if (visualState.waitingKind === "provider_retry") {
        return "后台等待中 · 重试中";
      }
      if (visualState.waitingKind === "moa_aggregating") {
        return "后台等待中 · 汇总中";
      }
      return "后台等待中";
    case "error":
      return `${visualState.interrupted ? "已中断" : "执行失败"} · ${relTime(lastActivitySec(session), now)}`;
    case "completed":
      return relTime(lastActivitySec(session), now);
  }
}
interface SessionRowProps {
  session: SessionSummary;
  visualState: SessionVisualState;
  active: boolean;
  meta: string;
  projectName?: string;
  /** 别的档案的对话标上档案名；当前档案的不标。 */
  profileName?: string;
  pinned: boolean;
  /** True only in the Pinned Chats section when completed, to render the subtle pin and block 1-click archive. */
  pinnedCompleted?: boolean;
  /** True only in Recent Chats so completed/error rows expose the 1-click archive icon button. */
  allowQuickArchive?: boolean;
  menuDisabled?: boolean;
  actions: UseSessionRowActions;
  onClick: () => void;
  onHover?: () => void;
  onBranch: () => void;
  branching?: boolean;
  moveTargets?: SessionMoveTarget[];
  currentProjectId?: string | null;
  onMoveToProject?: (projectId: string) => void;
}

function SessionRow({
  session,
  visualState,
  active,
  meta,
  projectName,
  profileName,
  pinned,
  pinnedCompleted = false,
  allowQuickArchive = false,
  menuDisabled = false,
  actions,
  onClick,
  onHover,
  onBranch,
  branching = false,
  moveTargets,
  currentProjectId,
  onMoveToProject,
}: SessionRowProps) {
  const title = sessionDisplayTitle(session);
  const actionMenuDisabled = menuDisabled || actions.isDeleting || branching;
  return (
    // role=button (not a real <button>) so the left 1-click archive micro-button and right "⋯" trigger can nest inside it.
    <div
      className={s.sessionRow}
      data-active={active ? "true" : undefined}
      data-visual-status={visualState.status}
      role="button"
      tabIndex={0}
      onClick={onClick}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onClick();
        }
      }}
      onMouseEnter={onHover}
      onFocus={onHover}
      title={title}
    >
      <SessionStatusIcon
        status={visualState.status}
        pinnedCompleted={pinnedCompleted}
        onArchive={allowQuickArchive ? () => actions.handleArchive(session) : undefined}
        disabled={actionMenuDisabled}
      />
      <div className={s.rowMain}>
        <div className={s.ttl}>
          <span className={s.ttlText}>{title}</span>
        </div>
        <div className={s.meta}>
          <span className={s.metaText} data-status-tone={visualState.status}>
            {meta}
          </span>
          {projectName ? (
            <span className={s.metaProject} title={projectName}>
              {projectName}
            </span>
          ) : null}
          {profileName ? (
            <span className={s.metaProfile} title={`档案 ${profileName}`}>
              {profileName}
            </span>
          ) : null}
        </div>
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
            <ChatMoreIcon size={16} />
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
          moveTargets={moveTargets}
          currentProjectId={currentProjectId}
          onMoveToProject={onMoveToProject}
        />
      </Popover.Root>
    </div>
  );
}

export function WorkbenchSidebar() {
  const navigate = useNavigate();
  const location = useLocation();
  const setActiveId = useSetAtom(activeSessionIdAtom);
  const summaryBySession = useAtomValue(chatSessionSummaryMapAtom);
  const subagentsBySession = useAtomValue(subagentsBySessionAtom);
  const cliDelegationsBySession = useAtomValue(cliDelegationsBySessionAtom);
  const queryClient = useQueryClient();
  const profile = useActiveProfileName();
  // 最近对话包括所有档案的对话；别的档案的对话点开就在那个档案里续聊，不用切换档案。
  const { data, complete: allProfilesLoaded } = useAllProfilesSessions();
  const archiveSession = useArchiveSession();
  const deleteSessions = useDeleteSessions();
  const { setSessionTitle, resumeSession } = useGateway();
  const sessionBranch = useSessionBranch();
  const [titleOverrides, setTitleOverrides] = useState(readSessionTitleOverrides);
  const [pinnedSessionIds, setPinnedSessionIds] = useState(readPinnedSessionIds);
  const [projects, setProjects] = useState<WorkspaceProject[]>(readWorkspaceProjects);
  const [pinnedProjectPaths, setPinnedProjectPaths] = useState(readPinnedWorkspaceProjectPaths);
  const [sessionWorkspaceMap, setSessionWorkspaceMap] = useState(readSessionWorkspaceMap);
  const { agents } = useAgents();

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

  const sessions = useMemo(
    () => {
      // 智能体的常驻对话从「智能体」一段进，不在对话列表里重复出现。
      const agentNames = new Set(agents.map((agent) => agent.name));
      const isAgentChat = (sess: SessionSummary) =>
        sess.title === BOT_CHAT_TITLE && agentNames.has(sess.profile ?? sessionProfileOf(sess.id) ?? profile);
      return mergeLiveRuntimeSummaries(
        (data?.sessions ?? []).map((sess) => {
          const override = titleOverrides[sess.id];
          return override ? { ...sess, title: override } : sess;
        }),
        summaryBySession,
      ).filter((sess) => !isAgentChat(sess));
    },
    [agents, data?.sessions, profile, summaryBySession, titleOverrides],
  );

  useEffect(() => {
    if (!data || !allProfilesLoaded || data.total > sessions.length || pinnedSessionIds.size === 0) return;
    const liveIds = new Set(sessions.map((session) => session.id));
    const staleIds = Array.from(pinnedSessionIds).filter((id) => !liveIds.has(id));
    if (staleIds.length > 0) setPinnedSessionIds(unpinSessions(staleIds));
  }, [allProfilesLoaded, data, pinnedSessionIds, sessions]);

  const visualInput = useMemo(
    () => ({ summaryBySession, subagentsBySession, cliDelegationsBySession }),
    [cliDelegationsBySession, subagentsBySession, summaryBySession],
  );

  const visualStateById = useMemo(() => {
    const map = new Map<string, SessionVisualState>();
    for (const sess of sessions) {
      map.set(sess.id, deriveSessionVisualState(sess, visualInput));
    }
    return map;
  }, [sessions, visualInput]);

  const visualStateOf = (sess: SessionSummary): SessionVisualState =>
    visualStateById.get(sess.id) ?? deriveSessionVisualState(sess, visualInput);

  const { active, pinned, recent } = useMemo(
    () =>
      deriveSidebarSessionLists(
        sessions,
        pinnedSessionIds,
        (session) =>
          isSessionActiveStatus(
            (visualStateById.get(session.id) ?? deriveSessionVisualState(session, visualInput)).status,
          ),
      ),
    [pinnedSessionIds, sessions, visualInput, visualStateById],
  );

  // Tick elapsed counters once per second ONLY while at least one visible row is running.
  const hasRunningSidebarSession =
    active.some((sess) => visualStateOf(sess).status === "running") ||
    pinned.some((sess) => visualStateOf(sess).status === "running");
  const [, setElapsedTick] = useState(0);
  useEffect(() => {
    if (!hasRunningSidebarSession) return;
    const id = window.setInterval(() => setElapsedTick((n) => n + 1), 1000);
    return () => window.clearInterval(id);
  }, [hasRunningSidebarSession]);

  const now = new Date();

  // 置顶按项目 id 记；老数据的 id 就是原路径。
  const pinnedProjects = useMemo(
    () => {
      const projectById = new Map(projects.map((project) => [project.id, project]));
      return Array.from(pinnedProjectPaths).flatMap((id) => {
        const project = projectById.get(id);
        return project ? [project] : [];
      });
    },
    [pinnedProjectPaths, projects],
  );

  const projectBySessionId = useMemo(() => new Map(
    Object.entries(sessionWorkspaceMap).flatMap(([sessionId, workspacePath]) => {
      const project = projectForWorkspace(projects, workspacePath);
      const name = project?.name ?? workspaceNameFromPath(workspacePath);
      return name ? [[sessionId, { id: project?.id ?? null, name }] as const] : [];
    }),
  ), [projects, sessionWorkspaceMap]);
  const projectNameBySessionId = useMemo(
    () => new Map(Array.from(projectBySessionId, ([id, project]) => [id, project.name])),
    [projectBySessionId],
  );

  useEffect(() => {
    if (pinnedProjectPaths.size === 0) return;
    const liveIds = new Set(projects.map((project) => project.id));
    const staleIds = Array.from(pinnedProjectPaths).filter((id) => !liveIds.has(id));
    if (staleIds.length > 0) setPinnedProjectPaths(unpinWorkspaceProjects(staleIds));
  }, [pinnedProjectPaths, projects]);

  // 「移到项目」：经内核 session.workspace.move 改对话的工作目录，失败弹窗说明原因。
  const { moveSessionToProject } = useWorkspaceActions();
  const [moveError, setMoveError] = useState("");
  const moveTargets = useMemo<SessionMoveTarget[]>(
    () => projects.map((project) => ({ id: project.id, name: project.name, path: project.path })),
    [projects],
  );
  const moveProps = (sess: SessionSummary) => ({
    moveTargets,
    currentProjectId: projectBySessionId.get(sess.id)?.id ?? null,
    onMoveToProject: (projectId: string) => {
      const project = projects.find((item) => item.id === projectId);
      if (!project) return;
      setMoveError("");
      moveSessionToProject({
        sessionId: sess.id,
        profile: ownerOf(sess),
        busy: isSessionRunningFromSummary(sess, summaryBySession),
      }, project).catch((error: unknown) => {
        setMoveError(error instanceof Error ? error.message : String(error));
      });
    },
  });

  const ownerOf = (sess: SessionSummary) => sess.profile ?? sessionProfileOf(sess.id) ?? profile;
  const profileTag = (sess: SessionSummary) => {
    const owner = ownerOf(sess);
    return owner !== profile ? owner : undefined;
  };

  const goSession = (sess: SessionSummary) => {
    setActiveId(sess.id);
    navigate(sessionRoute(sess.id, ownerOf(sess)));
  };

  const hoverSession = (sess: SessionSummary) => {
    prefetchSessionMessages(queryClient, ownerOf(sess), sess.id);
    preloadRoute("/tasks/detail");
  };

  const activeSessionId = location.pathname.startsWith("/tasks/")
    ? decodeURIComponent(location.pathname.slice("/tasks/".length))
    : null;

  const onSessionsDeleted = useCallback(
    (succeededIds: string[]) => {
      // If the session being viewed was deleted, leave its detail route so we
      // don't fall back to loading a now-missing session id.
      // 路由里是运行时 id，删除结果是持久 id，按别名比对。
      if (succeededIds.some((id) => sessionIdMatches(activeSessionId, id))) {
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

  const showPinned = pinned.length > 0;

  return (
    <aside className={s.sidebar}>
      <button type="button" className={s.newTask} onClick={() => navigate("/")}>
        <span className={s.newTaskLead}>
          <span className={s.entryIcon}>
            <NavNewChatIcon size={16} />
          </span>
          <span className={s.entryLabel}>新建对话</span>
        </span>
      </button>

      <div className={s.quickNav}>
        <button
          type="button"
          className={s.quickNavButton}
          data-active={location.pathname.startsWith("/history") ? "true" : undefined}
          onClick={() => navigate("/history")}
        >
          <span className={s.entryIcon}>
            <NavHistoryIcon size={16} />
          </span>
          <span className={s.entryLabel}>对话历史</span>
        </button>
        <button
          type="button"
          className={s.quickNavButton}
          data-active={location.pathname.startsWith("/projects") ? "true" : undefined}
          onClick={() => navigate("/projects")}
        >
          <span className={s.entryIcon}>
            <NavProjectIcon size={16} />
          </span>
          <span className={s.entryLabel}>项目</span>
        </button>
        <button
          type="button"
          className={s.quickNavButton}
          data-active={location.pathname.startsWith("/groups") ? "true" : undefined}
          onClick={() => navigate("/groups")}
        >
          <span className={s.entryIcon}>
            <NavGroupsIcon size={16} />
          </span>
          <span className={s.entryLabel}>群聊</span>
        </button>
        <button
          type="button"
          className={s.quickNavButton}
          data-active={location.pathname.startsWith("/agents") ? "true" : undefined}
          onClick={() => navigate("/agents")}
        >
          <span className={s.entryIcon}>
            <NavAgentIcon size={16} />
          </span>
          <span className={s.entryLabel}>智能体</span>
        </button>
        <button
          type="button"
          className={s.quickNavButton}
          data-active={location.pathname.startsWith("/kanban") ? "true" : undefined}
          onClick={() => navigate("/kanban")}
        >
          <span className={s.entryIcon}>
            <NavKanbanIcon size={16} />
          </span>
          <span className={s.entryLabel}>看板</span>
        </button>
        <button
          type="button"
          className={s.quickNavButton}
          data-active={location.pathname === "/artifacts" || location.pathname.startsWith("/artifacts/") ? "true" : undefined}
          onClick={() => navigate("/artifacts")}
        >
          <span className={s.entryIcon}>
            <NavArtifactsIcon size={16} />
          </span>
          <span className={s.entryLabel}>产物库</span>
        </button>
      </div>

      <div className={s.scrollY}>
        {active.length > 0 ? (
          <section className={s.section}>
            <h2 className={s.workbenchHeading}>
              <span>进行中</span>
              <span className={s.labelNum}>{active.length}</span>
            </h2>
            {active.map((sess) => {
              const visualState = visualStateOf(sess);
              return (
                <SessionRow
                  key={`${ownerOf(sess)}:${sess.id}`}
                  session={sess}
                  visualState={visualState}
                  active={sessionIdMatches(sess.id, activeSessionId)}
                  meta={sidebarSessionMeta(sess, visualState, now)}
                  projectName={projectNameBySessionId.get(sess.id)}
                  profileName={profileTag(sess)}
                  pinned={pinnedSessionIds.has(sess.id)}
                  menuDisabled
                  actions={rowActions}
                  onClick={() => goSession(sess)}
                  onHover={() => hoverSession(sess)}
                  onBranch={() => void sessionBranch.branchSession(sess)}
                  branching={sessionBranch.branchingSessionId === sess.id}
                />
              );
            })}
          </section>
        ) : null}

        <AgentRosterSection activeSessionId={activeSessionId} />

        {showPinned ? (
          <section className={s.section}>
            <h2 className={s.workbenchHeading}>置顶对话</h2>
            {pinned.map((sess) => {
              const visualState = visualStateOf(sess);
              const isActive = isSessionActiveStatus(visualState.status);
              return (
                <SessionRow
                  key={`${ownerOf(sess)}:${sess.id}`}
                  session={sess}
                  visualState={visualState}
                  active={sessionIdMatches(sess.id, activeSessionId)}
                  meta={sidebarSessionMeta(sess, visualState, now)}
                  projectName={projectNameBySessionId.get(sess.id)}
                  {...moveProps(sess)}
                  profileName={profileTag(sess)}
                  pinned={pinnedSessionIds.has(sess.id)}
                  pinnedCompleted={visualState.status === "completed"}
                  menuDisabled={isActive}
                  actions={rowActions}
                  onClick={() => goSession(sess)}
                  onHover={() => hoverSession(sess)}
                  onBranch={() => void sessionBranch.branchSession(sess)}
                  branching={sessionBranch.branchingSessionId === sess.id}
                />
              );
            })}
          </section>
        ) : null}

        {pinnedProjects.length > 0 ? (
          <section className={s.section}>
            <h2 className={s.workbenchHeading}>置顶项目</h2>
            {pinnedProjects.map((proj) => {
              const target = workspaceProjectRoute(proj);
              return (
                <button
                  type="button"
                  key={proj.id}
                  className={s.sideItem}
                  data-active={location.pathname === target ? "true" : undefined}
                  onClick={() => navigate(target)}
                  title={proj.path || proj.name}
                >
                  <span className={s.sideItemIcon}>
                    <NavProjectIcon size={16} />
                  </span>
                  <span className={s.sideItemLabel}>{proj.name}</span>
                </button>
              );
            })}
          </section>
        ) : null}

        <section className={s.section}>
          <h2 className={s.workbenchHeading}>最近对话</h2>
          {recent.length === 0 ? (
            <div className={s.empty}>还没有对话</div>
          ) : (
            recent.map((sess) => {
              const visualState = visualStateOf(sess);
              return (
                <SessionRow
                  key={`${ownerOf(sess)}:${sess.id}`}
                  session={sess}
                  visualState={visualState}
                  active={sessionIdMatches(sess.id, activeSessionId)}
                  meta={sidebarSessionMeta(sess, visualState, now)}
                  projectName={projectNameBySessionId.get(sess.id)}
                  {...moveProps(sess)}
                  profileName={profileTag(sess)}
                  pinned={pinnedSessionIds.has(sess.id)}
                  allowQuickArchive
                  actions={rowActions}
                  onClick={() => goSession(sess)}
                  onHover={() => hoverSession(sess)}
                  onBranch={() => void sessionBranch.branchSession(sess)}
                  branching={sessionBranch.branchingSessionId === sess.id}
                />
              );
            })
          )}
        </section>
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
          error={rowActions.deleteError}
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

      {moveError ? (
        <SessionBranchErrorModal
          title="无法移动对话"
          error={moveError}
          onClose={() => setMoveError("")}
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
