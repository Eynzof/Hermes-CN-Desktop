import { useSyncExternalStore } from "react";
import {
  COMPOSER_LANDING_MAX_DURATION_MS,
  COMPOSER_LANDING_MIN_DURATION_MS,
  SEND_FLIGHT_DURATION_MS,
  buildComposerLandingKeyframes,
  type Point2D,
  type RectBox,
} from "./send-motion-model";

/**
 * Module-scoped state store and geometry capture helpers for the unified
 * cause-driven send choreography (existing chat send + home-to-detail send).
 */

export const COMPOSER_SNAPSHOT_TTL_MS = 1200;
export const USER_BUBBLE_SEND_TTL_MS = 1500;
export const COMPOSER_LANDING_DEFAULT_DURATION_MS = 340;
export const USER_BUBBLE_DETAIL_DURATION_MS = SEND_FLIGHT_DURATION_MS;
export const USER_BUBBLE_HOME_DURATION_MS = SEND_FLIGHT_DURATION_MS;

const MIN_LANDING_DISTANCE_PX = 4;
const MAX_RECENT_SENT_ENTRIES = 16;

export type SendOrigin = "home" | "detail";

export type ComposerRect = RectBox;

export interface DepartingGhostSnapshot {
  rect: RectBox;
  element: HTMLElement;
}

export interface ComposerSendSnapshot {
  sessionId: string;
  rect: RectBox;
  textareaRect?: RectBox;
  textOrigin?: Point2D;
  shellRadius?: number;
  optimisticTitle?: string;
  heroGhost?: DepartingGhostSnapshot | null;
  belowGhost?: DepartingGhostSnapshot | null;
  recordedAt: number;
}

export interface DetailDepartureSnapshot {
  sessionId: string;
  shellRect: RectBox;
  shellRadius: number;
  textOrigin: Point2D;
  prevTimelineItemId?: string;
  prevTimelineItemBottom?: number;
  recordedAt: number;
}

export interface ComposerLandingPlan {
  deltaX: number;
  deltaY: number;
  durationMs: number;
  keyframes: Keyframe[];
}

export interface ActiveBubbleFlight {
  flightId: string;
  sessionId: string;
  messageId: string;
  origin: SendOrigin;
  shellRect: RectBox;
  shellRadius: number;
  fromText: Point2D;
  targetRect: RectBox;
  toText: Point2D;
  clonedContent: HTMLElement;
  listLiftDelta: number;
  liftItems: HTMLElement[];
  onComplete: () => void;
}

export interface ActiveHomeExitOverlay {
  overlayId: string;
  sessionId: string;
  heroGhost: DepartingGhostSnapshot | null;
  belowGhost: DepartingGhostSnapshot | null;
}

interface RecentSentEntry {
  messageId: string;
  assistantMessageId?: string;
  clientMessageId?: string;
  sessionId?: string;
  routeSessionId?: string;
  origin: SendOrigin;
  recordedAt: number;
}

export interface RecentSentMatch {
  origin: SendOrigin;
  sessionId?: string;
  routeSessionId?: string;
}

interface PendingHomeChrome {
  sessionId: string;
  optimisticTitle?: string;
  recordedAt: number;
}

let pendingHomeSnapshot: ComposerSendSnapshot | null = null;
let pendingHomeChrome: PendingHomeChrome | null = null;
let pendingDetailDeparture: DetailDepartureSnapshot | null = null;
let pendingHomeBubbleDeparture: DetailDepartureSnapshot | null = null;

const recentSentByMessageId = new Map<string, RecentSentEntry>();
const recentSentByClientId = new Map<string, string>();
const recentCompanionAssistantById = new Map<string, RecentSentEntry>();

// ── Reactive overlay store (consumed by SendFlightOverlay) ──────────────────
let flightCounter = 0;
let activeBubbleFlight: ActiveBubbleFlight | null = null;
let activeHomeExitOverlay: ActiveHomeExitOverlay | null = null;
const overlayListeners = new Set<() => void>();

function notifyOverlay(): void {
  for (const listener of overlayListeners) listener();
}

export function subscribeSendOverlay(listener: () => void): () => void {
  overlayListeners.add(listener);
  return () => overlayListeners.delete(listener);
}

export function getActiveBubbleFlight(): ActiveBubbleFlight | null {
  return activeBubbleFlight;
}

export function getActiveHomeExitOverlay(): ActiveHomeExitOverlay | null {
  return activeHomeExitOverlay;
}

export function useActiveBubbleFlight(): ActiveBubbleFlight | null {
  return useSyncExternalStore(subscribeSendOverlay, getActiveBubbleFlight, () => null);
}

export function useActiveHomeExitOverlay(): ActiveHomeExitOverlay | null {
  return useSyncExternalStore(subscribeSendOverlay, getActiveHomeExitOverlay, () => null);
}

export function startActiveBubbleFlight(
  flight: Omit<ActiveBubbleFlight, "flightId">,
): string {
  // If a previous flight for a different message was still running, land it cleanly.
  if (activeBubbleFlight && activeBubbleFlight.messageId !== flight.messageId) {
    finishActiveBubbleFlight();
  }
  flightCounter += 1;
  const flightId = `bubble-flight-${flightCounter}`;
  activeBubbleFlight = { ...flight, flightId };
  notifyOverlay();
  return flightId;
}

export function finishActiveBubbleFlight(flightId?: string): void {
  const current = activeBubbleFlight;
  if (!current) return;
  if (flightId && current.flightId !== flightId) return;
  activeBubbleFlight = null;
  current.onComplete();
  notifyOverlay();
}

export function cancelActiveBubbleFlight(flightId?: string): void {
  const current = activeBubbleFlight;
  if (!current) return;
  if (flightId && current.flightId !== flightId) return;
  activeBubbleFlight = null;
  notifyOverlay();
}

export function clearActiveHomeExitOverlay(overlayId?: string): void {
  if (!activeHomeExitOverlay) return;
  if (overlayId && activeHomeExitOverlay.overlayId !== overlayId) return;
  activeHomeExitOverlay = null;
  notifyOverlay();
}

export function matchPendingHomeChrome(
  sessionId: string | null | undefined,
  now: number = Date.now(),
): { matched: boolean; optimisticTitle?: string } {
  const id = sessionId?.trim();
  if (!id || !pendingHomeChrome || pendingHomeChrome.sessionId !== id) {
    return { matched: false };
  }
  const age = now - pendingHomeChrome.recordedAt;
  if (age < 0 || age > COMPOSER_SNAPSHOT_TTL_MS * 2) {
    return { matched: false };
  }
  return {
    matched: true,
    optimisticTitle: pendingHomeChrome.optimisticTitle,
  };
}

export function prefersReducedMotion(): boolean {
  if (typeof window === "undefined") return false;
  if (
    typeof document !== "undefined" &&
    document.documentElement?.hasAttribute("data-reduced-motion")
  ) {
    return true;
  }
  if (typeof window.matchMedia !== "function") return false;
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

export function isValidRect(rect: RectBox | null | undefined): rect is RectBox {
  if (!rect) return false;
  return (
    Number.isFinite(rect.top) &&
    Number.isFinite(rect.left) &&
    Number.isFinite(rect.width) &&
    Number.isFinite(rect.height) &&
    rect.width > 0 &&
    rect.height > 0
  );
}

export function copyRect(rect: RectBox): RectBox {
  return {
    top: rect.top,
    left: rect.left,
    width: rect.width,
    height: rect.height,
  };
}

function parseBorderRadiusPx(el: HTMLElement | null, fallback = 12): number {
  if (!el || typeof window === "undefined" || typeof window.getComputedStyle !== "function") {
    return fallback;
  }
  const raw = parseFloat(window.getComputedStyle(el).borderTopLeftRadius);
  return Number.isFinite(raw) && raw > 0 ? raw : fallback;
}

function measureTextareaTextOrigin(
  textarea: HTMLTextAreaElement | null,
  fallbackRect: RectBox,
): Point2D {
  if (!textarea) {
    return { x: fallbackRect.left + 16, y: fallbackRect.top + 12 };
  }
  const rect = textarea.getBoundingClientRect();
  if (!isValidRect(rect)) {
    return { x: fallbackRect.left + 16, y: fallbackRect.top + 12 };
  }
  let padLeft = 4;
  let padTop = 0;
  if (typeof window !== "undefined" && typeof window.getComputedStyle === "function") {
    const cs = window.getComputedStyle(textarea);
    const pl = parseFloat(cs.paddingLeft);
    const pt = parseFloat(cs.paddingTop);
    if (Number.isFinite(pl)) padLeft = pl;
    if (Number.isFinite(pt)) padTop = pt;
  }
  return {
    x: rect.left + padLeft,
    y: rect.top + padTop,
  };
}

function cloneStaticElement(source: HTMLElement | null): DepartingGhostSnapshot | null {
  if (!source || typeof document === "undefined") return null;
  const rect = source.getBoundingClientRect();
  if (!isValidRect(rect) || rect.height < 2) return null;
  const clone = source.cloneNode(true) as HTMLElement;
  clone.removeAttribute("id");
  clone.setAttribute("aria-hidden", "true");
  clone.querySelectorAll("[id]").forEach((node) => node.removeAttribute("id"));
  clone.querySelectorAll("[data-testid]").forEach((node) => node.removeAttribute("data-testid"));
  return {
    rect: copyRect(rect),
    element: clone,
  };
}

/**
 * Capture the home composer rect (and optional hero/below-composer ghosts +
 * textarea origin + optimistic title) right before navigating into a new chat.
 */
export function recordComposerSendSnapshot(
  sessionId: string,
  rect: RectBox | null | undefined,
  now: number = Date.now(),
  extra?: {
    textareaEl?: HTMLTextAreaElement | null;
    boxEl?: HTMLElement | null;
    /** Continue a Home launch that started while the route was being verified. */
    departureEl?: HTMLElement | null;
    heroEl?: HTMLElement | null;
    belowEl?: HTMLElement | null;
    optimisticTitle?: string;
  },
): boolean {
  const normalizedSessionId = sessionId.trim();
  const optimisticTitle = extra?.optimisticTitle?.trim() || undefined;
  if (normalizedSessionId && optimisticTitle) {
    pendingHomeChrome = {
      sessionId: normalizedSessionId,
      optimisticTitle,
      recordedAt: now,
    };
  }
  if (!normalizedSessionId || !isValidRect(rect) || prefersReducedMotion()) {
    pendingHomeSnapshot = null;
    pendingHomeBubbleDeparture = null;
    return false;
  }

  const copiedRect = copyRect(rect);
  const textareaRect = extra?.textareaEl?.getBoundingClientRect();
  const validTextareaRect = textareaRect && isValidRect(textareaRect)
    ? copyRect(textareaRect)
    : undefined;
  const textOrigin = measureTextareaTextOrigin(extra?.textareaEl ?? null, copiedRect);
  const shellRadius = parseBorderRadiusPx(extra?.boxEl ?? null, 12);
  const heroGhost = cloneStaticElement(extra?.heroEl ?? null);
  const belowGhost = cloneStaticElement(extra?.belowEl ?? null);

  pendingHomeSnapshot = {
    sessionId: normalizedSessionId,
    rect: copiedRect,
    textareaRect: validTextareaRect,
    textOrigin,
    shellRadius,
    optimisticTitle,
    heroGhost,
    belowGhost,
    recordedAt: now,
  };

  // Start the home->detail bubble shell from the home composer's text-input band
  // so it cleanly detaches upward while the empty composer descends to the dock.
  const launchShell: RectBox = validTextareaRect
    ? {
        left: Math.max(copiedRect.left, validTextareaRect.left - 12),
        top: Math.max(copiedRect.top, validTextareaRect.top - 12),
        width: Math.max(120, Math.min(copiedRect.width, validTextareaRect.width + 24)),
        height: Math.min(Math.max(validTextareaRect.height + 16, 48), 120),
      }
    : copiedRect;

  const movingRect = extra?.departureEl?.getBoundingClientRect();
  const departure = movingRect && isValidRect(movingRect) ? copyRect(movingRect) : null;
  pendingHomeBubbleDeparture = {
    sessionId: normalizedSessionId,
    shellRect: departure ?? launchShell,
    shellRadius: departure ? parseBorderRadiusPx(extra?.departureEl ?? null, shellRadius) : shellRadius,
    textOrigin: departure ? measureTextareaTextOrigin(null, departure) : textOrigin,
    recordedAt: now,
  };

  if (heroGhost || belowGhost) {
    flightCounter += 1;
    activeHomeExitOverlay = {
      overlayId: `home-exit-${flightCounter}`,
      sessionId: normalizedSessionId,
      heroGhost,
      belowGhost,
    };
    notifyOverlay();
  }

  return true;
}

/**
 * Capture the bottom composer geometry right as the user submits a message in
 * an existing conversation (`DetailRoute`), before the textarea clears.
 */
export function recordDetailComposerDeparture(params: {
  sessionId: string | null | undefined;
  boxEl: HTMLElement | null;
  textareaEl: HTMLTextAreaElement | null;
  now?: number;
}): boolean {
  const sessionId = params.sessionId?.trim();
  const now = params.now ?? Date.now();
  if (!sessionId || !params.boxEl || prefersReducedMotion()) {
    pendingDetailDeparture = null;
    return false;
  }
  const boxRect = params.boxEl.getBoundingClientRect();
  if (!isValidRect(boxRect)) {
    pendingDetailDeparture = null;
    return false;
  }

  const textOrigin = measureTextareaTextOrigin(params.textareaEl, boxRect);
  const textareaRect = params.textareaEl?.getBoundingClientRect();
  const hasTextarea = Boolean(textareaRect && isValidRect(textareaRect));
  const shellTop = hasTextarea
    ? Math.max(boxRect.top, textareaRect!.top - 10)
    : boxRect.top;
  const shellBottom = hasTextarea
    ? Math.min(
        boxRect.top + boxRect.height - 40,
        Math.max(textareaRect!.bottom + 12, shellTop + 48),
      )
    : boxRect.top + boxRect.height;
  const shellRect: RectBox = {
    left: hasTextarea ? Math.max(boxRect.left, boxRect.left + 8) : boxRect.left,
    top: shellTop,
    width: hasTextarea ? Math.max(120, boxRect.width - 16) : boxRect.width,
    height: Math.max(48, shellBottom - shellTop),
  };

  let prevTimelineItemId: string | undefined;
  let prevTimelineItemBottom: number | undefined;
  if (typeof document !== "undefined") {
    const chatColumn = params.boxEl.closest('[data-part="chat-column"]');
    const scrollEl =
      chatColumn?.querySelector<HTMLElement>('[data-pool-active="true"] [data-part="timeline-scroll"]')
      ?? chatColumn?.querySelector<HTMLElement>('[data-part="timeline-scroll"]')
      ?? document.querySelector<HTMLElement>('[data-pool-active="true"] [data-part="timeline-scroll"]')
      ?? document.querySelector<HTMLElement>('[data-part="timeline-scroll"]');
    const items = scrollEl?.querySelectorAll<HTMLElement>('[data-part="timeline-item"]');
    const lastItem = items && items.length > 0 ? items[items.length - 1] : null;
    if (lastItem) {
      const row = lastItem.querySelector<HTMLElement>("[data-message-id]");
      const itemRect = lastItem.getBoundingClientRect();
      if (row?.dataset.messageId && isValidRect(itemRect)) {
        prevTimelineItemId = row.dataset.messageId;
        prevTimelineItemBottom = itemRect.bottom;
      }
    }
  }

  pendingDetailDeparture = {
    sessionId,
    shellRect,
    shellRadius: parseBorderRadiusPx(params.boxEl, 12),
    textOrigin,
    prevTimelineItemId,
    prevTimelineItemBottom,
    recordedAt: now,
  };
  return true;
}

export function consumeComposerSendSnapshot(
  sessionId: string | null | undefined,
  now: number = Date.now(),
): ComposerSendSnapshot | null {
  const snapshot = pendingHomeSnapshot;
  if (!snapshot) return null;

  const age = now - snapshot.recordedAt;
  if (age < 0 || age > COMPOSER_SNAPSHOT_TTL_MS) {
    pendingHomeSnapshot = null;
    return null;
  }

  if (prefersReducedMotion()) {
    pendingHomeSnapshot = null;
    return null;
  }

  const normalizedSessionId = sessionId?.trim();
  if (!normalizedSessionId || snapshot.sessionId !== normalizedSessionId) {
    return null;
  }

  pendingHomeSnapshot = null;
  return snapshot;
}

export function consumeBubbleDepartureSnapshot(
  origin: SendOrigin,
  sessionIds: ReadonlyArray<string | undefined>,
  now: number = Date.now(),
): DetailDepartureSnapshot | null {
  if (prefersReducedMotion()) {
    pendingDetailDeparture = null;
    pendingHomeBubbleDeparture = null;
    return null;
  }
  const target = origin === "home" ? pendingHomeBubbleDeparture : pendingDetailDeparture;
  if (!target) return null;
  const age = now - target.recordedAt;
  if (age < 0 || age > USER_BUBBLE_SEND_TTL_MS) {
    if (origin === "home") pendingHomeBubbleDeparture = null;
    else pendingDetailDeparture = null;
    return null;
  }
  const normalizedIds = sessionIds.map((id) => id?.trim()).filter(Boolean);
  if (normalizedIds.length > 0 && !normalizedIds.includes(target.sessionId)) {
    return null;
  }
  if (origin === "home") pendingHomeBubbleDeparture = null;
  else pendingDetailDeparture = null;
  return target;
}

export function clearComposerSendSnapshot(): void {
  pendingHomeSnapshot = null;
  pendingHomeBubbleDeparture = null;
  pendingDetailDeparture = null;
  pendingHomeChrome = null;
}

/**
 * Compute a pure-GPU, 1:1 non-scaled composer landing plan from the departing
 * home composer rect to the arriving detail composer rect.
 */
export function computeComposerLandingPlan(
  fromRect: RectBox,
  toRect: RectBox,
  viewportHeight?: number,
): ComposerLandingPlan | null {
  if (!isValidRect(fromRect) || !isValidRect(toRect)) return null;

  const fromCenterX = fromRect.left + fromRect.width / 2;
  const toCenterX = toRect.left + toRect.width / 2;
  const fromBottom = fromRect.top + fromRect.height;
  const toBottom = toRect.top + toRect.height;

  let deltaX = fromCenterX - toCenterX;
  let deltaY = fromBottom - toBottom;

  if (viewportHeight && Number.isFinite(viewportHeight) && viewportHeight > 0) {
    const maxVerticalTravel = Math.max(viewportHeight * 0.85, 420);
    deltaY = Math.max(-maxVerticalTravel, Math.min(maxVerticalTravel, deltaY));
  }

  const travel = Math.hypot(deltaX, deltaY);
  if (travel < MIN_LANDING_DISTANCE_PX) return null;

  deltaX = Math.round(deltaX * 100) / 100;
  deltaY = Math.round(deltaY * 100) / 100;

  const normalizedTravel = Math.max(0, Math.min(1, (travel - 80) / 360));
  const durationMs = Math.round(
    COMPOSER_LANDING_MIN_DURATION_MS +
      normalizedTravel * (COMPOSER_LANDING_MAX_DURATION_MS - COMPOSER_LANDING_MIN_DURATION_MS),
  );

  return {
    deltaX,
    deltaY,
    durationMs,
    keyframes: buildComposerLandingKeyframes(deltaX, deltaY, durationMs),
  };
}

function pruneExpiredRecentSent(now: number): void {
  for (const [key, entry] of recentSentByMessageId.entries()) {
    const age = now - entry.recordedAt;
    if (age < 0 || age > USER_BUBBLE_SEND_TTL_MS) {
      recentSentByMessageId.delete(key);
      if (entry.clientMessageId) recentSentByClientId.delete(entry.clientMessageId);
      if (entry.assistantMessageId) recentCompanionAssistantById.delete(entry.assistantMessageId);
    }
  }
}

export function markRecentlySentUserMessage(
  messageId: string,
  options?: {
    origin?: SendOrigin;
    sessionId?: string;
    routeSessionId?: string;
    clientMessageId?: string;
    assistantMessageId?: string;
  },
  now: number = Date.now(),
): boolean {
  const normalizedId = messageId.trim();
  if (!normalizedId || prefersReducedMotion()) return false;

  pruneExpiredRecentSent(now);

  const clientMessageId = options?.clientMessageId?.trim() || undefined;
  const assistantMessageId = options?.assistantMessageId?.trim() || undefined;
  const entry: RecentSentEntry = {
    messageId: normalizedId,
    assistantMessageId,
    clientMessageId,
    sessionId: options?.sessionId?.trim() || undefined,
    routeSessionId: options?.routeSessionId?.trim() || undefined,
    origin: options?.origin ?? "detail",
    recordedAt: now,
  };

  recentSentByMessageId.set(normalizedId, entry);
  if (clientMessageId) recentSentByClientId.set(clientMessageId, normalizedId);
  if (assistantMessageId) recentCompanionAssistantById.set(assistantMessageId, entry);

  while (recentSentByMessageId.size > MAX_RECENT_SENT_ENTRIES) {
    const oldestKey = recentSentByMessageId.keys().next().value;
    if (oldestKey === undefined) break;
    const oldest = recentSentByMessageId.get(oldestKey);
    recentSentByMessageId.delete(oldestKey);
    if (oldest?.clientMessageId) recentSentByClientId.delete(oldest.clientMessageId);
    if (oldest?.assistantMessageId) recentCompanionAssistantById.delete(oldest.assistantMessageId);
  }

  return true;
}

function findRecentSentEntry(
  messageId: string | null | undefined,
  now: number,
  clientMessageId?: string | null,
): { key: string; entry: RecentSentEntry } | null {
  pruneExpiredRecentSent(now);
  if (prefersReducedMotion()) {
    recentSentByMessageId.clear();
    recentSentByClientId.clear();
    recentCompanionAssistantById.clear();
    return null;
  }

  const normalizedId = messageId?.trim() || "";
  let key: string | undefined = normalizedId && recentSentByMessageId.has(normalizedId)
    ? normalizedId
    : undefined;

  if (!key && clientMessageId) {
    const mapped = recentSentByClientId.get(clientMessageId.trim());
    if (mapped && recentSentByMessageId.has(mapped)) key = mapped;
  }

  if (!key) return null;
  const entry = recentSentByMessageId.get(key);
  if (!entry) return null;

  const age = now - entry.recordedAt;
  if (age < 0 || age > USER_BUBBLE_SEND_TTL_MS) {
    recentSentByMessageId.delete(key);
    if (entry.clientMessageId) recentSentByClientId.delete(entry.clientMessageId);
    if (entry.assistantMessageId) recentCompanionAssistantById.delete(entry.assistantMessageId);
    return null;
  }

  return { key, entry };
}

export function peekRecentlySentUserMessage(
  messageId: string | null | undefined,
  now: number = Date.now(),
  clientMessageId?: string | null,
): RecentSentMatch | null {
  const found = findRecentSentEntry(messageId, now, clientMessageId);
  if (!found) return null;
  return {
    origin: found.entry.origin,
    sessionId: found.entry.sessionId,
    routeSessionId: found.entry.routeSessionId,
  };
}

export function consumeRecentlySentUserMessage(
  messageId: string | null | undefined,
  now: number = Date.now(),
  clientMessageId?: string | null,
): RecentSentMatch | null {
  const found = findRecentSentEntry(messageId, now, clientMessageId);
  if (!found) return null;

  recentSentByMessageId.delete(found.key);
  if (found.entry.clientMessageId) {
    recentSentByClientId.delete(found.entry.clientMessageId);
  }

  return {
    origin: found.entry.origin,
    sessionId: found.entry.sessionId,
    routeSessionId: found.entry.routeSessionId,
  };
}

export function peekCompanionAssistantMessage(
  messageId: string | null | undefined,
  now: number = Date.now(),
): RecentSentMatch | null {
  pruneExpiredRecentSent(now);
  if (prefersReducedMotion()) return null;
  const normalizedId = messageId?.trim();
  if (!normalizedId) return null;
  const entry = recentCompanionAssistantById.get(normalizedId);
  if (!entry) return null;
  const age = now - entry.recordedAt;
  if (age < 0 || age > USER_BUBBLE_SEND_TTL_MS) {
    recentCompanionAssistantById.delete(normalizedId);
    return null;
  }
  return {
    origin: entry.origin,
    sessionId: entry.sessionId,
    routeSessionId: entry.routeSessionId,
  };
}

export function consumeCompanionAssistantMessage(
  messageId: string | null | undefined,
  now: number = Date.now(),
): RecentSentMatch | null {
  const match = peekCompanionAssistantMessage(messageId, now);
  if (!match) return null;
  if (messageId) recentCompanionAssistantById.delete(messageId.trim());
  return match;
}

export function __resetSendTransitionForTests(): void {
  pendingHomeSnapshot = null;
  pendingHomeChrome = null;
  pendingDetailDeparture = null;
  pendingHomeBubbleDeparture = null;
  recentSentByMessageId.clear();
  recentSentByClientId.clear();
  recentCompanionAssistantById.clear();
  activeBubbleFlight = null;
  activeHomeExitOverlay = null;
  notifyOverlay();
}
