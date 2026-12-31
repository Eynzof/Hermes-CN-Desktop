import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import type { ChatMessage } from "@/components/chat/chat-types";
import { getDemoModeSnapshot } from "@/demo/flag";
import { resolvePersistentSessionId } from "@/lib/session-map";
import {
  flushDebouncedUiWrites,
  peekUiValue,
  registerBeforeUiFlush,
  uiStoreGeneration,
  writeUiValue,
  writeUiValueDebounced,
} from "@/lib/ui-store";

export const READ_ANCHORS_STORAGE_KEY = "hermes.session-read-anchors.v1";
const MAX_STORED_ANCHORS = 200;
const ANCHOR_CAPTURE_DEBOUNCE_MS = 180;
const ANCHOR_WRITE_DEBOUNCE_MS = 320;
const BOTTOM_THRESHOLD_PX = 16;
const UNREAD_DIVIDER_LEAD_PX = 48;

export interface SessionReadAnchor {
  messageId: string | null;
  offsetPx: number;
  wasAtBottom: boolean;
  lastReadMessageId: string | null;
  updatedAt: number;
}

export interface UnreadVisitMarker {
  lastReadAt?: number | null;
  activityStamp?: number;
  recordedAt: number;
}

export type OpenPlacement =
  | { kind: "unread-divider"; messageId: string; index: number }
  | { kind: "anchor"; messageId: string; offsetPx: number; index: number }
  | { kind: "bottom" };

type Listener = () => void;

const unreadVisits = new Map<string, UnreadVisitMarker>();
const unreadVisitListeners = new Set<Listener>();

function notifyUnreadVisits(): void {
  unreadVisitListeners.forEach((listener) => listener());
}

/** Build a canonical per-session storage key matching TimelinePool (`profile:persistentSessionId`). */
export function buildReadAnchorKey(
  profile?: string | null,
  sessionId?: string | null,
  sessionKey?: string | null,
): string | null {
  const trimmedKey = sessionKey?.trim();
  if (trimmedKey && trimmedKey.includes(":")) {
    const sep = trimmedKey.indexOf(":");
    const keyProfile = trimmedKey.slice(0, sep).trim() || "default";
    const rawId = trimmedKey.slice(sep + 1).trim();
    if (!rawId) return null;
    const persistentId = resolvePersistentSessionId(rawId) ?? rawId;
    return `${keyProfile}:${persistentId}`;
  }
  const trimmedId = sessionId?.trim();
  if (!trimmedId) return null;
  const normalizedProfile = profile?.trim() || "default";
  const persistentId = resolvePersistentSessionId(trimmedId) ?? trimmedId;
  return `${normalizedProfile}:${persistentId}`;
}

function isValidAnchor(value: unknown): value is SessionReadAnchor {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const rec = value as Record<string, unknown>;
  const validMessageId = rec.messageId === null || typeof rec.messageId === "string";
  const validLastRead = rec.lastReadMessageId === null || typeof rec.lastReadMessageId === "string";
  return (
    validMessageId &&
    validLastRead &&
    typeof rec.offsetPx === "number" &&
    Number.isFinite(rec.offsetPx) &&
    typeof rec.wasAtBottom === "boolean"
  );
}

let cachedRawMap: unknown = undefined;
let cachedRawGen = -1;
let cachedAnchorMap: Record<string, SessionReadAnchor> = {};

function peekAnchorMap(): Record<string, SessionReadAnchor> {
  const raw = peekUiValue(READ_ANCHORS_STORAGE_KEY);
  const gen = uiStoreGeneration();
  if (raw === cachedRawMap && gen === cachedRawGen) return cachedAnchorMap;
  cachedRawMap = raw;
  cachedRawGen = gen;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    cachedAnchorMap = {};
    return cachedAnchorMap;
  }
  const out: Record<string, SessionReadAnchor> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (isValidAnchor(value)) {
      out[key] = {
        messageId: value.messageId,
        offsetPx: Math.round(value.offsetPx),
        wasAtBottom: value.wasAtBottom,
        lastReadMessageId: value.lastReadMessageId,
        updatedAt: typeof value.updatedAt === "number" && Number.isFinite(value.updatedAt) ? value.updatedAt : 0,
      };
    }
  }
  cachedAnchorMap = out;
  return out;
}

function pruneAnchorMap(map: Record<string, SessionReadAnchor>): Record<string, SessionReadAnchor> {
  const entries = Object.entries(map);
  if (entries.length <= MAX_STORED_ANCHORS) return map;
  entries.sort((a, b) => (b[1].updatedAt ?? 0) - (a[1].updatedAt ?? 0));
  return Object.fromEntries(entries.slice(0, MAX_STORED_ANCHORS));
}

function isDemoAnchorKey(key: string | null | undefined): boolean {
  if (!key) return false;
  const sep = key.indexOf(":");
  const sessionPart = sep >= 0 ? key.slice(sep + 1) : key;
  return sessionPart.startsWith("demo-");
}

function shouldBlockAnchorPersistence(key?: string | null): boolean {
  const demo = getDemoModeSnapshot();
  if (demo.active || demo.exiting || demo.exitingTargetPath !== null) {
    return true;
  }
  return isDemoAnchorKey(key);
}

export function readSessionReadAnchor(key: string | null | undefined): SessionReadAnchor | null {
  if (!key) return null;
  return peekAnchorMap()[key] ?? null;
}

export function writeSessionReadAnchor(
  key: string | null | undefined,
  anchor: Omit<SessionReadAnchor, "updatedAt"> & { updatedAt?: number },
  options: { immediate?: boolean } = {},
): boolean {
  if (!key || shouldBlockAnchorPersistence(key)) return false;
  const map: Record<string, SessionReadAnchor> = {
    ...peekAnchorMap(),
    [key]: {
      messageId: anchor.messageId,
      offsetPx: Math.round(anchor.offsetPx),
      wasAtBottom: anchor.wasAtBottom,
      lastReadMessageId: anchor.lastReadMessageId,
      updatedAt: anchor.updatedAt ?? Date.now(),
    },
  };
  const next = pruneAnchorMap(map);
  return options.immediate
    ? writeUiValue(READ_ANCHORS_STORAGE_KEY, next, { notifyGlobal: false, skipClone: true })
    : writeUiValueDebounced(READ_ANCHORS_STORAGE_KEY, next, ANCHOR_WRITE_DEBOUNCE_MS, { notifyGlobal: false, skipClone: true });
}

export function recordUnreadVisit(
  key: string | null | undefined,
  marker: Omit<UnreadVisitMarker, "recordedAt"> = {},
): void {
  if (!key) return;
  const prev = unreadVisits.get(key);
  if (
    prev &&
    prev.activityStamp === marker.activityStamp &&
    prev.lastReadAt === marker.lastReadAt
  ) {
    return;
  }
  unreadVisits.set(key, {
    lastReadAt: marker.lastReadAt ?? null,
    activityStamp: marker.activityStamp,
    recordedAt: Date.now(),
  });
  notifyUnreadVisits();
}

export function getUnreadVisit(key: string | null | undefined): UnreadVisitMarker | null {
  if (!key) return null;
  return unreadVisits.get(key) ?? null;
}

export function clearUnreadVisit(key: string | null | undefined): void {
  if (!key || !unreadVisits.has(key)) return;
  unreadVisits.delete(key);
  notifyUnreadVisits();
}

export function subscribeUnreadVisit(listener: Listener): () => void {
  unreadVisitListeners.add(listener);
  return () => {
    unreadVisitListeners.delete(listener);
  };
}

export function __resetReadAnchorsForTests(): void {
  cachedRawMap = undefined;
  cachedRawGen = -1;
  cachedAnchorMap = {};
  unreadVisits.clear();
  notifyUnreadVisits();
}

function toTimestampMs(value: number): number {
  return value > 1e12 ? value : value * 1000;
}

/**
 * Determine where a reopened chat should land, following Monoid `chat_open_place`:
 *   1. Unread divider ("以下为新消息") when unread messages exist since last read
 *   2. Saved non-bottom reading anchor
 *   3. Bottom (default)
 */
export function resolveOpenPlacement(
  messages: readonly ChatMessage[],
  anchor: SessionReadAnchor | null,
  unreadVisit: UnreadVisitMarker | null,
): OpenPlacement {
  if (messages.length === 0) return { kind: "bottom" };

  // Priority 1: Unread divider
  if (anchor?.lastReadMessageId) {
    const lastReadIdx = messages.findIndex((m) => m.id === anchor.lastReadMessageId);
    if (lastReadIdx >= 0 && lastReadIdx < messages.length - 1) {
      const firstUnreadIndex = lastReadIdx + 1;
      const firstUnread = messages[firstUnreadIndex]!;
      return { kind: "unread-divider", messageId: firstUnread.id, index: firstUnreadIndex };
    }
  }

  if (unreadVisit) {
    if (typeof unreadVisit.lastReadAt === "number" && unreadVisit.lastReadAt > 0) {
      const cutoffMs = toTimestampMs(unreadVisit.lastReadAt);
      const firstAfter = messages.findIndex((m, idx) => idx > 0 && m.createdAt > cutoffMs);
      if (firstAfter > 0) {
        return { kind: "unread-divider", messageId: messages[firstAfter]!.id, index: firstAfter };
      }
    }
    // Fallback for sessions marked unread without a prior client anchor or last_read_at:
    // mark the start of the latest trailing assistant/system burst if preceded by earlier turns.
    let tailStart = messages.length - 1;
    while (tailStart > 0 && messages[tailStart - 1]!.role !== "user") {
      tailStart -= 1;
    }
    if (tailStart > 0) {
      return { kind: "unread-divider", messageId: messages[tailStart]!.id, index: tailStart };
    }
  }

  // Priority 2: Saved non-bottom reading anchor
  if (anchor && !anchor.wasAtBottom && anchor.messageId) {
    const idx = messages.findIndex((m) => m.id === anchor.messageId);
    if (idx >= 0) {
      return {
        kind: "anchor",
        messageId: anchor.messageId,
        offsetPx: anchor.offsetPx,
        index: idx,
      };
    }
  }

  // Priority 3: Bottom
  return { kind: "bottom" };
}

function advanceLastReadMessageId(
  messages: readonly ChatMessage[],
  prevId: string | null | undefined,
  candidateId: string | null,
): string | null {
  if (!candidateId) return prevId ?? null;
  if (!prevId) return candidateId;
  const prevIdx = messages.findIndex((m) => m.id === prevId);
  const candIdx = messages.findIndex((m) => m.id === candidateId);
  if (candIdx < 0) return prevId;
  if (prevIdx < 0) return candidateId;
  return candIdx >= prevIdx ? candidateId : prevId;
}

/**
 * Snapshot the current viewport's top visible message and monotonic read cursor.
 */
export function captureViewportReadAnchor(
  viewport: HTMLElement,
  content: HTMLElement,
  messages: readonly ChatMessage[],
  prevLastReadMessageId?: string | null,
): SessionReadAnchor | null {
  if (messages.length === 0) return null;
  const distanceToBottom = Math.max(0, viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop);
  const wasAtBottom = distanceToBottom <= BOTTOM_THRESHOLD_PX;
  const latestId = messages[messages.length - 1]?.id ?? null;

  const viewportRect = viewport.getBoundingClientRect();
  const hasViewportRect = viewportRect.height > 0;
  const items = content.querySelectorAll<HTMLElement>('[data-part="timeline-item"][data-message-id]');

  let topMessageId: string | null = null;
  let offsetPx = 0;
  let lastVisibleId: string | null = null;

  if (hasViewportRect && items.length > 0) {
    // Binary search for the first timeline item whose bottom enters the viewport (O(log N)),
    // then walk only the visible slice and stop immediately past viewport bottom.
    let lo = 0;
    let hi = items.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (items[mid]!.getBoundingClientRect().bottom <= viewportRect.top) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    for (let i = lo; i < items.length; i += 1) {
      const item = items[i]!;
      const id = item.dataset.messageId;
      if (!id) continue;
      const rect = item.getBoundingClientRect();
      const relTop = rect.top - viewportRect.top;
      const relBottom = rect.bottom - viewportRect.top;
      if (topMessageId === null && relBottom > 0) {
        topMessageId = id;
        offsetPx = Math.round(relTop);
      }
      if (relTop <= viewportRect.height) {
        lastVisibleId = id;
      } else {
        break;
      }
    }
  }

  if (topMessageId === null) {
    topMessageId = wasAtBottom ? latestId : (messages[0]?.id ?? null);
    offsetPx = 0;
  }

  const candidateReadId = wasAtBottom ? latestId : lastVisibleId;
  const lastReadMessageId = advanceLastReadMessageId(messages, prevLastReadMessageId, candidateReadId);

  return {
    messageId: topMessageId,
    offsetPx,
    wasAtBottom,
    lastReadMessageId,
    updatedAt: Date.now(),
  };
}

const useIsomorphicLayout = typeof window === "undefined" ? useEffect : useLayoutEffect;

function escapeAttr(value: string): string {
  return typeof CSS !== "undefined" && typeof CSS.escape === "function"
    ? CSS.escape(value)
    : value.replace(/["\\]/g, "\\$&");
}

function findTimelineMessageNode(content: HTMLElement, messageId: string): HTMLElement | null {
  const direct = content.querySelector<HTMLElement>(
    `[data-part="timeline-item"][data-message-id="${escapeAttr(messageId)}"]`,
  );
  if (direct) return direct;
  const folded = content.querySelectorAll<HTMLElement>('[data-part="timeline-item"][data-folded-ids]');
  for (const item of folded) {
    const ids = item.dataset.foldedIds;
    if (ids && ids.split("\0").includes(messageId)) return item;
  }
  return null;
}

export interface UseTimelineReadAnchorParams {
  anchorKey: string | null;
  active: boolean;
  loading: boolean;
  visibleMessages: readonly ChatMessage[];
  mountedWindowStart: number;
  containerRef: RefObject<HTMLDivElement | null>;
  messagesRef: RefObject<HTMLDivElement | null>;
  syncScrollTop: (nextTop: number, detach?: boolean) => void;
  onExpandWindowToIndex: (index: number) => void;
  /** Called when open placement resolves to `{ kind: "bottom" }` so a suppressed initial pin never strands at `scrollTop = 0`. */
  onFallbackToBottom?: () => void;
  explicitUnreadMessageId?: string | null;
}

export interface UseTimelineReadAnchorResult {
  unreadDividerMessageId: string | null;
  recordScrollAnchor: (immediate?: boolean) => void;
  dismissUnreadDivider: () => void;
}

/**
 * Coordinates open-placement priority (unread divider -> saved anchor -> bottom),
 * keeps the in-visit unread divider visible until the user scrolls past the latest
 * message or sends a new message, and persists per-session read anchors via `ui-store`.
 */
export function hasRestorableOpenPlacement(
  anchorKey: string | null | undefined,
  explicitUnreadMessageId?: string | null,
): boolean {
  if (explicitUnreadMessageId) return true;
  if (!anchorKey) return false;
  if (getUnreadVisit(anchorKey)) return true;
  const saved = readSessionReadAnchor(anchorKey);
  if (!saved) return false;
  return !saved.wasAtBottom && Boolean(saved.messageId);
}

export function useTimelineReadAnchor({
  anchorKey,
  active,
  loading,
  visibleMessages,
  mountedWindowStart,
  containerRef,
  messagesRef,
  syncScrollTop,
  onExpandWindowToIndex,
  onFallbackToBottom,
  explicitUnreadMessageId,
}: UseTimelineReadAnchorParams): UseTimelineReadAnchorResult {
  const [visitTick, setVisitTick] = useState(0);
  const [unreadDividerMessageId, setUnreadDividerMessageId] = useState<string | null>(
    explicitUnreadMessageId ?? null,
  );
  const placedVisitKeyRef = useRef<string | null>(null);
  const pendingPlacementRef = useRef<OpenPlacement | null>(null);
  const programmaticPlacementRef = useRef<{ top: number; userInteracted: boolean } | null>(null);
  const lastValidAnchorRef = useRef<{ key: string; anchor: SessionReadAnchor } | null>(null);
  const pendingCaptureTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingCaptureRef = useRef(false);
  const lastScrollActivityAtRef = useRef(0);
  const userMessageCountAtVisitRef = useRef<number | null>(null);
  const lastReadIdRef = useRef<string | null>(null);
  const prevActiveRef = useRef(active);
  const prevAnchorKeyRef = useRef(anchorKey);
  const activeRef = useRef(active);
  activeRef.current = active;
  const visibleMessagesRef = useRef(visibleMessages);
  visibleMessagesRef.current = visibleMessages;

  useEffect(() => subscribeUnreadVisit(() => setVisitTick((n) => n + 1)), []);

  // Track real user scroll interaction on the viewport so programmatic syncScrollTop
  // placement events (especially short unread sessions clamped to maxTop) never
  // auto-dismiss the unread divider.
  useEffect(() => {
    const viewport = containerRef.current;
    if (!active || !viewport) return;
    const markUserInteracted = () => {
      if (programmaticPlacementRef.current) {
        programmaticPlacementRef.current.userInteracted = true;
      }
    };
    const handlePointerDown = (event: PointerEvent) => {
      if (event.pointerType === "touch" || event.target === viewport) markUserInteracted();
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "ArrowDown" || event.key === "ArrowUp" || event.key === "PageDown" || event.key === "PageUp" || event.key === "Home" || event.key === "End" || event.key === " ") {
        markUserInteracted();
      }
    };
    viewport.addEventListener("wheel", markUserInteracted, { passive: true });
    viewport.addEventListener("touchstart", markUserInteracted, { passive: true });
    viewport.addEventListener("pointerdown", handlePointerDown, { passive: true });
    viewport.addEventListener("keydown", handleKeyDown);
    return () => {
      viewport.removeEventListener("wheel", markUserInteracted);
      viewport.removeEventListener("touchstart", markUserInteracted);
      viewport.removeEventListener("pointerdown", handlePointerDown);
      viewport.removeEventListener("keydown", handleKeyDown);
    };
  }, [active, containerRef]);

  const cancelPendingCapture = useCallback(() => {
    pendingCaptureRef.current = false;
    if (pendingCaptureTimerRef.current !== null) {
      clearTimeout(pendingCaptureTimerRef.current);
      pendingCaptureTimerRef.current = null;
    }
  }, []);

  const flushCachedAnchor = useCallback(() => {
    cancelPendingCapture();
    const cached = lastValidAnchorRef.current;
    if (shouldBlockAnchorPersistence(cached?.key)) {
      lastValidAnchorRef.current = null;
      return;
    }
    if (cached) {
      writeSessionReadAnchor(cached.key, cached.anchor, { immediate: true });
    }
    flushDebouncedUiWrites();
  }, [cancelPendingCapture]);

  const persistCurrentAnchor = useCallback(
    (immediate = false) => {
      cancelPendingCapture();
      if (!activeRef.current || !anchorKey || shouldBlockAnchorPersistence(anchorKey)) return;
      const viewport = containerRef.current;
      const content = messagesRef.current;
      const msgs = visibleMessagesRef.current;
      if (!viewport || !content || msgs.length === 0) return;
      if (viewport.clientHeight === 0 && viewport.scrollHeight === 0) return;
      const captured = captureViewportReadAnchor(viewport, content, msgs, lastReadIdRef.current);
      if (!captured) return;
      lastReadIdRef.current = captured.lastReadMessageId;
      lastValidAnchorRef.current = { key: anchorKey, anchor: captured };
      writeSessionReadAnchor(anchorKey, captured, { immediate });
    },
    [anchorKey, cancelPendingCapture, containerRef, messagesRef],
  );

  // Flush any deferred scroll-anchor capture right before ui-store flushes (unload/profile switch/tests),
  // ONLY while this timeline pane is still active (never re-measuring a deactivated trimmed TimelinePool DOM).
  useEffect(() => {
    if (!active) return;
    return registerBeforeUiFlush(() => {
      if (activeRef.current && pendingCaptureRef.current) {
        persistCurrentAnchor(false);
      }
    });
  }, [active, persistCurrentAnchor]);

  const scheduleDeferredCapture = useCallback(() => {
    if (!activeRef.current || !anchorKey || shouldBlockAnchorPersistence(anchorKey)) return;
    pendingCaptureRef.current = true;
    lastScrollActivityAtRef.current = Date.now();
    if (pendingCaptureTimerRef.current !== null) return;
    const run = () => {
      pendingCaptureTimerRef.current = null;
      if (!activeRef.current || !pendingCaptureRef.current) {
        pendingCaptureRef.current = false;
        return;
      }
      const remaining = ANCHOR_CAPTURE_DEBOUNCE_MS - (Date.now() - lastScrollActivityAtRef.current);
      if (remaining > 12) {
        pendingCaptureTimerRef.current = setTimeout(run, remaining);
        return;
      }
      persistCurrentAnchor(false);
    };
    pendingCaptureTimerRef.current = setTimeout(run, ANCHOR_CAPTURE_DEBOUNCE_MS);
  }, [anchorKey, persistCurrentAnchor]);

  const dismissUnreadDivider = useCallback(() => {
    programmaticPlacementRef.current = null;
    setUnreadDividerMessageId(null);
    if (anchorKey) {
      clearUnreadVisit(anchorKey);
      const latestId = visibleMessagesRef.current.at(-1)?.id ?? null;
      if (latestId) {
        lastReadIdRef.current = latestId;
        const viewport = containerRef.current;
        const content = messagesRef.current;
        if (activeRef.current && viewport && content && (viewport.clientHeight > 0 || viewport.scrollHeight > 0)) {
          const captured = captureViewportReadAnchor(viewport, content, visibleMessagesRef.current, latestId);
          if (captured) {
            lastValidAnchorRef.current = { key: anchorKey, anchor: captured };
            writeSessionReadAnchor(anchorKey, captured);
          }
        }
      }
    }
  }, [anchorKey, containerRef, messagesRef]);

  // Flush the last active-period valid anchor when switching sessions or deactivating a pooled slot.
  // NEVER re-measure DOM on deactivation because TimelinePool trims the window to the tail on the
  // same render where `active` flips to `false`.
  useIsomorphicLayout(() => {
    const keyChanged = anchorKey !== prevAnchorKeyRef.current;
    const reactivated = active && !prevActiveRef.current;
    const deactivated = !active && prevActiveRef.current;
    prevActiveRef.current = active;
    prevAnchorKeyRef.current = anchorKey;
    if (keyChanged) {
      flushCachedAnchor();
      lastValidAnchorRef.current = null;
      placedVisitKeyRef.current = null;
      pendingPlacementRef.current = null;
      programmaticPlacementRef.current = null;
    } else if (deactivated) {
      flushCachedAnchor();
      placedVisitKeyRef.current = null;
      pendingPlacementRef.current = null;
      programmaticPlacementRef.current = null;
    } else if (reactivated) {
      placedVisitKeyRef.current = null;
      pendingPlacementRef.current = null;
      programmaticPlacementRef.current = null;
    }
  }, [active, anchorKey, flushCachedAnchor]);

  // Flush any cached/debounced valid anchor immediately on unmount (without measuring detaching DOM).
  useEffect(() => {
    return () => {
      flushCachedAnchor();
    };
  }, [flushCachedAnchor]);

  // Resolve initial open placement once per (session, visitTick) once messages are loaded.
  useIsomorphicLayout(() => {
    if (!active || loading || visibleMessages.length === 0) return;
    if (!anchorKey && !explicitUnreadMessageId) return;

    const visitId = `${anchorKey ?? "__explicit__"}\0${visitTick}`;
    if (placedVisitKeyRef.current === visitId) return;

    const alreadyPlacedSession =
      placedVisitKeyRef.current !== null &&
      placedVisitKeyRef.current.startsWith(`${anchorKey ?? "__explicit__"}\0`);
    const saved = readSessionReadAnchor(anchorKey);
    const unreadVisit = getUnreadVisit(anchorKey);
    if (alreadyPlacedSession && !unreadVisit) {
      placedVisitKeyRef.current = visitId;
      return;
    }

    const placement: OpenPlacement = explicitUnreadMessageId
      ? (() => {
          const idx = visibleMessages.findIndex((m) => m.id === explicitUnreadMessageId);
          return idx >= 0
            ? { kind: "unread-divider", messageId: explicitUnreadMessageId, index: idx }
            : resolveOpenPlacement(visibleMessages, saved, unreadVisit);
        })()
      : resolveOpenPlacement(visibleMessages, saved, unreadVisit);

    // If a late unreadVisit arrived after we already placed bottom on this exact visit, apply it once.
    if (alreadyPlacedSession && placement.kind !== "unread-divider") {
      placedVisitKeyRef.current = visitId;
      return;
    }

    placedVisitKeyRef.current = visitId;
    lastReadIdRef.current = saved?.lastReadMessageId ?? visibleMessages.at(-1)?.id ?? null;
    if (!alreadyPlacedSession || userMessageCountAtVisitRef.current === null) {
      userMessageCountAtVisitRef.current = visibleMessages.filter((m) => m.role === "user").length;
    }

    if (placement.kind === "unread-divider") {
      setUnreadDividerMessageId(placement.messageId);
      pendingPlacementRef.current = placement;
      if (placement.index < mountedWindowStart) {
        onExpandWindowToIndex(placement.index);
      }
    } else if (placement.kind === "anchor") {
      setUnreadDividerMessageId(null);
      pendingPlacementRef.current = placement;
      if (placement.index < mountedWindowStart) {
        onExpandWindowToIndex(placement.index);
      }
    } else {
      setUnreadDividerMessageId(null);
      pendingPlacementRef.current = null;
      programmaticPlacementRef.current = null;
      lastReadIdRef.current = visibleMessages.at(-1)?.id ?? null;
      onFallbackToBottom?.();
    }
  }, [
    active,
    anchorKey,
    explicitUnreadMessageId,
    loading,
    mountedWindowStart,
    onExpandWindowToIndex,
    onFallbackToBottom,
    visibleMessages,
    visitTick,
  ]);

  // Apply DOM scroll placement once the target message/divider is mounted.
  useIsomorphicLayout(() => {
    const pending = pendingPlacementRef.current;
    if (!active || !pending) return;
    const viewport = containerRef.current;
    const content = messagesRef.current;
    if (!viewport || !content) return;

    let targetNode: HTMLElement | null = null;
    if (pending.kind === "unread-divider") {
      if (unreadDividerMessageId !== pending.messageId) return;
      targetNode =
        content.querySelector<HTMLElement>('[data-part="unread-divider"]') ??
        findTimelineMessageNode(content, pending.messageId);
    } else if (pending.kind === "anchor") {
      targetNode = findTimelineMessageNode(content, pending.messageId);
    }
    if (!targetNode) return;

    pendingPlacementRef.current = null;
    const viewportRect = viewport.getBoundingClientRect();
    const targetRect = targetNode.getBoundingClientRect();
    const hasRect = viewportRect.height > 0 || targetRect.top !== 0 || targetRect.height > 0;
    const itemTopInScroll = hasRect
      ? viewport.scrollTop + (targetRect.top - viewportRect.top)
      : targetNode.offsetTop;

    const desiredTop =
      pending.kind === "anchor"
        ? itemTopInScroll - pending.offsetPx
        : itemTopInScroll - UNREAD_DIVIDER_LEAD_PX;
    const maxTop = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
    const clampedTop = Math.min(Math.max(0, desiredTop), maxTop);
    programmaticPlacementRef.current = { top: clampedTop, userInteracted: false };
    syncScrollTop(clampedTop, true);
  }, [active, containerRef, messagesRef, mountedWindowStart, syncScrollTop, unreadDividerMessageId]);

  // Sending a new user message during this visit explicitly clears the in-visit unread divider.
  useEffect(() => {
    if (!active || !unreadDividerMessageId) return;
    const userCount = visibleMessages.filter((m) => m.role === "user").length;
    if (
      userMessageCountAtVisitRef.current !== null &&
      userCount > userMessageCountAtVisitRef.current
    ) {
      dismissUnreadDivider();
    }
  }, [active, dismissUnreadDivider, unreadDividerMessageId, visibleMessages]);

  const recordScrollAnchor = useCallback(
    (immediate = false) => {
      if (!active) return;
      const viewport = containerRef.current;
      if (viewport) {
        const guard = programmaticPlacementRef.current;
        if (guard) {
          const nearPlacedTop = Math.abs(viewport.scrollTop - guard.top) <= 2;
          if (!guard.userInteracted && nearPlacedTop) {
            return;
          }
          programmaticPlacementRef.current = null;
        }
        if (unreadDividerMessageId) {
          const distanceToBottom = Math.max(
            0,
            viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop,
          );
          if (distanceToBottom <= BOTTOM_THRESHOLD_PX && pendingPlacementRef.current === null) {
            dismissUnreadDivider();
            return;
          }
        }
      }
      if (immediate) {
        persistCurrentAnchor(true);
      } else {
        scheduleDeferredCapture();
      }
    },
    [active, containerRef, dismissUnreadDivider, persistCurrentAnchor, scheduleDeferredCapture, unreadDividerMessageId],
  );

  return {
    unreadDividerMessageId,
    recordScrollAnchor,
    dismissUnreadDivider,
  };
}
