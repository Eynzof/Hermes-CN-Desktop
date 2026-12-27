import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAtomValue, useSetAtom } from "jotai";
import { useQueryClient } from "@tanstack/react-query";
import { useLocation, useNavigate } from "react-router-dom";
import { CtrlPlusIcon, NavAgentIcon } from "@hermes/icons";
import type { MessagesResponse, SessionSummary } from "@hermes/protocol";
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
  findSummaryForSession,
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
import { copyTextToClipboard } from "@/lib/workbench-clipboard";
import {
  applyGroupSessionOrder,
  pruneWorkbenchSessionOrderMap,
  readWorkbenchSessionOrderMap,
  resetGroupSessionOrder,
  saveGroupSessionOrder,
  type WorkbenchSessionOrderMap,
} from "@/lib/workbench-session-order";
import { resolveWorkbenchRowSummary } from "@/lib/workbench-session-summary";
import {
  readWorkbenchDisplayMode,
  readWorkbenchSortMode,
  writeWorkbenchDisplayMode,
  writeWorkbenchSortMode,
  type WorkbenchDisplayMode,
  type WorkbenchSortMode,
} from "@/lib/workbench-view-prefs";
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
import { AgentRosterSection, isAgentChatActive } from "@/components/bots/agent-roster-section";
import { useAgents } from "@/hooks/use-agents";
import { BOT_CHAT_TITLE } from "@/lib/bots/roster";
import { useFloatingSidebarLock } from "./floating-sidebar-context";
import { WorkbenchSessionRow } from "./workbench-session-row";
import { WorkbenchGroupsPane } from "./workbench-groups-pane";
import {
  PINNED_GROUP_KEY,
  RECENT_GROUP_KEY,
  WorkbenchChatsPane,
  projectGroupOrderKey,
  type RenderRowOptions,
} from "./workbench-chats-pane";
import {
  WORKBENCH_RECENT_LIMIT,
  groupSessionsByProject,
  matchesSessionQuery,
  matchesStatusFilter,
  readCollapsedProjectKeys,
  writeCollapsedProjectKeys,
  type WorkbenchRailView,
  type WorkbenchStatusFilter,
} from "./workbench-chat-helpers";
import s from "./workbench-sidebar.module.css";
import r from "./workbench-session-row.module.css";

export interface WorkbenchSidebarProps {
  /** Controlled Rail 2 workbench view (driven by global Rail 1 in AppSidebar). */
  activeRailView?: WorkbenchRailView;
  onSelectRailView?: (view: WorkbenchRailView) => void;
}

interface WorkbenchFeedbackToast {
  id: number;
  text: string;
  tone: "ok" | "error";
}

export function WorkbenchSidebar({
  activeRailView: controlledRailView,
}: WorkbenchSidebarProps) {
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
  const [displayMode, setDisplayMode] = useState<WorkbenchDisplayMode>(readWorkbenchDisplayMode);
  const [sortMode, setSortMode] = useState<WorkbenchSortMode>(readWorkbenchSortMode);
  const [collapsedProjects, setCollapsedProjects] = useState<Set<string>>(readCollapsedProjectKeys);
  const [orderMap, setOrderMap] = useState<WorkbenchSessionOrderMap>(readWorkbenchSessionOrderMap);
  const [feedbackToast, setFeedbackToast] = useState<WorkbenchFeedbackToast | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const [msgCacheTick, setMsgCacheTick] = useState(0);

  const handleDisplayModeChange = useCallback((next: WorkbenchDisplayMode) => {
    setDisplayMode(writeWorkbenchDisplayMode(next));
  }, []);

  const handleSortModeChange = useCallback((next: WorkbenchSortMode) => {
    setSortMode(writeWorkbenchSortMode(next));
  }, []);

  const showFeedbackToast = useCallback((text: string, tone: "ok" | "error" = "ok") => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
    setFeedbackToast({ id: Date.now(), text, tone });
    toastTimerRef.current = window.setTimeout(
      () => {
        setFeedbackToast(null);
        toastTimerRef.current = null;
      },
      tone === "error" ? 4000 : 2400,
    );
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  // Recompute row 2 latest-message previews when cached session-messages queries finish loading.
  useEffect(() => {
    const cache = queryClient.getQueryCache();
    return cache.subscribe((event) => {
      if (
        event.type === "updated" &&
        event.action.type === "success" &&
        Array.isArray(event.query.queryKey) &&
        event.query.queryKey[0] === "session-messages"
      ) {
        setMsgCacheTick((n) => n + 1);
      }
    });
  }, [queryClient]);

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
      sess.title === BOT_CHAT_TITLE &&
      agentNames.has(sess.profile ?? sessionProfileOf(sess.id) ?? profile);
    return mergeLiveRuntimeSummaries(
      (data?.sessions ?? []).map((sess) => {
        const override = titleOverrides[sess.id];
        return override ? { ...sess, title: override } : sess;
      }),
      summaryBySession,
    ).filter((sess) => !isAgentChat(sess));
  }, [agents, data?.sessions, profile, summaryBySession, titleOverrides]);

  useEffect(() => {
    if (includeArchived || !data || !allProfilesLoaded || data.total > sessions.length) {
      return;
    }
    const liveIds = new Set(sessions.map((session) => session.id));
    if (pinnedSessionIds.size > 0) {
      const staleIds = Array.from(pinnedSessionIds).filter((id) => !liveIds.has(id));
      if (staleIds.length > 0) setPinnedSessionIds(unpinSessions(staleIds));
    }
    setOrderMap((prev) => pruneWorkbenchSessionOrderMap(prev, liveIds));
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

  const summaryOf = useCallback(
    (sess: SessionSummary): string => {
      void msgCacheTick;
      const owner = ownerOf(sess);
      const cachedMessages = queryClient.getQueryData<MessagesResponse>([
        "session-messages",
        owner,
        sess.id,
      ]);
      const runtimeSummary = findSummaryForSession(sess.id, summaryBySession);
      return resolveWorkbenchRowSummary(sess, visualStateOf(sess), {
        cachedMessages,
        runtimeSummary,
      });
    },
    [msgCacheTick, ownerOf, queryClient, summaryBySession, visualStateOf],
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

  const projectIdOf = useCallback(
    (sess: SessionSummary) => projectBySessionId.get(sess.id)?.id ?? null,
    [projectBySessionId],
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

  const activeRailView = controlledRailView ?? routeRailView;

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

  const { active, pinned: rawPinned, recent } = useMemo(
    () =>
      deriveSidebarSessionLists(
        filteredSessions,
        pinnedSessionIds,
        (session) => isSessionActiveStatus(visualStateOf(session).status),
        WORKBENCH_RECENT_LIMIT,
      ),
    [filteredSessions, pinnedSessionIds, visualStateOf],
  );

  const { projectGroups: rawProjectGroups, ungrouped: rawUngrouped } = useMemo(
    () => groupSessionsByProject(recent, projectBySessionId),
    [projectBySessionId, recent],
  );

  const useManualOrder = sortMode === "manual";

  const pinned = useMemo(
    () => (useManualOrder ? applyGroupSessionOrder(rawPinned, orderMap[PINNED_GROUP_KEY]) : rawPinned),
    [orderMap, rawPinned, useManualOrder],
  );

  const projectGroups = useMemo(
    () =>
      rawProjectGroups.map((group) => ({
        ...group,
        sessions: useManualOrder
          ? applyGroupSessionOrder(group.sessions, orderMap[projectGroupOrderKey(group.key)])
          : group.sessions,
      })),
    [orderMap, rawProjectGroups, useManualOrder],
  );

  const ungrouped = useMemo(
    () => (useManualOrder ? applyGroupSessionOrder(rawUngrouped, orderMap[RECENT_GROUP_KEY]) : rawUngrouped),
    [orderMap, rawUngrouped, useManualOrder],
  );

  const now = new Date();
  const { moveSessionToProject } = useWorkspaceActions();
  const [moveError, setMoveError] = useState("");
  const moveTargets = useMemo<SessionMoveTarget[]>(
    () => projects.map((project) => ({ id: project.id, name: project.name, path: project.path })),
    [projects],
  );

  const moveSessionIntoProject = useCallback(
    (sess: SessionSummary, projectId: string, source: "menu" | "dnd") => {
      const project = projects.find((item) => item.id === projectId);
      if (!project) return;
      if (source === "menu") setMoveError("");
      const busy =
        isSessionRunningFromSummary(sess, summaryBySession) ||
        isSessionActiveStatus(visualStateOf(sess).status);
      moveSessionToProject(
        {
          sessionId: sess.id,
          profile: ownerOf(sess),
          busy,
        },
        project,
      )
        .then(() => {
          showFeedbackToast(`已移入项目「${project.name}」`, "ok");
        })
        .catch((error: unknown) => {
          const msg = error instanceof Error ? error.message : String(error);
          if (source === "dnd") {
            showFeedbackToast(msg, "error");
          } else {
            setMoveError(msg);
          }
        });
    },
    [moveSessionToProject, ownerOf, projects, showFeedbackToast, summaryBySession, visualStateOf],
  );

  const moveProps = (sess: SessionSummary) => ({
    moveTargets,
    currentProjectId: projectBySessionId.get(sess.id)?.id ?? null,
    onMoveToProject: (projectId: string) => moveSessionIntoProject(sess, projectId, "menu"),
  });

  const handleDropSessionToProject = useCallback(
    (sess: SessionSummary, projectId: string) => {
      moveSessionIntoProject(sess, projectId, "dnd");
    },
    [moveSessionIntoProject],
  );

  const handleReorderGroup = useCallback(
    (groupKey: string, nextIds: string[]) => {
      const liveIds = new Set(sessions.map((item) => item.id));
      setOrderMap((prev) => saveGroupSessionOrder(prev, groupKey, nextIds, liveIds));
      if (sortMode !== "manual") {
        setSortMode(writeWorkbenchSortMode("manual"));
      }
    },
    [sessions, sortMode],
  );

  const handleResetGroupOrder = useCallback((groupKey: string) => {
    setOrderMap((prev) => resetGroupSessionOrder(prev, groupKey));
  }, []);

  const handleCopySessionId = useCallback(
    (sess: SessionSummary) => {
      void copyTextToClipboard(sess.id).then((ok) => {
        showFeedbackToast(ok ? "已复制会话 ID" : "复制会话 ID 失败", ok ? "ok" : "error");
      });
    },
    [showFeedbackToast],
  );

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

  // Lock floating sidebar card open while any session row's `...` menu is open.
  useFloatingSidebarLock("workbench-row-menu", rowActions.openMenuId !== null);

  const handleDragStartSession = useCallback(() => {
    rowActions.setOpenMenuId(null);
  }, [rowActions]);

  const toggleProjectCollapsed = useCallback((key: string) => {
    setCollapsedProjects((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      writeCollapsedProjectKeys(next);
      return next;
    });
  }, []);

  const expandProject = useCallback((key: string) => {
    setCollapsedProjects((prev) => {
      if (!prev.has(key)) return prev;
      const next = new Set(prev);
      next.delete(key);
      writeCollapsedProjectKeys(next);
      return next;
    });
  }, []);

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
        summary={summaryOf(sess)}
        displayMode={displayMode}
        now={now}
        projectName={projectBySessionId.get(sess.id)?.name}
        groupedUnderProject={opts.groupedUnderProject}
        profileLabel={ownerDisplay?.label}
        profileSlug={crossProfile ? owner : undefined}
        pinned={pinnedSessionIds.has(sess.id)}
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
        onCopySessionId={() => handleCopySessionId(sess)}
        branching={sessionBranch.branchingSessionId === sess.id}
        onUnarchive={
          sess.archived ? () => void unarchiveSession.mutateAsync(sess.id) : undefined
        }
        {...(opts.allowMove ? moveProps(sess) : {})}
      />
    );
  };

  return (
    <aside className={s.sidebar} data-rail-view={activeRailView}>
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
            displayMode={displayMode}
            onDisplayModeChange={handleDisplayModeChange}
            sortMode={sortMode}
            onSortModeChange={handleSortModeChange}
            isFilteredView={isFilteredView}
            filteredSessions={filteredSessions}
            active={active}
            pinned={pinned}
            projectGroups={projectGroups}
            ungrouped={ungrouped}
            allProjects={projects}
            pinnedProjects={pinnedProjects}
            collapsedProjects={collapsedProjects}
            onToggleProjectCollapsed={toggleProjectCollapsed}
            onExpandProject={expandProject}
            onToggleAllProjects={toggleAllProjects}
            pinnedSessionIds={pinnedSessionIds}
            visualStateOf={visualStateOf}
            summaryOf={summaryOf}
            projectIdOf={projectIdOf}
            orderMap={orderMap}
            onReorderGroup={handleReorderGroup}
            onResetGroupOrder={handleResetGroupOrder}
            onDragStartSession={handleDragStartSession}
            onDropSessionToProject={handleDropSessionToProject}
            liveCounts={liveCounts}
            totalSessionCount={sessions.length}
            renderRow={renderRow}
          />
        )}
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

      {feedbackToast ? (
        <div
          key={feedbackToast.id}
          className={r.feedbackToast}
          data-tone={feedbackToast.tone}
          data-testid="workbench-feedback-toast"
          role={feedbackToast.tone === "error" ? "alert" : "status"}
          aria-live="polite"
        >
          {feedbackToast.text}
        </div>
      ) : null}
    </aside>
  );
}
