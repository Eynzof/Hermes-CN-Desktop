import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { useSetAtom } from "jotai";
import type { SessionSummary } from "@hermes/protocol";
import { sessionRowKey } from "@/lib/session-profile";
import { sessionIdMatches } from "@/lib/session-activity";
import type { PinnedTopRenderItem } from "@/components/app-shell/workbench-chats-pane";
import {
  areVisibleSidebarSessionsEqual,
  visibleSidebarSessionsAtom,
  type VisibleSidebarSession,
} from "@/stores/sidebar-collapse";

export const DEFAULT_FREEZE_LEAVE_DEBOUNCE_MS = 250;
export const DEFAULT_FREEZE_SCROLL_SETTLE_MS = 250;

const pinnedTopItemKey = (item: PinnedTopRenderItem): string => item.topId;

export interface HoverFrozenOrderOptions {
  /** When true, keep the captured key order instead of adopting incoming reorders. */
  frozen: boolean;
  /** Changing this token resets the frozen snapshot immediately (e.g. filter/sort/manual drag). */
  resetKey?: string | number;
}

/**
 * Pure reconciliation of `items` against a frozen key snapshot:
 * - Existing items stay in their frozen positions while receiving their latest object data
 *   (so status icons, unread indicators, and preview text update live in place).
 * - Deleted or archived items disappear cleanly.
 * - Newly arriving items append cleanly at the tail so rows under the cursor never shift.
 */
export function reconcileFrozenOrder<T>(
  items: readonly T[],
  keyOf: (item: T) => string,
  frozenKeys: readonly string[],
): { ordered: T[]; nextKeys: string[] } {
  if (items.length === 0) {
    return { ordered: [], nextKeys: [...frozenKeys] };
  }
  const byKey = new Map<string, T>();
  for (const item of items) {
    const key = keyOf(item);
    if (!byKey.has(key)) byKey.set(key, item);
  }

  const placed = new Set<string>();
  const ordered: T[] = [];
  for (const key of frozenKeys) {
    const latest = byKey.get(key);
    if (latest !== undefined && !placed.has(key)) {
      ordered.push(latest);
      placed.add(key);
    }
  }

  const appendedKeys: string[] = [];
  for (const item of items) {
    const key = keyOf(item);
    if (!placed.has(key)) {
      ordered.push(item);
      placed.add(key);
      appendedKeys.push(key);
    }
  }

  const nextKeys = appendedKeys.length > 0 ? [...frozenKeys, ...appendedKeys] : [...frozenKeys];
  return { ordered, nextKeys };
}

/**
 * Freeze the visual key order of a list while `options.frozen` is true.
 * Live updates to existing items still flow through in place; unfreezing immediately
 * releases back to the latest authoritative `items` order.
 */
export function useHoverFrozenOrder<T>(
  items: readonly T[],
  keyOf: (item: T) => string,
  options: HoverFrozenOrderOptions,
): T[] {
  const { frozen, resetKey } = options;
  const snapshotRef = useRef<{ keys: string[]; resetKey: string | number | undefined } | null>(null);
  const lastRenderedKeysRef = useRef<string[]>([]);

  const ordered = useMemo(() => {
    if (!frozen) {
      snapshotRef.current = null;
      const liveKeys = items.map(keyOf);
      lastRenderedKeysRef.current = liveKeys;
      return items as T[];
    }

    if (snapshotRef.current === null) {
      const seedKeys =
        lastRenderedKeysRef.current.length > 0 ? lastRenderedKeysRef.current : items.map(keyOf);
      snapshotRef.current = { keys: [...seedKeys], resetKey };
    } else if (snapshotRef.current.resetKey !== resetKey) {
      snapshotRef.current = { keys: items.map(keyOf), resetKey };
    }

    const reconciled = reconcileFrozenOrder(items, keyOf, snapshotRef.current.keys);
    snapshotRef.current = { keys: reconciled.nextKeys, resetKey };
    lastRenderedKeysRef.current = reconciled.ordered.map(keyOf);
    return reconciled.ordered;
  }, [frozen, items, keyOf, resetKey]);

  return ordered;
}

/**
 * Freeze both top-level pinned/folder item order and each folder's nested sessions order.
 */
export function useHoverFrozenPinnedTopItems(
  items: readonly PinnedTopRenderItem[],
  options: HoverFrozenOrderOptions,
): PinnedTopRenderItem[] {
  const topFrozen = useHoverFrozenOrder(items, pinnedTopItemKey, options);
  const folderSnapshotsRef = useRef<{
    map: Map<string, string[]>;
    resetKey: string | number | undefined;
  } | null>(null);
  const lastFolderKeysRef = useRef<Map<string, string[]>>(new Map());

  return useMemo(() => {
    if (!options.frozen) {
      folderSnapshotsRef.current = null;
      const nextLast = new Map<string, string[]>();
      for (const item of topFrozen) {
        if (item.type === "folder") {
          nextLast.set(item.folder.id, item.sessions.map(sessionRowKey));
        }
      }
      lastFolderKeysRef.current = nextLast;
      return topFrozen;
    }

    if (
      folderSnapshotsRef.current === null ||
      folderSnapshotsRef.current.resetKey !== options.resetKey
    ) {
      const seed = new Map<string, string[]>();
      const usePrev = folderSnapshotsRef.current === null;
      for (const item of topFrozen) {
        if (item.type === "folder") {
          const prev = usePrev ? lastFolderKeysRef.current.get(item.folder.id) : undefined;
          seed.set(item.folder.id, prev && prev.length > 0 ? [...prev] : item.sessions.map(sessionRowKey));
        }
      }
      folderSnapshotsRef.current = { map: seed, resetKey: options.resetKey };
    }

    const activeMap = folderSnapshotsRef.current.map;
    const nextLast = new Map<string, string[]>();
    const result = topFrozen.map((item) => {
      if (item.type !== "folder") return item;
      const frozenKeys = activeMap.get(item.folder.id) ?? item.sessions.map(sessionRowKey);
      const reconciled = reconcileFrozenOrder(item.sessions, sessionRowKey, frozenKeys);
      activeMap.set(item.folder.id, reconciled.nextKeys);
      nextLast.set(item.folder.id, reconciled.ordered.map(sessionRowKey));
      if (
        reconciled.ordered.length === item.sessions.length &&
        reconciled.ordered.every((sess, idx) => sess === item.sessions[idx])
      ) {
        return item;
      }
      return { ...item, sessions: reconciled.ordered };
    });
    lastFolderKeysRef.current = nextLast;
    return result;
  }, [options.frozen, options.resetKey, topFrozen]);
}

export interface SidebarFreezeInteractionOptions {
  /** Feature flag gate (`sidebarHoverFreeze`). When false, always unfrozen immediately. */
  enabled: boolean;
  /** True while a row or folder context menu / popover is open. */
  menuOpen: boolean;
  /** Debounce after pointer leaves sidebar before releasing frozen order (default 250ms). */
  leaveDebounceMs?: number;
  /** Debounce after last scroll event before treating scroll as settled (default 250ms). */
  scrollSettleMs?: number;
}

export interface SidebarFreezeInteractionResult {
  frozen: boolean;
  containerProps: {
    onPointerEnter: (event: ReactPointerEvent<HTMLElement>) => void;
    onPointerLeave: (event: ReactPointerEvent<HTMLElement>) => void;
    onPointerDownCapture: () => void;
    onScrollCapture: () => void;
  };
}

/**
 * Tracks all user interactions that should hold sidebar row order steady:
 * pointer hover (with 250ms leave debounce), pointer press, active scrolling,
 * and open row/folder context menus.
 */
export function useSidebarFreezeInteraction({
  enabled,
  menuOpen,
  leaveDebounceMs = DEFAULT_FREEZE_LEAVE_DEBOUNCE_MS,
  scrollSettleMs = DEFAULT_FREEZE_SCROLL_SETTLE_MS,
}: SidebarFreezeInteractionOptions): SidebarFreezeInteractionResult {
  const [hovered, setHovered] = useState(false);
  const [pressed, setPressed] = useState(false);
  const [scrolling, setScrolling] = useState(false);
  const leaveTimerRef = useRef<number | null>(null);
  const scrollTimerRef = useRef<number | null>(null);

  const clearLeaveTimer = useCallback(() => {
    if (leaveTimerRef.current !== null) {
      window.clearTimeout(leaveTimerRef.current);
      leaveTimerRef.current = null;
    }
  }, []);

  const clearScrollTimer = useCallback(() => {
    if (scrollTimerRef.current !== null) {
      window.clearTimeout(scrollTimerRef.current);
      scrollTimerRef.current = null;
    }
  }, []);

  const clearAllTransient = useCallback(() => {
    clearLeaveTimer();
    clearScrollTimer();
    setHovered(false);
    setPressed(false);
    setScrolling(false);
  }, [clearLeaveTimer, clearScrollTimer]);

  useEffect(() => {
    if (!enabled) clearAllTransient();
  }, [clearAllTransient, enabled]);

  useEffect(() => {
    if (!enabled || (!hovered && !pressed && !scrolling)) return;
    const onWindowBlur = () => clearAllTransient();
    const onVisibilityChange = () => {
      if (typeof document !== "undefined" && document.hidden) clearAllTransient();
    };
    window.addEventListener("blur", onWindowBlur);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.removeEventListener("blur", onWindowBlur);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [clearAllTransient, enabled, hovered, pressed, scrolling]);

  useEffect(() => {
    if (!pressed) return;
    const release = () => setPressed(false);
    window.addEventListener("pointerup", release, true);
    window.addEventListener("pointercancel", release, true);
    return () => {
      window.removeEventListener("pointerup", release, true);
      window.removeEventListener("pointercancel", release, true);
    };
  }, [pressed]);

  useEffect(
    () => () => {
      clearLeaveTimer();
      clearScrollTimer();
    },
    [clearLeaveTimer, clearScrollTimer],
  );

  const onPointerEnter = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      if (!enabled || event.pointerType === "touch") return;
      clearLeaveTimer();
      setHovered(true);
    },
    [clearLeaveTimer, enabled],
  );

  const onPointerLeave = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      if (!enabled || event.pointerType === "touch") return;
      clearLeaveTimer();
      leaveTimerRef.current = window.setTimeout(() => {
        leaveTimerRef.current = null;
        setHovered(false);
      }, leaveDebounceMs);
    },
    [clearLeaveTimer, enabled, leaveDebounceMs],
  );

  const onPointerDownCapture = useCallback(() => {
    if (!enabled) return;
    setPressed(true);
  }, [enabled]);

  const onScrollCapture = useCallback(() => {
    if (!enabled) return;
    clearScrollTimer();
    setScrolling(true);
    scrollTimerRef.current = window.setTimeout(() => {
      scrollTimerRef.current = null;
      setScrolling(false);
    }, scrollSettleMs);
  }, [clearScrollTimer, enabled, scrollSettleMs]);

  const frozen = enabled && (hovered || pressed || scrolling || menuOpen);

  const containerProps = useMemo(
    () => ({
      onPointerEnter,
      onPointerLeave,
      onPointerDownCapture,
      onScrollCapture,
    }),
    [onPointerDownCapture, onPointerEnter, onPointerLeave, onScrollCapture],
  );

  return { frozen, containerProps };
}

export interface CollectVisibleSidebarSessionsInput {
  isFilteredView: boolean;
  filteredSessions: readonly SessionSummary[];
  active: readonly SessionSummary[];
  pinnedTopItems: readonly PinnedTopRenderItem[];
  recent: readonly SessionSummary[];
  collapsedFolderIds: ReadonlySet<string>;
  uncategorizedCollapsed: boolean;
  activeSessionId: string | null;
  activeOwner: string;
  ownerOf: (sess: SessionSummary) => string;
}

/**
 * Flatten the currently visible on-screen session rows into linear navigation order
 * for `⌥↑` / `⌥↓`, skipping collapsed groups (except keeping an active chat inside
 * a collapsed folder so stepping away from it works smoothly).
 */
export function collectVisibleSidebarSessions({
  isFilteredView,
  filteredSessions,
  active,
  pinnedTopItems,
  recent,
  collapsedFolderIds,
  uncategorizedCollapsed,
  activeSessionId,
  activeOwner,
  ownerOf,
}: CollectVisibleSidebarSessionsInput): VisibleSidebarSession[] {
  const seen = new Set<string>();
  const out: VisibleSidebarSession[] = [];
  const push = (sess: SessionSummary) => {
    const profile = ownerOf(sess);
    const key = `${profile}:${sess.id}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ id: sess.id, profile });
  };

  if (isFilteredView) {
    for (const sess of filteredSessions) push(sess);
    return out;
  }

  for (const sess of active) push(sess);

  for (const item of pinnedTopItems) {
    if (item.type === "pin") {
      push(item.session);
      continue;
    }
    if (!collapsedFolderIds.has(item.folder.id)) {
      for (const sess of item.sessions) push(sess);
    } else if (activeSessionId) {
      const openInside = item.sessions.find(
        (sess) => ownerOf(sess) === activeOwner && sessionIdMatches(sess.id, activeSessionId),
      );
      if (openInside) push(openInside);
    }
  }

  if (!uncategorizedCollapsed) {
    for (const sess of recent) push(sess);
  }

  return out;
}

export interface UseWorkbenchFrozenListsArgs {
  enabled: boolean;
  /** Only publish visible sessions to `visibleSidebarSessionsAtom` while on the chats rail view. */
  publishVisible?: boolean;
  menuOpen: boolean;
  resetKey: string;
  isFilteredView: boolean;
  filteredSessions: readonly SessionSummary[];
  active: readonly SessionSummary[];
  pinnedTopItems: readonly PinnedTopRenderItem[];
  recent: readonly SessionSummary[];
  collapsedFolderIds: ReadonlySet<string>;
  uncategorizedCollapsed: boolean;
  activeSessionId: string | null;
  activeOwner: string;
  ownerOf: (sess: SessionSummary) => string;
}

/**
 * Cohesive sidebar hook combining hover/press/scroll/menu order freeze across
 * all workbench lists with live publication of visible on-screen session order
 * to `visibleSidebarSessionsAtom` (for `⌥↑` / `⌥↓` keyboard stepping).
 */
export function useWorkbenchFrozenLists({
  enabled,
  publishVisible = true,
  menuOpen,
  resetKey,
  isFilteredView,
  filteredSessions,
  active,
  pinnedTopItems,
  recent,
  collapsedFolderIds,
  uncategorizedCollapsed,
  activeSessionId,
  activeOwner,
  ownerOf,
}: UseWorkbenchFrozenListsArgs) {
  const setVisibleSidebarSessions = useSetAtom(visibleSidebarSessionsAtom);
  const { frozen, containerProps } = useSidebarFreezeInteraction({ enabled, menuOpen });
  const freezeOpts = useMemo(() => ({ frozen, resetKey }), [frozen, resetKey]);
  const displayedFilteredSessions = useHoverFrozenOrder(filteredSessions, sessionRowKey, freezeOpts);
  const displayedActive = useHoverFrozenOrder(active, sessionRowKey, freezeOpts);
  const displayedPinnedTopItems = useHoverFrozenPinnedTopItems(pinnedTopItems, freezeOpts);
  const displayedRecent = useHoverFrozenOrder(recent, sessionRowKey, freezeOpts);

  const visibleSessions = useMemo(
    () =>
      collectVisibleSidebarSessions({
        isFilteredView,
        filteredSessions: displayedFilteredSessions,
        active: displayedActive,
        pinnedTopItems: displayedPinnedTopItems,
        recent: displayedRecent,
        collapsedFolderIds,
        uncategorizedCollapsed,
        activeSessionId,
        activeOwner,
        ownerOf,
      }),
    [
      activeOwner,
      activeSessionId,
      collapsedFolderIds,
      displayedActive,
      displayedFilteredSessions,
      displayedPinnedTopItems,
      displayedRecent,
      isFilteredView,
      ownerOf,
      uncategorizedCollapsed,
    ],
  );

  useEffect(() => {
    if (!publishVisible) return;
    setVisibleSidebarSessions((prev) =>
      areVisibleSidebarSessionsEqual(prev, visibleSessions) ? prev : visibleSessions,
    );
  }, [publishVisible, setVisibleSidebarSessions, visibleSessions]);

  return {
    orderFrozen: frozen,
    containerProps,
    displayedFilteredSessions,
    displayedActive,
    displayedPinnedTopItems,
    displayedRecent,
  };
}

