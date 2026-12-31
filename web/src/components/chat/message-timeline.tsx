import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ReactNode, Ref } from "react";
import type { SessionUsageResult } from "@hermes/protocol";
import type { ChatMessage } from "./chat-types";
import { MediaProfileContext } from "./message-image";
import { TimelineSubagentSlotProvider } from "./timeline-subagent-slot";
import { FindBar } from "./find-bar";
import {
  applyFindMarks,
  clearFindMarks,
  extractFindMatchItems,
  scrollFindMarkToCenter,
  setActiveFindMark,
  stepFindIndex,
  type FindMatchItem,
} from "@/lib/chat-find";
import { planTimelineMessageActions, type MessageActionPlan } from "@/lib/message-actions";
import { MessageSkeleton } from "./message-skeleton";
import {
  TurnNavigator,
  buildTurnNavigatorItems,
  createActiveTurnStore,
  stabilizeTurnNavigatorItems,
  type ActiveTurnStore,
  type TurnNavigatorItem,
} from "./turn-navigator";
import s from "./message-timeline.module.css";
import { useTimelineScroll } from "./use-timeline-scroll";
import type { SessionPromptNotice } from "@/stores/prompt-recovery";
import { classifyPromptNotice } from "@/lib/prompt-recovery";
import { useSpeechPlayback } from "@/hooks/use-speech-playback";
import { isSkillInvocationText } from "@/lib/skill-invocation";
import { buildReadAnchorKey, hasRestorableOpenPlacement, useTimelineReadAnchor } from "@/lib/read-anchor";
import { getReadableText, type RetryModelSwitchAction, type RetryNowResult } from "./timeline/message-blocks";
import { foldTimelineErrorSegments } from "./timeline/error-folding";
import { NoticeGroup, StreamingCappedPill, UnreadDivider, partitionTimelineNotices } from "./timeline/notice-group";
import type { RetryWaitState } from "@/stores/chat-runtime/types";
import { MessageBubble, type TimelineMessageActionsProps } from "./timeline/message-bubble";
import {
  TIMELINE_POOL_HIDDEN_TRIM_SIZE,
  TIMELINE_WINDOW_EXPAND_STEP,
  TIMELINE_WINDOW_INITIAL_SIZE,
  TIMELINE_WINDOW_RETRIM_THRESHOLD,
  TIMELINE_WINDOW_TOP_TRIGGER_PX,
  capturePrependAnchor,
  clampWindowStart,
  computeInitialWindowStart,
  computePrependScrollTarget,
  computeSessionWindowKey,
  expandWindowByStep,
  expandWindowToIncludeIndex,
  findEarliestHiddenMatchIndex,
  shouldRetrimOnReturnToLatest,
  type PrependScrollAnchor,
} from "./timeline/timeline-window";

export type { TimelineMessageActionsProps } from "./timeline/message-bubble";

function PromptActions({ notice, onEdit, onDismiss }: {
  notice: SessionPromptNotice;
  onEdit?: (notice: SessionPromptNotice) => void;
  onDismiss?: (notice: SessionPromptNotice) => void;
}) {
  const plan = classifyPromptNotice(notice);
  return (
    <div className={s.promptActions} data-semantics={plan.semantics}>
      <span role="status">{plan.label}{notice.reason && !plan.busy ? ` · ${notice.reason}` : ""}</span>
      {plan.showCheck && <button type="button" onClick={notice.check}>检查状态</button>}
      {plan.showResend && <button type="button" disabled={plan.busy} onClick={notice.resend}>{plan.resendLabel}</button>}
      {plan.showEdit && onEdit && <button type="button" disabled={plan.busy} onClick={() => onEdit(notice)}>编辑修改</button>}
      {plan.showDismiss && onDismiss && <button type="button" disabled={plan.busy} onClick={() => onDismiss(notice)}>移除</button>}
    </div>
  );
}

export interface ExternalTimelineFind {
  active: boolean;
  query: string;
  activeIndex: number;
  onMatchesChange: (matches: FindMatchItem[]) => void;
  onActiveIndexClamp?: (nextIndex: number) => void;
}

export interface MessageTimelineProps {
  jumpRef?: Ref<() => void>;
  /** Imperative handle to re-pin scroll bottom when following (e.g. composer resize). */
  pinRef?: Ref<() => void>;
  deliveryNotices?: SessionPromptNotice[];
  onEditDeliveryNotice?: (notice: SessionPromptNotice) => void;
  onDismissDeliveryNotice?: (notice: SessionPromptNotice) => void;
  messages: ChatMessage[];
  loading?: boolean;
  statusMessage?: string;
  /** Active API retry backoff countdown state for the streaming assistant progress line (H175). */
  retryWait?: RetryWaitState;
  /** Invoke `session.retry_now`, or interrupt active retry wait to switch model (H319). */
  onRetryNow?: () => Promise<RetryNowResult | void> | RetryNowResult | void; retryModelSwitch?: RetryModelSwitchAction;
  pendingApproval?: ReactNode;
  /** Explicit override for whether `pendingApproval` currently displays an active overlay (preserves emptyState when always mounted). */
  hasPendingOverlay?: boolean;
  turnStartedAt?: number;
  sessionUsage?: SessionUsageResult | null;
  progressModel?: string;
  autoTts?: boolean;
  ownerProfile?: string | null;
  /** 最近一条错误下方的「重试」：重新发送这一轮的提问。 */
  onRetryError?: () => void;
  /** 上下文超限错误卡一键执行 `/compress`。 */
  onCompress?: () => void;
  /** 会话运行中或只读锁态时禁用 `/compress`，避免退化成误导性剪贴板提示。 */
  compressDisabled?: boolean;
  /** 会话内查找栏（⌘F / Ctrl+F）状态（独立浮条模式）。 */
  findOpen?: boolean;
  findFocusNonce?: number;
  onCloseFind?: () => void;
  /** 右侧面板「查找」标签托管查找状态（提供时不渲染时间线内浮条）。 */
  findExternal?: ExternalTimelineFind;
  /** 单条消息操作（编辑重发 / 重新生成 / 从此分叉 / 回溯）。 */
  messageActions?: TimelineMessageActionsProps;
  /** 空会话时替换默认「还没有消息」占位内容（例如默认幕僚长破冰卡片）。 */
  emptyState?: ReactNode;
  /** 长对话初始挂载尾部消息数（默认 24）。 */
  windowInitialSize?: number;
  /** 每次向上加载的历史消息步长（默认 30）。 */
  windowStep?: number;
  /** Keep-Alive 池中的激活态：false 时挂起观察者/朗读/查找并收窄尾部窗口以省内存。 */
  active?: boolean;
  /** 稳定的会话标识（如 `profile:sessionId`），服务端前插更早历史时不重置滚动窗口。 */
  sessionKey?: string;
  sessionId?: string;
  profile?: string;
  /** 服务端仍有更早历史页（对接 Core P-205 尾窗分页）。 */
  hasMoreOlderFromServer?: boolean;
  /** 正在向服务端加载更早一页历史。 */
  isLoadingOlderFromServer?: boolean;
  /** 上滑触顶或点击加载更早历史时向服务端拉取上一页。 */
  onLoadOlderFromServer?: () => Promise<boolean> | void;
  /** 可选显式未读分割线锚点消息 ID（优先于持久化记录，常用于单测与直达定位）。 */
  unreadDividerMessageId?: string | null;
}

const DAY_FORMATTER = new Intl.DateTimeFormat("zh-CN", {
  month: "long",
  day: "numeric",
  weekday: "long",
});

function formatDay(timestamp: number): string {
  const date = new Date(timestamp);
  const now = new Date();
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);

  if (date.toDateString() === now.toDateString()) return "今天";
  if (date.toDateString() === yesterday.toDateString()) return "昨天";
  return DAY_FORMATTER.format(date);
}

const useIsomorphicLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

export function MessageTimeline({
  jumpRef, pinRef,
  messages, deliveryNotices, onEditDeliveryNotice, onDismissDeliveryNotice,
  loading = false, statusMessage, retryWait, onRetryNow, pendingApproval, hasPendingOverlay,
  turnStartedAt, sessionUsage, progressModel, autoTts = false, ownerProfile, onRetryError, onCompress, compressDisabled,
  findOpen = false, findFocusNonce = 0, onCloseFind, findExternal, messageActions, emptyState,
  windowInitialSize = TIMELINE_WINDOW_INITIAL_SIZE, windowStep = TIMELINE_WINDOW_EXPAND_STEP,
  active = true, sessionKey, sessionId, profile,
  hasMoreOlderFromServer = false, isLoadingOlderFromServer = false, onLoadOlderFromServer,
  unreadDividerMessageId: explicitUnreadDividerMessageId, retryModelSwitch,
}: MessageTimelineProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const messagesRef = useRef<HTMLDivElement>(null);
  const autoTtsSeenRef = useRef<Set<string>>(new Set());
  const autoTtsSessionKeyRef = useRef<string | undefined>(undefined);
  const pendingScrollRestoreRef = useRef<PrependScrollAnchor | null>(null);
  const pendingTurnJumpRef = useRef<{ id: string; behavior: ScrollBehavior } | null>(null);
  const activeTurnStoreRef = useRef<ActiveTurnStore | null>(null);
  if (!activeTurnStoreRef.current) {
    activeTurnStoreRef.current = createActiveTurnStore(null);
  }
  const activeTurnStore = activeTurnStoreRef.current;
  const previousActionPlansRef = useRef<Map<string, MessageActionPlan> | null>(null);
  const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
  const [findQuery, setFindQuery] = useState("");
  const [findActiveIndex, setFindActiveIndex] = useState(0);
  const [findMatchCount, setFindMatchCount] = useState(0);
  const findMarksRef = useRef<HTMLElement[]>([]);
  const externalFindCallbacksRef = useRef({
    onMatchesChange: findExternal?.onMatchesChange,
    onActiveIndexClamp: findExternal?.onActiveIndexClamp,
  });
  externalFindCallbacksRef.current = {
    onMatchesChange: findExternal?.onMatchesChange,
    onActiveIndexClamp: findExternal?.onActiveIndexClamp,
  };
  const effectiveFindOpen = findExternal ? findExternal.active : findOpen;
  const effectiveFindQuery = findExternal ? findExternal.query : findQuery;
  const effectiveFindActiveIndex = findExternal ? findExternal.activeIndex : findActiveIndex;
  const { controls: speechControls, play: playSpeech } = useSpeechPlayback(ownerProfile);
  const visibleMessages = useMemo(
    () => messages.filter((m) => m.text || m.reasoning || m.images?.length || m.tools?.length || m.blocks?.length || m.moa),
    [messages],
  );

  // 长对话渐进尾窗口：换会话（或从空态首次加载出消息）时同步锚定到尾部，
  // 同会话追加或服务端前插更早历史时保持当前阅读窗口不重置。
  const sessionWindowKey = sessionKey || computeSessionWindowKey(visibleMessages);
  const effectiveWindowSize = active ? windowInitialSize : Math.min(windowInitialSize, TIMELINE_POOL_HIDDEN_TRIM_SIZE);
  const [windowState, setWindowState] = useState(() => ({
    key: sessionWindowKey,
    initialized: visibleMessages.length > 0,
    start: computeInitialWindowStart(visibleMessages.length, effectiveWindowSize),
  }));
  const needsInitialTailAnchor = windowState.key !== sessionWindowKey || (!windowState.initialized && visibleMessages.length > 0);
  const rawWindowStart = needsInitialTailAnchor
    ? computeInitialWindowStart(visibleMessages.length, effectiveWindowSize)
    : windowState.start;
  const clampedWindowStart = active
    ? clampWindowStart(rawWindowStart, visibleMessages.length, effectiveWindowSize)
    : Math.max(
        clampWindowStart(rawWindowStart, visibleMessages.length, effectiveWindowSize),
        computeInitialWindowStart(visibleMessages.length, effectiveWindowSize),
      );

  // 会话内查找（⌘F）命中隐藏历史消息时，同步扩窗到最早命中项，确保零漏检。
  const hiddenFindMatchIndex = useMemo(
    () =>
      active && effectiveFindOpen && effectiveFindQuery.trim() && clampedWindowStart > 0
        ? findEarliestHiddenMatchIndex(visibleMessages, clampedWindowStart, effectiveFindQuery)
        : -1,
    [active, clampedWindowStart, effectiveFindOpen, effectiveFindQuery, visibleMessages],
  );
  const mountedWindowStart = hiddenFindMatchIndex >= 0 ? Math.min(clampedWindowStart, hiddenFindMatchIndex) : clampedWindowStart;
  const mountedMessages = useMemo(
    () => (mountedWindowStart > 0 ? visibleMessages.slice(mountedWindowStart) : visibleMessages),
    [mountedWindowStart, visibleMessages],
  );
  const hiddenEarlierCount = mountedWindowStart;
  const hasServerOlder = Boolean(hasMoreOlderFromServer && onLoadOlderFromServer);
  const showLoadEarlierBar = hiddenEarlierCount > 0 || hasServerOlder;

  useEffect(() => {
    const initialized = visibleMessages.length > 0;
    if (windowState.key === sessionWindowKey && windowState.initialized === initialized && windowState.start === mountedWindowStart) return;
    setWindowState({ key: sessionWindowKey, initialized, start: mountedWindowStart });
  }, [mountedWindowStart, sessionWindowKey, visibleMessages.length, windowState.initialized, windowState.key, windowState.start]);

  const visibleMessagesRef = useRef(visibleMessages);
  visibleMessagesRef.current = visibleMessages;
  const turnAnchorsRef = useRef<TurnNavigatorItem[]>([]);
  const turnAnchors = useMemo<TurnNavigatorItem[]>(() => {
    if (!active) return turnAnchorsRef.current;
    const next = buildTurnNavigatorItems(visibleMessages, (message) => isSkillInvocationText(message.text));
    return stabilizeTurnNavigatorItems(turnAnchorsRef.current, next);
  }, [active, visibleMessages]);
  turnAnchorsRef.current = turnAnchors;
  const mountedTurnIdsKey = useMemo(() => {
    if (!active) return "";
    const ids: string[] = [];
    for (const message of mountedMessages) {
      if (message.role === "user" && !isSkillInvocationText(message.text)) ids.push(message.id);
    }
    return ids.join("\0");
  }, [active, mountedMessages]);
  const showTurnRail = active && turnAnchors.length > 1;
  const actionPlans = useMemo(() => {
    if (!messageActions || !active) {
      if (!messageActions) previousActionPlansRef.current = null;
      return previousActionPlansRef.current;
    }
    const nextPlans = planTimelineMessageActions(visibleMessages, messageActions.capabilities, {
      busy: messageActions.busy,
      isBotChat: messageActions.isBotChat,
      previousPlans: previousActionPlansRef.current ?? undefined,
    });
    previousActionPlansRef.current = nextPlans;
    return nextPlans;
  }, [active, messageActions, visibleMessages]);

  useEffect(() => { if (messageActions?.busy) setEditingMessageId(null); }, [messageActions?.busy]);

  const anchorKey = buildReadAnchorKey(profile ?? ownerProfile, sessionId, sessionKey);
  const skipInitialPin = useMemo(
    () => (active ? hasRestorableOpenPlacement(anchorKey, explicitUnreadDividerMessageId) : false),
    [active, anchorKey, explicitUnreadDividerMessageId],
  );
  const {
    mode, streamingCapped, current: scrollMode, navigationTarget,
    pinToFollowTarget, jumpToLatest, scrollToPosition, syncScrollTop, onScroll, onWheel,
  } = useTimelineScroll(containerRef, messagesRef, messages.at(-1), false, !active, { skipInitialPin });

  const expandWindowForAnchor = useCallback((targetIndex: number) => {
    setWindowState((prev) => {
      const nextStart = expandWindowToIncludeIndex(prev.start, targetIndex);
      return nextStart === prev.start ? prev : { key: sessionWindowKey, initialized: true, start: nextStart };
    });
  }, [sessionWindowKey]);

  const readAnchor = useTimelineReadAnchor({
    anchorKey, active, loading, visibleMessages, mountedWindowStart, containerRef, messagesRef,
    syncScrollTop, onExpandWindowToIndex: expandWindowForAnchor, onFallbackToBottom: pinToFollowTarget,
    explicitUnreadMessageId: explicitUnreadDividerMessageId,
  });

  // 顶部扩窗或服务端前插更早历史后，在绘制前按可见锚点漂移精确回补 scrollTop（保留期间滚动，避免回弹）。
  useIsomorphicLayoutEffect(() => {
    const restore = pendingScrollRestoreRef.current;
    if (!restore) return;
    const container = containerRef.current;
    if (!container) { pendingScrollRestoreRef.current = null; return; }
    const plan = computePrependScrollTarget(container, messagesRef.current, restore);
    if (!plan) return;
    pendingScrollRestoreRef.current = null;
    if (Math.abs(plan.nextScrollTop - container.scrollTop) > 0.5) syncScrollTop(plan.nextScrollTop, restore.detach);
  }, [mountedWindowStart, visibleMessages.length, syncScrollTop]);

  const [earlierStatus, setEarlierStatus] = useState<"idle" | "pending" | "failed">("idle");
  const earlierError = earlierStatus === "failed";
  const loadingEarlier = isLoadingOlderFromServer || earlierStatus === "pending";
  const olderRequest = useRef<object | null>(null);
  useIsomorphicLayoutEffect(() => {
    olderRequest.current = pendingScrollRestoreRef.current = null;
    setEarlierStatus("idle");
  }, [sessionWindowKey]);

  const loadEarlierMessages = useCallback(async (detach = true) => {
    if (!mountedWindowStart && (!hasServerOlder || isLoadingOlderFromServer || olderRequest.current)) return;
    const container = containerRef.current;
    if (container && !pendingScrollRestoreRef.current) {
      pendingScrollRestoreRef.current = capturePrependAnchor(container, messagesRef.current, detach);
    }
    if (mountedWindowStart > 0) {
      const start = expandWindowByStep(mountedWindowStart, windowStep);
      setWindowState({ key: sessionWindowKey, initialized: true, start });
      return;
    }
    const request = {};
    olderRequest.current = request;
    setEarlierStatus("pending");
    let loaded = false;
    try {
      loaded = (await onLoadOlderFromServer?.()) !== false;
    } catch {
      // The existing history stays usable. Retry only on an explicit click.
    }
    if (olderRequest.current !== request) return;
    olderRequest.current = null;
    if (!loaded) pendingScrollRestoreRef.current = null;
    setEarlierStatus(loaded ? "idle" : "failed");
  }, [hasServerOlder, isLoadingOlderFromServer, mountedWindowStart, onLoadOlderFromServer, sessionWindowKey, windowStep]);

  const lastTurnId = turnAnchors.at(-1)?.id ?? null;
  const showLatestTurn = useCallback((explicitUserJump = true) => {
    pendingTurnJumpRef.current = null;
    pendingScrollRestoreRef.current = null;
    if (shouldRetrimOnReturnToLatest(visibleMessages.length, mountedWindowStart, effectiveFindOpen, windowInitialSize, TIMELINE_WINDOW_RETRIM_THRESHOLD)) {
      setWindowState({ key: sessionWindowKey, initialized: true, start: computeInitialWindowStart(visibleMessages.length, windowInitialSize) });
    }
    jumpToLatest({ explicitUserJump });
    readAnchor.dismissUnreadDivider();
    activeTurnStore.set(lastTurnId);
  }, [activeTurnStore, effectiveFindOpen, jumpToLatest, lastTurnId, mountedWindowStart, readAnchor, sessionWindowKey, visibleMessages.length, windowInitialSize]);

  useImperativeHandle(jumpRef, () => () => showLatestTurn(false), [showLatestTurn]);
  useImperativeHandle(pinRef, () => pinToFollowTarget, [pinToFollowTarget]);

  const handleJumpToLatest = useCallback(() => {
    showLatestTurn(true);
    containerRef.current?.focus({ preventScroll: true });
  }, [showLatestTurn]);

  useEffect(() => {
    if (!active) return;
    const completed = messages.filter((message) =>
      message.role === "assistant" &&
      message.status === "complete" &&
      Boolean(getReadableText(message)),
    );
    const ttsSessionKey = sessionKey || messages[0]?.id;
    if (autoTtsSessionKeyRef.current !== ttsSessionKey) {
      autoTtsSessionKeyRef.current = ttsSessionKey;
      autoTtsSeenRef.current = new Set(completed.map((message) => message.id));
      return;
    }

    const fresh = completed.filter((message) => !autoTtsSeenRef.current.has(message.id));
    for (const message of completed) autoTtsSeenRef.current.add(message.id);
    if (!autoTts || fresh.length === 0) return;

    const target = fresh[fresh.length - 1];
    const text = target ? getReadableText(target) : undefined;
    if (target && text) void playSpeech(target.id, text);
  }, [active, autoTts, messages, playSpeech, sessionKey]);

  const findTurnAnchorNode = useCallback((id: string): HTMLDivElement | null => {
    const root = messagesRef.current;
    if (!root) return null;
    const escaped = typeof CSS !== "undefined" && typeof CSS.escape === "function"
      ? CSS.escape(id)
      : id.replace(/["\\]/g, "\\$&");
    return root.querySelector<HTMLDivElement>(`[data-turn-id="${escaped}"]`);
  }, []);

  // Track the active turn with a single IntersectionObserver rooted at the
  // scroll container (zero per-frame gBCR reflows, zero MessageTimeline
  // re-renders: updates flow directly into activeTurnStore -> TurnNavigator).
  useEffect(() => {
    const container = containerRef.current;
    const listRoot = messagesRef.current;
    if (!container || !listRoot || !showTurnRail || typeof IntersectionObserver === "undefined") {
      return;
    }

    const zones = new Map<string, "above" | "in" | "below">();
    const resolveActiveFromZones = () => {
      const anchors = turnAnchorsRef.current;
      if (anchors.length < 2) {
        activeTurnStore.set(null);
        return;
      }
      if (scrollMode.current === "following") {
        activeTurnStore.set(anchors[anchors.length - 1]?.id ?? null);
        return;
      }
      let currentId: string | null = null;
      let firstObservedId: string | null = null;
      for (const turn of anchors) {
        const zone = zones.get(turn.id);
        if (!zone) continue;
        if (firstObservedId === null) firstObservedId = turn.id;
        if (zone === "above" || zone === "in") {
          currentId = turn.id;
        }
      }
      const nextId = currentId ?? firstObservedId;
      if (nextId) activeTurnStore.set(nextId);
    };

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const id = (entry.target as HTMLElement).dataset.turnId;
          if (!id) continue;
          if (entry.isIntersecting) {
            zones.set(id, "in");
          } else {
            const bandBottom = entry.rootBounds?.bottom ?? 0;
            zones.set(id, entry.boundingClientRect.top <= bandBottom ? "above" : "below");
          }
        }
        resolveActiveFromZones();
      },
      {
        root: container,
        rootMargin: "0px 0px -65% 0px",
        threshold: 0,
      },
    );

    const anchorNodes = listRoot.querySelectorAll<HTMLElement>("[data-turn-id]");
    anchorNodes.forEach((node) => observer.observe(node));

    return () => {
      observer.disconnect();
    };
  }, [activeTurnStore, mountedTurnIdsKey, scrollMode, showTurnRail]);

  const scrollToMountedTurn = useCallback((id: string, behavior: ScrollBehavior = "smooth"): boolean => {
    const container = containerRef.current;
    const node = findTurnAnchorNode(id);
    if (!container || !node) return false;

    const containerRect = container.getBoundingClientRect();
    const nodeRect = node.getBoundingClientRect();
    const top = container.scrollTop + nodeRect.top - containerRect.top - 12;
    const maxTop = Math.max(0, container.scrollHeight - container.clientHeight);
    const targetTop = Math.min(Math.max(0, top), maxTop);
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    scrollToPosition(targetTop, reducedMotion ? "instant" : behavior, false);
    activeTurnStore.set(id);
    return true;
  }, [activeTurnStore, findTurnAnchorNode, scrollToPosition]);

  const scrollToTurn = useCallback((id: string, behavior: ScrollBehavior = "smooth") => {
    if (scrollToMountedTurn(id, behavior)) {
      pendingTurnJumpRef.current = null;
      return;
    }
    const targetIndex = visibleMessagesRef.current.findIndex((message) => message.id === id);
    if (targetIndex < 0 || targetIndex >= mountedWindowStart) return;
    pendingTurnJumpRef.current = { id, behavior };
    pendingScrollRestoreRef.current = null;
    setWindowState({
      key: sessionWindowKey,
      initialized: true,
      start: expandWindowToIncludeIndex(mountedWindowStart, targetIndex),
    });
  }, [mountedWindowStart, scrollToMountedTurn, sessionWindowKey]);

  useIsomorphicLayoutEffect(() => {
    const pending = pendingTurnJumpRef.current;
    if (!pending) return;
    if (scrollToMountedTurn(pending.id, pending.behavior)) {
      pendingTurnJumpRef.current = null;
    }
  }, [mountedWindowStart, scrollToMountedTurn]);

  useEffect(() => {
    if (turnAnchors.length < 2) {
      activeTurnStore.set(null);
      return;
    }

    const currentActive = activeTurnStore.getSnapshot();
    const hasActive = currentActive != null && turnAnchors.some((turn) => turn.id === currentActive);
    if (hasActive && scrollMode.current !== "following") return;

    const lastId = turnAnchors[turnAnchors.length - 1]?.id ?? null;
    activeTurnStore.set(lastId);
  }, [activeTurnStore, mode, scrollMode, turnAnchors]);

  // 会话内查找：仅在查找打开时计算签名与高亮，关闭时跳过 DOM 扫描。
  const searchableSignature = useMemo(
    () =>
      effectiveFindOpen && effectiveFindQuery.trim()
        ? `${mountedWindowStart}|` +
          mountedMessages
            .map((message) => `${message.id}:${message.status ?? ""}:${message.text?.length ?? 0}:${message.blocks?.length ?? 0}`)
            .join("|")
        : "",
    [effectiveFindOpen, effectiveFindQuery, mountedMessages, mountedWindowStart],
  );

  useIsomorphicLayoutEffect(() => {
    const root = messagesRef.current;
    if (!active || !effectiveFindOpen || !effectiveFindQuery.trim()) {
      if (findMarksRef.current.length > 0) {
        clearFindMarks(root);
        findMarksRef.current = [];
      }
      if (!active) return;
      setFindMatchCount((prev) => (prev === 0 ? prev : 0));
      if (!findExternal) {
        setFindActiveIndex((prev) => (prev === 0 ? prev : 0));
      } else {
        externalFindCallbacksRef.current.onMatchesChange?.([]);
      }
      return;
    }

    const marks = applyFindMarks(root, effectiveFindQuery, s.findMatch);
    findMarksRef.current = marks;
    setFindMatchCount(marks.length);
    if (findExternal) {
      externalFindCallbacksRef.current.onMatchesChange?.(extractFindMatchItems(marks));
      if (marks.length === 0 || effectiveFindActiveIndex >= marks.length) {
        externalFindCallbacksRef.current.onActiveIndexClamp?.(0);
      }
    } else {
      setFindActiveIndex((previous) => {
        if (marks.length === 0) return 0;
        return previous >= marks.length ? 0 : previous;
      });
    }

    return () => {
      clearFindMarks(root);
      findMarksRef.current = [];
    };
  }, [active, effectiveFindOpen, effectiveFindQuery, searchableSignature, Boolean(findExternal)]);

  useEffect(() => {
    if (!effectiveFindOpen || findMatchCount === 0) return;
    const clamped = Math.min(Math.max(effectiveFindActiveIndex, 0), findMatchCount - 1);
    const activeMark = setActiveFindMark(findMarksRef.current, clamped);
    scrollFindMarkToCenter(activeMark, containerRef.current, scrollToPosition);
  }, [effectiveFindActiveIndex, effectiveFindOpen, effectiveFindQuery, findMatchCount, scrollToPosition]);

  const handleFindQueryChange = useCallback((next: string) => { setFindQuery(next); setFindActiveIndex(0); }, []);
  const handleFindNext = useCallback(() => { setFindActiveIndex((cur) => stepFindIndex(cur, findMatchCount, "next")); }, [findMatchCount]);
  const handleFindPrevious = useCallback(() => { setFindActiveIndex((cur) => stepFindIndex(cur, findMatchCount, "previous")); }, [findMatchCount]);
  const handleCloseFind = useCallback(() => {
    clearFindMarks(messagesRef.current);
    findMarksRef.current = [];
    setFindMatchCount(0);
    onCloseFind?.();
  }, [onCloseFind]);
  const handleStartEdit = useCallback((messageId: string) => { setEditingMessageId(messageId); }, []);
  const handleCancelEdit = useCallback((messageId: string) => { setEditingMessageId((cur) => (cur === messageId ? null : cur)); }, []);

  const handleContainerScroll = useCallback(() => {
    if (!active) return;
    const container = containerRef.current;
    if (container && pendingScrollRestoreRef.current) pendingScrollRestoreRef.current.liveScrollTop = container.scrollTop;
    onScroll();
    readAnchor.recordScrollAnchor();
    if (
      container &&
      showLoadEarlierBar && !earlierError &&
      scrollMode.current !== "following" &&
      container.scrollTop <= TIMELINE_WINDOW_TOP_TRIGGER_PX
    ) {
      loadEarlierMessages(false);
    }
  }, [active, earlierError, loadEarlierMessages, onScroll, readAnchor, scrollMode, showLoadEarlierBar]);

  return (
    <TimelineSubagentSlotProvider sessionId={sessionId} ownerProfile={ownerProfile ?? profile ?? undefined} active={active}>
    <MediaProfileContext.Provider value={ownerProfile}>
    <div className={s.timelineFrame} data-part="timeline-frame">
      {!findExternal ? (
        <FindBar
          open={findOpen}
          query={findQuery}
          activeIndex={findActiveIndex}
          totalMatches={findMatchCount}
          focusNonce={findFocusNonce}
          onQueryChange={handleFindQueryChange}
          onNext={handleFindNext}
          onPrevious={handleFindPrevious}
          onClose={handleCloseFind}
        />
      ) : null}
      <div
        ref={containerRef}
        className={s.scroll}
        data-part="timeline-scroll"
        onWheel={onWheel}
        onScroll={handleContainerScroll}
        onPointerDownCapture={() => { navigationTarget.current = null; }}
        onKeyDownCapture={event => {
          navigationTarget.current = null;
          if (event.target !== event.currentTarget || event.key !== "End" ||
              event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
          event.preventDefault();
          showLatestTurn();
        }}
        tabIndex={-1}
        role="log"
        aria-live={active ? "polite" : "off"}
      >
        <div ref={messagesRef} className={s.messages} data-part="timeline-messages">
          {loading ? <MessageSkeleton /> : null}
          {!loading && visibleMessages.length === 0 && !statusMessage && !(hasPendingOverlay ?? Boolean(pendingApproval)) ? (
            emptyState ?? (
              <div className={s.empty}>
                <div className={s.emptyTitle}>还没有消息</div>
                <div className={s.emptySub}>发一条消息，继续这个对话。</div>
              </div>
            )
          ) : null}

          {showLoadEarlierBar ? (
            <div className={s.loadEarlierBar} data-part="timeline-load-earlier" data-find-ignore="true">
              {earlierError && !hiddenEarlierCount && <span role="status" className={s.loadEarlierError}>更早历史加载失败</span>}
              <button
                type="button"
                className={s.loadEarlierButton}
                disabled={hiddenEarlierCount === 0 && loadingEarlier}
                onClick={() => loadEarlierMessages(true)}
              >
                {hiddenEarlierCount > 0
                  ? `加载更早消息（还有 ${hiddenEarlierCount}${hasServerOlder ? "+" : ""} 条）`
                  : loadingEarlier
                    ? "正在加载更早历史…"
                    : earlierError ? "重试加载更早历史" : "加载更早历史"}
              </button>
            </div>
          ) : null}

          {(() => {
            let streamingAssistantIndex = -1;
            let latestAssistantIndex = -1;
            for (let i = visibleMessages.length - 1; i >= mountedWindowStart; i -= 1) {
              const candidate = visibleMessages[i]!;
              if (
                candidate.role === "assistant" &&
                !isSkillInvocationText(candidate.text)
              ) {
                if (latestAssistantIndex === -1) {
                  latestAssistantIndex = i;
                }
                if (streamingAssistantIndex === -1 && candidate.status === "streaming") {
                  streamingAssistantIndex = i;
                }
                if (latestAssistantIndex !== -1 && streamingAssistantIndex !== -1) {
                  break;
                }
              }
            }
            const hasStreamingAssistant = streamingAssistantIndex >= mountedWindowStart;
            const liveStatusMessage = hasStreamingAssistant ? statusMessage?.trim() || undefined : undefined;
            const deliveryNoticeIds = deliveryNotices?.length ? new Set(deliveryNotices.map((n) => n.messageId)) : undefined;
            const segments = foldTimelineErrorSegments(
              partitionTimelineNotices(mountedMessages, mountedWindowStart, { getDayKey: formatDay, unreadDividerMessageId: readAnchor.unreadDividerMessageId }),
              { getDayKey: formatDay, unreadDividerMessageId: readAnchor.unreadDividerMessageId, deliveryNoticeMessageIds: deliveryNoticeIds },
            );
            const activeFindQuery = effectiveFindOpen ? effectiveFindQuery : "";

            const renderMessageItem = (
              message: ChatMessage, index: number, suppressLeadingMeta = false,
              meta?: { firstIndex?: number; repeatCount?: number; foldedIds?: readonly string[] },
            ) => {
              const leadIndex = meta?.firstIndex ?? index;
              const leadMessage = visibleMessages[leadIndex] ?? message;
              const previous = visibleMessages[leadIndex - 1];
              const showDate = !suppressLeadingMeta && (!previous || formatDay(previous.createdAt) !== formatDay(leadMessage.createdAt));
              const showUnread = !suppressLeadingMeta && readAnchor.unreadDividerMessageId === leadMessage.id;
              const isLast = index === visibleMessages.length - 1;
              const isStreamingTarget = index === streamingAssistantIndex;
              const isLatestAssistant = index === latestAssistantIndex;
              const isErrorNotice = message.role === "system" && Boolean(message.error);
              const isUserTurn = message.role === "user" && !isSkillInvocationText(message.text);
              const isStreaming = message.status === "streaming";
              const isEditing = editingMessageId === message.id;
              const matchIds = meta?.foldedIds;
              return (
                <div
                  key={message.id} className={s.timelineItem} data-part="timeline-item" data-message-id={message.id}
                  data-folded-ids={matchIds && matchIds.length > 1 ? matchIds.join("\0") : undefined}
                  data-turn-anchor={isUserTurn ? "true" : undefined} data-turn-id={isUserTurn ? message.id : undefined}
                  data-streaming={isStreaming ? "true" : undefined} data-editing={isEditing ? "true" : undefined}
                >
                  {showDate ? <div className={s.dateSeparator} data-part="date-separator">{formatDay(leadMessage.createdAt)}</div> : null}
                  {showUnread ? <UnreadDivider /> : null}
                  <MessageBubble
                    sessionId={sessionId} profile={profile} message={message} messageIndex={index}
                    isLatestAssistant={isLatestAssistant} isLatestError={isErrorNotice ? isLast : undefined} errorRepeatCount={meta?.repeatCount}
                    turnStartedAt={active && (isLast || isStreamingTarget) ? turnStartedAt : undefined}
                    sessionUsage={isLast || isStreamingTarget ? sessionUsage : undefined}
                    progressModel={isLast || isStreamingTarget ? progressModel : undefined}
                    liveStatusMessage={isStreamingTarget ? liveStatusMessage : undefined}
                    retryWait={active && isStreamingTarget ? retryWait : undefined}
                    onRetryNow={isStreamingTarget ? onRetryNow : undefined} retryModelSwitch={active && (isStreamingTarget || message.noticeAction?.kind === "interrupt_and_switch_model") ? retryModelSwitch : undefined}
                    speech={speechControls} onRetry={isLast && isErrorNotice ? onRetryError : undefined}
                    onCompress={isLast && isErrorNotice && !compressDisabled ? onCompress : undefined}
                    compressDisabled={isLast && isErrorNotice ? compressDisabled : undefined}
                    actionPlan={actionPlans?.get(message.id)} actions={messageActions} editing={isEditing} onStartEdit={handleStartEdit} onCancelEdit={handleCancelEdit}
                  />
                  {deliveryNotices?.filter((notice) => matchIds ? matchIds.includes(notice.messageId) : notice.messageId === message.id).map((notice) => (
                    <PromptActions key={notice.messageId} notice={notice} onEdit={onEditDeliveryNotice} onDismiss={onDismissDeliveryNotice} />
                  ))}
                </div>
              );
            };

            return (
              <>
                {segments.map((segment) => {
                  if (segment.kind === "message") {
                    return renderMessageItem(segment.message, segment.index, false, segment);
                  }
                  const firstMessage = visibleMessages[segment.firstIndex]!;
                  const prevBeforeGroup = visibleMessages[segment.firstIndex - 1];
                  const showGroupDate = !prevBeforeGroup || formatDay(prevBeforeGroup.createdAt) !== formatDay(firstMessage.createdAt);
                  const showGroupUnread = readAnchor.unreadDividerMessageId === firstMessage.id;
                  return (
                    <div key={segment.key} data-part="timeline-notice-group">
                      {showGroupDate ? <div className={s.dateSeparator} data-part="date-separator">{formatDay(firstMessage.createdAt)}</div> : null}
                      {showGroupUnread ? <UnreadDivider /> : null}
                      <NoticeGroup
                        older={segment.older}
                        recent={segment.recent}
                        findQuery={activeFindQuery}
                        renderNotice={(entry) => renderMessageItem(entry.message, entry.index, true)}
                      />
                    </div>
                  );
                })}

                {deliveryNotices?.filter((notice) => !visibleMessages.some((message) => message.id === notice.messageId)).map((notice) => (
                  <div key={notice.messageId}><span>{notice.text}</span><PromptActions notice={notice} onEdit={onEditDeliveryNotice} onDismiss={onDismissDeliveryNotice} /></div>
                ))}
                {!hasStreamingAssistant && statusMessage ? (
                  <div className={s.statusMessage}>{statusMessage}</div>
                ) : null}
              </>
            );
          })()}
          {pendingApproval}
        </div>
      </div>
      {streamingCapped && active ? <StreamingCappedPill onJumpToLatest={handleJumpToLatest} /> : null}
      <TurnNavigator
        turns={turnAnchors}
        activeTurnStore={activeTurnStore}
        onSelectTurn={scrollToTurn}
        onJumpToLatest={handleJumpToLatest}
        scrollMode={mode}
        active={active}
        findOpen={effectiveFindOpen}
      />
    </div>
    </MediaProfileContext.Provider>
    </TimelineSubagentSlotProvider>
  );
}
