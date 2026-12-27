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
import {
  assignSessionToFolder,
  createSessionFolder,
  deleteSessionFolder,
  expandSessionFolder,
  folderNewChatRoute,
  readSessionGroupingState,
  resetFolderGroupSessionOrder,
  resolveSessionFolderId,
  saveFolderGroupSessionOrder,
  savePinnedTopOrder,
  subscribeSessionFoldersChanges,
  toggleFolderCollapsed,
  unassignSessionFromFolder,
  updateSessionFolder,
  type SessionFolder,
  type SessionGroupingStateV1,
} from "@/lib/session-folders";
import { deriveSidebarSessionLists } from "@/lib/sidebar-session-lists";
import { copyTextToClipboard } from "@/lib/workbench-clipboard";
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
  useSessionRowActions,
  type SessionFolderMoveTarget,
} from "@/components/session-actions";
import { AgentRosterSection, isAgentChatActive } from "@/components/bots/agent-roster-section";
import { useAgents } from "@/hooks/use-agents";
import { BOT_CHAT_TITLE } from "@/lib/bots/roster";
import { useFloatingSidebarLock } from "./floating-sidebar-context";
import type { FolderModalResult } from "./folder-modal";
import type { FolderRowMenuAnchor } from "./folder-row-menu";
import { buildWorkbenchGroupingLists } from "./workbench-grouping-helpers";
import { WorkbenchSessionRow } from "./workbench-session-row";
import { WorkbenchGroupsPane } from "./workbench-groups-pane";
import {
  WorkbenchChatsPane,
  type RenderRowOptions,
} from "./workbench-chats-pane";
import {
  WorkbenchSidebarOverlays,
  type FolderModalState,
  type SessionContextMenuState,
  type WorkbenchFeedbackToast,
} from "./workbench-sidebar-overlays";
import {
  WORKBENCH_RECENT_LIMIT,
  matchesSessionQuery,
  matchesStatusFilter,
  type WorkbenchRailView,
  type WorkbenchStatusFilter,
} from "./workbench-chat-helpers";
import s from "./workbench-sidebar.module.css";

export interface WorkbenchSidebarProps {
  /** Controlled Rail 2 workbench view (driven by global Rail 1 in AppSidebar). */
  activeRailView?: WorkbenchRailView;
  onSelectRailView?: (view: WorkbenchRailView) => void;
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
  const [grouping, setGrouping] = useState<SessionGroupingStateV1>(readSessionGroupingState);
  const [feedbackToast, setFeedbackToast] = useState<WorkbenchFeedbackToast | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const [msgCacheTick, setMsgCacheTick] = useState(0);

  const [sessionContextMenu, setSessionContextMenu] =
    useState<SessionContextMenuState | null>(null);
  const [folderMenuAnchor, setFolderMenuAnchor] = useState<FolderRowMenuAnchor | null>(null);
  const [folderModalState, setFolderModalState] = useState<FolderModalState>(null);
  const [deletingFolder, setDeletingFolder] = useState<SessionFolder | null>(null);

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
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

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
      subscribeSessionFoldersChanges(() => {
        setGrouping(readSessionGroupingState());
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
    if (includeArchived || !data || !allProfilesLoaded || data.total > sessions.length) return;
    const liveIds = new Set(sessions.map((session) => session.id));
    if (pinnedSessionIds.size > 0) {
      const staleIds = Array.from(pinnedSessionIds).filter((id) => !liveIds.has(id));
      if (staleIds.length > 0) setPinnedSessionIds(unpinSessions(staleIds));
    }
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

  const folderById = useMemo(
    () => new Map(grouping.folders.map((folder) => [folder.id, folder])),
    [grouping.folders],
  );

  const folderIdOf = useCallback(
    (sess: SessionSummary): string | null =>
      resolveSessionFolderId(grouping, sess.id, ownerOf(sess)),
    [grouping, ownerOf],
  );

  const folderNameOf = useCallback(
    (sess: SessionSummary): string | undefined => {
      const fid = folderIdOf(sess);
      return fid ? folderById.get(fid)?.name : undefined;
    },
    [folderById, folderIdOf],
  );

  const collapsedFolderSet = useMemo(
    () => new Set(grouping.collapsedFolderIds),
    [grouping.collapsedFolderIds],
  );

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
          folderName: folderNameOf(sess),
          profileLabel: display.label,
          profileSlug: owner,
        });
      }),
    [folderNameOf, ownerOf, profileDisplay, searchQuery, sessions, statusFilter, visualStateOf],
  );

  const isFilteredView = statusFilter !== "all" || searchQuery.trim().length > 0;

  const { active, pinned: rawPinned, recent: rawNonPinned } = useMemo(
    () =>
      deriveSidebarSessionLists(
        filteredSessions,
        pinnedSessionIds,
        (session) => isSessionActiveStatus(visualStateOf(session).status),
        WORKBENCH_RECENT_LIMIT,
      ),
    [filteredSessions, pinnedSessionIds, visualStateOf],
  );

  const { pinnedTopItems, recent } = useMemo(
    () =>
      buildWorkbenchGroupingLists({
        grouping,
        rawPinned,
        rawNonPinned,
        useManualOrder: sortMode === "manual",
        ownerOf,
        folderIdOf,
      }),
    [folderIdOf, grouping, ownerOf, rawNonPinned, rawPinned, sortMode],
  );

  const now = new Date();

  const folderTargets = useMemo<SessionFolderMoveTarget[]>(
    () =>
      grouping.folders.map((folder) => ({
        id: folder.id,
        name: folder.name,
        color: folder.color,
      })),
    [grouping.folders],
  );

  const handleMoveSessionToFolder = useCallback(
    (sess: SessionSummary, targetFolderId: string | null) => {
      const owner = ownerOf(sess);
      if (targetFolderId === null) {
        unassignSessionFromFolder(sess.id, owner);
        showFeedbackToast("已移回「最近对话」", "ok");
        return;
      }
      const target = folderById.get(targetFolderId);
      if (!target) return;
      if (pinnedSessionIds.has(sess.id)) {
        setPinnedSessionIds(unpinSessions([sess.id]));
      }
      assignSessionToFolder(sess.id, targetFolderId, owner);
      showFeedbackToast(`已移入文件夹「${target.name}」`, "ok");
    },
    [folderById, ownerOf, pinnedSessionIds, showFeedbackToast],
  );

  const handleReorderPinnedTop = useCallback((nextTopIds: string[]) => {
    savePinnedTopOrder(nextTopIds);
  }, []);

  const handleReorderGroup = useCallback(
    (groupKey: string, nextIds: string[]) => {
      saveFolderGroupSessionOrder(groupKey, nextIds);
      if (sortMode !== "manual") {
        setSortMode(writeWorkbenchSortMode("manual"));
      }
    },
    [sortMode],
  );

  const handleResetGroupOrder = useCallback((groupKey: string) => {
    resetFolderGroupSessionOrder(groupKey);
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

  useFloatingSidebarLock("workbench-row-menu", sessionContextMenu !== null);

  const handleDragStartItem = useCallback(() => {
    setSessionContextMenu(null);
    setFolderMenuAnchor(null);
  }, []);

  const handleToggleFolderCollapsed = useCallback((folderId: string) => {
    toggleFolderCollapsed(folderId);
  }, []);

  const handleExpandFolder = useCallback((folderId: string) => {
    expandSessionFolder(folderId);
  }, []);

  const handleNewChatInFolder = useCallback(
    (folder: SessionFolder) => {
      navigate(folderNewChatRoute(folder));
    },
    [navigate],
  );

  const handleOpenFolderMenu = useCallback((folder: SessionFolder, x: number, y: number) => {
    setSessionContextMenu(null);
    setFolderMenuAnchor({ folder, x, y });
  }, []);

  const handleFolderModalSubmit = useCallback(
    (result: FolderModalResult) => {
      if (!folderModalState) return;
      if (folderModalState.mode === "create") {
        const created = createSessionFolder(result);
        if (created) {
          if (folderModalState.moveSessionAfterCreate) {
            const targetSess = folderModalState.moveSessionAfterCreate;
            if (pinnedSessionIds.has(targetSess.id)) {
              setPinnedSessionIds(unpinSessions([targetSess.id]));
            }
            assignSessionToFolder(targetSess.id, created.id, ownerOf(targetSess));
            showFeedbackToast(`已创建并移入「${created.name}」`, "ok");
          } else {
            showFeedbackToast(`已创建文件夹「${created.name}」`, "ok");
          }
        }
      } else {
        const updated = updateSessionFolder(folderModalState.folder.id, result);
        if (updated) showFeedbackToast(`已更新文件夹「${updated.name}」`, "ok");
      }
      setFolderModalState(null);
    },
    [folderModalState, ownerOf, pinnedSessionIds, showFeedbackToast],
  );

  const handleConfirmDeleteFolder = useCallback(() => {
    if (!deletingFolder) return;
    const name = deletingFolder.name;
    deleteSessionFolder(deletingFolder.id);
    setDeletingFolder(null);
    showFeedbackToast(`已移除文件夹「${name}」，对话已回到最近对话`, "ok");
  }, [deletingFolder, showFeedbackToast]);

  const deletingFolderSessionCount = useMemo(() => {
    if (!deletingFolder) return 0;
    return sessions.filter(
      (sess) => !sess.archived && folderIdOf(sess) === deletingFolder.id,
    ).length;
  }, [deletingFolder, folderIdOf, sessions]);

  const renderRow = (sess: SessionSummary, opts: RenderRowOptions = {}) => {
    const visualState = visualStateOf(sess);
    const owner = ownerOf(sess);
    const crossProfile = owner !== profile;
    const ownerDisplay = crossProfile ? profileDisplay.resolve(owner) : null;
    const isActive = isSessionActiveStatus(visualState.status);
    return (
      <WorkbenchSessionRow
        key={`${owner}:${sess.id}`}
        session={sess}
        visualState={visualState}
        active={sessionIdMatches(sess.id, activeSessionId)}
        summary={summaryOf(sess)}
        displayMode={displayMode}
        now={now}
        folderName={folderNameOf(sess)}
        groupedUnderFolder={opts.groupedUnderFolder}
        profileLabel={ownerDisplay?.label}
        profileSlug={crossProfile ? owner : undefined}
        pinned={pinnedSessionIds.has(sess.id)}
        allowQuickArchive={opts.allowQuickArchive}
        actionsDisabled={
          isActive || rowActions.isDeleting || sessionBranch.branchingSessionId === sess.id
        }
        contextMenuOpen={sessionContextMenu?.session.id === sess.id}
        onClick={() => {
          setActiveId(sess.id);
          navigate(sessionRoute(sess.id, owner));
        }}
        onHover={() => {
          prefetchSessionMessages(queryClient, owner, sess.id);
          preloadRoute("/tasks/detail");
        }}
        onContextMenu={(event) => {
          event.preventDefault();
          event.stopPropagation();
          setFolderMenuAnchor(null);
          setSessionContextMenu({ session: sess, x: event.clientX, y: event.clientY });
        }}
        onQuickArchive={() => rowActions.handleArchive(sess)}
        onUnarchive={
          sess.archived ? () => void unarchiveSession.mutateAsync(sess.id) : undefined
        }
      />
    );
  };

  const ctxSession = sessionContextMenu?.session ?? null;
  const ctxSessionBusy = ctxSession
    ? isSessionActiveStatus(visualStateOf(ctxSession).status)
    : false;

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
            pinnedTopItems={pinnedTopItems}
            recent={recent}
            allFolders={grouping.folders}
            collapsedFolderIds={collapsedFolderSet}
            openFolderMenuId={folderMenuAnchor?.folder.id ?? null}
            onOpenCreateFolder={() => setFolderModalState({ mode: "create" })}
            onToggleFolderCollapsed={handleToggleFolderCollapsed}
            onExpandFolder={handleExpandFolder}
            onNewChatInFolder={handleNewChatInFolder}
            onOpenFolderMenu={handleOpenFolderMenu}
            pinnedSessionIds={pinnedSessionIds}
            visualStateOf={visualStateOf}
            summaryOf={summaryOf}
            folderIdOf={folderIdOf}
            groupOrderMap={grouping.groupSessionOrder}
            onReorderPinnedTop={handleReorderPinnedTop}
            onReorderGroup={handleReorderGroup}
            onResetGroupOrder={handleResetGroupOrder}
            onDragStartItem={handleDragStartItem}
            onDropSessionToFolder={(sess, folderId) => handleMoveSessionToFolder(sess, folderId)}
            onDropSessionToRecent={(sess) => handleMoveSessionToFolder(sess, null)}
            liveCounts={liveCounts}
            totalSessionCount={sessions.length}
            renderRow={renderRow}
          />
        )}
      </div>

      <WorkbenchSidebarOverlays
        sessionContextMenu={sessionContextMenu}
        ctxSessionBusy={ctxSessionBusy}
        pinnedSessionIds={pinnedSessionIds}
        folderTargets={folderTargets}
        folderIdOf={folderIdOf}
        rowActions={rowActions}
        branchingSessionId={sessionBranch.branchingSessionId}
        branchError={sessionBranch.error}
        onClearBranchError={sessionBranch.clearError}
        onBranchSession={(sess) => void sessionBranch.branchSession(sess)}
        onCopySessionId={handleCopySessionId}
        onUnarchiveSession={(id) => void unarchiveSession.mutateAsync(id)}
        onMoveSessionToFolder={handleMoveSessionToFolder}
        onCloseSessionContextMenu={() => setSessionContextMenu(null)}
        folderMenuAnchor={folderMenuAnchor}
        onCloseFolderMenu={() => setFolderMenuAnchor(null)}
        onNewChatInFolder={handleNewChatInFolder}
        folderModalState={folderModalState}
        onSetFolderModalState={setFolderModalState}
        onSubmitFolderModal={handleFolderModalSubmit}
        deletingFolder={deletingFolder}
        deletingFolderSessionCount={deletingFolderSessionCount}
        onSetDeletingFolder={setDeletingFolder}
        onConfirmDeleteFolder={handleConfirmDeleteFolder}
        feedbackToast={feedbackToast}
      />
    </aside>
  );
}
