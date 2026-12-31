import type { QueryClient } from "@tanstack/react-query";
import { MessagesResponse, SessionDetail } from "@hermes/protocol";
import { fetchJSON } from "@/lib/transport";
import { sessionProfileOf, wireProfile, withProfileQuery } from "@/lib/session-profile";
import { prefetchSessionTurnStats } from "@/hooks/use-session-turn-stats";

export const SESSION_MESSAGES_TAIL_LIMIT = 40;
export const SESSION_MESSAGES_TAIL_MIN_TURNS = 6;
export const SESSION_MESSAGES_TAIL_MAX_BYTES = 262_144;
export const SESSION_MESSAGES_OLDER_PAGE_LIMIT = 40;
export const SESSION_MESSAGES_STALE_TIME_MS = 60_000;
export const SESSION_MESSAGES_GC_TIME_MS = 15 * 60_000;
export const SESSION_MESSAGES_LRU_LIMIT = 24;
const PREFETCH_COOLDOWN_MS = 250;

export interface FetchSessionMessagesTailOptions {
  signal?: AbortSignal;
  profile?: string | null;
  limit?: number;
  minTurns?: number;
  maxBytes?: number;
}

export interface PrefetchSessionOptions {
  /** `pointerDown` 立即预热，跳过 hover 短冷却。 */
  immediate?: boolean;
}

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
 * 尾窗读取接口（对接 Core P-205，强向后兼容旧内核）：
 * 仅拉取最新尾部窗口（默认 40 条 / 至少 6 轮 / 256 KiB 上限），避免长对话切会话时
 * 传输并解析几 MB 历史；旧内核若忽略新增参数返回全量消息也能正常消费，并由前端
 * MessageTimeline 的尾窗渐进挂载兜底。
 */
export async function fetchSessionMessagesTail(
  id: string,
  opts: FetchSessionMessagesTailOptions = {},
): Promise<MessagesResponse> {
  const profile = opts.profile !== undefined ? opts.profile : (sessionProfileOf(id) ?? null);
  const limit = opts.limit ?? SESSION_MESSAGES_TAIL_LIMIT;
  const minTurns = opts.minTurns ?? SESSION_MESSAGES_TAIL_MIN_TURNS;
  const maxBytes = opts.maxBytes ?? SESSION_MESSAGES_TAIL_MAX_BYTES;
  const path = withProfileQuery(
    `/api/sessions/${id}/messages?order=latest&tail=1&limit=${limit}&min_turns=${minTurns}&max_bytes=${maxBytes}`,
    profile,
  );
  let result: MessagesResponse;
  try {
    result = await fetchJSON(path, { signal: opts.signal }, MessagesResponse);
  } catch (error) {
    if (isAbortError(error)) throw error;
    const fallback = await fetchSessionLogMessages(id, opts.signal, profile);
    if (fallback) return fallback;
    throw error;
  }
  if (hasAnyMessages(result)) return result;
  return await fetchSessionLogMessages(id, opts.signal, profile) ?? result;
}

/**
 * 判断当前缓存页是否可以向 Core 请求更早历史页。
 * 兼容旧内核：若旧内核忽略 `order=latest` 返回了 oldest 顺序或未带 `pagination.has_more`，
 * 则不开启服务端翻页，交由前端本地尾窗渐进展开。
 */
export function canLoadOlderSessionMessages(response: MessagesResponse | undefined): boolean {
  const pagination = response?.pagination;
  if (!pagination || pagination.has_more !== true) return false;
  if (pagination.order !== undefined && pagination.order !== "latest") return false;
  const hasCursor = typeof pagination.next_cursor === "string" && pagination.next_cursor.length > 0;
  const hasOldestId = typeof pagination.oldest_id === "number" || typeof response?.messages[0]?.id === "number";
  return hasCursor || hasOldestId;
}

/** 将更早一页消息去重前插到当前响应，保持时间递增且零重复。 */
export function mergeOlderMessagesPage(
  current: MessagesResponse,
  older: MessagesResponse,
): MessagesResponse {
  const existingIds = new Set(current.messages.map((m) => m.id));
  const prepended = older.messages.filter((m) => !existingIds.has(m.id));
  const mergedMessages = prepended.length > 0 ? [...prepended, ...current.messages] : current.messages;

  let mergedUiMessages = current.ui_messages;
  if (older.ui_messages || current.ui_messages) {
    const curUi = current.ui_messages ?? [];
    const seenUi = new Set(curUi.map((m) => m.id));
    const olderUi = (older.ui_messages ?? []).filter((m) => !seenUi.has(m.id));
    mergedUiMessages = [...olderUi, ...curUi];
  }

  const olderPagination = older.pagination;
  const curPagination = current.pagination;
  const nextHasMore = prepended.length === 0 ? false : Boolean(olderPagination?.has_more);
  const oldestId =
    olderPagination?.oldest_id ??
    mergedMessages[0]?.id ??
    curPagination?.oldest_id ??
    null;

  return {
    ...current,
    messages: mergedMessages,
    ...(mergedUiMessages ? { ui_messages: mergedUiMessages } : {}),
    pagination: {
      ...curPagination,
      ...olderPagination,
      order: "latest",
      has_more: nextHasMore,
      next_cursor: nextHasMore ? (olderPagination?.next_cursor ?? null) : null,
      oldest_id: oldestId,
      returned: mergedMessages.length,
      total_count: olderPagination?.total_count ?? curPagination?.total_count,
    },
  };
}

/**
 * 后台重新拉取尾部页时，若用户已经上滑展开了更早历史且尾部连续重叠，保留已加载的早段，
 * 避免后台刷新把用户正在翻阅的早期历史折叠掉。
 */
export function reconcileRefetchedTail(
  existing: MessagesResponse | undefined,
  freshTail: MessagesResponse,
): MessagesResponse {
  if (!existing || existing.messages.length === 0 || freshTail.messages.length === 0) {
    return freshTail;
  }
  const freshFirstId = freshTail.messages[0]!.id;
  const existingFirstId = existing.messages[0]!.id;
  if (existingFirstId >= freshFirstId) return freshTail;
  const overlaps = existing.messages.some((m) => m.id === freshFirstId);
  if (!overlaps) return freshTail;

  const freshIds = new Set(freshTail.messages.map((m) => m.id));
  const olderPrefix = existing.messages.filter((m) => m.id < freshFirstId && !freshIds.has(m.id));
  if (olderPrefix.length === 0) return freshTail;

  const mergedMessages = [...olderPrefix, ...freshTail.messages];

  let mergedUiMessages = freshTail.ui_messages;
  if (existing.ui_messages?.length && freshTail.ui_messages?.length) {
    const freshUiIds = new Set(freshTail.ui_messages.map((m) => m.id));
    const overlapIdx = existing.ui_messages.findIndex((m) => freshUiIds.has(m.id));
    if (overlapIdx > 0) {
      mergedUiMessages = [...existing.ui_messages.slice(0, overlapIdx), ...freshTail.ui_messages];
    } else if (overlapIdx === -1) {
      const freshFirstCreatedAt = freshTail.ui_messages[0]!.createdAt;
      const olderUi = existing.ui_messages.filter(
        (m) => m.createdAt < freshFirstCreatedAt && !freshUiIds.has(m.id),
      );
      if (olderUi.length > 0) {
        mergedUiMessages = [...olderUi, ...freshTail.ui_messages];
      }
    }
  }

  const existingPagination = existing.pagination;
  const freshPagination = freshTail.pagination;
  return {
    ...freshTail,
    messages: mergedMessages,
    ...(mergedUiMessages ? { ui_messages: mergedUiMessages } : {}),
    pagination: {
      ...freshPagination,
      order: "latest",
      has_more: existingPagination?.has_more ?? freshPagination?.has_more,
      next_cursor: existingPagination?.next_cursor ?? null,
      oldest_id: existingPagination?.oldest_id ?? mergedMessages[0]?.id ?? null,
      returned: mergedMessages.length,
      total_count: freshPagination?.total_count ?? existingPagination?.total_count,
    },
  };
}

export async function fetchOlderSessionMessagesPage(
  id: string,
  current: MessagesResponse,
  opts: { signal?: AbortSignal; profile?: string | null; limit?: number } = {},
): Promise<MessagesResponse> {
  if (!canLoadOlderSessionMessages(current)) return current;
  const profile = opts.profile !== undefined ? opts.profile : (sessionProfileOf(id) ?? null);
  const limit = opts.limit ?? SESSION_MESSAGES_OLDER_PAGE_LIMIT;
  const pagination = current.pagination;
  const params = new URLSearchParams({
    order: "latest",
    tail: "1",
    limit: String(limit),
  });
  if (pagination?.next_cursor) {
    params.set("before_cursor", pagination.next_cursor);
  } else {
    const oldestId = pagination?.oldest_id ?? current.messages[0]?.id;
    if (typeof oldestId !== "number") return current;
    params.set("before_id", String(oldestId));
  }
  const older = await fetchJSON(
    withProfileQuery(`/api/sessions/${encodeURIComponent(id)}/messages?${params.toString()}`, profile),
    { signal: opts.signal },
    MessagesResponse,
  );
  return mergeOlderMessagesPage(current, older);
}

const sessionMessagesLru = new Map<string, { profile: string; id: string }>();
const recentPrefetchAt = new Map<string, number>();

export function touchSessionMessagesLru(qc: QueryClient, profile: string, id: string): void {
  const key = `${profile}\0${id}`;
  sessionMessagesLru.delete(key);
  sessionMessagesLru.set(key, { profile, id });
  if (sessionMessagesLru.size <= SESSION_MESSAGES_LRU_LIMIT) return;
  for (const [oldKey, entry] of sessionMessagesLru) {
    if (sessionMessagesLru.size <= SESSION_MESSAGES_LRU_LIMIT) break;
    if (oldKey === key) continue;
    const queryState = qc.getQueryCache().find({
      queryKey: ["session-messages", entry.profile, entry.id],
      exact: true,
    });
    if (queryState && queryState.getObserversCount() > 0) continue;
    sessionMessagesLru.delete(oldKey);
    qc.removeQueries({
      queryKey: ["session-messages", entry.profile, entry.id],
      exact: true,
      type: "inactive",
    });
  }
}

export function resetSessionMessagesPrefetchStateForTests(): void {
  sessionMessagesLru.clear();
  recentPrefetchAt.clear();
}

export function prefetchSessionMessages(
  qc: QueryClient,
  profile: string,
  id: string | undefined,
  opts?: PrefetchSessionOptions,
): void {
  if (!id) return;
  const key = `${profile}\0${id}`;
  const now = Date.now();
  if (!opts?.immediate) {
    const last = recentPrefetchAt.get(key);
    if (last !== undefined && now - last < PREFETCH_COOLDOWN_MS) return;
  }
  recentPrefetchAt.set(key, now);
  if (recentPrefetchAt.size > 128) recentPrefetchAt.clear();

  touchSessionMessagesLru(qc, profile, id);
  void qc.prefetchQuery({
    queryKey: ["session-messages", profile, id],
    queryFn: ({ signal }) => fetchSessionMessagesTail(id, { signal, profile }),
    staleTime: SESSION_MESSAGES_STALE_TIME_MS,
    gcTime: SESSION_MESSAGES_GC_TIME_MS,
  });
  void qc.prefetchQuery({
    queryKey: ["session", profile, id],
    queryFn: ({ signal }) =>
      fetchJSON(withProfileQuery(`/api/sessions/${id}`, profile), { signal }, SessionDetail),
    staleTime: SESSION_MESSAGES_STALE_TIME_MS,
  });
  prefetchSessionTurnStats(qc, id, profile);
}
