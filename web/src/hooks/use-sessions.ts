import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQueries, useQuery, useMutation, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { fetchJSON } from "@/lib/transport";
import { useActiveProfileName, useProfiles } from "@/hooks/use-profiles";
import { evictTimelinePoolEntry } from "@/components/chat/timeline-pool";
import {
  SESSION_MESSAGES_GC_TIME_MS,
  SESSION_MESSAGES_LRU_LIMIT,
  SESSION_MESSAGES_OLDER_PAGE_LIMIT,
  SESSION_MESSAGES_STALE_TIME_MS,
  SESSION_MESSAGES_TAIL_LIMIT,
  SESSION_MESSAGES_TAIL_MAX_BYTES,
  SESSION_MESSAGES_TAIL_MIN_TURNS,
  canLoadOlderSessionMessages,
  fetchOlderSessionMessagesPage,
  fetchSessionMessagesTail,
  mergeOlderMessagesPage,
  prefetchSessionMessages,
  reconcileRefetchedTail,
  resetSessionMessagesPrefetchStateForTests,
  touchSessionMessagesLru,
  type FetchSessionMessagesTailOptions,
  type PrefetchSessionOptions,
} from "@/lib/session-messages-tail";

export {
  SESSION_MESSAGES_GC_TIME_MS,
  SESSION_MESSAGES_LRU_LIMIT,
  SESSION_MESSAGES_OLDER_PAGE_LIMIT,
  SESSION_MESSAGES_STALE_TIME_MS,
  SESSION_MESSAGES_TAIL_LIMIT,
  SESSION_MESSAGES_TAIL_MAX_BYTES,
  SESSION_MESSAGES_TAIL_MIN_TURNS,
  canLoadOlderSessionMessages,
  fetchOlderSessionMessagesPage,
  fetchSessionMessagesTail,
  mergeOlderMessagesPage,
  prefetchSessionMessages,
  reconcileRefetchedTail,
  resetSessionMessagesPrefetchStateForTests,
  touchSessionMessagesLru,
  type FetchSessionMessagesTailOptions,
  type PrefetchSessionOptions,
};
import { runtime } from "@/lib/runtime";
import {
  canUseBareSessionKey,
  launchProfile,
  noteListedSessions,
  sessionProfileOf,
  useSessionProfile,
  wireProfile,
  withProfileQuery,
} from "@/lib/session-profile";
import {
  isSessionPinned,
  readSessionTitleOverrides,
  resolveSessionTitleOverride,
  unpinScopedSessions,
} from "@/lib/session-ui-state";
import { removeSessionFromGrouping } from "@/lib/session-folders";
import { pruneDeletedScopedSessionsFromFolders } from "@/lib/session-folders-organize";
import { forgetArchivedSession, rememberArchivedSession } from "@/stores/archive-undo";
import { sessionDisplayTitle } from "@/lib/session-title";
import { forgetRememberedChatSessions } from "@/lib/chat-route-memory";
import { scopedSessionKey } from "@/lib/session-key";
import {
  captureConnectionFence,
  isConnectionFenceValid,
  resolveAttachedConnectionFence,
} from "@/lib/connection-fence";
import {
  DELETE_SESSION_CONCURRENCY,
  archiveSessionRequest,
  archiveSessionsInBatches,
  deleteSessionRequest,
  deleteSessionsInBatches,
  describeArchiveFailure,
  normalizeSessionTargets,
  type ArchiveSessionsFailure,
  type ArchiveSessionsResult,
  type ArchiveTargetRef,
  type DeleteSessionsFailure,
  type DeleteSessionsResult,
  type NormalizedSessionTarget,
  type SessionTarget,
} from "@/lib/session-bulk-ops";
import {
  MessagesResponse,
  SearchResponse,
  SessionDetail,
  SessionsResponse,
  type SearchResult,
  type SessionSummary,
} from "@hermes/protocol";

export {
  DELETE_SESSION_CONCURRENCY,
  archiveSessionsInBatches,
  deleteSessionsInBatches,
  describeArchiveFailure,
  type ArchiveSessionsFailure,
  type ArchiveSessionsResult,
  type ArchiveTargetRef,
  type DeleteSessionsFailure,
  type DeleteSessionsResult,
  type NormalizedSessionTarget,
  type SessionTarget,
};
export const SESSIONS_API_PAGE_LIMIT = 100;
const MAX_SESSION_LIST_PAGES = 100;

function hasAnyMessages(result: MessagesResponse): boolean {
  return result.ui_messages ? result.ui_messages.length > 0 : result.messages.length > 0;
}

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError";
}

async function fetchSessionLogMessages(
  id: string,
  signal: AbortSignal | undefined,
  profile: string | null,
): Promise<MessagesResponse | null> {
  // 本地会话日志只有当前档案的；别的档案的对话没有这条兜底。
  if (wireProfile(profile)) return null;
  try {
    const result = await fetchJSON(
      `/__hermes_session_log/${encodeURIComponent(id)}`,
      { signal },
      MessagesResponse,
    );
    return hasAnyMessages(result) ? result : null;
  } catch (error) {
    if (isAbortError(error)) throw error;
    return null;
  }
}

/**
 * 一个对话的全部消息。`profile` 不传时按记录查这个对话属于哪个档案（见 lib/session-profile.ts），
 * 别的档案的对话会带上 `?profile=`。供分叉、回溯、重发等需要完整历史的动作使用。
 */
export async function fetchSessionMessages(
  id: string,
  signal?: AbortSignal,
  profile: string | null = sessionProfileOf(id) ?? null,
): Promise<MessagesResponse> {
  let result: MessagesResponse;
  try {
    result = await fetchJSON(
      withProfileQuery(`/api/sessions/${id}/messages`, profile),
      { signal },
      MessagesResponse,
    );
  } catch (error) {
    if (isAbortError(error)) throw error;
    // 主端点 404（会话 id 形态与后端不一致 / 尚未落盘等）会让 fetchJSON 直接 throw，
    // 之前不会触发下面的会话日志兜底，导致历史整段丢失。先退回 /__hermes_session_log，
    // 拿不到再把原始错误抛给 React Query。
    const fallback = await fetchSessionLogMessages(id, signal, profile);
    if (fallback) return fallback;
    throw error;
  }
  if (hasAnyMessages(result)) return result;
  return await fetchSessionLogMessages(id, signal, profile) ?? result;
}

export interface UseSessionsOptions {
  // When true, ask the Rust proxy to keep archived sessions (annotated with
  // `archived: true`) instead of stripping them. Defaults to false so the
  // sidebar and other callers keep the active-only list. See history page.
  includeArchived?: boolean;
  /** Disable network fetching when another view owns the query (e.g. /history single vs all-profiles). */
  enabled?: boolean;
}

interface FetchSessionsOptions extends UseSessionsOptions {
  signal?: AbortSignal;
}

export interface UseProfileSessionsOptions extends UseSessionsOptions {
  /** 列哪个档案的对话；不传是当前档案。 */
  profile?: string | null;
}

/**
 * 新内核（官方 v0.23 起）全新安装、还没建过会话时，state.db 不存在，
 * `GET /api/sessions` 返回 503「Session store is not initialized」，第一次
 * session.create 之后才恢复 200。旧内核这时返回空列表，这里按空列表处理。
 * 只认这一种 503：存储忙、库损坏的 503 仍然报错，侧栏保留原来的列表。
 */
export function isUninitializedSessionStoreError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return /^HTTP 503:/.test(error.message) && /session store is not initialized/i.test(error.message);
}

function isRemoteConnection(): boolean {
  return typeof window !== "undefined" && runtime.isRemote();
}

function sessionsPath(limit: number, offset: number, includeArchived: boolean, profile?: string | null): string {
  const archiveParam = includeArchived
    ? (isRemoteConnection() ? "&archived=include" : "&include_archived=true")
    : "";
  return withProfileQuery(
    `/api/sessions?limit=${limit}&offset=${offset}&order=recent${archiveParam}`,
    profile,
  );
}

function normalizePageNumber(value: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(0, Math.floor(value));
}

export async function fetchSessionsList(
  limit = 50,
  offset = 0,
  opts: FetchSessionsOptions & { profile?: string | null } = {},
): Promise<SessionsResponse> {
  const requestedLimit = normalizePageNumber(limit, 50);
  const requestedOffset = normalizePageNumber(offset, 0);
  const includeArchived = opts.includeArchived ?? false;

  const endOffset = requestedOffset + requestedLimit;
  const sessions = new Map<string, SessionSummary>();
  let pageOffset = requestedOffset;
  let pageLimit = Math.min(requestedLimit, SESSIONS_API_PAGE_LIMIT);
  let total = 0;

  for (let count = 0; count < MAX_SESSION_LIST_PAGES; count += 1) {
    let page: SessionsResponse;
    try {
      page = await fetchJSON(
        sessionsPath(pageLimit, pageOffset, includeArchived, opts.profile),
        { signal: opts.signal },
        SessionsResponse,
      );
    } catch (error) {
      if (!isUninitializedSessionStoreError(error)) throw error;
      break;
    }
    if (count === 0) total = page.total;
    const previousSize = sessions.size;
    for (const session of page.sessions) {
      if (!sessions.has(session.id)) sessions.set(session.id, session);
    }

    // Core appends out-of-page pins. They are visible but don't consume an
    // additional offset. The native archive filter can also hide an entire page.
    const rawCount = page.raw_count ?? page.sessions.length;
    const next = page.next_offset ?? pageOffset + pageLimit;
    const sourceTotal = page.raw_total ?? page.total;
    const hasPagingHint = page.has_more !== undefined || page.next_offset !== undefined;
    const hasMore = hasPagingHint
      ? (page.has_more ?? page.next_offset != null)
      : rawCount >= pageLimit && next < sourceTotal;
    const noNewRows = sessions.size === previousSize && rawCount === page.sessions.length;
    if (!hasMore || noNewRows || next <= pageOffset || next >= endOffset) break;

    pageOffset = next;
    const end = hasPagingHint ? endOffset : Math.min(endOffset, sourceTotal);
    pageLimit = Math.min(SESSIONS_API_PAGE_LIMIT, end - pageOffset);
  }

  // 1.0 内核会给每一行标上档案；老内核没有，就按请求的档案补上。记下来，打开、删除、续聊时按它走。
  const rowProfile = opts.profile?.trim() || launchProfile();
  const rows = [...sessions.values()].map((session) =>
    session.profile ? session : { ...session, profile: rowProfile });
  const listed = new Map<string, string[]>();
  for (const session of rows) listed.set(session.profile!, [...(listed.get(session.profile!) ?? []), session.id]);
  for (const [profile, ids] of listed) noteListedSessions(profile, ids);

  return {
    sessions: rows,
    total,
    limit: requestedLimit,
    offset: requestedOffset,
  };
}

function sessionsQuery(profile: string, limit: number, offset: number, includeArchived: boolean) {
  return {
    queryKey: ["sessions", profile, limit, offset, includeArchived ? "all" : "active"] as const,
    queryFn: ({ signal }: { signal?: AbortSignal }) =>
      fetchSessionsList(limit, offset, { includeArchived, signal, profile }),
  };
}

export function useSessions(limit = 50, offset = 0, opts: UseProfileSessionsOptions = {}) {
  const active = useActiveProfileName();
  const profile = opts.profile?.trim() || active;
  return useQuery<SessionsResponse>({
    ...sessionsQuery(profile, limit, offset, opts.includeArchived ?? false),
    enabled: opts.enabled ?? true,
  });
}

/** 对话最近一次活动的时间，用来把几个档案的列表合在一起排序。 */
export function sessionRecency(session: SessionSummary): number {
  return session.last_active ?? session.last_activity_at ?? session.started_at ?? 0;
}

/**
 * 把几个档案的「最近对话」合成一个列表，按最近活动排序。
 * `lists` 里第一个是当前档案；读失败或还没读到的档案先跳过，不影响别的档案。
 */
export function mergeProfileSessionLists(
  lists: ReadonlyArray<SessionsResponse | undefined>,
  limit: number,
): SessionsResponse | undefined {
  const [own, ...others] = lists;
  if (!own) return undefined;
  const loaded = others.filter((list): list is SessionsResponse => !!list);
  if (loaded.length === 0) return own;
  const seen = new Set<string>();
  const sessions: SessionSummary[] = [];
  for (const session of [own, ...loaded].flatMap((list) => list.sessions)) {
    // Preserve equal session IDs belonging to explicitly distinct profiles
    // while deduplicating identical rows via P0-6 composite key.
    const dedupeKey = scopedSessionKey({ id: session.id, profile: session.profile });
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    sessions.push(session);
  }
  sessions.sort((a, b) => sessionRecency(b) - sessionRecency(a));
  return {
    sessions,
    total: [own, ...loaded].reduce((sum, list) => sum + list.total, 0),
    limit,
    offset: 0,
  };
}

function pickQueryData<T>(results: ReadonlyArray<{ data: T | undefined }>): Array<T | undefined> {
  return results.map((result) => result.data);
}

/**
 * 侧栏等「最近对话」：所有档案的对话合在一起。只有一个档案时和 `useSessions(limit)` 完全一样，
 * 多个档案时每个档案各拉一页（`?profile=`），合并后按最近活动排序。
 * 只在内置内核下合并：外接的 Hermes 未必认 profile 参数，那时只列当前档案。
 */
export function useAllProfilesSessions(limit = 50, opts: UseSessionsOptions = {}) {
  const includeArchived = opts.includeArchived ?? false;
  const enabled = opts.enabled ?? true;
  const active = useActiveProfileName();
  const profilesQuery = useProfiles();
  const managed = runtime.isManaged();
  const others = useMemo(
    () => enabled && managed
      ? (profilesQuery.data ?? []).map((profile) => profile.name).filter((name) => name && name !== active)
      : [],
    [active, enabled, managed, profilesQuery.data],
  );
  const own = useSessions(limit, 0, { includeArchived, enabled });
  const otherData = useQueries({
    queries: others.map((profile) => ({ ...sessionsQuery(profile, limit, 0, includeArchived), retry: 1, enabled })),
    combine: pickQueryData,
  });
  const data = useMemo(() => mergeProfileSessionLists([own.data, ...otherData], limit), [own.data, otherData, limit]);
  // 所有档案都读到了才算完整（清理失效的置顶等要等它）。
  const complete = !!own.data && (!managed || profilesQuery.isSuccess) && otherData.every((list) => list !== undefined);
  return { ...own, data, complete };
}

export function useSession(id: string | undefined, ownerProfile?: string | null) {
  const recorded = useSessionProfile(id);
  const profile = ownerProfile?.trim() || recorded;
  return useQuery<SessionDetail>({
    queryKey: ["session", profile, id],
    queryFn: ({ signal }) => fetchJSON(withProfileQuery(`/api/sessions/${id}`, profile), { signal }, SessionDetail),
    enabled: !!id,
  });
}

export function useSessionMessages(id: string | undefined, ownerProfile?: string | null) {
  const qc = useQueryClient();
  const recorded = useSessionProfile(id);
  const profile = ownerProfile?.trim() || recorded;
  const [isLoadingOlder, setIsLoadingOlder] = useState(false);
  const loadingOlderRef = useRef<string | null>(null);
  const scopeKey = `${profile}\0${id ?? ""}`;

  useEffect(() => {
    loadingOlderRef.current = null;
    setIsLoadingOlder(false);
    if (id) touchSessionMessagesLru(qc, profile, id);
  }, [id, profile, qc]);

  const query = useQuery<MessagesResponse>({
    queryKey: ["session-messages", profile, id],
    queryFn: async ({ signal }) => {
      const fresh = await fetchSessionMessagesTail(id!, { signal, profile });
      const existing = qc.getQueryData<MessagesResponse>(["session-messages", profile, id]);
      return reconcileRefetchedTail(existing, fresh);
    },
    enabled: !!id,
    staleTime: SESSION_MESSAGES_STALE_TIME_MS,
    gcTime: SESSION_MESSAGES_GC_TIME_MS,
  });

  const hasMoreOlder = canLoadOlderSessionMessages(query.data);

  const loadOlderMessages = useCallback(async (): Promise<boolean> => {
    if (!id) return false;
    const current = qc.getQueryData<MessagesResponse>(["session-messages", profile, id]);
    if (!current || !canLoadOlderSessionMessages(current)) return false;
    if (loadingOlderRef.current === scopeKey) return false;

    loadingOlderRef.current = scopeKey;
    setIsLoadingOlder(true);
    try {
      const merged = await fetchOlderSessionMessagesPage(id, current, { profile });
      if (merged.messages.length === current.messages.length && merged.pagination?.has_more === current.pagination?.has_more) {
        return false;
      }
      qc.setQueryData<MessagesResponse>(["session-messages", profile, id], (latest) => {
        if (!latest || latest === current) return merged;
        return mergeOlderMessagesPage(latest, merged);
      });
      return true;
    } finally {
      if (loadingOlderRef.current === scopeKey) {
        loadingOlderRef.current = null;
        setIsLoadingOlder(false);
      }
    }
  }, [id, profile, qc, scopeKey]);

  return {
    ...query,
    hasMoreOlder,
    isLoadingOlder,
    loadOlderMessages,
  };
}

export function useSessionSearch(q: string) {
  const profile = useActiveProfileName();
  return useQuery<{ results: SearchResult[] }>({
    queryKey: ["sessions-search", profile, q],
    queryFn: ({ signal }) =>
      fetchJSON(
        withProfileQuery(`/api/sessions/search?q=${encodeURIComponent(q)}&limit=20`, profile),
        { signal },
        SearchResponse,
      ),
    enabled: q.length >= 2,
    staleTime: 10_000,
  });
}

function normalizeSessionIds(ids: Iterable<string>): string[] {
  const seen = new Set<string>();
  return Array.from(ids).flatMap((raw) => {
    const id = raw.trim();
    if (!id || seen.has(id)) return [];
    seen.add(id);
    return [id];
  });
}

function safeUnpinDeletedTargets(targets: readonly NormalizedSessionTarget[]): void {
  if (targets.length > 0) unpinScopedSessions(targets);
}

export function withoutSessions(
  sessions: SessionsResponse | undefined,
  ids: Iterable<string>,
): SessionsResponse | undefined {
  if (!sessions) return sessions;
  const idSet = new Set(normalizeSessionIds(ids));
  if (idSet.size === 0) return sessions;
  const nextSessions = sessions.sessions.filter((session) => !idSet.has(session.id));
  if (nextSessions.length === sessions.sessions.length) return sessions;
  return {
    ...sessions,
    sessions: nextSessions,
    total: Math.max(0, sessions.total - (sessions.sessions.length - nextSessions.length)),
  };
}

export function withoutSearchResults(
  results: { results: SearchResult[] } | undefined,
  ids: Iterable<string>,
): { results: SearchResult[] } | undefined {
  if (!results) return results;
  const idSet = new Set(normalizeSessionIds(ids));
  if (idSet.size === 0) return results;
  const nextResults = results.results.filter((result) => !idSet.has(result.session_id));
  return nextResults.length === results.results.length ? results : { ...results, results: nextResults };
}

function removeDeletedSessionsFromCache(qc: QueryClient, ids: Iterable<SessionTarget>): void {
  const targets = normalizeSessionTargets(ids);
  if (targets.length === 0) return;
  // 知道档案的只从那个档案的列表和搜索缓存里拿掉：别的档案里同 id 的那份没删。
  const byProfile = new Map<string, string[]>();
  for (const target of targets) {
    const key = target.profile ?? "";
    byProfile.set(key, [...(byProfile.get(key) ?? []), target.id]);
    if (target.profile) {
      evictTimelinePoolEntry(`${target.profile}:${target.id}`);
    }
  }
  for (const [profile, profileIds] of byProfile) {
    qc.setQueriesData<SessionsResponse>({ queryKey: profile ? ["sessions", profile] : ["sessions"] }, (data) =>
      withoutSessions(data, profileIds),
    );
    qc.setQueriesData<{ results: SearchResult[] }>(
      { queryKey: profile ? ["sessions-search", profile] : ["sessions-search"] },
      (data) => withoutSearchResults(data, profileIds),
    );
  }
}

function invalidateSessionLists(qc: QueryClient, targets?: ReadonlyArray<{ profile?: string }>): void {
  const scopes = new Set<string>();
  let allScoped = Boolean(targets && targets.length > 0);
  for (const target of targets ?? []) {
    const profile = target.profile?.trim();
    if (!profile) {
      allScoped = false;
      break;
    }
    scopes.add(profile);
  }
  if (allScoped && scopes.size > 0 && runtime.isManaged()) {
    for (const scope of scopes) {
      void qc.invalidateQueries({ queryKey: ["sessions", scope] });
      void qc.invalidateQueries({ queryKey: ["sessions-search", scope] });
    }
    return;
  }
  void qc.invalidateQueries({ queryKey: ["sessions"] });
  void qc.invalidateQueries({ queryKey: ["sessions-search"] });
}

export function useDeleteSession() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (target: SessionTarget) => {
      const fence = captureConnectionFence();
      const [ref] = normalizeSessionTargets([target]);
      if (!ref) throw new Error("缺少会话 ID");
      await deleteSessionRequest(ref.id, ref.profile, fence);
      return { ref, fence };
    },
    onSuccess: ({ ref, fence }) => {
      if (!isConnectionFenceValid(fence, { checkAttachmentGen: true })) return;
      forgetRememberedChatSessions([ref]);
      safeUnpinDeletedTargets([ref]);
      pruneDeletedScopedSessionsFromFolders([ref]);
      removeDeletedSessionsFromCache(qc, [ref]);
    },
    onSettled: (outcome) => {
      if (outcome && !isConnectionFenceValid(outcome.fence, { checkAttachmentGen: true })) return;
      invalidateSessionLists(qc, outcome ? [outcome.ref] : undefined);
    },
  });
}

export function useDeleteSessions() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (ids: Iterable<SessionTarget>) => deleteSessionsInBatches(ids),
    onSuccess: (result) => {
      if (!isConnectionFenceValid(result.fence, { checkAttachmentGen: true })) return;
      if (result.succeededTargets.length > 0) {
        forgetRememberedChatSessions(result.succeededTargets);
        safeUnpinDeletedTargets(result.succeededTargets);
        pruneDeletedScopedSessionsFromFolders(result.succeededTargets);
        removeDeletedSessionsFromCache(qc, result.succeededTargets);
      }
    },
    onSettled: (result) => {
      if (result && !isConnectionFenceValid(result.fence, { checkAttachmentGen: true })) return;
      invalidateSessionLists(qc, result?.requestedTargets);
    },
  });
}

export interface UseArchiveSessionOptions {
  /**
   * When true (default), records the archived session in the global undo toast store
   * (`ArchiveUndoToast` + ⌘Z). Sidebar in-place countdown undo sets this to `false`
   * so committing after the 5s in-place countdown does not spawn a redundant toast.
   */
  recordUndoToast?: boolean;
}

// A restored backup can contain an identical id. Require the clicked row's
// profile even for a delayed commit or undo after a profile switch.
interface ArchiveTarget {
  id: string;
  profile: string;
  /** A single attached CLI can return work rows under the default list key. */
  cacheProfile?: string;
}

function useArchiveMutation(archived: boolean, recordUndoToast = false) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (target: ArchiveTarget) => {
      const fence = resolveAttachedConnectionFence(target);
      await archiveSessionRequest(target.id, target.profile, archived, fence);
      return { fence };
    },
    onMutate: async (target) => {
      const { id, profile, cacheProfile } = target;
      const fence = resolveAttachedConnectionFence(target);
      const scope = runtime.isManaged() ? profile : cacheProfile?.trim() || launchProfile();
      const lists = { queryKey: ["sessions", scope] };
      const searches = { queryKey: ["sessions-search", scope] };
      const preserveBareKey = !canUseBareSessionKey(id, profile);
      if (!isConnectionFenceValid(fence, { checkAttachmentGen: true })) {
        return {
          fence,
          skipped: true,
          sessionSnapshots: [] as Array<[readonly unknown[], SessionsResponse | undefined]>,
          searchSnapshots: [] as Array<[readonly unknown[], { results: SearchResult[] } | undefined]>,
          lists,
          searches,
          preserveBareKey,
          title: undefined,
        };
      }
      await Promise.all([qc.cancelQueries(lists), qc.cancelQueries(searches)]);
      const sessionSnapshots = qc.getQueriesData<SessionsResponse>(lists);
      const searchSnapshots = qc.getQueriesData<{ results: SearchResult[] }>(searches);
      const validAfterCancel = isConnectionFenceValid(fence, { checkAttachmentGen: true });
      if (validAfterCancel) {
        qc.setQueriesData<SessionsResponse>(lists, (data) => withoutSessions(data, [id]));
        qc.setQueriesData<{ results: SearchResult[] }>(searches, (data) => withoutSearchResults(data, [id]));
      }

      const snapshots = {
        fence,
        skipped: !validAfterCancel,
        sessionSnapshots,
        searchSnapshots,
        lists,
        searches,
        preserveBareKey,
      };
      if (!recordUndoToast) return { ...snapshots, title: undefined };
      const row = sessionSnapshots
        .map(([, data]) => data?.sessions.find((session) => session.id === id))
        .find(Boolean);
      const override = resolveSessionTitleOverride(readSessionTitleOverrides(), id, profile);
      return {
        ...snapshots,
        title: row
          ? sessionDisplayTitle({ id, title: override ?? row.title, preview: row.preview })
          : override ?? `对话 ${id.slice(0, 8)}`,
      };
    },
    onSuccess: (result, { id, profile }, context) => {
      if (!isConnectionFenceValid(result.fence, { checkAttachmentGen: true })) return;
      if (!archived) {
        forgetArchivedSession(id, profile);
        return;
      }
      forgetRememberedChatSessions([{ id, profile }]);
      // An owner switch or a newly discovered duplicate can also happen in flight.
      const preserveBareKey = context?.preserveBareKey || !canUseBareSessionKey(id, profile);
      const wasPinned = isSessionPinned(id, profile);
      if (wasPinned) unpinScopedSessions([{ id, profile }]);
      const { previousFolderId } = removeSessionFromGrouping(id, profile, { preserveBareKey });
      if (context?.title !== undefined) {
        rememberArchivedSession({ sessionId: id, profile, title: context.title, wasPinned, previousFolderId });
      }
    },
    onError: (_error, _target, context) => {
      if (!context || context.skipped || !isConnectionFenceValid(context.fence, { checkAttachmentGen: true })) {
        return;
      }
      for (const [queryKey, data] of context.sessionSnapshots) {
        qc.setQueryData(queryKey, data);
      }
      for (const [queryKey, data] of context.searchSnapshots) {
        qc.setQueryData(queryKey, data);
      }
    },
    onSettled: (_result, _error, _target, context) => {
      if (!context || context.skipped || !isConnectionFenceValid(context.fence, { checkAttachmentGen: true })) {
        return;
      }
      void qc.invalidateQueries(context.lists);
      void qc.invalidateQueries(context.searches);
    },
  });
}

export function useArchiveSession(options?: UseArchiveSessionOptions) {
  return useArchiveMutation(true, options?.recordUndoToast !== false);
}

export function useUnarchiveSession() {
  return useArchiveMutation(false);
}

export interface BulkArchiveVariables {
  targets: readonly { id: string; profile?: string | null; cacheProfile?: string }[];
  archived: boolean;
  onProgress?: (completed: number, total: number) => void;
}

/** GitHub #588: profile-scoped bulk archive / unarchive with optimistic cache updates. */
export function useBulkArchiveSessions() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ targets, archived, onProgress }: BulkArchiveVariables) =>
      archiveSessionsInBatches(targets, archived, undefined, onProgress),
    onSuccess: (result) => {
      if (!isConnectionFenceValid(result.fence, { checkAttachmentGen: true })) return;
      if (result.succeededTargets.length === 0) return;
      const byScope = new Map<string, string[]>();
      for (const target of result.succeededTargets) {
        const scope = runtime.isManaged()
          ? target.profile
          : target.cacheProfile?.trim() || launchProfile();
        byScope.set(scope, [...(byScope.get(scope) ?? []), target.id]);
        if (result.archived) {
          forgetRememberedChatSessions([{ id: target.id, profile: target.profile }]);
          const preserveBareKey = !canUseBareSessionKey(target.id, target.profile);
          if (isSessionPinned(target.id, target.profile)) {
            unpinScopedSessions([{ id: target.id, profile: target.profile }]);
          }
          removeSessionFromGrouping(target.id, target.profile, { preserveBareKey });
        } else {
          forgetArchivedSession(target.id, target.profile);
        }
      }
      for (const [scope, ids] of byScope) {
        const idSet = new Set(ids);
        for (const [queryKey, data] of qc.getQueriesData<SessionsResponse>({ queryKey: ["sessions", scope] })) {
          if (!data) continue;
          const isActiveOnly = queryKey[4] === "active";
          if (isActiveOnly && result.archived) {
            qc.setQueryData(queryKey, withoutSessions(data, ids));
          } else {
            qc.setQueryData(queryKey, {
              ...data,
              sessions: data.sessions.map((row) =>
                idSet.has(row.id) ? { ...row, archived: result.archived } : row,
              ),
            });
          }
        }
        qc.setQueriesData<{ results: SearchResult[] }>(
          { queryKey: ["sessions-search", scope] },
          (data) => (result.archived ? withoutSearchResults(data, ids) : data),
        );
      }
    },
    onSettled: (result) => {
      if (result && !isConnectionFenceValid(result.fence, { checkAttachmentGen: true })) return;
      const scopes = new Set<string>();
      for (const target of result?.requestedTargets ?? []) {
        scopes.add(
          runtime.isManaged()
            ? target.profile
            : target.cacheProfile?.trim() || launchProfile(),
        );
      }
      if (scopes.size === 0) {
        invalidateSessionLists(qc);
        return;
      }
      for (const scope of scopes) {
        void qc.invalidateQueries({ queryKey: ["sessions", scope] });
        void qc.invalidateQueries({ queryKey: ["sessions-search", scope] });
      }
    },
  });
}
