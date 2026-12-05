// 会话列表的"未读"：会话最近一次活动晚于你上次看它的时间。
//
// 第一次启用时记一个基准时间，之前的旧会话都算已读，所以升级后不会满屏蓝点。
// 正在看的会话随它的活动持续标为已读（见 workbench-sidebar.tsx）。
import { readUiValue, subscribeUiStore, writeUiValue } from "@/lib/ui-store";

const STORAGE_KEY = "hermes-cn-ui.sessionLastSeen";
const MAX_ENTRIES = 400;
/** 活动时间是秒级，留一点余量，避免同一秒内的写入被当成新活动。 */
const SLACK_MS = 1_000;

export interface SessionSeenState {
  /** 毫秒。早于它的活动一律算已读。 */
  baseline: number;
  /** sessionId → 上次看到它的时间（毫秒）。 */
  seen: Record<string, number>;
}

function normalize(raw: unknown): SessionSeenState | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const value = raw as { baseline?: unknown; seen?: unknown };
  if (typeof value.baseline !== "number" || !Number.isFinite(value.baseline)) return null;
  const seen: Record<string, number> = {};
  if (value.seen && typeof value.seen === "object" && !Array.isArray(value.seen)) {
    for (const [id, at] of Object.entries(value.seen as Record<string, unknown>)) {
      if (id && typeof at === "number" && Number.isFinite(at)) seen[id] = at;
    }
  }
  return { baseline: value.baseline, seen };
}

/** 只读，不写。还没记过基准时，一切都算已读（基准为无穷大）。 */
export function readSessionSeenState(): SessionSeenState {
  return normalize(readUiValue<unknown>(STORAGE_KEY, null)) ?? { baseline: Number.POSITIVE_INFINITY, seen: {} };
}

/** 第一次启用时写入基准时间。在 effect 里调用，不要在渲染中调用。 */
export function ensureSessionSeenBaseline(now: number = Date.now()): SessionSeenState {
  const existing = normalize(readUiValue<unknown>(STORAGE_KEY, null));
  if (existing) return existing;
  const fresh: SessionSeenState = { baseline: now, seen: {} };
  writeUiValue(STORAGE_KEY, fresh);
  return fresh;
}

export function markSessionSeen(sessionId: string, at: number = Date.now()): SessionSeenState {
  const state = ensureSessionSeenBaseline(at);
  const id = sessionId.trim();
  if (!id || (state.seen[id] ?? 0) >= at) return state;
  const entries = Object.entries({ ...state.seen, [id]: at })
    .sort((a, b) => b[1] - a[1])
    .slice(0, MAX_ENTRIES);
  const next: SessionSeenState = { baseline: state.baseline, seen: Object.fromEntries(entries) };
  writeUiValue(STORAGE_KEY, next);
  return next;
}

/** lastActivityMs：会话最近一次活动（毫秒）。 */
export function isSessionUnread(sessionId: string, lastActivityMs: number, state: SessionSeenState): boolean {
  const seenAt = state.seen[sessionId] ?? state.baseline;
  return lastActivityMs > seenAt + SLACK_MS;
}

export function subscribeSessionSeenState(listener: () => void): () => void {
  return subscribeUiStore(listener);
}
