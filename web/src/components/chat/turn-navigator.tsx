import { memo, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { CSSProperties, FocusEvent as ReactFocusEvent, KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from "react";
import { CtrlArrowDownIcon, CtrlCloseIcon, DocListIcon } from "@hermes/icons";
import { isEditableTarget, registerGlobalShortcut } from "@/lib/shortcut-registry";
import type { ChatMessage } from "./chat-types";
import s from "./turn-navigator.module.css";

export interface TurnNavigatorItem {
  id: string;
  index: number;
  createdAt: number;
  summary: string;
  searchText: string;
  turnLength?: number;
}

export type TurnNavigatorScrollMode = "following" | "reading" | "unread";

export interface ActiveTurnStore {
  getSnapshot: () => string | null;
  subscribe: (listener: () => void) => () => void;
  set: (next: string | null) => void;
}

export function createActiveTurnStore(initial: string | null = null): ActiveTurnStore {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => value,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    set(next) {
      if (next === value) return;
      value = next;
      for (const listener of listeners) listener();
    },
  };
}

const noopSubscribe = () => () => {};
const getNullSnapshot = () => null;

interface TurnNavigatorProps {
  turns: TurnNavigatorItem[];
  activeTurnId?: string | null;
  activeTurnStore?: ActiveTurnStore;
  onSelectTurn: (turnId: string) => void;
  onJumpToLatest?: () => void;
  scrollMode?: TurnNavigatorScrollMode;
  /** False for hidden keep-alive pooled timelines so global hotkeys only bind to the active chat. */
  active?: boolean; findOpen?: boolean;
}

const MAX_SUMMARY_LENGTH = 240;
const MAX_REPLY_EXCERPT_LENGTH = 300;
export const TICK_MIN_PX = 6;
export const TICK_MAX_PX = 12;
export const TICK_ACTIVE_PX = 20;
export const TICK_PEAK_PX = 24;
export const WAVE_RADIUS = 3.5;
export const HOVER_OPEN_DELAY_MS = 100;
export const HOVER_CLOSE_DELAY_MS = 160;

// 7-tick Dock magnification profile (center +/- 3 ticks) with smoothstep interpolation.
const WAVE_KNOTS = [1.0, 0.62, 0.26, 0.08, 0.0] as const;

export function computeTickWaveWeight(distance: number): number {
  const abs = Math.abs(distance);
  if (!Number.isFinite(abs) || abs >= WAVE_RADIUS) return 0;
  if (abs <= 0) return 1;
  if (abs >= 3) {
    const t = (abs - 3) / (WAVE_RADIUS - 3);
    return WAVE_KNOTS[3] * (1 - t * t * (3 - 2 * t));
  }
  const low = Math.floor(abs);
  const high = Math.min(low + 1, 3);
  const frac = abs - low;
  const smooth = frac * frac * (3 - 2 * frac);
  return WAVE_KNOTS[low]! + (WAVE_KNOTS[high]! - WAVE_KNOTS[low]!) * smooth;
}

export function computeTickBasePx(turn: TurnNavigatorItem, isActive: boolean): number {
  if (isActive) return TICK_ACTIVE_PX;
  const lengthHint = Math.max(1, turn.turnLength ?? turn.searchText.length);
  const ratio = Math.min(1, Math.log2(1 + lengthHint / 32) / 4);
  return TICK_MIN_PX + (TICK_MAX_PX - TICK_MIN_PX) * ratio;
}

export function computeTickWidthPx(turn: TurnNavigatorItem, isActive: boolean, waveWeight: number): number {
  const base = computeTickBasePx(turn, isActive);
  return base + (TICK_PEAK_PX - base) * Math.min(1, Math.max(0, waveWeight));
}

function normalizeSummaryText(raw: string | undefined, maxLength: number): string {
  if (!raw) return "";
  const compact = raw.replace(/\s+/g, " ").trim();
  return !compact ? "" : compact.length > maxLength ? `${compact.slice(0, maxLength)}…` : compact;
}

function extractMessageText(message: ChatMessage): string {
  if (message.blocks?.length) {
    const joined = message.blocks.filter((b) => b.type === "text").map((b) => b.text).join(" ");
    if (joined.trim()) return joined;
  }
  return message.text ?? "";
}

interface CachedMessageNavFields {
  rawLength: number;
  userSummary?: string;
  replyExcerpt?: string;
}

const messageNavCache = new WeakMap<ChatMessage, CachedMessageNavFields>();

function getCachedMessageNavFields(message: ChatMessage): CachedMessageNavFields {
  let entry = messageNavCache.get(message);
  if (!entry) {
    const fullText = extractMessageText(message);
    entry = { rawLength: fullText.length };
    if (message.role === "user") {
      const cleaned = normalizeSummaryText(fullText, MAX_SUMMARY_LENGTH);
      if (cleaned) {
        entry.userSummary = cleaned;
      } else if (message.images?.length) {
        entry.userSummary = message.images.some((img) => img.mimeType && !img.mimeType.startsWith("image/"))
          ? "（文件）"
          : "（图片）";
      } else {
        entry.userSummary = "（文件）";
      }
    } else if (message.role === "assistant") {
      entry.replyExcerpt = normalizeSummaryText(fullText, MAX_REPLY_EXCERPT_LENGTH);
    }
    messageNavCache.set(message, entry);
  }
  return entry;
}

// `computeTickBasePx` saturates at `log2(1 + lengthHint / 32) / 4 >= 1`, i.e. 32 * (2^4 - 1) = 480.
const TICK_LENGTH_SATURATION = 480;

function sameTurnNavigatorItem(a: TurnNavigatorItem, b: TurnNavigatorItem): boolean {
  return (
    a.id === b.id &&
    a.index === b.index &&
    a.createdAt === b.createdAt &&
    a.summary === b.summary &&
    a.searchText === b.searchText &&
    Math.min(a.turnLength ?? 0, TICK_LENGTH_SATURATION) === Math.min(b.turnLength ?? 0, TICK_LENGTH_SATURATION)
  );
}

export function stabilizeTurnNavigatorItems(
  prev: TurnNavigatorItem[],
  next: TurnNavigatorItem[],
): TurnNavigatorItem[] {
  if (prev.length === 0) return next;
  let allSame = prev.length === next.length;
  const stabilized = next.map((item, index) => {
    const previous = prev[index];
    if (previous && sameTurnNavigatorItem(previous, item)) {
      return previous;
    }
    allSame = false;
    return item;
  });
  return allSame ? prev : stabilized;
}

export function buildTurnNavigatorItems(
  messages: ChatMessage[],
  isExcludedUserMessage?: (message: ChatMessage) => boolean,
): TurnNavigatorItem[] {
  const turns: TurnNavigatorItem[] = [];
  let currentTurn: TurnNavigatorItem | null = null;
  const replyChunksByTurn = new Map<string, string[]>();
  const rawLengthByTurn = new Map<string, number>();

  for (const message of messages) {
    if (message.role === "user") {
      if (isExcludedUserMessage?.(message)) continue;
      const fields = getCachedMessageNavFields(message);
      const summary = fields.userSummary ?? "（文件）";
      const rawLen = fields.rawLength;
      const item: TurnNavigatorItem = {
        id: message.id, index: turns.length, createdAt: message.createdAt, summary, searchText: summary, turnLength: rawLen,
      };
      turns.push(item);
      currentTurn = item;
      replyChunksByTurn.set(item.id, []);
      rawLengthByTurn.set(item.id, rawLen);
      continue;
    }
    if (currentTurn && message.role === "assistant") {
      const fields = getCachedMessageNavFields(message);
      if (fields.replyExcerpt) replyChunksByTurn.get(currentTurn.id)?.push(fields.replyExcerpt);
      rawLengthByTurn.set(
        currentTurn.id,
        (rawLengthByTurn.get(currentTurn.id) ?? 0) + fields.rawLength + (message.tools?.length ?? 0) * 60,
      );
    }
  }

  for (const turn of turns) {
    const replies = replyChunksByTurn.get(turn.id);
    if (replies?.length) turn.searchText = `${turn.summary}\n${replies.join(" ")}`;
    turn.turnLength = rawLengthByTurn.get(turn.id) ?? turn.summary.length;
  }
  return turns;
}

const TURN_TIME_FORMATTER = new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });

export function formatTurnTime(timestamp: number): string {
  return Number.isFinite(timestamp) ? TURN_TIME_FORMATTER.format(new Date(timestamp)) : "";
}

export function formatTurnDayGroup(timestamp: number, now: Date = new Date()): string {
  if (!Number.isFinite(timestamp)) return "";
  const date = new Date(timestamp);
  const startOf = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diffDays = Math.round((startOf(now) - startOf(date)) / 86_400_000);
  if (diffDays === 0) return "今天";
  if (diffDays === 1) return "昨天";
  const md = `${date.getMonth() + 1}月${date.getDate()}日`;
  return date.getFullYear() === now.getFullYear() ? md : `${date.getFullYear()}年${md}`;
}

export interface TurnDayGroup { key: string; label: string; turns: TurnNavigatorItem[]; }

export function groupTurnsByDay(turns: readonly TurnNavigatorItem[], now: Date = new Date()): TurnDayGroup[] {
  const groups: TurnDayGroup[] = [];
  for (const turn of turns) {
    const d = Number.isFinite(turn.createdAt) ? new Date(turn.createdAt) : null;
    const key = d ? `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}` : "unknown";
    const last = groups[groups.length - 1];
    if (last && last.key === key) last.turns.push(turn);
    else groups.push({ key, label: formatTurnDayGroup(turn.createdAt, now), turns: [turn] });
  }
  return groups;
}

export function stepTurnId(turns: readonly TurnNavigatorItem[], activeTurnId: string | null | undefined, direction: -1 | 1): string | null {
  if (!turns.length) return null;
  const idx = activeTurnId ? turns.findIndex((t) => t.id === activeTurnId) : -1;
  if (idx < 0) return (direction < 0 ? turns[turns.length - 1] : turns[0])?.id ?? null;
  return turns[Math.max(0, Math.min(turns.length - 1, idx + direction))]?.id ?? null;
}

export function filterTurnNavigatorItems(turns: TurnNavigatorItem[], query: string): TurnNavigatorItem[] {
  const trimmed = query.trim().toLowerCase().replace(/第\s*(\d+)\s*轮/g, "第$1轮");
  if (!trimmed) return turns;
  const tokens = trimmed.split(/\s+/).filter(Boolean);
  return turns.filter((turn) => {
    const haystack = `${turn.searchText}\n第${turn.index + 1}轮 ${formatTurnTime(turn.createdAt)}`.toLowerCase();
    return tokens.every((token) => haystack.includes(token));
  });
}

function rulerDensity(count: number): "comfortable" | "compact" | "dense" {
  return count > 48 ? "dense" : count > 20 ? "compact" : "comfortable";
}

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function"
    && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

type PopoverMode = "closed" | "hover" | "pinned";
type HighlightSource = "init" | "ruler" | "list" | "keyboard";

interface InteractionState {
  popoverMode: PopoverMode;
  searchQuery: string;
  searchFocused: boolean;
  highlightSource: HighlightSource;
  hoveredIndex: number;
  cursorIndex: number | null;
  pointerClientY: number | null;
  waveRaf: number | null;
  waveActiveIndices: Set<number>;
  hoveringTrack: boolean;
  hoveringPopover: boolean;
  openTimer: ReturnType<typeof setTimeout> | null;
  closeTimer: ReturnType<typeof setTimeout> | null;
}

export const TurnNavigator = memo(function TurnNavigator({
  turns, activeTurnId = null, activeTurnStore, onSelectTurn, onJumpToLatest, scrollMode, active = true, findOpen = false,
}: TurnNavigatorProps) {
  const subscribedTurnId = useSyncExternalStore(
    activeTurnStore ? activeTurnStore.subscribe : noopSubscribe,
    activeTurnStore ? activeTurnStore.getSnapshot : getNullSnapshot,
    activeTurnStore ? activeTurnStore.getSnapshot : getNullSnapshot,
  );
  const resolvedActiveTurnId = activeTurnStore ? subscribedTurnId : activeTurnId;

  const rootRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLElement>(null);
  const directoryListRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const tickRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const tickLineRefs = useRef<Map<string, HTMLSpanElement>>(new Map());
  const directoryItemRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const turnsRef = useRef(turns); turnsRef.current = turns;
  const activeTurnIdRef = useRef(resolvedActiveTurnId); activeTurnIdRef.current = resolvedActiveTurnId;
  const findOpenRef = useRef(findOpen); findOpenRef.current = findOpen;

  const [popoverMode, setPopoverMode] = useState<PopoverMode>("closed");
  const [searchQuery, setSearchQuery] = useState("");
  const [searchFocused, setSearchFocused] = useState(false);
  const [highlightedTurnId, setHighlightedTurnId] = useState<string | null>(null);

  const ix = useRef<InteractionState>({
    popoverMode: "closed", searchQuery: "", searchFocused: false, highlightSource: "init",
    hoveredIndex: -1, cursorIndex: null, pointerClientY: null, waveRaf: null,
    waveActiveIndices: new Set(), hoveringTrack: false, hoveringPopover: false, openTimer: null, closeTimer: null,
  });
  ix.current.popoverMode = popoverMode;
  ix.current.searchQuery = searchQuery;
  ix.current.searchFocused = searchFocused;

  const directoryOpen = popoverMode !== "closed";
  const hasMultipleTurns = turns.length >= 2;
  const isAtBottom = scrollMode === "following";
  const hasUnread = scrollMode === "unread";
  const showStandaloneJump = !hasMultipleTurns && Boolean(onJumpToLatest) && scrollMode !== undefined && !isAtBottom;
  const filteredTurns = useMemo(() => filterTurnNavigatorItems(turns, searchQuery), [searchQuery, turns]);
  const groupedTurns = useMemo(() => groupTurnsByDay(filteredTurns), [filteredTurns]);

  const clearHoverTimers = useCallback(() => {
    const state = ix.current;
    if (state.openTimer !== null) { clearTimeout(state.openTimer); state.openTimer = null; }
    if (state.closeTimer !== null) { clearTimeout(state.closeTimer); state.closeTimer = null; }
  }, []);

  const applyWaveToDom = useCallback((cursorIndex: number | null) => {
    const state = ix.current;
    state.cursorIndex = cursorIndex;
    const currentTurns = turnsRef.current;
    const currentActiveId = activeTurnIdRef.current;
    const nextIndices = new Set<number>();

    if (cursorIndex !== null && currentTurns.length > 0) {
      const start = Math.max(0, Math.floor(cursorIndex - WAVE_RADIUS));
      const end = Math.min(currentTurns.length - 1, Math.ceil(cursorIndex + WAVE_RADIUS));
      for (let i = start; i <= end; i += 1) nextIndices.add(i);
    }

    const dirtyIndices = new Set<number>([...state.waveActiveIndices, ...nextIndices]);
    const nearestIndex = cursorIndex !== null && currentTurns.length > 0
      ? Math.min(currentTurns.length - 1, Math.max(0, Math.round(cursorIndex)))
      : -1;

    for (const index of dirtyIndices) {
      const turn = currentTurns[index];
      if (!turn) continue;
      const lineEl = tickLineRefs.current.get(turn.id);
      const buttonEl = tickRefs.current.get(turn.id);
      const weight = cursorIndex !== null && nextIndices.has(index) ? computeTickWaveWeight(index - cursorIndex) : 0;
      const scaleX = computeTickWidthPx(turn, turn.id === currentActiveId, weight) / TICK_PEAK_PX;

      if (lineEl) {
        if (weight > 0.001) {
          lineEl.style.setProperty("--tick-wave-scale", scaleX.toFixed(4));
          lineEl.style.setProperty("--tick-wave", weight.toFixed(3));
        } else {
          lineEl.style.removeProperty("--tick-wave-scale");
          lineEl.style.removeProperty("--tick-wave");
        }
      }
      if (buttonEl) {
        if (weight > 0.001) buttonEl.dataset.wave = weight.toFixed(2);
        else delete buttonEl.dataset.wave;
        if (index === nearestIndex) buttonEl.dataset.hovered = "true";
        else delete buttonEl.dataset.hovered;
      }
    }
    state.waveActiveIndices = nextIndices;
  }, []);

  const resetWave = useCallback(() => {
    const state = ix.current;
    if (state.waveRaf !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(state.waveRaf);
      state.waveRaf = null;
    }
    state.pointerClientY = null;
    state.hoveredIndex = -1;
    applyWaveToDom(null);
  }, [applyWaveToDom]);

  const closeDirectory = useCallback((restoreFocus: boolean) => {
    clearHoverTimers();
    ix.current.hoveringPopover = false;
    setPopoverMode("closed");
    setSearchQuery("");
    setSearchFocused(false);
    setHighlightedTurnId(null);
    if (restoreFocus) triggerRef.current?.focus();
  }, [clearHoverTimers]);

  const scheduleHoverClose = useCallback(() => {
    const state = ix.current;
    if (state.openTimer !== null) { clearTimeout(state.openTimer); state.openTimer = null; }
    if (state.closeTimer !== null) clearTimeout(state.closeTimer);
    state.closeTimer = setTimeout(() => {
      state.closeTimer = null;
      if (state.hoveringTrack || state.hoveringPopover) return;
      if (state.popoverMode !== "hover" || state.searchFocused || state.searchQuery.trim()) return;
      setPopoverMode("closed");
      setHighlightedTurnId(null);
    }, HOVER_CLOSE_DELAY_MS);
  }, []);

  const scheduleHoverOpen = useCallback((initialTurnId: string | null) => {
    const state = ix.current;
    if (state.closeTimer !== null) { clearTimeout(state.closeTimer); state.closeTimer = null; }
    if (state.popoverMode !== "closed" || state.openTimer !== null) return;
    state.openTimer = setTimeout(() => {
      state.openTimer = null;
      if (!state.hoveringTrack || state.popoverMode !== "closed") return;
      const targetId = initialTurnId ?? turnsRef.current[state.hoveredIndex]?.id ?? activeTurnIdRef.current ?? turnsRef.current[0]?.id ?? null;
      state.highlightSource = "init";
      setHighlightedTurnId(targetId);
      setPopoverMode("hover");
    }, HOVER_OPEN_DELAY_MS);
  }, []);

  useEffect(() => () => {
    clearHoverTimers();
    if (ix.current.waveRaf !== null && typeof cancelAnimationFrame === "function") cancelAnimationFrame(ix.current.waveRaf);
  }, [clearHoverTimers]);

  useEffect(() => { applyWaveToDom(ix.current.cursorIndex); }, [applyWaveToDom, resolvedActiveTurnId, turns]);

  useEffect(() => {
    if (!resolvedActiveTurnId) return;
    const track = trackRef.current;
    const activeButton = tickRefs.current.get(resolvedActiveTurnId);
    if (!track || !activeButton || track.scrollHeight <= track.clientHeight) return;
    const buttonTop = activeButton.offsetTop;
    const buttonBottom = buttonTop + activeButton.offsetHeight;
    if (buttonTop < track.scrollTop) track.scrollTop = Math.max(0, buttonTop - 16);
    else if (buttonBottom > track.scrollTop + track.clientHeight) track.scrollTop = buttonBottom - track.clientHeight + 16;
  }, [resolvedActiveTurnId, turns.length]);

  useEffect(() => {
    if (!active || !hasMultipleTurns) return;
    return registerGlobalShortcut({
      id: "turn-navigator.hotkeys",
      priority: 10,
      allowInEditable: true,
      handler: (event) => {
        const activeEl = document.activeElement as HTMLElement | null;
        if (activeEl?.closest('[aria-modal="true"]') && !rootRef.current?.contains(activeEl)) return false;
        if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "g") {
          if (findOpenRef.current || activeEl?.closest('[role="search"]')) return false;
          event.preventDefault();
          clearHoverTimers();
          ix.current.highlightSource = "init";
          setHighlightedTurnId(activeTurnIdRef.current ?? turnsRef.current[0]?.id ?? null);
          setPopoverMode("pinned");
          window.requestAnimationFrame(() => { searchInputRef.current?.focus(); searchInputRef.current?.select(); });
          return true;
        }
        if (event.altKey && event.shiftKey && !event.metaKey && !event.ctrlKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
          if (isEditableTarget(event.target)) return false;
          const targetId = stepTurnId(turnsRef.current, activeTurnIdRef.current, event.key === "ArrowUp" ? -1 : 1);
          if (!targetId) return false;
          event.preventDefault();
          onSelectTurn(targetId);
          return true;
        }
        return false;
      },
    });
  }, [active, clearHoverTimers, hasMultipleTurns, onSelectTurn]);

  useEffect(() => {
    if (!directoryOpen) return;
    if (filteredTurns.length === 0) { setHighlightedTurnId(null); return; }
    if (highlightedTurnId && filteredTurns.some((turn) => turn.id === highlightedTurnId)) return;
    ix.current.highlightSource = "init";
    const fallback = (resolvedActiveTurnId && filteredTurns.some((t) => t.id === resolvedActiveTurnId)
      ? resolvedActiveTurnId : filteredTurns[0]?.id) ?? null;
    setHighlightedTurnId(fallback);
  }, [directoryOpen, filteredTurns, highlightedTurnId, resolvedActiveTurnId]);

  useEffect(() => {
    if (!directoryOpen) return;
    if (popoverMode === "pinned") searchInputRef.current?.focus();
    const handlePointerDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) closeDirectory(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      closeDirectory(ix.current.popoverMode === "pinned");
    };
    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [closeDirectory, directoryOpen, popoverMode]);

  useEffect(() => {
    if (!directoryOpen || !highlightedTurnId || ix.current.highlightSource === "list") return;
    const list = directoryListRef.current;
    const row = directoryItemRefs.current.get(highlightedTurnId);
    if (!list || !row || list.scrollHeight <= list.clientHeight) return;
    const source = ix.current.highlightSource;
    const maxScroll = Math.max(0, list.scrollHeight - list.clientHeight);
    let targetTop: number | null = null;
    if (source === "init" || source === "ruler") {
      targetTop = row.offsetTop - Math.max(0, (list.clientHeight - row.offsetHeight) / 2);
    } else if (source === "keyboard") {
      const rowTop = row.offsetTop;
      const rowBottom = rowTop + row.offsetHeight;
      if (rowTop < list.scrollTop + 36) targetTop = rowTop - 36;
      else if (rowBottom > list.scrollTop + list.clientHeight - 36) targetTop = rowBottom - list.clientHeight + 36;
    }
    if (targetTop === null) return;
    const clamped = Math.min(maxScroll, Math.max(0, targetTop));
    const useSmooth = source === "ruler" && !prefersReducedMotion();
    if (typeof list.scrollTo === "function") list.scrollTo({ top: clamped, behavior: useSmooth ? "smooth" : "instant" });
    else list.scrollTop = clamped;
  }, [directoryOpen, highlightedTurnId]);

  const computeContinuousCursorIndex = useCallback((clientY: number): number | null => {
    const currentTurns = turnsRef.current;
    if (currentTurns.length < 2) return null;
    const firstBtn = tickRefs.current.get(currentTurns[0]!.id);
    const lastBtn = tickRefs.current.get(currentTurns[currentTurns.length - 1]!.id);
    if (!firstBtn || !lastBtn) return null;
    const firstRect = firstBtn.getBoundingClientRect();
    const lastRect = lastBtn.getBoundingClientRect();
    const firstCenter = firstRect.top + firstRect.height / 2;
    const span = lastRect.top + lastRect.height / 2 - firstCenter;
    if (span <= 0) return null;
    return Math.min(currentTurns.length - 1, Math.max(0, ((clientY - firstCenter) / span) * (currentTurns.length - 1)));
  }, []);

  const syncHoveredTick = useCallback((index: number) => {
    if (index < 0 || index >= turnsRef.current.length || ix.current.hoveredIndex === index) return;
    ix.current.hoveredIndex = index;
    const turn = turnsRef.current[index];
    if (turn && !ix.current.searchQuery.trim()) {
      ix.current.highlightSource = "ruler";
      setHighlightedTurnId(turn.id);
    }
  }, []);

  const handleTrackPointerMove = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    if (event.pointerType === "touch") return;
    const state = ix.current;
    state.hoveringTrack = true;
    state.pointerClientY = event.clientY;
    scheduleHoverOpen(null);
    if (state.waveRaf !== null) return;
    const flush = () => {
      state.waveRaf = null;
      if (state.pointerClientY === null) return;
      const continuousIdx = computeContinuousCursorIndex(state.pointerClientY);
      if (continuousIdx === null) return;
      applyWaveToDom(continuousIdx);
      syncHoveredTick(Math.round(continuousIdx));
    };
    if (typeof requestAnimationFrame === "function") state.waveRaf = requestAnimationFrame(flush);
    else flush();
  }, [applyWaveToDom, computeContinuousCursorIndex, scheduleHoverOpen, syncHoveredTick]);

  const handleToggleDirectory = useCallback(() => {
    clearHoverTimers();
    if (ix.current.popoverMode === "pinned") { closeDirectory(false); return; }
    ix.current.highlightSource = "init";
    setSearchQuery("");
    setHighlightedTurnId(resolvedActiveTurnId ?? turns[0]?.id ?? null);
    setPopoverMode("pinned");
  }, [clearHoverTimers, closeDirectory, resolvedActiveTurnId, turns]);

  const handleJumpBottom = useCallback(() => {
    closeDirectory(false);
    if (onJumpToLatest) { onJumpToLatest(); return; }
    const lastTurn = turns[turns.length - 1];
    if (lastTurn) onSelectTurn(lastTurn.id);
  }, [closeDirectory, onJumpToLatest, onSelectTurn, turns]);

  const handleDirectoryKeyDown = useCallback((event: ReactKeyboardEvent<HTMLElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); closeDirectory(true); return; }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (filteredTurns.length === 0) return;
      event.preventDefault();
      const cur = highlightedTurnId ? filteredTurns.findIndex((t) => t.id === highlightedTurnId) : -1;
      const delta = event.key === "ArrowDown" ? 1 : -1;
      const nextIdx = cur < 0 ? (delta > 0 ? 0 : filteredTurns.length - 1) : Math.min(filteredTurns.length - 1, Math.max(0, cur + delta));
      const nextTurn = filteredTurns[nextIdx];
      if (nextTurn) { ix.current.highlightSource = "keyboard"; setHighlightedTurnId(nextTurn.id); }
      return;
    }
    if (event.key === "Enter") {
      const target = (highlightedTurnId ? filteredTurns.find((t) => t.id === highlightedTurnId) : undefined) ?? filteredTurns[0];
      if (!target) return;
      event.preventDefault();
      onSelectTurn(target.id);
      closeDirectory(false);
    }
  }, [closeDirectory, filteredTurns, highlightedTurnId, onSelectTurn]);

  if (!hasMultipleTurns && !showStandaloneJump) return null;

  if (!hasMultipleTurns) {
    return (
      <div ref={rootRef} className={s.navigator} data-standalone-jump="true">
        <div className={s.capsule} data-single="true" data-turn-capsule="true">
          <button
            type="button" className={s.capsuleButton} aria-label="回到底部"
            title={hasUnread ? "有新消息 · 回到底部" : "回到底部"} data-unread={hasUnread ? "true" : undefined}
            onClick={handleJumpBottom}
          >
            <CtrlArrowDownIcon size={16} aria-hidden="true" />
            {hasUnread ? <span className={s.unreadDot} aria-hidden="true" /> : null}
          </button>
        </div>
      </div>
    );
  }

  const density = rulerDensity(turns.length);
  const hasQuery = searchQuery.trim().length > 0;

  return (
    <div ref={rootRef} className={s.navigator}>
      <div className={s.rulerArea}>
        <nav
          ref={trackRef}
          className={s.tickTrack}
          aria-label="对话轮次定位"
          data-density={density}
          data-no-floating-scrollbar=""
          onMouseEnter={() => { ix.current.hoveringTrack = true; scheduleHoverOpen(null); }}
          onPointerMove={handleTrackPointerMove}
          onMouseLeave={() => { ix.current.hoveringTrack = false; resetWave(); scheduleHoverClose(); }}
          onBlur={(event: ReactFocusEvent<HTMLElement>) => {
            if (!trackRef.current?.contains(event.relatedTarget as Node | null) && !ix.current.hoveringTrack) resetWave();
          }}
        >
          {turns.map((turn, index) => {
            const active = turn.id === resolvedActiveTurnId;
            const baseScale = computeTickBasePx(turn, active) / TICK_PEAK_PX;
            return (
              <button
                key={turn.id}
                ref={(node) => { if (node) tickRefs.current.set(turn.id, node); else tickRefs.current.delete(turn.id); }}
                type="button"
                className={s.tickButton}
                data-active={active ? "true" : undefined}
                aria-current={active ? "step" : undefined}
                aria-label={`定位到第 ${turn.index + 1} 轮对话`}
                onMouseEnter={() => {
                  ix.current.hoveringTrack = true;
                  if (ix.current.pointerClientY === null) applyWaveToDom(index);
                  syncHoveredTick(index);
                  scheduleHoverOpen(turn.id);
                }}
                onFocus={() => { applyWaveToDom(index); syncHoveredTick(index); }}
                onClick={() => { onSelectTurn(turn.id); closeDirectory(false); }}
              >
                <span
                  ref={(node) => { if (node) tickLineRefs.current.set(turn.id, node); else tickLineRefs.current.delete(turn.id); }}
                  className={s.tickLine}
                  style={{ "--tick-base-scale": baseScale.toFixed(4) } as CSSProperties}
                  aria-hidden="true"
                />
              </button>
            );
          })}
        </nav>
      </div>

      <div className={s.capsule} data-turn-capsule="true">
        <button
          ref={triggerRef}
          type="button"
          className={s.capsuleButton}
          aria-label="打开对话目录"
          title="对话目录"
          aria-expanded={directoryOpen}
          aria-haspopup="dialog"
          data-open={popoverMode === "pinned" ? "true" : undefined}
          onClick={handleToggleDirectory}
        >
          <DocListIcon size={16} aria-hidden="true" />
        </button>
        <span className={s.capsuleDivider} aria-hidden="true" />
        <button
          type="button"
          className={s.capsuleButton}
          aria-label="回到底部"
          title={hasUnread ? "有新消息 · 回到底部" : "回到底部"}
          data-at-bottom={isAtBottom ? "true" : undefined}
          data-unread={hasUnread ? "true" : undefined}
          onClick={handleJumpBottom}
        >
          <CtrlArrowDownIcon size={16} aria-hidden="true" />
          {hasUnread ? <span className={s.unreadDot} aria-hidden="true" /> : null}
        </button>
      </div>

      {directoryOpen ? (
        <div
          className={s.directoryPopover}
          role="dialog"
          aria-label="对话目录"
          data-turn-directory="true"
          data-mode={popoverMode}
          onMouseEnter={() => {
            ix.current.hoveringPopover = true;
            if (ix.current.closeTimer !== null) { clearTimeout(ix.current.closeTimer); ix.current.closeTimer = null; }
          }}
          onMouseLeave={() => { ix.current.hoveringPopover = false; scheduleHoverClose(); }}
          onKeyDown={handleDirectoryKeyDown}
        >
          <div className={s.directoryHeader}>
            <span className={s.directoryTitle}>对话目录</span>
            {hasQuery ? <span className={s.directoryCount}>{`${filteredTurns.length} / ${turns.length}`}</span> : null}
          </div>
          <div className={s.directorySearchWrap}>
            <input
              ref={searchInputRef} type="search" className={s.directorySearch}
              placeholder="查找消息" aria-label="查找消息" value={searchQuery}
              onFocus={() => setSearchFocused(true)}
              onBlur={() => {
                setSearchFocused(false);
                if (!ix.current.hoveringTrack && !ix.current.hoveringPopover && !ix.current.searchQuery.trim()) scheduleHoverClose();
              }}
              onChange={(event) => { setSearchQuery(event.target.value); ix.current.highlightSource = "init"; }}
            />
            {searchQuery ? (
              <button type="button" className={s.directorySearchClear} aria-label="清空搜索"
                onClick={() => { setSearchQuery(""); ix.current.highlightSource = "init"; searchInputRef.current?.focus(); }}>
                <CtrlCloseIcon size={12} aria-hidden="true" />
              </button>
            ) : null}
          </div>
          <div ref={directoryListRef} className={s.directoryList}>
            {filteredTurns.length === 0 ? (
              <div className={s.directoryEmpty}>没有找到匹配的消息</div>
            ) : (
              groupedTurns.map((group) => (
                <div key={group.key} className={s.directoryDayGroup} data-day-group={group.key}>
                  {group.label ? <div className={s.directoryDayHeader} role="presentation">{group.label}</div> : null}
                  {group.turns.map((turn) => {
                    const activeTurn = turn.id === resolvedActiveTurnId;
                    const highlighted = turn.id === highlightedTurnId;
                    const timeLabel = formatTurnTime(turn.createdAt);
                    return (
                      <button
                        key={turn.id}
                        ref={(node) => { if (node) directoryItemRefs.current.set(turn.id, node); else directoryItemRefs.current.delete(turn.id); }}
                        type="button" className={s.directoryItem}
                        data-active={activeTurn ? "true" : undefined} data-highlighted={highlighted ? "true" : undefined}
                        aria-current={activeTurn ? "true" : undefined}
                        onMouseEnter={() => { ix.current.highlightSource = "list"; setHighlightedTurnId(turn.id); }}
                        onClick={() => { onSelectTurn(turn.id); closeDirectory(false); }}
                      >
                        <span className={s.directoryItemText}>{turn.summary}</span>
                        {timeLabel ? <span className={s.directoryItemTime}>{timeLabel}</span> : null}
                      </button>
                    );
                  })}
                </div>
              ))
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
});
