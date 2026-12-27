import { useCallback, useEffect, useMemo, useState } from "react";
import { useAtomValue, useSetAtom } from "jotai";
import { useQueryClient } from "@tanstack/react-query";
import { useLocation, useNavigate } from "react-router-dom";
import { CtrlPlusIcon, NavAgentIcon } from "@hermes/icons";
import { cliDelegationsBySessionAtom } from "@/stores/cli-delegations";
import { subagentsBySessionAtom } from "@/stores/subagents";
import { activeSessionIdAtom } from "@/stores/ui";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { useProfileDisplayResolver } from "@/hooks/use-profile-display";
import {
  prefetchSessionMessages,
  useAllProfilesSessions,
  useArchiveSession,
  useDeleteSessions,
  useUnarchiveSession,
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
import {
  readPinnedSessionIds,
  readSessionTitleOverrides,
  subscribeSessionUiStateChanges,
  unpinSessions,
} from "@/lib/session-ui-state";
import { deriveSidebarSessionLists } from "@/lib/sidebar-session-lists";
import {
  SessionBranchErrorModal,
  SessionDeleteModal,
  SessionExportErrorModal,
  SessionRenameModal,
  useSessionRowActions,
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
  type WorkspaceProject,
} from "@/lib/workspaces";
import { useWorkspaceActions } from "@/hooks/use-workspace-actions";
import type { SessionSummary } from "@hermes/protocol";
import { AgentRosterSection, isAgentChatActive } from "@/components/bots/agent-roster-section";
import { useAgents } from "@/hooks/use-agents";
import { BOT_CHAT_TITLE } from "@/lib/bots/roster";
import { WorkbenchRailNav } from "./workbench-rail-nav";
import { WorkbenchSessionRow } from "./workbench-session-row";
import { WorkbenchGroupsPane } from "./workbench-groups-pane";
import { WorkbenchChatsPane, type RenderRowOptions } from "./workbench-chats-pane";
import {
  WORKBENCH_RECENT_LIMIT,
  groupSessionsByProject,
  matchesSessionQuery,
  matchesStatusFilter,
  readCollapsedProjectKeys,
  sidebarSessionMeta,
  writeCollapsedProjectKeys,
  type WorkbenchRailView,
  type WorkbenchStatusFilter,
} from "./workbench-chat-helpers";
import s from "./workbench-sidebar.module.css";

export interface WorkbenchSidebarProps {
  /** Collapses Rail 2 while keeping Rail 1 docked and interactive. */
  paneCollapsed?: boolean;
}

export function WorkbenchSidebar({ paneCollapsed = false }: WorkbenchSidebarProps) {
  const navigate = useNavigate();
  const location = useLocation();
  const setActiveId = useSetAtom(activeSessionIdAtom);
  const summaryBySession = useAtomValue(chatSessionSummaryMapAtom);
  const subagentsBySession = useAtomValue(subagentsBySessionAtom);
  const cliDelegationsBySession = useAtomValue(cliDelegationsBySessionAtom);
  const queryClient = useQueryClient();
  const profile = useActiveProfileName();
  const profileDisplay = useProfileDisplayResolver();

  const [statusFilter, setStatusFilter] = useState<WorkbenchStatusFilter>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [manualRailView, setManualRailView] = useState<WorkbenchRailView | null>(null);
  const [collapsedProjects, setCollapsedProjects] = useState<Set<string>>(readCollapsedProjectKeys);

  const includeArchived = statusFilter === "archived";
  const { data, complete: allProfilesLoaded } = useAllProfilesSessions(
    WORKBENCH_RECENT_LIMIT,
    includeArchived ? { includeArchived: true } : undefined,
  );
  const archiveSession = useArchiveSession();
  const unarchiveSession = useUnarchiveSession();
  const deleteSessions = useDeleteSessions();
  const { setSessionTitle, resumeSession } = useGateway();
  const sessionBranch = useSessionBranch();

  const [titleOverrides, setTitleOverrides] = useState(readSessionTitleOverrides);
  const [pinnedSessionIds, setPinnedSessionIds] = useState(readPinnedSessionIds);
  const [projects, setProjects] = useState<WorkspaceProject[]>(readWorkspaceProjects);
  const [pinnedProjectPaths, setPinnedProjectPaths] = useState(readPinnedWorkspaceProjectPaths);
  const [sessionWorkspaceMap, setSessionWorkspaceMap] = useState(readSessionWorkspaceMap);
  const { agents, visible: visibleAgents, hidden: hiddenAgents } = useAgents();

  useEffect(() => {
    setManualRailView(null);
  }, [location.pathname, location.search]);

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

  const sessions = useMemo(() => {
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
  }, [agents, data?.sessions, profile, summaryBySession, titleOverrides]);

  useEffect(() => {
    if (includeArchived || !data || !allProfilesLoaded || data.total > sessions.length || pinnedSessionIds.size === 0) {
      return;
    }
    const liveIds = new Set(sessions.map((session) => session.id));
    const staleIds = Array.from(pinnedSessionIds).filter((id) => !liveIds.has(id));
    if (staleIds.length > 0) setPinnedSessionIds(unpinSessions(staleIds));
  }, [allProfilesLoaded, data, includeArchived, pinnedSessionIds, sessions]);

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

  const visualStateOf = useCallback(
    (sess: SessionSummary): SessionVisualState =>
      visualStateById.get(sess.id) ?? deriveSessionVisualState(sess, visualInput),
    [visualInput, visualStateById],
  );

  const ownerOf = useCallback(
    (sess: SessionSummary) => sess.profile ?? sessionProfileOf(sess.id) ?? profile,
    [profile],
  );

  const projectBySessionId = useMemo(
    () =>
      new Map(
        Object.entries(sessionWorkspaceMap).flatMap(([sessionId, workspacePath]) => {
          const project = projectForWorkspace(projects, workspacePath);
          const name = project?.name ?? workspaceNameFromPath(workspacePath);
          return name ? [[sessionId, { id: project?.id ?? null, name }] as const] : [];
        }),
      ),
    [projects, sessionWorkspaceMap],
  );

  const pinnedProjects = useMemo(() => {
    const projectById = new Map(projects.map((project) => [project.id, project]));
    return Array.from(pinnedProjectPaths).flatMap((id) => {
      const project = projectById.get(id);
      return project ? [project] : [];
    });
  }, [pinnedProjectPaths, projects]);

  useEffect(() => {
    if (pinnedProjectPaths.size === 0) return;
    const liveIds = new Set(projects.map((project) => project.id));
    const staleIds = Array.from(pinnedProjectPaths).filter((id) => !liveIds.has(id));
    if (staleIds.length > 0) setPinnedProjectPaths(unpinWorkspaceProjects(staleIds));
  }, [pinnedProjectPaths, projects]);

  const activeSessionId = location.pathname.startsWith("/tasks/")
    ? decodeURIComponent(location.pathname.slice("/tasks/".length))
    : null;

  const routeRailView = useMemo<WorkbenchRailView>(() => {
    if (location.pathname.startsWith("/agents")) return "agents";
    if (location.pathname.startsWith("/groups")) return "groups";
    if (activeSessionId) {
      if (agents.some((agent) => isAgentChatActive(agent, activeSessionId))) return "agents";
      const queryProfile = new URLSearchParams(location.search).get("profile");
      if (
        queryProfile &&
        agents.some((agent) => agent.name === queryProfile) &&
        !sessions.some((sess) => sessionIdMatches(sess.id, activeSessionId))
      ) {
        return "agents";
      }
    }
    return "chats";
  }, [activeSessionId, agents, location.pathname, location.search, sessions]);

  const activeRailView = manualRailView ?? routeRailView;

  const liveCounts = useMemo(() => {
    let running = 0;
    let needsHuman = 0;
    for (const sess of sessions) {
      if (sess.archived) continue;
      const st = visualStateOf(sess).status;
      if (st === "needs_human") needsHuman += 1;
      else if (st === "running" || st === "waiting") running += 1;
    }
    return { running, needsHuman, total: running + needsHuman };
  }, [sessions, visualStateOf]);

  const filteredSessions = useMemo(
    () =>
      sessions.filter((sess) => {
        const vs = visualStateOf(sess);
        if (!matchesStatusFilter(sess, vs, statusFilter)) return false;
        const owner = ownerOf(sess);
        const display = profileDisplay.resolve(owner);
        return matchesSessionQuery(sess, searchQuery, {
          projectName: projectBySessionId.get(sess.id)?.name,
          profileLabel: display.label,
          profileSlug: owner,
        });
      }),
    [ownerOf, profileDisplay, projectBySessionId, searchQuery, sessions, statusFilter, visualStateOf],
  );

  const isFilteredView = statusFilter !== "all" || searchQuery.trim().length > 0;

  const { active, pinned, recent } = useMemo(
    () =>
      deriveSidebarSessionLists(
        filteredSessions,
        pinnedSessionIds,
        (session) => isSessionActiveStatus(visualStateOf(session).status),
        WORKBENCH_RECENT_LIMIT,
      ),
    [filteredSessions, pinnedSessionIds, visualStateOf],
  );

  const { projectGroups, ungrouped } = useMemo(
    () => groupSessionsByProject(recent, projectBySessionId),
    [projectBySessionId, recent],
  );

  const hasRunningSidebarSession =
    active.some((sess) => visualStateOf(sess).status === "running") ||
    pinned.some((sess) => visualStateOf(sess).status === "running") ||
    filteredSessions.some((sess) => visualStateOf(sess).status === "running");
  const [, setElapsedTick] = useState(0);
  useEffect(() => {
    if (!hasRunningSidebarSession) return;
    const id = window.setInterval(() => setElapsedTick((n) => n + 1), 1000);
    return () => window.clearInterval(id);
  }, [hasRunningSidebarSession]);

  const now = new Date();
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
      moveSessionToProject(
        {
          sessionId: sess.id,
          profile: ownerOf(sess),
          busy: isSessionRunningFromSummary(sess, summaryBySession),
        },
        project,
      ).catch((error: unknown) => {
        setMoveError(error instanceof Error ? error.message : String(error));
      });
    },
  });

  const onSessionsDeleted = useCallback(
    (succeededIds: string[]) => {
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

  const toggleProjectCollapsed = (key: string) => {
    setCollapsedProjects((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      writeCollapsedProjectKeys(next);
      return next;
    });
  };

  const toggleAllProjects = () => {
    const allCollapsed =
      projectGroups.length > 0 && projectGroups.every((group) => collapsedProjects.has(group.key));
    const next = allCollapsed
      ? new Set<string>()
      : new Set(projectGroups.map((group) => group.key));
    setCollapsedProjects(next);
    writeCollapsedProjectKeys(next);
  };

  const renderRow = (sess: SessionSummary, opts: RenderRowOptions = {}) => {
    const visualState = visualStateOf(sess);
    const owner = ownerOf(sess);
    const crossProfile = owner !== profile;
    const ownerDisplay = crossProfile ? profileDisplay.resolve(owner) : null;
    return (
      <WorkbenchSessionRow
        key={`${owner}:${sess.id}`}
        session={sess}
        visualState={visualState}
        active={sessionIdMatches(sess.id, activeSessionId)}
        meta={sidebarSessionMeta(sess, visualState, now)}
        now={now}
        projectName={projectBySessionId.get(sess.id)?.name}
        groupedUnderProject={opts.groupedUnderProject}
        profileLabel={ownerDisplay?.label}
        profileSlug={crossProfile ? owner : undefined}
        pinned={pinnedSessionIds.has(sess.id)}
        pinnedCompleted={opts.pinnedCompleted}
        allowQuickArchive={opts.allowQuickArchive}
        menuDisabled={opts.menuDisabled}
        actions={rowActions}
        onClick={() => {
          setActiveId(sess.id);
          navigate(sessionRoute(sess.id, owner));
        }}
        onHover={() => {
          prefetchSessionMessages(queryClient, owner, sess.id);
          preloadRoute("/tasks/detail");
        }}
        onBranch={() => void sessionBranch.branchSession(sess)}
        branching={sessionBranch.branchingSessionId === sess.id}
        onUnarchive={
          sess.archived ? () => void unarchiveSession.mutateAsync(sess.id) : undefined
        }
        {...(opts.allowMove ? moveProps(sess) : {})}
      />
    );
  };

  return (
    <aside
      className={s.sidebar}
      data-dual-rail="true"
      data-pane-collapsed={paneCollapsed ? "true" : undefined}
    >
      <WorkbenchRailNav
        activeRailView={activeRailView}
        liveCount={liveCounts.total}
        onSelectRailView={(view) => setManualRailView(view)}
      />

      {!paneCollapsed ? (
        <div className={s.pane} data-rail-view={activeRailView}>
          {activeRailView === "agents" ? (
            <div className={s.paneBody} data-testid="workbench-agents-pane">
              <div className={s.paneHeader}>
                <h2 className={s.paneTitle}>智能体</h2>
                <div className={s.paneHeaderActions}>
                  <button
                    type="button"
                    className={s.headerPrimaryBtn}
                    aria-label="新建智能体"
                    onClick={() => navigate("/agents?new=1")}
                  >
                    <CtrlPlusIcon size={12} aria-hidden="true" />
                    <span>新建</span>
                  </button>
                </div>
              </div>
              <div className={s.scrollY}>
                <AgentRosterSection activeSessionId={activeSessionId} showHeader={false} />
                {visibleAgents.length === 0 && hiddenAgents.length === 0 ? (
                  <div className={s.emptyPane}>
                    <NavAgentIcon size={20} aria-hidden="true" />
                    <span>还没有智能体</span>
                    <button
                      type="button"
                      className={s.emptyActionBtn}
                      onClick={() => navigate("/agents?new=1")}
                    >
                      新建智能体
                    </button>
                  </div>
                ) : null}
              </div>
              <div className={s.paneFooter} aria-hidden="true" />
            </div>
          ) : activeRailView === "groups" ? (
            <WorkbenchGroupsPane />
          ) : (
            <WorkbenchChatsPane
              searchQuery={searchQuery}
              onSearchQueryChange={setSearchQuery}
              statusFilter={statusFilter}
              onStatusFilterChange={setStatusFilter}
              isFilteredView={isFilteredView}
              filteredSessions={filteredSessions}
              active={active}
              pinned={pinned}
              projectGroups={projectGroups}
              ungrouped={ungrouped}
              pinnedProjects={pinnedProjects}
              collapsedProjects={collapsedProjects}
              onToggleProjectCollapsed={toggleProjectCollapsed}
              onToggleAllProjects={toggleAllProjects}
              pinnedSessionIds={pinnedSessionIds}
              visualStateOf={visualStateOf}
              liveCounts={liveCounts}
              totalSessionCount={sessions.length}
              renderRow={renderRow}
            />
          )}
        </div>
      ) : null}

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
