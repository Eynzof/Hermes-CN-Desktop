import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { formatOperationError } from "@/lib/error-normalizer";
import { useAtomValue, useSetAtom } from "jotai";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Button, EmptyState, LoadingState, Popover } from "@hermes/shared-ui";
import {
  ChatArchiveIcon,
  ChatDeleteIcon,
  ChatSearchIcon,
  CtrlChevronDownIcon,
  NavHistoryIcon,
} from "@hermes/icons";
import type { SessionSummary } from "@hermes/protocol";
import { cliDelegationsBySessionAtom } from "@/stores/cli-delegations";
import { gatewayActiveSessionsAtom } from "@/stores/gateway-active-sessions";
import { subagentsBySessionAtom } from "@/stores/subagents";
import { activeSessionIdAtom } from "@/stores/ui";
import { useActiveProfileName, useProfiles } from "@/hooks/use-profiles";
import { useProfileDisplayResolver } from "@/hooks/use-profile-display";
import { runtime } from "@/lib/runtime";
import { sessionRoute } from "@/lib/session-profile";
import { isConnectionFenceValid } from "@/lib/connection-fence";
import { scopedSessionKey } from "@/lib/session-key";
import { isSessionUnread, markSessionRead } from "@/lib/session-unread";
import {
  describeArchiveFailure,
  prefetchSessionMessages,
  useAllProfilesSessions,
  useArchiveSession,
  useBulkArchiveSessions,
  useDeleteSessions,
  type ArchiveSessionsResult,
  type DeleteSessionsResult,
  useSessions,
  useUnarchiveSession,
} from "@/hooks/use-sessions";
import { useGateway } from "@/hooks/use-gateway";
import { useSessionBranch } from "@/hooks/use-session-branch";
import {
  chatSessionSummaryMapAtom,
  deriveSessionVisualState,
  isSessionActiveStatus,
  sessionIdMatches,
  type SessionVisualState,
  type SessionVisualStatus,
} from "@/lib/session-activity";
import { SessionStatusIcon } from "@/components/session-status-icon";
import { lastActivitySec } from "@/lib/sidebar-session-lists";
import {
  dayKey,
  dayLabel,
  formatTokens,
  isToday,
  relativeTime,
  timeOfDay,
} from "@/lib/format";
import {
  isSessionPinned,
  readPinnedSessionIds,
  readSessionTitleOverrides,
  resolveSessionTitleOverride,
  subscribeSessionUiStateChanges,
  togglePinnedSession,
  unpinScopedSessions,
} from "@/lib/session-ui-state";
import {
  normalizeWorkspacePath,
  projectForWorkspace,
  readSessionWorkspaceMap,
  readWorkspaceProjects,
  resolveSessionWorkspaceForOwner,
  subscribeWorkspaceChanges,
  workspaceNameFromPath,
} from "@/lib/workspaces";
import {
  getSourceMeta,
  sessionMatchesChannelFilter,
  sessionSourceFilterKeys,
} from "@/lib/source-meta";
import {
  readPinnedSources,
  subscribePinnedSourcesChange,
  togglePinnedSource,
} from "@/lib/source-pin";
import { renameSession } from "@/lib/session-rename";
import { exportSessionJson } from "@/lib/session-export";
import { describeDeleteFailure, describeSessionMutationError } from "@/lib/session-mutations";
import {
  SessionDeleteModal,
  SessionBranchErrorModal,
  SessionExportErrorModal,
  SessionRenameModal,
} from "@/components/session-actions";
import { TopBar } from "@/components/top-bar/top-bar";
import { HistoryBulkBar, applyScopedRangeSelection } from "./history-bulk-bar";
import { HistorySessionRow } from "./history-row";
import { SourcePopover } from "./history-source-popover";
import s from "./history.module.css";

const PAGE_SIZE = 200;
const INLINE_SOURCE_LIMIT = 8;
const ALL_PROFILES_SCOPE = "__all__";

type StatusFilter = "all" | "running" | "done" | "failed";

const STATUS_LABELS: Record<StatusFilter, string> = {
  all: "全部",
  running: "运行中",
  done: "已完成",
  failed: "失败",
};

const STATUS_FILTER_ICON: Partial<Record<StatusFilter, SessionVisualStatus>> = {
  running: "running",
  done: "completed",
  failed: "error",
};

// Archive scope partitions the list orthogonally to status: "active" is the
// default (archived sessions hidden, matching the rest of the app); "archived"
// shows only the sessions the user has tucked away, with restore actions.
type ArchiveScope = "active" | "archived";

interface SessionStatus {
  kind: "running" | "done" | "failed";
  label: string;
}

function classifyVisualState(visualState: SessionVisualState): SessionStatus {
  if (visualState.status === "needs_human") {
    return { kind: "running", label: "待人工确认" };
  }
  if (visualState.status === "running") {
    return { kind: "running", label: "运行中" };
  }
  if (visualState.status === "waiting") {
    return { kind: "running", label: "后台等待中" };
  }
  if (visualState.status === "error") {
    return { kind: "failed", label: visualState.interrupted ? "已中断" : "执行失败" };
  }
  return { kind: "done", label: "已完成" };
}

export function HistoryRoute() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const workspace = normalizeWorkspacePath(searchParams.get("workspace"));
  const summaryBySession = useAtomValue(chatSessionSummaryMapAtom);
  const subagentsBySession = useAtomValue(subagentsBySessionAtom);
  const cliDelegationsBySession = useAtomValue(cliDelegationsBySessionAtom);
  const remoteActiveByKey = useAtomValue(gatewayActiveSessionsAtom);
  const visualInput = useMemo(
    () => ({ summaryBySession, subagentsBySession, cliDelegationsBySession, remoteActiveByKey }),
    [cliDelegationsBySession, remoteActiveByKey, subagentsBySession, summaryBySession],
  );
  // Always fetch with archived sessions included (annotated `archived: true` by
  // the Rust proxy) so both scopes share one query and their counts are always
  // known; we split client-side by `archived`. The sidebar keeps the default
  // active-only query, so archived sessions never leak there.
  // 看哪个档案的对话：默认当前档案；有多个档案时可切「全部档案」或任一单档。
  const activeProfile = useActiveProfileName();
  const profileDisplay = useProfileDisplayResolver();
  const profilesQuery = useProfiles();
  const profileNames = useMemo(
    () => (profilesQuery.data ?? []).map((profile) => profile.name).filter(Boolean),
    [profilesQuery.data],
  );
  const urlProfile = searchParams.get("profile")?.trim() || null;
  const [pickedListProfile, setPickedListProfile] = useState<string | null>(urlProfile);
  useEffect(() => setPickedListProfile(urlProfile), [urlProfile]);
  const selectListProfile = useCallback((nextProfile: string | null) => {
    setPickedListProfile(nextProfile);
    setOpenMenuKey(null);
    setSelectedSessionKeys(new Set());
    if (urlProfile === nextProfile) return;
    const next = new URLSearchParams(searchParams);
    if (nextProfile) next.set("profile", nextProfile);
    else next.delete("profile");
    setSearchParams(next, { replace: true });
  }, [searchParams, setSearchParams, urlProfile]);
  const canPickProfile = runtime.isManaged() && profileNames.length > 1;
  const isAllProfiles = canPickProfile && pickedListProfile === ALL_PROFILES_SCOPE;
  const listProfile = isAllProfiles
    ? ALL_PROFILES_SCOPE
    : canPickProfile && pickedListProfile && profileNames.includes(pickedListProfile)
      ? pickedListProfile
      : activeProfile;
  const singleProfileQuery = useSessions(PAGE_SIZE, 0, {
    includeArchived: true,
    profile: isAllProfiles ? activeProfile : listProfile,
    enabled: !isAllProfiles,
  });
  const allProfilesQuery = useAllProfilesSessions(PAGE_SIZE, {
    includeArchived: true,
    enabled: isAllProfiles,
  });
  const { data, isLoading, isError } = isAllProfiles ? allProfilesQuery : singleProfileQuery;
  const archiveSession = useArchiveSession();
  const unarchiveSession = useUnarchiveSession();
  const bulkArchiveSessions = useBulkArchiveSessions();
  const deleteSessions = useDeleteSessions();
  const { setSessionTitle, resumeSession } = useGateway();
  const sessionBranch = useSessionBranch();

  const ownerOf = useCallback(
    (session: SessionSummary) => session.profile?.trim() || (isAllProfiles ? activeProfile : listProfile),
    [activeProfile, isAllProfiles, listProfile],
  );
  const rowKeyOf = useCallback(
    (session: SessionSummary) => scopedSessionKey({ id: session.id, profile: ownerOf(session) }),
    [ownerOf],
  );

  const [archiveScope, setArchiveScope] = useState<ArchiveScope>("active");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [selectedSource, setSelectedSource] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [openMenuKey, setOpenMenuKey] = useState<string | null>(null);
  const [renamingSession, setRenamingSession] = useState<SessionSummary | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [renameError, setRenameError] = useState("");
  const [renameSaving, setRenameSaving] = useState(false);
  const [bulkMode, setBulkMode] = useState(false);
  const [selectedSessionKeys, setSelectedSessionKeys] = useState<Set<string>>(() => new Set());
  const [deleteTargets, setDeleteTargets] = useState<SessionSummary[] | null>(null);
  const [bulkFeedback, setBulkFeedback] = useState<string | null>(null);
  const [bulkProgress, setBulkProgress] = useState<string | null>(null);
  const [exportError, setExportError] = useState("");
  const bulkBusy = deleteSessions.isPending || bulkArchiveSessions.isPending;

  const [titleOverrides, setTitleOverrides] = useState(readSessionTitleOverrides);
  const [projects, setProjects] = useState(readWorkspaceProjects);
  const [workspaceMap, setWorkspaceMap] = useState(readSessionWorkspaceMap);
  const [pinnedSources, setPinnedSources] = useState<Set<string>>(readPinnedSources);
  const [pinnedSessionIds, setPinnedSessionIds] = useState<Set<string>>(readPinnedSessionIds);

  useEffect(
    () =>
      subscribeSessionUiStateChanges(() => {
        setTitleOverrides(readSessionTitleOverrides());
        setPinnedSessionIds(readPinnedSessionIds());
      }),
    [],
  );
  useEffect(
    () => subscribeWorkspaceChanges(() => {
      setWorkspaceMap(readSessionWorkspaceMap());
      setProjects(readWorkspaceProjects());
    }),
    [],
  );
  useEffect(
    () => subscribePinnedSourcesChange(() => setPinnedSources(readPinnedSources())),
    [],
  );

  const project = useMemo(() => projectForWorkspace(projects, workspace), [projects, workspace]);
  const sessions = useMemo(() => {
    // Project detail links with its primary folder, but counts all attached folders.
    const folders = workspace ? new Set(project?.folders ?? [workspace]) : null;
    const all = data?.sessions ?? [];
    const matching = folders
      ? all.filter((session) =>
          folders.has(
            resolveSessionWorkspaceForOwner(workspaceMap, session.id, session.cwd, ownerOf(session)),
          ),
        )
      : all;
    return matching.map((session) => {
      const overridden = resolveSessionTitleOverride(titleOverrides, session.id, ownerOf(session));
      return overridden ? { ...session, title: overridden } : session;
    });
  }, [data?.sessions, ownerOf, project, titleOverrides, workspace, workspaceMap]);

  // Counts for the scope toggle, derived from the single archived-inclusive set.
  const activeCount = useMemo(() => sessions.filter((x) => !x.archived).length, [sessions]);
  const archivedCount = useMemo(() => sessions.filter((x) => x.archived).length, [sessions]);

  // Everything below (status/source counts, filtering, grouping) operates on the
  // sessions in the current scope only.
  const scopedSessions = useMemo(
    () =>
      sessions.filter((session) =>
        archiveScope === "archived" ? !!session.archived : !session.archived,
      ),
    [archiveScope, sessions],
  );

  // NOTE: Do NOT prune global `pinnedSessionIds` against this single-profile
  // (`listProfile`) session list — pinned sessions can belong to other profiles
  // (e.g. Chief of Staff Bot Chat). Deleted sessions are explicitly unpinned in
  // `confirmDelete`, and full-scope reconciliation lives in the sidebar.

  const visualStateByKey = useMemo(() => {
    const map = new Map<string, SessionVisualState>();
    for (const session of scopedSessions) {
      map.set(rowKeyOf(session), deriveSessionVisualState(session, visualInput));
    }
    return map;
  }, [rowKeyOf, scopedSessions, visualInput]);

  // status counts (across all sessions, ignoring source/search filters)
  const statusCounts = useMemo(() => {
    const counts: Record<StatusFilter, number> = { all: 0, running: 0, done: 0, failed: 0 };
    for (const session of scopedSessions) {
      counts.all += 1;
      const visualState = visualStateByKey.get(rowKeyOf(session)) ?? deriveSessionVisualState(session, visualInput);
      const status = classifyVisualState(visualState).kind;
      counts[status] += 1;
    }
    return counts;
  }, [rowKeyOf, scopedSessions, visualInput, visualStateByKey]);

  // source counts (across sessions matching status + search, ignoring source filter)
  const sourceCounts = useMemo(() => {
    const counts = new Map<string, number>();
    const q = searchQuery.trim().toLowerCase();
    for (const session of scopedSessions) {
      const visualState = visualStateByKey.get(rowKeyOf(session)) ?? deriveSessionVisualState(session, visualInput);
      const status = classifyVisualState(visualState).kind;
      if (statusFilter !== "all" && status !== statusFilter) continue;
      if (q) {
        const haystack =
          `${session.title ?? ""} ${session.preview ?? ""} ${session.id} ${ownerOf(session)}`.toLowerCase();
        if (!haystack.includes(q)) continue;
      }
      for (const key of sessionSourceFilterKeys(session)) {
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
    }
    return counts;
  }, [ownerOf, rowKeyOf, scopedSessions, searchQuery, statusFilter, visualInput, visualStateByKey]);

  // inline sources: pinned first (sorted by count), then top remaining by count, capped to INLINE_SOURCE_LIMIT
  const inlineSourceKeys = useMemo(() => {
    const entries = Array.from(sourceCounts.entries());
    const pinnedEntries = entries
      .filter(([key]) => pinnedSources.has(key))
      .sort((a, b) => b[1] - a[1]);
    const otherEntries = entries
      .filter(([key]) => !pinnedSources.has(key))
      .sort((a, b) => b[1] - a[1]);
    const ordered = [...pinnedEntries, ...otherEntries];
    return ordered.slice(0, INLINE_SOURCE_LIMIT).map(([key]) => key);
  }, [pinnedSources, sourceCounts]);

  const overflowCount = Math.max(0, sourceCounts.size - inlineSourceKeys.length);

  // visible sessions after all filters, with day grouping
  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const matches: SessionSummary[] = [];
    for (const session of scopedSessions) {
      const visualState = visualStateByKey.get(rowKeyOf(session)) ?? deriveSessionVisualState(session, visualInput);
      const status = classifyVisualState(visualState).kind;
      if (statusFilter !== "all" && status !== statusFilter) continue;
      if (selectedSource && !sessionMatchesChannelFilter(session, selectedSource)) continue;
      if (q) {
        const haystack =
          `${session.title ?? ""} ${session.preview ?? ""} ${session.id} ${ownerOf(session)}`.toLowerCase();
        if (!haystack.includes(q)) continue;
      }
      matches.push(session);
    }
    matches.sort((a, b) => lastActivitySec(b) - lastActivitySec(a));
    return matches;
  }, [ownerOf, rowKeyOf, scopedSessions, searchQuery, selectedSource, statusFilter, visualInput, visualStateByKey]);

  const dayGroups = useMemo(() => {
    const groups = new Map<string, { label: string; sessions: SessionSummary[]; sortKey: number }>();
    for (const session of filtered) {
      const ts = lastActivitySec(session);
      const key = dayKey(ts);
      const existing = groups.get(key);
      if (existing) {
        existing.sessions.push(session);
      } else {
        groups.set(key, { label: dayLabel(ts), sessions: [session], sortKey: ts });
      }
    }
    return Array.from(groups.values()).sort((a, b) => b.sortKey - a.sortKey);
  }, [filtered]);

  const visibleSessionKeys = useMemo(
    () => dayGroups.flatMap((group) => group.sessions).map(rowKeyOf),
    [dayGroups, rowKeyOf],
  );
  const visibleSessionKeySet = useMemo(() => new Set(visibleSessionKeys), [visibleSessionKeys]);
  const selectionAnchorKeyRef = useRef<string | null>(null);
  const selectedSessions = useMemo(
    () => filtered.filter((session) => selectedSessionKeys.has(rowKeyOf(session))),
    [filtered, rowKeyOf, selectedSessionKeys],
  );
  const allVisibleSelected = visibleSessionKeys.length > 0 && visibleSessionKeys.every((key) => selectedSessionKeys.has(key));

  useEffect(() => {
    selectionAnchorKeyRef.current = null;
  }, [archiveScope, listProfile, workspace]);

  useEffect(() => {
    if (!bulkMode) return;
    if (selectionAnchorKeyRef.current && !visibleSessionKeySet.has(selectionAnchorKeyRef.current)) {
      selectionAnchorKeyRef.current = null;
    }
    setSelectedSessionKeys((prev) => {
      const next = new Set(Array.from(prev).filter((key) => visibleSessionKeySet.has(key)));
      return next.size === prev.size ? prev : next;
    });
  }, [bulkMode, visibleSessionKeySet]);

  const onTogglePinSource = useCallback((key: string) => {
    setPinnedSources(togglePinnedSource(key));
  }, []);

  const onTogglePinSession = useCallback((sessionId: string, owner?: string) => {
    setPinnedSessionIds(togglePinnedSession(sessionId, owner));
  }, []);

  const toggleSelectedSession = useCallback(
    (sessionKey: string, checked: boolean, shiftKey = false) => {
      const anchorKey = selectionAnchorKeyRef.current;
      setSelectedSessionKeys((prev) =>
        applyScopedRangeSelection(prev, visibleSessionKeys, anchorKey, sessionKey, checked, shiftKey),
      );
      selectionAnchorKeyRef.current = sessionKey;
    },
    [visibleSessionKeys],
  );

  const clearSelectedSessions = useCallback(() => {
    selectionAnchorKeyRef.current = null;
    setSelectedSessionKeys(new Set());
  }, []);
  const selectVisibleSessions = useCallback(() => setSelectedSessionKeys(new Set(visibleSessionKeys)), [visibleSessionKeys]);

  const startBulkMode = useCallback(() => {
    setOpenMenuKey(null);
    setBulkFeedback(null);
    setBulkProgress(null);
    selectionAnchorKeyRef.current = null;
    setSelectedSessionKeys(new Set());
    setBulkMode(true);
  }, []);

  const stopBulkMode = useCallback(() => {
    if (bulkBusy) return;
    setBulkMode(false);
    selectionAnchorKeyRef.current = null;
    setSelectedSessionKeys(new Set());
    setBulkFeedback(null);
    setBulkProgress(null);
  }, [bulkBusy]);

  const activeSessionId = useAtomValue(activeSessionIdAtom);
  const setActiveSessionId = useSetAtom(activeSessionIdAtom);
  const queryClient = useQueryClient();
  const hoverTimerRef = useRef<number | null>(null);
  useEffect(() => () => {
    if (hoverTimerRef.current !== null) window.clearTimeout(hoverTimerRef.current);
  }, []);
  const cancelHoverSession = useCallback(() => {
    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
  }, []);
  const hoverSession = useCallback(
    (session: SessionSummary) => {
      cancelHoverSession();
      const profile = ownerOf(session);
      const id = session.id;
      hoverTimerRef.current = window.setTimeout(() => {
        hoverTimerRef.current = null;
        prefetchSessionMessages(queryClient, profile, id);
      }, 120);
    },
    [cancelHoverSession, ownerOf, queryClient],
  );
  const goSession = useCallback(
    (session: SessionSummary, shiftKey = false) => {
      const key = rowKeyOf(session);
      if (bulkMode) {
        toggleSelectedSession(key, !selectedSessionKeys.has(key), shiftKey);
        return;
      }
      const owner = ownerOf(session);
      if (isSessionUnread(session)) {
        void markSessionRead(queryClient, { id: session.id, profile: owner });
      }
      // Atom is the source of truth (#53). Set synchronously *before*
      // navigate so any async work that mounts as part of the detail
      // route reads the post-click value, not the previous one.
      setActiveSessionId(session.id);
      navigate(sessionRoute(session.id, owner));
    },
    [bulkMode, navigate, ownerOf, queryClient, rowKeyOf, selectedSessionKeys, setActiveSessionId, toggleSelectedSession],
  );

  const startRename = useCallback((session: SessionSummary) => {
    setOpenMenuKey(null);
    setRenamingSession(session);
    setRenameValue((session.title || session.preview || session.id).replace(/\s+/g, " ").trim());
    setRenameError("");
  }, []);

  const closeRename = useCallback(() => {
    setRenamingSession(null);
    setRenameValue("");
    setRenameError("");
  }, []);

  const submitRename = useCallback(async () => {
    const session = renamingSession;
    if (!session) return;
    const title = renameValue.trim();
    if (!title) {
      setRenameError("请输入对话名称");
      return;
    }
    setRenameSaving(true);
    setRenameError("");
    try {
      // 和删除一样用这一行的档案：同一个 id 可能在几个档案里（导入备份）。
      await renameSession(session.id, title, { setSessionTitle, resumeSession }, ownerOf(session));
      closeRename();
    } catch (error) {
      setRenameError(formatOperationError(error, "重命名对话"));
    } finally {
      setRenameSaving(false);
    }
  }, [closeRename, ownerOf, renameValue, renamingSession, resumeSession, setSessionTitle]);

  const handleArchive = useCallback(
    (session: SessionSummary) => {
      setOpenMenuKey(null);
      const owner = ownerOf(session);
      archiveSession.mutate({ id: session.id, profile: owner, cacheProfile: isAllProfiles ? owner : listProfile });
    },
    [archiveSession, isAllProfiles, listProfile, ownerOf],
  );

  const handleExport = useCallback(
    async (session: SessionSummary) => {
      setOpenMenuKey(null);
      setExportError("");
      try {
        await exportSessionJson(session.id, ownerOf(session));
      } catch (error) {
        setExportError(formatOperationError(error, "导出对话"));
      }
    },
    [ownerOf],
  );

  const handleUnarchive = useCallback(
    (session: SessionSummary) => {
      setOpenMenuKey(null);
      const owner = ownerOf(session);
      unarchiveSession.mutate({ id: session.id, profile: owner, cacheProfile: isAllProfiles ? owner : listProfile });
    },
    [isAllProfiles, listProfile, ownerOf, unarchiveSession],
  );

  const handleBulkArchiveAction = useCallback(
    async (archived: boolean) => {
      if (selectedSessions.length === 0 || bulkBusy) return;
      const targets = selectedSessions.map((session) => ({ id: session.id, profile: ownerOf(session) }));
      const actionVerb = archived ? "归档" : "取消归档";
      setBulkFeedback(null);
      setBulkProgress(`正在${actionVerb} 0/${targets.length}…`);
      let result: ArchiveSessionsResult;
      try {
        result = await bulkArchiveSessions.mutateAsync({
          targets,
          archived,
          onProgress: (completed, total) => setBulkProgress(`正在${actionVerb} ${completed}/${total}…`),
        });
      } catch (error) {
        setBulkProgress(null);
        setBulkFeedback(`批量${actionVerb}失败：${describeSessionMutationError(error)}`);
        return;
      }
      setBulkProgress(null);
      if (result.fence && !isConnectionFenceValid(result.fence)) {
        setBulkMode(false);
        setSelectedSessionKeys(new Set());
        return;
      }
      const succeededKeys = result.succeededTargets.map((item) => item.key);
      if (succeededKeys.length > 0) {
        setSelectedSessionKeys((prev) => {
          const next = new Set(prev);
          for (const key of succeededKeys) next.delete(key);
          return next;
        });
      }
      const failure = describeArchiveFailure(result);
      if (failure) {
        const failedKeys = new Set(result.failed.map((item) => item.key));
        setSelectedSessionKeys(failedKeys);
        setBulkFeedback(failure);
        return;
      }
      setBulkFeedback(null);
      setBulkMode(false);
      setSelectedSessionKeys(new Set());
    },
    [bulkArchiveSessions, bulkBusy, ownerOf, selectedSessions],
  );

  const openDeleteDialog = useCallback((targets: SessionSummary[]) => {
    const uniqueTargets = Array.from(new Map(targets.map((session) => [rowKeyOf(session), session])).values());
    if (uniqueTargets.length === 0) return;
    setOpenMenuKey(null);
    setBulkFeedback(null);
    setDeleteTargets(uniqueTargets);
  }, [rowKeyOf]);

  const closeDeleteDialog = useCallback(() => {
    if (deleteSessions.isPending) return;
    setDeleteTargets(null);
    // 批量模式下失败原因留在批量栏里；单条删除关掉对话框就不再需要它。
    if (!bulkMode) setBulkFeedback(null);
  }, [bulkMode, deleteSessions.isPending]);

  const confirmDelete = useCallback(async () => {
    if (!deleteTargets?.length) return;
    // 连档案一起给：同一个 id 可能在几个档案里（导入备份），删的是列表里这一行。
    const targets = deleteTargets.map((session) => ({ id: session.id, profile: ownerOf(session) }));
    setBulkFeedback(null);
    let result: DeleteSessionsResult;
    try {
      result = await deleteSessions.mutateAsync(targets);
    } catch (error) {
      setBulkFeedback(`删除失败：${describeSessionMutationError(error)}`);
      return;
    }
    if (result.fence && !isConnectionFenceValid(result.fence)) {
      setDeleteTargets(null);
      setBulkMode(false);
      setSelectedSessionKeys(new Set());
      return;
    }
    const succeededKeys = result.succeededTargets.map((item) => item.key);
    if (succeededKeys.length > 0) {
      setPinnedSessionIds(unpinScopedSessions(result.succeededTargets));
      setSelectedSessionKeys((prev) => {
        const next = new Set(prev);
        for (const key of succeededKeys) next.delete(key);
        return next;
      });
      // Only clear activeSessionId when the deleted target matches the active profile (P1-2).
      if (
        result.succeededTargets.some(
          (target) =>
            (target.profile?.trim() || activeProfile) === activeProfile &&
            sessionIdMatches(activeSessionId, target.id),
        )
      ) {
        setActiveSessionId(null);
      }
    }
    const failure = describeDeleteFailure(result);
    if (failure) {
      // 以前这里只把原因写进批量栏，单条删除时批量栏不显示，用户什么也看不到（F-01）。
      // 现在对话框不关，只留下失败的对话，原因显示在对话框里，可以直接重试。
      const failedKeys = new Set(
        result.failed.map((item) => item.key ?? scopedSessionKey({ id: item.id, profile: item.profile })),
      );
      setBulkFeedback(failure);
      setDeleteTargets(deleteTargets.filter((session) => failedKeys.has(rowKeyOf(session))));
      return;
    }
    setBulkFeedback(null);
    setBulkMode(false);
    setSelectedSessionKeys(new Set());
    setDeleteTargets(null);
  }, [activeSessionId, deleteSessions, deleteTargets, ownerOf, rowKeyOf, sessions, setActiveSessionId]);

  const totalTokens = useMemo(
    () =>
      filtered.reduce(
        (sum, session) => sum + (session.input_tokens ?? 0) + (session.output_tokens ?? 0),
        0,
      ),
    [filtered],
  );

  const hasAnySession = activeCount + archivedCount > 0;
  const showEmptyZeroState = !isLoading && !isError && !hasAnySession && !workspace;

  return (
    <main className={s.page}>
      <TopBar
        title="对话历史"
        sub={
          isLoading
            ? "加载中…"
            : showEmptyZeroState
              ? "0 个对话"
              : `${filtered.length} / ${scopedSessions.length} 个对话`
        }
      />

      <div className={s.filters}>
        <div className={s.filtersRow}>
          <div className={s.seg} role="tablist" aria-label="状态筛选">
            {(Object.keys(STATUS_LABELS) as StatusFilter[]).map((key) => {
              const statusIcon = STATUS_FILTER_ICON[key];
              return (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={statusFilter === key}
                  className={s.segItem}
                  data-active={statusFilter === key ? "true" : undefined}
                  onClick={() => setStatusFilter(key)}
                >
                  {statusIcon ? (
                    <SessionStatusIcon
                      status={statusIcon}
                      decorative
                      className={s.segStatusIcon}
                    />
                  ) : null}
                  {STATUS_LABELS[key]}
                  <span className={s.segCount}>{statusCounts[key]}</span>
                </button>
              );
            })}
          </div>

          {sourceCounts.size > 1 ? (
            <div className={s.segAnchor}>
              <div className={s.seg} role="radiogroup" aria-label="来源筛选">
                <button
                  type="button"
                  role="radio"
                  aria-checked={selectedSource === null}
                  className={s.segItem}
                  data-active={selectedSource === null ? "true" : undefined}
                  onClick={() => setSelectedSource(null)}
                >
                  全部
                </button>
                {inlineSourceKeys.map((key) => {
                  const meta = getSourceMeta(key);
                  const active = selectedSource === key;
                  return (
                    <button
                      key={key}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      className={s.segItem}
                      data-active={active ? "true" : undefined}
                      onClick={() => setSelectedSource(active ? null : key)}
                    >
                      {meta.label}
                      <span className={s.segCount}>{sourceCounts.get(key) ?? 0}</span>
                    </button>
                  );
                })}
                {overflowCount > 0 ? (
                  <Popover.Root open={popoverOpen} onOpenChange={setPopoverOpen}>
                    <Popover.Trigger asChild>
                      <button
                        type="button"
                        className={s.segItem}
                        data-active={popoverOpen ? "true" : undefined}
                      >
                        更多
                        <span className={s.segBadge}>+{overflowCount}</span>
                        <CtrlChevronDownIcon size={12} className={popoverOpen ? s.chevOpen : undefined} />
                      </button>
                    </Popover.Trigger>
                    <SourcePopover
                      selected={selectedSource}
                      pinned={pinnedSources}
                      counts={sourceCounts}
                      onSelect={setSelectedSource}
                      onTogglePin={onTogglePinSource}
                      onClose={() => setPopoverOpen(false)}
                    />
                  </Popover.Root>
                ) : null}
              </div>
            </div>
          ) : null}
        </div>

        {/* 第二行：活跃/归档范围切换 + 档案筛选 */}
        <div className={s.filtersRow}>
          <div className={s.seg} role="tablist" aria-label="归档筛选">
            <button
              type="button"
              role="tab"
              aria-selected={archiveScope === "active"}
              className={s.segItem}
              data-active={archiveScope === "active" ? "true" : undefined}
              onClick={() => setArchiveScope("active")}
            >
              未归档
              <span className={s.segCount}>{activeCount}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={archiveScope === "archived"}
              className={s.segItem}
              data-active={archiveScope === "archived" ? "true" : undefined}
              onClick={() => setArchiveScope("archived")}
            >
              <ChatArchiveIcon size={12} />
              已归档
              <span className={s.segCount}>{archivedCount}</span>
            </button>
          </div>
          {workspace && (
            <Button
              size="sm"
              variant="outline"
              title={workspace}
              onClick={() => {
                const next = new URLSearchParams(searchParams);
                next.delete("workspace");
                setSearchParams(next, { replace: true });
              }}
            >
              {project?.name ?? workspaceNameFromPath(workspace)} · 清除工作区筛选
            </Button>
          )}
          {canPickProfile ? (
            <div className={s.seg} role="tablist" aria-label="档案筛选">
              <button
                type="button"
                role="tab"
                aria-selected={isAllProfiles}
                className={s.segItem}
                data-active={isAllProfiles ? "true" : undefined}
                title="查看全部档案的对话历史"
                onClick={() => selectListProfile(ALL_PROFILES_SCOPE)}
              >
                全部档案
              </button>
              {profileNames.map((name) => {
                const display = profileDisplay.resolve(name);
                const formatted = profileDisplay.format(name);
                return (
                  <button
                    key={name}
                    type="button"
                    role="tab"
                    aria-selected={!isAllProfiles && listProfile === name}
                    className={s.segItem}
                    data-active={!isAllProfiles && listProfile === name ? "true" : undefined}
                    data-profile-slug={name}
                    title={name === activeProfile ? `当前档案 ${formatted}` : `档案 ${formatted} 的对话`}
                    onClick={() => selectListProfile(name === activeProfile ? null : name)}
                  >
                    {display.label}
                  </button>
                );
              })}
            </div>
          ) : null}
        </div>

        {/* 第三行：独立搜索栏与批量操作，与上方两组胶囊筛选区明确分层 */}
        <div className={s.searchRow} data-testid="history-search-row">
          <div className={s.searchBox}>
            <ChatSearchIcon size={12} />
            <input
              type="search"
              placeholder="搜索标题或会话 ID…"
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
            />
          </div>
          <div className={s.filtersActions}>
            <Button
              variant="outline"
              size="sm"
              leadingIcon={<ChatDeleteIcon size={12} />}
              onClick={startBulkMode}
              disabled={bulkMode || bulkBusy || filtered.length === 0}
            >
              批量操作
            </Button>
          </div>
        </div>
      </div>

      {bulkMode ? (
        <HistoryBulkBar
          archiveScope={archiveScope}
          selectedCount={selectedSessionKeys.size}
          visibleCount={filtered.length}
          allVisibleSelected={allVisibleSelected}
          busy={bulkBusy}
          progressLabel={bulkProgress}
          feedback={bulkFeedback}
          onSelectVisible={selectVisibleSessions}
          onClear={clearSelectedSessions}
          onBulkArchive={() => void handleBulkArchiveAction(true)}
          onBulkUnarchive={() => void handleBulkArchiveAction(false)}
          onBulkDelete={() => openDeleteDialog(selectedSessions)}
          onExit={stopBulkMode}
        />
      ) : null}

      <div className={s.scroll}>
        {isError ? (
          <div className={s.errorState}>对话列表加载失败，请检查内核是否在运行。</div>
        ) : isLoading ? (
          <LoadingState variant="page" label="正在加载对话…" />
        ) : showEmptyZeroState ? (
          <div className={s.zeroEmptyWrap}>
            <EmptyState
              icon={<NavHistoryIcon size={24} />}
              title={
                canPickProfile && !isAllProfiles && listProfile !== activeProfile
                  ? `档案「${profileDisplay.resolve(listProfile).label}」还没有对话`
                  : "还没有对话"
              }
              description={
                canPickProfile && !isAllProfiles && listProfile !== activeProfile
                  ? `可在上方继续切换其他档案，或返回当前档案「${profileDisplay.resolve(activeProfile).label}」查看对话历史。`
                  : "开始一次新对话后，历史记录会按时间归档在这里，支持按状态、来源和关键词快速检索。"
              }
              actions={
                <>
                  {canPickProfile && !isAllProfiles && listProfile !== activeProfile ? (
                    <Button variant="outline" onClick={() => selectListProfile(null)}>
                      返回「{profileDisplay.resolve(activeProfile).label}」
                    </Button>
                  ) : null}
                  <Button variant="solid" tone="accent" onClick={() => navigate("/")}>
                    新建对话
                  </Button>
                </>
              }
            />
          </div>
        ) : dayGroups.length === 0 ? (
          <div className={s.emptyState}>
            {!workspace && scopedSessions.length === 0
              ? archiveScope === "archived"
                ? "没有已归档的对话"
                : "还没有对话"
              : "没有符合筛选条件的对话"}
          </div>
        ) : (
          dayGroups.map((group, groupIdx) => (
              <section key={group.label + group.sortKey} className={s.dayGroup}>
                <div className={s.dayHead}>
                  <span className={s.dayLabel}>{group.label}</span>
                  <span className={s.dayCount}>{group.sessions.length} 个对话</span>
                </div>

                {groupIdx === 0 ? (
                  <div className={s.colHead} data-bulk={bulkMode ? "true" : undefined} aria-hidden="true">
                    {bulkMode ? <span /> : null}
                    <span>标题</span>
                    <span>来源</span>
                    <span>模型</span>
                    <span className={s.colWorkspace}>工作区</span>
                    <span>更新</span>
                    <span />
                  </div>
                ) : null}

                {group.sessions.map((session) => {
                  const rowKey = rowKeyOf(session);
                  const owner = ownerOf(session);
                  const visualState =
                    visualStateByKey.get(rowKey) ??
                    deriveSessionVisualState(session, visualInput);
                  const live = isSessionActiveStatus(visualState.status);
                  const status = classifyVisualState(visualState);
                  const workspacePath = resolveSessionWorkspaceForOwner(
                    workspaceMap,
                    session.id,
                    session.cwd,
                    owner,
                  );
                  const workspaceName = workspacePath ? workspaceNameFromPath(workspacePath) : "";
                  const ts = lastActivitySec(session);
                  const updatedDisplay =
                    isToday(ts) && visualState.status === "running"
                      ? `${timeOfDay(ts)} 启动`
                      : isToday(ts)
                        ? timeOfDay(ts)
                        : relativeTime(ts);
                  return (
                    <HistorySessionRow
                      key={rowKey}
                      session={session}
                      rowKey={rowKey}
                      owner={owner}
                      ownerLabel={isAllProfiles ? profileDisplay.resolve(owner).label : undefined}
                      visualState={visualState}
                      statusKind={status.kind}
                      bulkMode={bulkMode}
                      bulkBusy={bulkBusy}
                      selected={selectedSessionKeys.has(rowKey)}
                      pinned={isSessionPinned(session.id, owner, pinnedSessionIds)}
                      unread={isSessionUnread(session)}
                      live={live}
                      menuOpen={!(live || bulkBusy) && openMenuKey === rowKey}
                      branching={sessionBranch.branchingSessionId === session.id}
                      archivedScope={archiveScope === "archived"}
                      workspacePath={workspacePath}
                      workspaceName={workspaceName}
                      updatedDisplay={updatedDisplay}
                      onSelect={goSession}
                      onToggleSelected={toggleSelectedSession}
                      onHover={hoverSession}
                      onLeave={cancelHoverSession}
                      onOpenMenu={setOpenMenuKey}
                      onCloseMenu={() => setOpenMenuKey(null)}
                      onTogglePin={onTogglePinSession}
                      onRename={startRename}
                      onBranch={(row) => void sessionBranch.branchSession(row)}
                      onExport={(row) => void handleExport(row)}
                      onArchive={handleArchive}
                      onUnarchive={handleUnarchive}
                      onDelete={(row) => openDeleteDialog([row])}
                    />
                  );
                })}
              </section>
          ))
        )}
      </div>

      {!showEmptyZeroState ? (
        <div className={s.foot}>
          <span>
            共 {filtered.length} 个对话 · {formatTokens(totalTokens)} Token
          </span>
          {data && data.total > data.sessions.length ? (
            <span className={s.footNote}>显示前 {data.sessions.length} 条，共 {data.total} 条</span>
          ) : null}
        </div>
      ) : null}

      {renamingSession ? (
        <SessionRenameModal
          value={renameValue}
          saving={renameSaving}
          error={renameError}
          onChange={(next) => {
            setRenameValue(next);
            if (renameError) setRenameError("");
          }}
          onClose={closeRename}
          onSubmit={submitRename}
        />
      ) : null}

      {deleteTargets ? (
        <SessionDeleteModal
          sessions={deleteTargets}
          deleting={deleteSessions.isPending}
          error={bulkFeedback}
          onClose={closeDeleteDialog}
          onConfirm={confirmDelete}
        />
      ) : null}

      {exportError ? (
        <SessionExportErrorModal error={exportError} onClose={() => setExportError("")} />
      ) : null}

      {sessionBranch.error ? (
        <SessionBranchErrorModal
          error={sessionBranch.error}
          onClose={sessionBranch.clearError}
        />
      ) : null}
    </main>
  );
}
