import { useArchiveUndoShortcut } from "@/hooks/use-archive-undo-shortcut";
import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { useAtomValue, useSetAtom } from "jotai";
import { useQueryClient } from "@tanstack/react-query";
import { useLocation, useNavigate } from "react-router-dom";
import { CtrlPlusIcon, NavAgentIcon } from "@hermes/icons";
import type { SessionSummary } from "@hermes/protocol";
import { useMoaPresetNames } from "@/hooks/use-moa-config";
import { cliDelegationsBySessionAtom } from "@/stores/cli-delegations";
import { gatewayActiveSessionsAtom } from "@/stores/gateway-active-sessions";
import { resolveSessionRosterBadge, subagentRosterByKeyAtom } from "@/stores/subagent-roster";
import { subagentsBySessionAtom } from "@/stores/subagents";
import { useSubagentRosterSync } from "@/hooks/use-subagent-roster-sync";
import { activeSessionIdAtom } from "@/stores/ui";
import { sidebarCollapsedAtom, sidebarPeekingAtom } from "@/stores/sidebar-collapse";
import { useFeatureEnabled } from "@/hooks/use-feature-enabled";
import { useWorkbenchFrozenLists } from "@/hooks/use-hover-frozen-order";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { useProfileDisplayResolver } from "@/hooks/use-profile-display";
import { DEFAULT_PROFILE_SLUG } from "@/lib/profile-display";
import {
  useAllProfilesSessions, useArchiveSession, useDeleteSessions, useUnarchiveSession,
} from "@/hooks/use-sessions";
import { explicitProfile, sessionProfileOf, sessionRoute, sessionRowKey } from "@/lib/session-profile";
import {
  attachConnectionFence, captureConnectionFence, isConnectionFenceValid, type BackendConnectionFence,
} from "@/lib/connection-fence";
import { currentConnectionScope, parseScopedSessionKey, scopedSessionKey } from "@/lib/session-key";
import { isSessionUnread, markSessionRead } from "@/lib/session-unread";
import { useGateway } from "@/hooks/use-gateway";
import { useSessionBranch } from "@/hooks/use-session-branch";
import {
  chatSessionSummaryMapAtom, deriveSessionVisualState, findSummaryForSession,
  isSessionActiveStatus, sessionIdMatches, type SessionVisualState,
} from "@/lib/session-activity";
import {
  isLegacyBareKeyOwner, isSessionPinned, readPinnedSessionIds, readSessionTitleOverrides,
  subscribeSessionUiStateChanges, unpinScopedSessions, unpinSessions,
} from "@/lib/session-ui-state";
import {
  assignSessionToFolder, createSessionFolder, deleteSessionFolder, expandSessionFolder,
  folderNewChatRoute, readSessionGroupingState, resetFolderGroupSessionOrder, resolveSessionFolderId,
  saveFolderGroupSessionOrder, savePinnedTopOrder, subscribeSessionFoldersChanges, toggleFolderCollapsed,
  unassignSessionFromFolder, updateSessionFolder, type SessionFolder, type SessionGroupingStateV1,
} from "@/lib/session-folders";
import { deriveSidebarSessionLists } from "@/lib/sidebar-session-lists";
import { copyTextToClipboard } from "@/lib/workbench-clipboard";
import { resolveWorkbenchRowSummary } from "@/lib/workbench-session-summary";
import {
  readWorkbenchDisplayMode, readWorkbenchSortMode, writeWorkbenchDisplayMode, writeWorkbenchSortMode,
  type WorkbenchDisplayMode, type WorkbenchSortMode,
} from "@/lib/workbench-view-prefs";
import { useSessionRowActions, type SessionFolderMoveTarget } from "@/components/session-actions";
import { AgentRosterSection } from "@/components/bots/agent-roster-section";
import { useAgents } from "@/hooks/use-agents";
import { isAgentTaskLocation } from "./agent-route-memory";
import type { FolderModalResult } from "./folder-modal";
import type { FolderRowMenuAnchor } from "./folder-row-menu";
import { usePendingArchiveQueue, type PendingArchiveCommitMeta } from "./use-pending-archive-queue";
import { useSessionOrganize } from "./use-session-organize";
import { HOVER_PREFETCH_DWELL_MS, useSidebarHoverPrefetch } from "./use-sidebar-hover-prefetch";
import { useWorkbenchSessionFilters } from "./use-workbench-session-filters";
import { mergeWorkbenchBotSessions } from "./workbench-bot-sessions";
import { buildWorkbenchGroupingLists } from "./workbench-grouping-helpers";
import { WorkbenchSessionRow } from "./workbench-session-row";
import { WorkbenchGroupsPane } from "./workbench-groups-pane";
import { WorkbenchChatsPane, type RenderRowOptions } from "./workbench-chats-pane";
import { WorkbenchSidebarOverlays, type FolderModalState, type SessionContextMenuState } from "./workbench-sidebar-overlays";
import { WORKBENCH_RECENT_LIMIT, isClosedHomeDraft, type WorkbenchRailView, type WorkbenchStatusFilter } from "./workbench-chat-helpers";
import s from "./workbench-sidebar.module.css";

export { HOVER_PREFETCH_DWELL_MS };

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
  const hoverFreezeEnabled = useFeatureEnabled("sidebarHoverFreeze");
  const sidebarCollapsed = useAtomValue(sidebarCollapsedAtom);
  const sidebarPeeking = useAtomValue(sidebarPeekingAtom);
  const summaryBySession = useAtomValue(chatSessionSummaryMapAtom);
  const subagentsBySession = useAtomValue(subagentsBySessionAtom);
  const subagentRosterByKey = useAtomValue(subagentRosterByKeyAtom);
  const cliDelegationsBySession = useAtomValue(cliDelegationsBySessionAtom);
  useSubagentRosterSync();
  const remoteActiveByKey = useAtomValue(gatewayActiveSessionsAtom);
  const queryClient = useQueryClient();
  const profile = useActiveProfileName();
  const profileDisplay = useProfileDisplayResolver();

  const [statusFilter, setStatusFilter] = useState<WorkbenchStatusFilter>("all");
  const [displayMode, setDisplayMode] = useState<WorkbenchDisplayMode>(readWorkbenchDisplayMode);
  const [sortMode, setSortMode] = useState<WorkbenchSortMode>(readWorkbenchSortMode);
  const [grouping, setGrouping] = useState<SessionGroupingStateV1>(readSessionGroupingState);

  const [sessionContextMenu, setSessionContextMenu] =
    useState<SessionContextMenuState | null>(null);
  const [folderMenuAnchor, setFolderMenuAnchor] = useState<FolderRowMenuAnchor | null>(null);
  const [folderModalState, setFolderModalState] = useState<FolderModalState>(null);
  const [deletingFolder, setDeletingFolder] = useState<SessionFolder | null>(null);
  const [orderResetNonce, setOrderResetNonce] = useState(0);

  const bumpOrderReset = useCallback(() => setOrderResetNonce((n) => n + 1), []);
  const handleDisplayModeChange = useCallback((next: WorkbenchDisplayMode) => setDisplayMode(writeWorkbenchDisplayMode(next)), []);
  const handleSortModeChange = useCallback((next: WorkbenchSortMode) => setSortMode(writeWorkbenchSortMode(next)), []);

  const includeArchived = statusFilter === "archived";
  const { data, complete: allProfilesLoaded } = useAllProfilesSessions(
    WORKBENCH_RECENT_LIMIT,
    includeArchived ? { includeArchived: true } : undefined,
  );
  const archiveSession = useArchiveSession({ recordUndoToast: false });
  const unarchiveSession = useUnarchiveSession();
  const deleteSessions = useDeleteSessions();
  const { setSessionTitle, resumeSession } = useGateway();
  const sessionBranch = useSessionBranch();

  const [titleOverrides, setTitleOverrides] = useState(readSessionTitleOverrides);
  const [pinnedSessionIds, setPinnedSessionIds] = useState(readPinnedSessionIds);
  const {
    agents,
    visible: visibleAgents,
    hidden: hiddenAgents,
    isLoading: agentsLoading,
  } = useAgents();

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

  const visualInput = useMemo(
    () => ({ summaryBySession, subagentsBySession, cliDelegationsBySession, remoteActiveByKey }),
    [cliDelegationsBySession, remoteActiveByKey, subagentsBySession, summaryBySession],
  );

  const activeSessionId = location.pathname.startsWith("/tasks/")
    ? decodeURIComponent(location.pathname.slice("/tasks/".length))
    : null;
  const activeOwner = new URLSearchParams(location.search).get("profile") || profile;

  const { sessions: mergedSessions, botAgentBySessionId, botVisualStateBySessionId } = useMemo(
    () =>
      mergeWorkbenchBotSessions({
        rawSessions: data?.sessions ?? [],
        titleOverrides,
        agents,
        activeProfile: profile,
        activeSessionId,
        pinnedSessionIds,
        includeArchived,
        summaryBySession,
        visualInput,
      }),
    [
      activeSessionId,
      agents,
      data?.sessions,
      includeArchived,
      pinnedSessionIds,
      profile,
      summaryBySession,
      titleOverrides,
      visualInput,
    ],
  );

  const moaPresetNames = useMoaPresetNames(mergedSessions);

  useEffect(() => {
    if (
      includeArchived ||
      !data ||
      !allProfilesLoaded ||
      agentsLoading ||
      data.total > mergedSessions.length
    ) {
      return;
    }
    if (pinnedSessionIds.size === 0) return;
    const conn = currentConnectionScope();
    const liveIds = new Set(mergedSessions.map((session) => session.id));
    const liveKeys = new Set(
      mergedSessions.map((session) =>
        scopedSessionKey({ id: session.id, profile: session.profile ?? sessionProfileOf(session.id) ?? profile, connection: conn }),
      ),
    );
    const allowLegacyBare = isLegacyBareKeyOwner(undefined);
    const staleEntries = Array.from(pinnedSessionIds).filter((entry) => {
      const parsed = parseScopedSessionKey(entry);
      if (parsed) return parsed.connection === conn && !liveKeys.has(entry);
      return allowLegacyBare && !liveIds.has(entry);
    });
    if (staleEntries.length > 0) {
      const next = unpinSessions(staleEntries);
      setPinnedSessionIds((prev) =>
        prev.size === next.size && Array.from(prev).every((k) => next.has(k)) ? prev : next,
      );
    }
  }, [agentsLoading, allProfilesLoaded, data, includeArchived, pinnedSessionIds, mergedSessions, profile]);

  const visualStateByKey = useMemo(() => {
    const map = new Map<string, SessionVisualState>();
    for (const sess of mergedSessions) {
      map.set(
        sessionRowKey(sess),
        botVisualStateBySessionId.get(sess.id) ?? deriveSessionVisualState(sess, visualInput),
      );
    }
    return map;
  }, [botVisualStateBySessionId, mergedSessions, visualInput]);

  const visualStateOf = useCallback(
    (sess: SessionSummary): SessionVisualState =>
      visualStateByKey.get(sessionRowKey(sess)) ??
      botVisualStateBySessionId.get(sess.id) ??
      deriveSessionVisualState(sess, visualInput),
    [botVisualStateBySessionId, visualInput, visualStateByKey],
  );

  const ownerOf = useCallback(
    (sess: SessionSummary) => sess.profile ?? sessionProfileOf(sess.id) ?? profile,
    [profile],
  );

  const summaryOf = useCallback(
    (sess: SessionSummary): string => {
      const runtimeSummary = findSummaryForSession(sess.id, summaryBySession, ownerOf(sess));
      const botAgent = botAgentBySessionId.get(sess.id);
      const text = resolveWorkbenchRowSummary(sess, visualStateOf(sess), {
        title: botAgent?.label,
        runtimeSummary,
      });
      return botAgent && text === "新对话" ? "常驻对话" : text;
    },
    [botAgentBySessionId, ownerOf, summaryBySession, visualStateOf],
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

  const sessions = useMemo(() => mergedSessions.filter((sess) => {
    const owner = ownerOf(sess);
    return !isClosedHomeDraft(sess) || (owner === activeOwner && sess.id === activeSessionId) ||
      isSessionPinned(sess.id, owner, pinnedSessionIds) ||
      botAgentBySessionId.has(sess.id) || folderIdOf(sess) || findSummaryForSession(sess.id, summaryBySession, owner);
  }), [activeOwner, activeSessionId, botAgentBySessionId, folderIdOf, mergedSessions, ownerOf, pinnedSessionIds, summaryBySession]);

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

  const routeRailView = useMemo<WorkbenchRailView>(() => {
    if (location.pathname.startsWith("/agents")) return "agents";
    if (location.pathname.startsWith("/groups")) return "groups";
    if (isAgentTaskLocation(location, agents, profile)) return "agents";
    return "chats";
  }, [agents, location, profile]);

  const activeRailView = controlledRailView ?? routeRailView;

  const resolveProfileLabel = useCallback((owner: string) => profileDisplay.resolve(owner).label, [profileDisplay]);
  const {
    originFilter, handleOriginFilterChange,
    channelFilter, handleChannelFilterChange,
    searchQuery, setSearchQuery,
    showOriginFilter, availableChannels, filteredSessions, isFilteredView, liveCounts, resetFilters,
  } = useWorkbenchSessionFilters({
    sessions, statusFilter, setStatusFilter, visualStateOf,
    botAgentBySessionId, ownerOf, folderNameOf, resolveProfileLabel, moaPresetNames,
  });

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
    () => buildWorkbenchGroupingLists({ grouping, rawPinned, rawNonPinned, useManualOrder: sortMode === "manual", ownerOf, folderIdOf }),
    [folderIdOf, grouping, ownerOf, rawNonPinned, rawPinned, sortMode],
  );

  const organize = useSessionOrganize({ folders: grouping.folders, uncategorizedSessions: recent, ownerOf, profile });
  const { showFeedbackToast } = organize;

  const {
    orderFrozen,
    containerProps: freezeContainerProps,
    displayedFilteredSessions,
    displayedActive,
    displayedPinnedTopItems,
    displayedRecent,
  } = useWorkbenchFrozenLists({
    enabled: hoverFreezeEnabled && activeRailView === "chats" && (!sidebarCollapsed || sidebarPeeking),
    publishVisible: activeRailView === "chats",
    menuOpen: Boolean(sessionContextMenu || folderMenuAnchor),
    resetKey: `${profile}|${statusFilter}|${originFilter}|${channelFilter ?? ""}|${searchQuery}|${sortMode}|${orderResetNonce}`,
    isFilteredView,
    filteredSessions,
    active,
    pinnedTopItems,
    recent,
    collapsedFolderIds: collapsedFolderSet,
    uncategorizedCollapsed: organize.uncategorizedCollapsed,
    activeSessionId,
    activeOwner,
    ownerOf,
  });

  const nowMinute = Math.floor(Date.now() / 60_000);
  const now = useMemo(() => new Date(Math.max(Date.now(), nowMinute * 60_000)), [nowMinute]);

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
      if (isSessionPinned(sess.id, owner, pinnedSessionIds)) {
        setPinnedSessionIds(unpinScopedSessions([{ id: sess.id, profile: owner }]));
      }
      assignSessionToFolder(sess.id, targetFolderId, owner);
      showFeedbackToast(`已移入文件夹「${target.name}」`, "ok");
    },
    [folderById, ownerOf, pinnedSessionIds, showFeedbackToast],
  );

  const handleReorderPinnedTop = useCallback((nextTopIds: string[]) => {
    savePinnedTopOrder(nextTopIds);
    bumpOrderReset();
  }, [bumpOrderReset]);
  const handleReorderGroup = useCallback(
    (groupKey: string, nextIds: string[]) => {
      saveFolderGroupSessionOrder(groupKey, nextIds);
      if (sortMode !== "manual") setSortMode(writeWorkbenchSortMode("manual"));
      bumpOrderReset();
    },
    [bumpOrderReset, sortMode],
  );
  const handleResetGroupOrder = useCallback((groupKey: string) => {
    resetFolderGroupSessionOrder(groupKey);
    bumpOrderReset();
  }, [bumpOrderReset]);

  const handleCopySessionId = useCallback(
    (sess: SessionSummary) => {
      void copyTextToClipboard(sess.id).then((ok) => {
        showFeedbackToast(ok ? "已复制会话 ID" : "复制会话 ID 失败", ok ? "ok" : "error");
      });
    },
    [showFeedbackToast],
  );

  const archiveTargets = useMemo(() => {
    const targets = new Map<string, { id: string; profile: string }>();
    for (const row of sessions) {
      if (!row.archived) targets.set(sessionRowKey(row), { id: row.id, profile: explicitProfile(row.profile) });
    }
    return targets;
  }, [sessions, profile]);

  const pendingArchiveFencesRef = useRef<Map<string, BackendConnectionFence>>(new Map());

  const handleCommitPendingArchive = useCallback(
    (key: string, meta: PendingArchiveCommitMeta) => {
      const fence = pendingArchiveFencesRef.current.get(key);
      pendingArchiveFencesRef.current.delete(key);
      if (fence && !isConnectionFenceValid(fence, { checkAttachmentGen: true })) return;
      const target = archiveTargets.get(key);
      if (!target) return;
      const payload = { id: target.id, profile: target.profile };
      if (fence) attachConnectionFence(payload, fence);
      archiveSession.mutate(payload);
      if (!meta.fromFlush && target.profile === activeOwner && sessionIdMatches(activeSessionId, target.id)) {
        setActiveId(null);
        navigate("/");
      }
    },
    [activeOwner, activeSessionId, archiveSession, archiveTargets, navigate, setActiveId],
  );

  const liveSessionIds = useMemo(() => new Set(archiveTargets.keys()), [archiveTargets]);
  const { pendingById: pendingArchiveById, pendingIds: pendingArchiveIds, scheduleArchive, commitArchiveNow, cancelArchive, cancelLatestArchive } =
    usePendingArchiveQueue({ onCommit: handleCommitPendingArchive, liveSessionIds });

  const pendingTimes = Array.from(pendingArchiveById.values())
    .filter((entry) => entry.phase === "countdown")
    .map((entry) => entry.startedAt);
  useArchiveUndoShortcut(pendingTimes.length ? Math.max(...pendingTimes) : undefined, cancelLatestArchive);

  const handleScheduleArchive = useCallback((row: SessionSummary) => {
    const key = sessionRowKey(row);
    const fence = captureConnectionFence();
    if (!isConnectionFenceValid(fence, { checkAttachmentGen: true })) return;
    pendingArchiveFencesRef.current.set(key, fence);
    scheduleArchive(key);
  }, [scheduleArchive]);
  const handleCancelPendingArchive = useCallback((row: SessionSummary) => {
    const key = sessionRowKey(row);
    pendingArchiveFencesRef.current.delete(key);
    cancelArchive(key);
  }, [cancelArchive]);
  const handleCommitPendingArchiveNow = useCallback((row: SessionSummary) => { commitArchiveNow(sessionRowKey(row)); }, [commitArchiveNow]);

  const onSessionsDeletedTargets = useCallback(
    (succeededTargets: ReadonlyArray<{ id: string; profile?: string }>) => {
      if (
        succeededTargets.some(
          (target) =>
            explicitProfile(target.profile) === activeOwner &&
            sessionIdMatches(activeSessionId, target.id),
        )
      ) {
        setActiveId(null);
        navigate("/");
      }
    },
    [activeOwner, activeSessionId, navigate, setActiveId],
  );

  const rowActions = useSessionRowActions({
    deleteSessions: (ids) => deleteSessions.mutateAsync(ids),
    isDeleting: deleteSessions.isPending,
    setSessionTitle,
    resumeSession,
    archive: handleScheduleArchive,
    profile,
    onDeletedTargets: onSessionsDeletedTargets,
  });

  const handleDragStartItem = useCallback(() => {
    setSessionContextMenu(null);
    setFolderMenuAnchor(null);
  }, []);
  const handleToggleFolderCollapsed = useCallback((folderId: string) => toggleFolderCollapsed(folderId), []);
  const handleExpandFolder = useCallback((folderId: string) => expandSessionFolder(folderId), []);
  const handleNewChatInFolder = useCallback((folder: SessionFolder) => navigate(folderNewChatRoute(folder)), [navigate]);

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
            const targetOwner = ownerOf(targetSess);
            if (isSessionPinned(targetSess.id, targetOwner, pinnedSessionIds)) {
              setPinnedSessionIds(unpinScopedSessions([{ id: targetSess.id, profile: targetOwner }]));
            }
            assignSessionToFolder(targetSess.id, created.id, targetOwner);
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

  const handleSelectSession = useCallback(
    (sess: SessionSummary) => {
      const owner = ownerOf(sess);
      if (isSessionUnread(sess)) {
        void markSessionRead(queryClient, { id: sess.id, profile: owner });
      }
      setActiveId(sess.id);
      navigate(sessionRoute(sess.id, owner));
    },
    [navigate, ownerOf, queryClient, setActiveId],
  );

  const sidebarAsideRef = useRef<HTMLElement | null>(null);
  const { cancelHoverPrefetch, handleHoverSession, handlePrewarmSession } =
    useSidebarHoverPrefetch({ asideRef: sidebarAsideRef, queryClient, ownerOf });

  const handleContextMenuSession = useCallback(
    (sess: SessionSummary, event: MouseEvent<HTMLDivElement>) => {
      event.preventDefault();
      event.stopPropagation();
      setFolderMenuAnchor(null);
      setSessionContextMenu({ session: sess, x: event.clientX, y: event.clientY });
    },
    [],
  );

  const handleOpenSessionMenu = useCallback(
    (sess: SessionSummary, x: number, y: number, anchorTop?: number) => {
      setFolderMenuAnchor(null);
      setSessionContextMenu((prev) =>
        prev && sessionRowKey(prev.session) === sessionRowKey(sess)
          ? null
          : { session: sess, x, y, anchorTop },
      );
    },
    [],
  );

  const handleUnarchiveSession = useCallback(
    (sess: SessionSummary) => {
      unarchiveSession.mutate({ id: sess.id, profile: explicitProfile(sess.profile) });
    },
    [profile, unarchiveSession.mutate],
  );

  const hasMultipleProfiles = useMemo(() => {
    const slugs = new Set<string>([DEFAULT_PROFILE_SLUG]);
    if (profile) slugs.add(profile);
    for (const bot of profileDisplay.bots) {
      const slug = bot.profile?.trim() || bot.name?.trim();
      if (slug) slugs.add(slug);
    }
    for (const sess of mergedSessions) slugs.add(ownerOf(sess));
    return slugs.size >= 2;
  }, [mergedSessions, ownerOf, profile, profileDisplay.bots]);

  const renderRow = (sess: SessionSummary, opts: RenderRowOptions = {}) => {
    const visualState = visualStateOf(sess);
    const owner = ownerOf(sess);
    const botAgent = botAgentBySessionId.get(sess.id);
    const showNonDefaultProfile =
      hasMultipleProfiles && !botAgent && owner !== DEFAULT_PROFILE_SLUG;
    const ownerDisplay = showNonDefaultProfile ? profileDisplay.resolve(owner) : null;
    const isActive = isSessionActiveStatus(visualState.status);
    return (
      <WorkbenchSessionRow
        key={`${owner}:${sess.id}`}
        session={sess}
        visualState={visualState}
        active={owner === activeOwner && sessionIdMatches(sess.id, activeSessionId)}
        summary={summaryOf(sess)}
        displayMode={displayMode}
        folderName={folderNameOf(sess)}
        groupedUnderFolder={opts.groupedUnderFolder}
        profileLabel={ownerDisplay?.label}
        profileSlug={showNonDefaultProfile ? owner : undefined}
        profileAvatarAgent={ownerDisplay?.avatarAgent}
        botAgent={botAgent}
        pinned={isSessionPinned(sess.id, owner, pinnedSessionIds)}
        unread={isSessionUnread(sess)}
        allowQuickArchive={botAgent ? false : opts.allowQuickArchive}
        actionsDisabled={
          isActive || rowActions.isDeleting || sessionBranch.branchingSessionId === sess.id
        }
        contextMenuOpen={!!sessionContextMenu && sessionRowKey(sessionContextMenu.session) === sessionRowKey(sess)}
        pendingArchive={pendingArchiveById.get(sessionRowKey(sess)) ?? null}
        moaPresetNames={moaPresetNames}
        subagentBadge={resolveSessionRosterBadge({ sessionId: sess.id, profile: owner, rosterByKey: subagentRosterByKey, subagentsBySession })}
        onClick={handleSelectSession}
        onHover={handleHoverSession}
        onHoverLeave={cancelHoverPrefetch}
        onPrewarm={handlePrewarmSession}
        onContextMenu={handleContextMenuSession}
        onOpenMenu={handleOpenSessionMenu}
        onQuickArchive={rowActions.handleArchive}
        onCancelArchive={handleCancelPendingArchive}
        onCommitArchiveNow={handleCommitPendingArchiveNow}
        onUnarchive={sess.archived ? handleUnarchiveSession : undefined}
      />
    );
  };

  const ctxSession = sessionContextMenu?.session ?? null;
  const ctxSessionBusy = ctxSession
    ? isSessionActiveStatus(visualStateOf(ctxSession).status)
    : false;

  return (
    <aside
      ref={sidebarAsideRef}
      className={s.sidebar}
      data-rail-view={activeRailView}
      data-order-frozen={orderFrozen ? "true" : undefined}
      {...freezeContainerProps}
    >
      <div className={s.pane} data-rail-view={activeRailView}>
        {activeRailView === "agents" ? (
          <div className={s.paneBody} data-testid="workbench-agents-pane">
            <div className={s.paneHeader}>
              <h2 className={s.paneTitle}>智能体</h2>
              <div className={s.paneHeaderActions}>
                <button
                  type="button"
                  className={s.headerTextBtn}
                  data-testid="workbench-agents-manage-btn"
                  data-active={location.pathname === "/agents" ? "true" : undefined}
                  aria-label="管理智能体"
                  title="打开智能体管理目录"
                  onClick={() => navigate("/agents")}
                >
                  管理
                </button>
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
            showOriginFilter={showOriginFilter}
            originFilter={originFilter}
            onOriginFilterChange={handleOriginFilterChange}
            channelFilter={channelFilter}
            onChannelFilterChange={handleChannelFilterChange}
            availableChannels={availableChannels}
            onResetFilters={resetFilters}
            displayMode={displayMode}
            onDisplayModeChange={handleDisplayModeChange}
            sortMode={sortMode}
            onSortModeChange={handleSortModeChange}
            isFilteredView={isFilteredView}
            filteredSessions={displayedFilteredSessions}
            active={displayedActive}
            pinnedTopItems={displayedPinnedTopItems}
            recent={displayedRecent}
            allFolders={grouping.folders}
            collapsedFolderIds={collapsedFolderSet}
            openFolderMenuId={folderMenuAnchor?.folder.id ?? null}
            onOpenCreateFolder={() => setFolderModalState({ mode: "create" })}
            onToggleFolderCollapsed={handleToggleFolderCollapsed}
            onExpandFolder={handleExpandFolder}
            onNewChatInFolder={handleNewChatInFolder}
            onOpenFolderMenu={handleOpenFolderMenu}
            pinnedSessionIds={pinnedSessionIds}
            pendingArchiveIds={pendingArchiveIds}
            now={now}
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
            uncategorizedCollapsed={organize.uncategorizedCollapsed}
            onToggleUncategorizedCollapsed={organize.toggleUncategorizedCollapsed}
            isOrganizing={organize.isAnalyzing}
            onTriggerOrganize={organize.triggerOrganize}
            onCancelOrganize={organize.cancelOrganize}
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
        onUnarchiveSession={handleUnarchiveSession}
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
        organizePlan={organize.previewPlan}
        allFolders={grouping.folders}
        onCloseOrganizeModal={organize.closePreview}
        onApplyOrganizePlan={organize.applyPreview}
        feedbackToast={organize.feedbackToast}
      />
    </aside>
  );
}
