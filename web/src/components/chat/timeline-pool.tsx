import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import { MessageTimeline, type MessageTimelineProps } from "./message-timeline";
import s from "./timeline-pool.module.css";

/** Maximum number of recently visited session timelines kept warm in DOM. */
export const TIMELINE_POOL_MAX_ENTRIES = 4;

interface PoolEntry {
  key: string;
  props: MessageTimelineProps;
}

type PoolEvictListener = (key: string | null) => void;
const poolEvictListeners = new Set<PoolEvictListener>();
const pendingEvictions = new Set<string>();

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

export interface TimelinePoolProps {
  /** Composite key `${ownerProfile}:${sessionId}`; empty string bypasses pooling. */
  activeKey: string;
  /** Layout token (e.g. conversationWidthMode); changes evict hidden panes to avoid stale widths. */
  layoutKey?: string;
  /** Props for the currently active MessageTimeline. */
  activeProps: MessageTimelineProps;
  /** Maximum pooled timelines (default 4). */
  maxEntries?: number;
}

/**
 * Bounded Keep-Alive pool for `MessageTimeline` panes.
 *
 * Keeps up to `maxEntries` recently viewed timelines mounted in `visibility: hidden` + `inert`
 * slots with observers/timers suspended and trimmed to a small trailing slice, turning hot
 * switches among recent conversations into an instant CSS visibility flip (0 React remounts,
 * 0 markdown reparses, 0 skeleton flashes).
 */
const MemoTimelineSlot = memo(
  function TimelineSlot({
    poolKey,
    isActive,
    props,
  }: {
    poolKey: string;
    isActive: boolean;
    props: MessageTimelineProps;
  }) {
    const slotRef = useRef<HTMLDivElement | null>(null);
    const lastWidthRef = useRef<number>(0);

    // Lock inactive slot width to its last active pixel width so sidebar collapse/expand,
    // drag resize, and PreviewRail toggles never reflow hidden pooled chat timelines while
    // keeping scrollTop intact in WebKit.
    useLayoutEffect(() => {
      const el = slotRef.current;
      if (!el) return;
      if (isActive) {
        el.style.width = "";
        const measure = () => {
          const nextWidth = Math.round(el.getBoundingClientRect().width || el.offsetWidth || 0);
          if (nextWidth > 0) lastWidthRef.current = nextWidth;
        };
        measure();
        if (typeof ResizeObserver === "undefined") return;
        const observer = new ResizeObserver(measure);
        observer.observe(el);
        return () => {
          observer.disconnect();
        };
      }
      const lockedWidth = lastWidthRef.current;
      el.style.width = lockedWidth > 0 ? `${lockedWidth}px` : "100%";
    }, [isActive]);

    const paneProps: MessageTimelineProps = isActive
      ? {
          ...props,
          active: true,
          sessionKey: poolKey,
        }
      : {
          ...props,
          active: false,
          sessionKey: poolKey,
          jumpRef: undefined,
          pinRef: undefined,
          autoTts: false,
          findOpen: false,
          findExternal: undefined,
          pendingApproval: undefined,
          hasPendingOverlay: false,
          emptyState: undefined,
          retryWait: undefined,
          onRetryNow: undefined,
          retryModelSwitch: undefined,
          onRetryError: undefined,
          onCompress: undefined,
          compressDisabled: true,
          loading: false,
        };

    return (
      <div
        ref={slotRef}
        className={s.poolSlot}
        data-part="timeline-pool-slot"
        data-pool-key={poolKey}
        data-pool-active={isActive ? "true" : "false"}
        aria-hidden={!isActive || undefined}
        inert={!isActive ? true : undefined}
      >
        <MessageTimeline {...paneProps} />
      </div>
    );
  },
  (prev, next) => {
    if (prev.poolKey !== next.poolKey || prev.isActive !== next.isActive) return false;
    // Hidden slots stay completely frozen (0 React reconciliation work while inactive).
    if (!next.isActive) return true;
    return prev.props === next.props;
  },
);

export function TimelinePool({
  activeKey,
  layoutKey = "",
  activeProps,
  maxEntries = TIMELINE_POOL_MAX_ENTRIES,
}: TimelinePoolProps) {
  const safeMax = Math.max(1, maxEntries);
  const [entries, setEntries] = useState<PoolEntry[]>(() =>
    activeKey ? [{ key: activeKey, props: activeProps }] : [],
  );
  const prevLayoutKeyRef = useRef(layoutKey);

  // Synchronously maintain the LRU pool during render via ref + state snapshot so
  // switching activeKey renders the target pane on the very first commit frame.
  const entriesRef = useRef<PoolEntry[]>(entries);
  const layoutChanged = prevLayoutKeyRef.current !== layoutKey;
  if (layoutChanged) {
    prevLayoutKeyRef.current = layoutKey;
  }

  const nextEntries: PoolEntry[] = [];
  if (activeKey) {
    // Keep existing inactive entries (unless layout changed or key was marked evicted).
    if (!layoutChanged) {
      for (const entry of entriesRef.current) {
        if (entry.key === activeKey) continue;
        if (pendingEvictions.has(entry.key)) {
          pendingEvictions.delete(entry.key);
          continue;
        }
        nextEntries.push(entry);
      }
    }
    // Trim oldest inactive entries to stay within safeMax - 1.
    while (nextEntries.length >= safeMax) {
      nextEntries.shift();
    }
    // Active entry always carries fresh props at the MRU end.
    nextEntries.push({ key: activeKey, props: activeProps });
  }
  entriesRef.current = nextEntries;

  // Persist structural changes (new/evicted keys) into state so future evictions re-render cleanly.
  const keysSignature = nextEntries.map((e) => e.key).join("\0");
  useEffect(() => {
    setEntries((prev) => {
      const prevSig = prev.map((e) => e.key).join("\0");
      if (prevSig === keysSignature && !layoutChanged) return prev;
      return entriesRef.current;
    });
  }, [keysSignature, layoutChanged]);

  // Listen for imperative evictions (session deleted/archived or host changed).
  useEffect(() => {
    const listener: PoolEvictListener = (targetKey) => {
      const filtered = entriesRef.current.filter((entry) => {
        if (entry.key === activeKey) return true;
        if (targetKey === null) return false;
        return entry.key !== targetKey;
      });
      if (filtered.length !== entriesRef.current.length) {
        entriesRef.current = filtered;
        setEntries(filtered);
      }
    };
    poolEvictListeners.add(listener);
    return () => {
      poolEvictListeners.delete(listener);
    };
  }, [activeKey]);

  if (!activeKey) {
    return <MessageTimeline {...activeProps} active />;
  }

  return (
    <div className={s.poolHost} data-part="timeline-pool">
      {nextEntries.map((entry) => (
        <MemoTimelineSlot
          key={entry.key}
          poolKey={entry.key}
          isActive={entry.key === activeKey}
          props={entry.props}
        />
      ))}
    </div>
  );
}
