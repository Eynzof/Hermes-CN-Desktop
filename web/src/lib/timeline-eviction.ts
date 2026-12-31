// Session mutations must not import the timeline renderer or its Markdown dependencies.
export type PoolEvictListener = (key: string | null) => void;
const poolEvictListeners = new Set<PoolEvictListener>();
const pendingEvictions = new Set<string>();

export function subscribeTimelineEvictions(listener: PoolEvictListener) {
  poolEvictListeners.add(listener);
  return () => { poolEvictListeners.delete(listener); };
}

export function consumeTimelineEviction(key: string) {
  return pendingEvictions.delete(key);
}

/** Evict a single pooled session pane (e.g. after delete/archive/tip-redirect). */
export function evictTimelinePoolEntry(key: string): void {
  if (!key) return;
  pendingEvictions.add(key);
  for (const listener of poolEvictListeners) listener(key);
}

/** Evict all hidden pooled session panes (e.g. connection or profile host change). */
export function clearTimelinePool(): void {
  pendingEvictions.clear();
  for (const listener of poolEvictListeners) listener(null);
}
