import { useCallback, useEffect, useMemo, useState } from "react";
import { useAtomValue, useSetAtom } from "jotai";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { Button, EmptyState, LoadingState, Popover } from "@hermes/shared-ui";
import {
  ChatArchiveIcon,
  ChatDeleteIcon,
  ChatMoreIcon,
  ChatPinIcon,
  ChatPinOffIcon,
  ChatSearchIcon,
  CtrlChevronDownIcon,
  NavHistoryIcon,
} from "@hermes/icons";
import type { SessionSummary } from "@hermes/protocol";
import { cliDelegationsBySessionAtom } from "@/stores/cli-delegations";
import { subagentsBySessionAtom } from "@/stores/subagents";
import { activeSessionIdAtom } from "@/stores/ui";
import { useActiveProfileName, useProfiles } from "@/hooks/use-profiles";
import { runtime } from "@/lib/runtime";
import { sessionRoute } from "@/lib/session-profile";
import {
  prefetchSessionMessages,
  useArchiveSession,
  useDeleteSessions,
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
} from "@/lib/session-activity";
import { SessionStatusIcon } from "@/components/session-status-icon";
import { sessionDisplayTitle } from "@/lib/session-title";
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
  readPinnedSessionIds,
  readSessionTitleOverrides,
  subscribeSessionUiStateChanges,
  togglePinnedSession,
  unpinSessions,
} from "@/lib/session-ui-state";
import {
  normalizeWorkspacePath,
  readSessionWorkspaceMap,
  subscribeWorkspaceChanges,
  workspaceNameFromPath,
} from "@/lib/workspaces";
import { getSourceMeta, groupSourcesByCategory, type SourceMeta } from "@/lib/source-meta";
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
  SessionRowMenu,
} from "@/components/session-actions";
import { TopBar, TopBarActionButton } from "@/components/top-bar/top-bar";
import s from "./history.module.css";

const PAGE_SIZE = 200;
const INLINE_SOURCE_LIMIT = 4;

type StatusFilter = "all" | "running" | "done" | "failed";

const STATUS_LABELS: Record<StatusFilter, string> = {
  all: "全部",
  running: "运行中",
  done: "已完成",
  failed: "失败",
};

// Archive scope partitions the list orthogonally to status: "active" is the
// default (archived sessions hidden, matching the rest of the app); "archived"
// shows only the sessions the user has tucked away, with restore actions.
type ArchiveScope = "active" | "archived";

function shortId(id: string): string {
  return id.slice(-6);
}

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

interface SourcePopoverProps {
  selected: string | null;
  pinned: Set<string>;
  counts: Map<string, number>;
  onSelect: (key: string | null) => void;
  onTogglePin: (key: string) => void;
  onClose: () => void;
}

function SourcePopover({
  selected,
  pinned,
  counts,
  onSelect,
  onTogglePin,
  onClose,
}: SourcePopoverProps) {
  const [query, setQuery] = useState("");

  const groups = useMemo(() => {
    const sources = Array.from(counts.entries()).map(([key, count]) => ({ key, count }));
    return groupSourcesByCategory(sources);
  }, [counts]);

  const filteredGroups = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return groups;
    return groups
      .map((g) => ({
        ...g,
        items: g.items.filter(
          (item) =>
            item.label.toLowerCase().includes(q) || item.key.toLowerCase().includes(q),
        ),
      }))
      .filter((g) => g.items.length > 0);
  }, [groups, query]);

  return (
    <Popover.Portal>
      <Popover.Content
        className={s.popover}
        align="start"
        side="bottom"
        role="dialog"
        aria-label="来源筛选"
      >
        <div className={s.popHead}>
          <ChatSearchIcon size={12} />
          <input
            className={s.popSearch}
            placeholder="搜索来源…"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            autoFocus
          />
        </div>
        <div className={s.popBody}>
          {filteredGroups.length === 0 ? (
            <div className={s.popEmpty}>未找到来源</div>
          ) : (
            filteredGroups.map((group) => (
              <div key={group.group} className={s.popGroup}>
                <div className={s.popGroupLabel}>
                  {group.label} · {group.items.length}
                </div>
                {group.items.map((item) => {
                  const isSelected = selected === item.key;
                  const pinnedHere = pinned.has(item.key);
                  return (
                    <div
                      key={item.key}
                      className={s.popRow}
                      data-checked={isSelected ? "true" : undefined}
                      role="option"
                      aria-selected={isSelected}
                      onClick={() => {
                        onSelect(item.key);
                        onClose();
                      }}
                    >
                      <span className={s.popName}>{item.label}</span>
                      <button
                        type="button"
                        className={s.popPin}
                        data-pinned={pinnedHere ? "true" : undefined}
                        onClick={(event) => {
                          event.stopPropagation();
                          onTogglePin(item.key);
                        }}
                        aria-label={pinnedHere ? "取消置顶" : "置顶"}
                        title={pinnedHere ? "取消置顶" : "置顶"}
                      >
                        {pinnedHere ? <ChatPinIcon size={12} /> : <ChatPinOffIcon size={12} />}
                      </button>
                      <span className={s.popCount}>{counts.get(item.key) ?? 0}</span>
                    </div>
                  );
                })}
              </div>
            ))
          )}
        </div>
        <div className={s.popFoot}>
          <button
            type="button"
            className={s.popLink}
            onClick={() => {
              onSelect(null);
              onClose();
            }}
          >
            全部来源
          </button>
          <span className={s.popFootMeta}>
            {selected ? getSourceMeta(selected).label : "未选择"}
          </span>
        </div>
      </Popover.Content>
    </Popover.Portal>
  );
}

export function HistoryRoute() {
  const navigate = useNavigate();
  const summaryBySession = useAtomValue(chatSessionSummaryMapAtom);
  const subagentsBySession = useAtomValue(subagentsBySessionAtom);
  const cliDelegationsBySession = useAtomValue(cliDelegationsBySessionAtom);
  const visualInput = useMemo(
    () => ({ summaryBySession, subagentsBySession, cliDelegationsBySession }),
    [cliDelegationsBySession, subagentsBySession, summaryBySession],
  );
  // Always fetch with archived sessions included (annotated `archived: true` by
  // the Rust proxy) so both scopes share one query and their counts are always
  // known; we split client-side by `archived`. The sidebar keeps the default
  // active-only query, so archived sessions never leak there.
  // 看哪个档案的对话：默认当前档案；有多个档案时可以切换着看，不用切换当前档案。
  const activeProfile = useActiveProfileName();
  const profilesQuery = useProfiles();
  const profileNames = useMemo(
    () => (profilesQuery.data ?? []).map((profile) => profile.name).filter(Boolean),
    [profilesQuery.data],
  );
  const [pickedListProfile, setPickedListProfile] = useState<string | null>(null);
  const canPickProfile = runtime.isManaged() && profileNames.length > 1;
  const listProfile = canPickProfile && pickedListProfile && profileNames.includes(pickedListProfile)
    ? pickedListProfile
    : activeProfile;
  const { data, isLoading, isError } = useSessions(PAGE_SIZE, 0, { includeArchived: true, profile: listProfile });
  const archiveSession = useArchiveSession();
  const unarchiveSession = useUnarchiveSession();
  const deleteSessions = useDeleteSessions();
  const { setSessionTitle, resumeSession } = useGateway();
  const sessionBranch = useSessionBranch();

  const [archiveScope, setArchiveScope] = useState<ArchiveScope>("active");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [selectedSource, setSelectedSource] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const [renamingSession, setRenamingSession] = useState<SessionSummary | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [renameError, setRenameError] = useState("");
  const [renameSaving, setRenameSaving] = useState(false);
  const [bulkDeleteMode, setBulkDeleteMode] = useState(false);
  const [selectedSessionIds, setSelectedSessionIds] = useState<Set<string>>(() => new Set());
  const [deleteTargets, setDeleteTargets] = useState<SessionSummary[] | null>(null);
  const [deleteFeedback, setDeleteFeedback] = useState<string | null>(null);
  const [exportError, setExportError] = useState("");

  const [titleOverrides, setTitleOverrides] = useState(readSessionTitleOverrides);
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
    () => subscribeWorkspaceChanges(() => setWorkspaceMap(readSessionWorkspaceMap())),
    [],
  );
  useEffect(
    () => subscribePinnedSourcesChange(() => setPinnedSources(readPinnedSources())),
    [],
  );

  const sessions = useMemo(
    () =>
      (data?.sessions ?? []).map((session) => {
        const overridden = titleOverrides[session.id];
        return overridden ? { ...session, title: overridden } : session;
      }),
    [data?.sessions, titleOverrides],
  );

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

  useEffect(() => {
    if (!data || data.total > sessions.length || pinnedSessionIds.size === 0) return;
    const liveIds = new Set(sessions.map((session) => session.id));
    const staleIds = Array.from(pinnedSessionIds).filter((id) => !liveIds.has(id));
    if (staleIds.length > 0) setPinnedSessionIds(unpinSessions(staleIds));
  }, [data, pinnedSessionIds, sessions]);

  const visualStateById = useMemo(() => {
    const map = new Map<string, SessionVisualState>();
    for (const session of scopedSessions) {
      map.set(session.id, deriveSessionVisualState(session, visualInput));
    }
    return map;
  }, [scopedSessions, visualInput]);

  // status counts (across all sessions, ignoring source/search filters)
  const statusCounts = useMemo(() => {
    const counts: Record<StatusFilter, number> = { all: 0, running: 0, done: 0, failed: 0 };
    for (const session of scopedSessions) {
      counts.all += 1;
      const visualState = visualStateById.get(session.id) ?? deriveSessionVisualState(session, visualInput);
      const status = classifyVisualState(visualState).kind;
      counts[status] += 1;
    }
    return counts;
  }, [scopedSessions, visualInput, visualStateById]);

  // source counts (across sessions matching status + search, ignoring source filter)
  const sourceCounts = useMemo(() => {
    const counts = new Map<string, number>();
    const q = searchQuery.trim().toLowerCase();
    for (const session of scopedSessions) {
      const visualState = visualStateById.get(session.id) ?? deriveSessionVisualState(session, visualInput);
      const status = classifyVisualState(visualState).kind;
      if (statusFilter !== "all" && status !== statusFilter) continue;
      if (q) {
        const haystack =
          `${session.title ?? ""} ${session.preview ?? ""} ${session.id}`.toLowerCase();
        if (!haystack.includes(q)) continue;
      }
      const key = getSourceMeta(session.source).key;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return counts;
  }, [scopedSessions, searchQuery, statusFilter, visualInput, visualStateById]);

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
      const visualState = visualStateById.get(session.id) ?? deriveSessionVisualState(session, visualInput);
      const status = classifyVisualState(visualState).kind;
      if (statusFilter !== "all" && status !== statusFilter) continue;
      if (selectedSource) {
        const sourceKey = getSourceMeta(session.source).key;
        if (sourceKey !== selectedSource) continue;
      }
      if (q) {
        const haystack =
          `${session.title ?? ""} ${session.preview ?? ""} ${session.id}`.toLowerCase();
        if (!haystack.includes(q)) continue;
      }
      matches.push(session);
    }
    matches.sort((a, b) => lastActivitySec(b) - lastActivitySec(a));
    return matches;
  }, [scopedSessions, searchQuery, selectedSource, statusFilter, visualInput, visualStateById]);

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

  const visibleSessionIds = useMemo(() => filtered.map((session) => session.id), [filtered]);
  const visibleSessionIdSet = useMemo(() => new Set(visibleSessionIds), [visibleSessionIds]);
  const selectedSessions = useMemo(
    () => filtered.filter((session) => selectedSessionIds.has(session.id)),
    [filtered, selectedSessionIds],
  );
  const allVisibleSelected = visibleSessionIds.length > 0 && visibleSessionIds.every((id) => selectedSessionIds.has(id));

  useEffect(() => {
    if (!bulkDeleteMode) return;
    setSelectedSessionIds((prev) => {
      const next = new Set(Array.from(prev).filter((id) => visibleSessionIdSet.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [bulkDeleteMode, visibleSessionIdSet]);

  const onTogglePinSource = useCallback((key: string) => {
    setPinnedSources(togglePinnedSource(key));
  }, []);

  const onTogglePinSession = useCallback((sessionId: string) => {
    setPinnedSessionIds(togglePinnedSession(sessionId));
  }, []);

  const toggleSelectedSession = useCallback((sessionId: string, checked: boolean) => {
    setSelectedSessionIds((prev) => {
      const next = new Set(prev);
      if (checked) next.add(sessionId);
      else next.delete(sessionId);
      return next;
    });
  }, []);

  const clearSelectedSessions = useCallback(() => {
    setSelectedSessionIds(new Set());
  }, []);

  const selectVisibleSessions = useCallback(() => {
    setSelectedSessionIds(new Set(visibleSessionIds));
  }, [visibleSessionIds]);

  const startBulkDeleteMode = useCallback(() => {
    setOpenMenuId(null);
    setDeleteFeedback(null);
    setSelectedSessionIds(new Set());
    setBulkDeleteMode(true);
  }, []);

  const stopBulkDeleteMode = useCallback(() => {
    if (deleteSessions.isPending) return;
    setBulkDeleteMode(false);
    setSelectedSessionIds(new Set());
    setDeleteFeedback(null);
  }, [deleteSessions.isPending]);

  const activeSessionId = useAtomValue(activeSessionIdAtom);
  const setActiveSessionId = useSetAtom(activeSessionIdAtom);
  const queryClient = useQueryClient();
  const hoverSession = useCallback(
    (session: SessionSummary) => {
      prefetchSessionMessages(queryClient, session.profile ?? listProfile, session.id);
    },
    [listProfile, queryClient],
  );
  const goSession = useCallback(
    (session: SessionSummary) => {
      if (bulkDeleteMode) {
        toggleSelectedSession(session.id, !selectedSessionIds.has(session.id));
        return;
      }
      // Atom is the source of truth (#53). Set synchronously *before*
      // navigate so any async work that mounts as part of the detail
      // route reads the post-click value, not the previous one.
      setActiveSessionId(session.id);
      navigate(sessionRoute(session.id, session.profile ?? listProfile));
    },
    [bulkDeleteMode, listProfile, navigate, selectedSessionIds, setActiveSessionId, toggleSelectedSession],
  );

  const startRename = useCallback((session: SessionSummary) => {
    setOpenMenuId(null);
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
      await renameSession(session.id, title, { setSessionTitle, resumeSession }, session.profile ?? listProfile);
      closeRename();
    } catch (error) {
      setRenameError(error instanceof Error ? error.message : "重命名失败");
    } finally {
      setRenameSaving(false);
    }
  }, [closeRename, listProfile, renameValue, renamingSession, resumeSession, setSessionTitle]);

  const handleArchive = useCallback(
    (session: SessionSummary) => {
      setOpenMenuId(null);
      archiveSession.mutate(session.id);
    },
    [archiveSession],
  );

  const handleExport = useCallback(
    async (session: SessionSummary) => {
      setOpenMenuId(null);
      setExportError("");
      try {
        await exportSessionJson(session.id, session.profile ?? activeProfile);
      } catch (error) {
        setExportError(error instanceof Error ? error.message : "导出对话失败");
      }
    },
    [activeProfile],
  );

  const handleUnarchive = useCallback(
    (session: SessionSummary) => {
      setOpenMenuId(null);
      unarchiveSession.mutate(session.id);
    },
    [unarchiveSession],
  );

  const openDeleteDialog = useCallback((targets: SessionSummary[]) => {
    const uniqueTargets = Array.from(new Map(targets.map((session) => [session.id, session])).values());
    if (uniqueTargets.length === 0) return;
    setOpenMenuId(null);
    setDeleteFeedback(null);
    setDeleteTargets(uniqueTargets);
  }, []);

  const closeDeleteDialog = useCallback(() => {
    if (deleteSessions.isPending) return;
    setDeleteTargets(null);
    // 批量模式下失败原因留在批量栏里；单条删除关掉对话框就不再需要它。
    if (!bulkDeleteMode) setDeleteFeedback(null);
  }, [bulkDeleteMode, deleteSessions.isPending]);

  const confirmDelete = useCallback(async () => {
    if (!deleteTargets?.length) return;
    // 连档案一起给：同一个 id 可能在几个档案里（导入备份），删的是列表里这一行。
    const targets = deleteTargets.map((session) => ({ id: session.id, profile: session.profile ?? listProfile }));
    setDeleteFeedback(null);
    let result: DeleteSessionsResult;
    try {
      result = await deleteSessions.mutateAsync(targets);
    } catch (error) {
      setDeleteFeedback(`删除失败：${describeSessionMutationError(error)}`);
      return;
    }
    if (result.succeededIds.length > 0) {
      unpinSessions(result.succeededIds);
      setPinnedSessionIds(readPinnedSessionIds());
      setSelectedSessionIds((prev) => {
        const next = new Set(prev);
        for (const id of result.succeededIds) next.delete(id);
        return next;
      });
      // activeSessionId 可能是运行时 id，删除结果是持久 id，按别名比对。
      if (result.succeededIds.some((id) => sessionIdMatches(activeSessionId, id))) {
        setActiveSessionId(null);
      }
    }
    const failure = describeDeleteFailure(result);
    if (failure) {
      // 以前这里只把原因写进批量栏，单条删除时批量栏不显示，用户什么也看不到（F-01）。
      // 现在对话框不关，只留下失败的对话，原因显示在对话框里，可以直接重试。
      const failedIds = new Set(result.failed.map((item) => item.id));
      setDeleteFeedback(failure);
      setDeleteTargets(deleteTargets.filter((session) => failedIds.has(session.id)));
      return;
    }
    setDeleteFeedback(null);
    setBulkDeleteMode(false);
    setSelectedSessionIds(new Set());
    setDeleteTargets(null);
  }, [activeSessionId, deleteSessions, deleteTargets, listProfile, setActiveSessionId]);

  const totalTokens = useMemo(
    () =>
      filtered.reduce(
        (sum, session) => sum + (session.input_tokens ?? 0) + (session.output_tokens ?? 0),
        0,
      ),
    [filtered],
  );

  const todayTokens = useMemo(() => {
    let tokens = 0;
    for (const session of sessions) {
      if (!isToday(lastActivitySec(session))) continue;
      tokens += (session.input_tokens ?? 0) + (session.output_tokens ?? 0);
    }
    return tokens;
  }, [sessions]);

  const hasAnySession = activeCount + archivedCount > 0;
  const showEmptyZeroState = !isLoading && !isError && !hasAnySession;

  return (
    <main className={s.page}>
      <TopBar
        title="对话历史"
        sub={
          isLoading
            ? "加载中…"
            : showEmptyZeroState
              ? undefined
              : `${filtered.length} / ${scopedSessions.length} 个对话`
        }
        right={
          showEmptyZeroState ? undefined : (
            <>
              <span className={s.headerStat}>
                今天 <span className={s.headerStatValue}>{formatTokens(todayTokens)} Token</span>
              </span>
              <TopBarActionButton
                onClick={startBulkDeleteMode}
                disabled={bulkDeleteMode || deleteSessions.isPending || filtered.length === 0}
              >
                <ChatDeleteIcon size={12} />
                批量删除
              </TopBarActionButton>
            </>
          )
        }
      />

      {!showEmptyZeroState ? (
        <div className={s.filters}>
          <div className={s.filtersRow}>
          <div className={s.seg} role="tablist" aria-label="状态筛选">
            {(Object.keys(STATUS_LABELS) as StatusFilter[]).map((key) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={statusFilter === key}
                className={s.segItem}
                data-active={statusFilter === key ? "true" : undefined}
                onClick={() => setStatusFilter(key)}
              >
                {STATUS_LABELS[key]}
                <span className={s.segCount}>{statusCounts[key]}</span>
              </button>
            ))}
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

          <div className={s.searchBox}>
            <ChatSearchIcon size={12} />
            <input
              type="search"
              placeholder="搜索标题或会话 ID…"
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
            />
          </div>
          </div>

          {/* 第二行：活跃/归档范围切换（用户反馈：与状态筛选分行，别挤在搜索框旁）。 */}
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
          {canPickProfile ? (
            <div className={s.seg} role="tablist" aria-label="档案筛选">
              {profileNames.map((name) => (
                <button
                  key={name}
                  type="button"
                  role="tab"
                  aria-selected={listProfile === name}
                  className={s.segItem}
                  data-active={listProfile === name ? "true" : undefined}
                  title={name === activeProfile ? `当前档案 ${name}` : `档案 ${name} 的对话`}
                  onClick={() => {
                    setPickedListProfile(name === activeProfile ? null : name);
                    setSelectedSessionIds(new Set());
                  }}
                >
                  {name}
                </button>
              ))}
            </div>
          ) : null}
          </div>
        </div>
      ) : null}

      {bulkDeleteMode ? (
        <div className={s.bulkBar} data-active={selectedSessionIds.size > 0 ? "true" : undefined}>
          {deleteFeedback ? <span className={s.bulkFeedback}>{deleteFeedback}</span> : null}
          <span>
            已选 {selectedSessionIds.size} 个对话
            {filtered.length > 0 ? ` · 当前筛选 ${filtered.length} 个` : ""}
          </span>
          <button type="button" onClick={selectVisibleSessions} disabled={visibleSessionIds.length === 0 || allVisibleSelected || deleteSessions.isPending}>
            全选筛选结果
          </button>
          <button type="button" onClick={clearSelectedSessions} disabled={selectedSessionIds.size === 0 || deleteSessions.isPending}>
            清空选择
          </button>
          <button
            type="button"
            className={s.bulkDanger}
            onClick={() => openDeleteDialog(selectedSessions)}
            disabled={selectedSessions.length === 0 || deleteSessions.isPending}
          >
            <ChatDeleteIcon size={12} />
            删除所选
          </button>
          <button type="button" onClick={stopBulkDeleteMode} disabled={deleteSessions.isPending}>
            退出批量删除
          </button>
        </div>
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
              title="还没有对话"
              description="开始一次新对话后，历史记录会按时间归档在这里，支持按状态、来源和关键词快速检索。"
              actions={
                <Button variant="solid" tone="accent" onClick={() => navigate("/")}>
                  新建对话
                </Button>
              }
            />
          </div>
        ) : dayGroups.length === 0 ? (
          <div className={s.emptyState}>
            {scopedSessions.length === 0
              ? archiveScope === "archived"
                ? "没有已归档的对话"
                : "还没有对话"
              : "没有符合筛选条件的对话"}
          </div>
        ) : (
          dayGroups.map((group, groupIdx) => {
            const dayTokens = group.sessions.reduce(
              (sum, session) =>
                sum + (session.input_tokens ?? 0) + (session.output_tokens ?? 0),
              0,
            );
            return (
              <section key={group.label + group.sortKey} className={s.dayGroup}>
                <div className={s.dayHead}>
                  <span className={s.dayLabel}>{group.label}</span>
                  <span className={s.dayCount}>{group.sessions.length} 个对话</span>
                  <span className={s.dayTotals}>
                    {formatTokens(dayTokens)} tokens
                  </span>
                </div>

                {groupIdx === 0 ? (
                  <div className={s.colHead} data-bulk={bulkDeleteMode ? "true" : undefined} aria-hidden="true">
                    {bulkDeleteMode ? <span /> : null}
                    <span>ID</span>
                    <span>标题</span>
                    <span>来源</span>
                    <span>模型</span>
                    <span>工作区</span>
                    <span>更新</span>
                    <span />
                  </div>
                ) : null}

                {group.sessions.map((session) => {
                  const visualState =
                    visualStateById.get(session.id) ??
                    deriveSessionVisualState(session, visualInput);
                  const live = isSessionActiveStatus(visualState.status);
                  const status = classifyVisualState(visualState);
                  const meta = getSourceMeta(session.source);
                  const selected = selectedSessionIds.has(session.id);
                  const pinned = pinnedSessionIds.has(session.id);
                  const menuDisabled = live || deleteSessions.isPending;
                  const workspacePath = normalizeWorkspacePath(workspaceMap[session.id]);
                  const workspaceName = workspacePath
                    ? workspaceNameFromPath(workspacePath)
                    : "";
                  const ts = lastActivitySec(session);
                  const updatedDisplay =
                    isToday(ts) && visualState.status === "running"
                      ? `${timeOfDay(ts)} 启动`
                      : isToday(ts)
                        ? timeOfDay(ts)
                        : relativeTime(ts);
                  return (
                    <div
                      key={session.id}
                      className={s.convRow}
                      data-status={status.kind}
                      data-visual-status={visualState.status}
                      data-selected={selected ? "true" : undefined}
                      data-bulk={bulkDeleteMode ? "true" : undefined}
                      onClick={() => goSession(session)}
                      onMouseEnter={() => hoverSession(session)}
                    >
                      {bulkDeleteMode ? (
                        <span className={s.cellSelect}>
                          <input
                            type="checkbox"
                            checked={selected}
                            disabled={deleteSessions.isPending}
                            aria-label={`选择对话 ${sessionDisplayTitle(session)}`}
                            onChange={(event) => toggleSelectedSession(session.id, event.currentTarget.checked)}
                            onClick={(event) => event.stopPropagation()}
                          />
                        </span>
                      ) : null}
                      <span className={s.cellId}>{shortId(session.id)}</span>
                      <span className={s.cellTitle}>
                        <SessionStatusIcon
                          status={visualState.status}
                          pinnedCompleted={pinned && visualState.status === "completed"}
                        />
                        {pinned && visualState.status !== "completed" ? (
                          <ChatPinIcon size={12} className={s.titlePin} aria-hidden="true" />
                        ) : null}
                        <span className={s.titleText}>{sessionDisplayTitle(session)}</span>
                        {visualState.status === "needs_human" ? (
                          <span className={s.statusTag} data-tone="needs_human">
                            {visualState.pendingApprovalCount > 0
                              ? `待确认 · ${visualState.pendingApprovalCount}`
                              : "待确认"}
                          </span>
                        ) : visualState.status === "waiting" ? (
                          <span className={s.statusTag} data-tone="waiting">
                            {visualState.waitingTaskCount > 0
                              ? `等待中 · ${visualState.waitingTaskCount}`
                              : "等待中"}
                          </span>
                        ) : null}
                      </span>
                      <SourceBadge meta={meta} />
                      <span className={s.cellMono}>{session.model || "—"}</span>
                      <span className={s.cellMono} title={workspacePath || undefined}>
                        {workspaceName || "—"}
                      </span>
                      <span className={s.cellTimestamp}>{updatedDisplay}</span>
                      <Popover.Root
                        open={!menuDisabled && openMenuId === session.id}
                        onOpenChange={(open) => {
                          setOpenMenuId(open && !menuDisabled ? session.id : null);
                        }}
                      >
                        <Popover.Trigger asChild>
                          <button
                            type="button"
                            className={s.cellMore}
                            aria-label="对话操作"
                            title={live ? "对话进行中，暂时无法操作" : "对话操作"}
                            disabled={menuDisabled}
                            onClick={(event) => event.stopPropagation()}
                          >
                            <ChatMoreIcon size={16} />
                          </button>
                        </Popover.Trigger>
                        <SessionRowMenu
                          pinned={pinned}
                          disabled={menuDisabled || sessionBranch.branchingSessionId === session.id}
                          archived={archiveScope === "archived"}
                          onTogglePin={() => onTogglePinSession(session.id)}
                          onRename={() => startRename(session)}
                          onBranch={() => void sessionBranch.branchSession(session)}
                          onExport={() => void handleExport(session)}
                          onArchive={() => handleArchive(session)}
                          onUnarchive={() => handleUnarchive(session)}
                          onDelete={() => openDeleteDialog([session])}
                        />
                      </Popover.Root>
                    </div>
                  );
                })}
              </section>
            );
          })
        )}
      </div>

      {!showEmptyZeroState ? (
        <div className={s.foot}>
          <span>
            共 {filtered.length} 个对话 · {formatTokens(totalTokens)} Token
          </span>
          {data && data.total > sessions.length ? (
            <span className={s.footNote}>显示前 {sessions.length} 条，共 {data.total} 条</span>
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
          error={deleteFeedback}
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

function SourceBadge({ meta }: { meta: SourceMeta }) {
  return (
    <span className={s.sourceChip} data-tone={meta.tone}>
      {meta.label}
    </span>
  );
}
