import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import type { ChatMessage } from "@/components/chat/chat-types";
import { readUiValue, writeUiValue, writeUiValueDebounced } from "@/lib/ui-store";

export const READ_ANCHORS_STORAGE_KEY = "hermes.session-read-anchors.v1";
const MAX_STORED_ANCHORS = 200;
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

/** Build a canonical per-session storage key matching TimelinePool (`profile:sessionId`). */
export function buildReadAnchorKey(
  profile?: string | null,
  sessionId?: string | null,
  sessionKey?: string | null,
): string | null {
  const trimmedKey = sessionKey?.trim();
  if (trimmedKey && trimmedKey.includes(":")) return trimmedKey;
  const trimmedId = sessionId?.trim();
  if (!trimmedId) return null;
  const normalizedProfile = profile?.trim() || "default";
  return `${normalizedProfile}:${trimmedId}`;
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

function readAnchorMap(): Record<string, SessionReadAnchor> {
  const raw = readUiValue<unknown>(READ_ANCHORS_STORAGE_KEY, null);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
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
  return out;
}

function pruneAnchorMap(map: Record<string, SessionReadAnchor>): Record<string, SessionReadAnchor> {
  const entries = Object.entries(map);
  if (entries.length <= MAX_STORED_ANCHORS) return map;
  entries.sort((a, b) => (b[1].updatedAt ?? 0) - (a[1].updatedAt ?? 0));
  return Object.fromEntries(entries.slice(0, MAX_STORED_ANCHORS));
}

export function readSessionReadAnchor(key: string | null | undefined): SessionReadAnchor | null {
  if (!key) return null;
  const map = readAnchorMap();
  return map[key] ?? null;
}

export function writeSessionReadAnchor(
  key: string | null | undefined,
  anchor: Omit<SessionReadAnchor, "updatedAt"> & { updatedAt?: number },
  options: { immediate?: boolean } = {},
): boolean {
  if (!key) return false;
  const map = readAnchorMap();
  map[key] = {
    messageId: anchor.messageId,
    offsetPx: Math.round(anchor.offsetPx),
    wasAtBottom: anchor.wasAtBottom,
    lastReadMessageId: anchor.lastReadMessageId,
    updatedAt: anchor.updatedAt ?? Date.now(),
  };
  const next = pruneAnchorMap(map);
  return options.immediate
    ? writeUiValue(READ_ANCHORS_STORAGE_KEY, next)
    : writeUiValueDebounced(READ_ANCHORS_STORAGE_KEY, next, ANCHOR_WRITE_DEBOUNCE_MS);
}

export function clearSessionReadAnchor(key: string | null | undefined): void {
  if (!key) return;
  const map = readAnchorMap();
  if (!(key in map)) return;
  delete map[key];
  writeUiValueDebounced(READ_ANCHORS_STORAGE_KEY, map, ANCHOR_WRITE_DEBOUNCE_MS);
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
    for (const item of items) {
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
  explicitUnreadMessageId?: string | null;
}

export interface UseTimelineReadAnchorResult {
  unreadDividerMessageId: string | null;
  hasPendingOpenPlacement: boolean;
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
  explicitUnreadMessageId,
}: UseTimelineReadAnchorParams): UseTimelineReadAnchorResult {
  const [visitTick, setVisitTick] = useState(0);
  const [unreadDividerMessageId, setUnreadDividerMessageId] = useState<string | null>(
    explicitUnreadMessageId ?? null,
  );
  const placedVisitKeyRef = useRef<string | null>(null);
  const pendingPlacementRef = useRef<OpenPlacement | null>(null);
  const userMessageCountAtVisitRef = useRef<number | null>(null);
  const lastReadIdRef = useRef<string | null>(null);
  const prevActiveRef = useRef(active);
  const visibleMessagesRef = useRef(visibleMessages);
  visibleMessagesRef.current = visibleMessages;

  useEffect(() => subscribeUnreadVisit(() => setVisitTick((n) => n + 1)), []);

  const persistCurrentAnchor = useCallback(
    (immediate = false) => {
      if (!anchorKey) return;
      const viewport = containerRef.current;
      const content = messagesRef.current;
      const msgs = visibleMessagesRef.current;
      if (!viewport || !content || msgs.length === 0) return;
      const captured = captureViewportReadAnchor(viewport, content, msgs, lastReadIdRef.current);
      if (!captured) return;
      lastReadIdRef.current = captured.lastReadMessageId;
      writeSessionReadAnchor(anchorKey, captured, { immediate });
    },
    [anchorKey, containerRef, messagesRef],
  );

  const dismissUnreadDivider = useCallback(() => {
    setUnreadDividerMessageId(null);
    if (anchorKey) {
      clearUnreadVisit(anchorKey);
      const latestId = visibleMessagesRef.current.at(-1)?.id ?? null;
      if (latestId) {
        lastReadIdRef.current = latestId;
        const viewport = containerRef.current;
        const content = messagesRef.current;
        if (viewport && content) {
          const captured = captureViewportReadAnchor(viewport, content, visibleMessagesRef.current, latestId);
          if (captured) writeSessionReadAnchor(anchorKey, captured);
        }
      }
    }
  }, [anchorKey, containerRef, messagesRef]);

  // Reset placement latch when switching sessions or reactivating a pooled slot.
  useIsomorphicLayout(() => {
    const reactivated = active && !prevActiveRef.current;
    const deactivated = !active && prevActiveRef.current;
    prevActiveRef.current = active;
    if (deactivated) {
      persistCurrentAnchor(true);
      placedVisitKeyRef.current = null;
      pendingPlacementRef.current = null;
    } else if (reactivated) {
      placedVisitKeyRef.current = null;
      pendingPlacementRef.current = null;
    }
  }, [active, persistCurrentAnchor]);

  // Persist anchor immediately on unmount.
  useEffect(() => {
    return () => {
      persistCurrentAnchor(true);
    };
  }, [persistCurrentAnchor]);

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
      lastReadIdRef.current = visibleMessages.at(-1)?.id ?? null;
    }
  }, [
    active,
    anchorKey,
    explicitUnreadMessageId,
    loading,
    mountedWindowStart,
    onExpandWindowToIndex,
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
      targetNode =
        content.querySelector<HTMLElement>('[data-part="unread-divider"]') ??
        content.querySelector<HTMLElement>(
          `[data-part="timeline-item"][data-message-id="${escapeAttr(pending.messageId)}"]`,
        );
    } else if (pending.kind === "anchor") {
      targetNode = content.querySelector<HTMLElement>(
        `[data-part="timeline-item"][data-message-id="${escapeAttr(pending.messageId)}"]`,
      );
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
    syncScrollTop(Math.min(Math.max(0, desiredTop), maxTop), true);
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
      if (viewport && unreadDividerMessageId) {
        const distanceToBottom = Math.max(
          0,
          viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop,
        );
        if (distanceToBottom <= BOTTOM_THRESHOLD_PX && pendingPlacementRef.current === null) {
          dismissUnreadDivider();
          return;
        }
      }
      persistCurrentAnchor(immediate);
    },
    [active, containerRef, dismissUnreadDivider, persistCurrentAnchor, unreadDividerMessageId],
  );

  const hasPendingOpenPlacement = Boolean(
    pendingPlacementRef.current ||
      (anchorKey &&
        !placedVisitKeyRef.current?.startsWith(`${anchorKey}\0`) &&
        (Boolean(getUnreadVisit(anchorKey)) ||
          Boolean(readSessionReadAnchor(anchorKey)?.wasAtBottom === false))),
  );

  return {
    unreadDividerMessageId,
    hasPendingOpenPlacement,
    recordScrollAnchor,
    dismissUnreadDivider,
  };
}
