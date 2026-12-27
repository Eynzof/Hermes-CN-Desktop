import { beginStoppingTurnAtom, stoppingTurnsAtom } from "@/stores/stopping-turn";
import { useCallback, useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { getDefaultStore, useAtomValue, useSetAtom, useStore } from "jotai";
import {
  ApprovalSaveRuleResult,
  CommandsCatalogResult,
  ConfigSetResult,
  SessionYoloConfigResult,
  SubagentSteerResult,
  SubagentInterruptResult,
  SessionBranchResult,
  SessionEditResult,
  SessionRedirectResult,
  SessionRegenerateResult,
  SessionUndoResult,
  SlashExecResult,
  CommandDispatchResult,
  FileAttachResult,
  ImageAttachResult,
  InputDetectDropResult,
  ModelOptionsResult,
  PromptSubmitParams,
  ProviderModelsListResult,
  ProviderProbeResult,
  SessionCreateResult,
  SessionResumeResult,
  SessionTitleResult,
  SlashCompletionResult,
  SessionUsageResult,
  SessionCompressResult,
  type GatewayEvent,
  type MessagesResponse,
} from "@hermes/protocol";
import { messagesResponseToHermesUIMessages } from "@/components/chat/message-adapter";
import { MODEL_OPTIONS_SLUG_FILTER } from "@/lib/cn-provider-slugs";
import { getGatewayClient, parseGatewayFrameParams, type GatewayDispatchObserver } from "@/lib/gateway-client";
import {
  isDefinitiveMissingSessionError,
  reattachAfterReconnect,
  runningTurnStartedAt,
} from "@/lib/gateway-reconnect";
import {
  getCachedModelOptions,
  invalidateModelOptionsCache,
} from "@/lib/model-options-cache";
import { buildGatewayModelConfigValue } from "@/lib/provider-id";
import { pickedEffortsAtom, type ReasoningEffort } from "@/lib/reasoning-effort";
import {
  rememberSessionMapping,
  resolveGatewaySessionId,
  resolvePersistentSessionId,
} from "@/lib/session-map";
import { mirrorSessionWorkspaceMapping } from "@/lib/workspaces";
import { humanizeGatewayError, parseGatewayResult } from "@/lib/gateway-result";
import {
  branchRuntimeMessages,
  sessionBranchCreateParams,
  type SessionBranchMessage,
} from "@/lib/session-branch";
import { sessionCreateParams } from "@/lib/session-create";
import { attachedSessionOwner, rememberSessionProfiles, sessionProfileOf, wireProfile } from "@/lib/session-profile";
import {
  activeGwStreamStatusAtom,
  applyGatewayEventAtom,
  chatRuntimeBySessionAtom,
  appendSteerAtom,
  createEmptyChatRuntime,
  bindPromptReceiptAtom,
  ensureChatSessionAtom,
  eventSeq,
  gwConnectionAtom,
  gwSessionIdAtom,
  markSessionInterruptedAtom,
  markReplyIncompleteAtom,
  markStreamsReconnectingAtom,
  resetChatSessionAtom,
  restorePendingClarificationAtom,
  setSessionErrorAtom,
  setSessionYoloAtom,
  startPromptAtom,
  terminateAllStreamsAtom,
  terminateSessionStreamAtom,
  type ImageEntry,
  type PromptReceipt,
} from "@/stores/chat";
import { activeProfileAtom, sessionTipRedirectAtom } from "@/stores/ui";
import { activeSessionIdAtom } from "@/stores/ui";
import { recordTipRedirect } from "@/lib/session-tip-redirect";
import { createDeltaCoalescer } from "@/lib/gateway-delta-coalescer";
import { subscribeAppVisibility } from "@/lib/app-visibility";
import { installVisibleResync } from "@/lib/visible-resync";
import { promptNoticesAtom } from "@/stores/prompt-recovery";
import { queryClient as appQueryClient } from "@/lib/query-client";
import {
  gatewayEventChangesSessionList,
  invalidateSessionListQueries,
} from "@/lib/session-query-sync";

type GatewayState = ReturnType<typeof getGatewayClient>["state"];

interface GatewaySubscriber {
  setConnectionState: (state: GatewayState) => void;
  applyGatewayEvent: (event: GatewayEvent) => void;
  terminateAllStreams: () => void;
}

interface GatewaySubscriptionBridge {
  subscribers: GatewaySubscriber[];
  unsubscribeState: () => void;
  unsubscribeAny: () => void;
  unsubscribeDisconnect: () => void;
  unsubscribeVisibleResync: () => void;
  flushPendingDeltas: () => void;
  /** 经过合帧的正常入口。 */
  dispatchEvent: (event: GatewayEvent) => void;
  /** 立即交给界面，不合帧。 */
  applyEvent: (event: GatewayEvent) => void;
}

let gatewayBridge: GatewaySubscriptionBridge | null = null;

function primarySubscriber(bridge: GatewaySubscriptionBridge): GatewaySubscriber | undefined {
  return bridge.subscribers[0];
}

function forEachSubscriber(
  bridge: GatewaySubscriptionBridge,
  callback: (subscriber: GatewaySubscriber) => void,
): void {
  for (const subscriber of [...bridge.subscribers]) {
    callback(subscriber);
  }
}

let reattachInFlight = false;

/** 网页端可能走不带加密的局域网地址，那里没有 randomUUID。 */
const newClientMessageId = () => typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
  ? crypto.randomUUID()
  : `cm-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;

/** 重连补漏期间先扣住新事件：漏掉的事件要按序号排在它们前面。 */
const heldEvents = new Map<string, GatewayEvent[]>();
const HOLD_LIMIT_MS = 5_000;

function holdEvents(sessionId: string): () => void {
  heldEvents.set(sessionId, []);
  const release = () => {
    clearTimeout(timer);
    const held = heldEvents.get(sessionId);
    heldEvents.delete(sessionId);
    const last = getDefaultStore().get(chatRuntimeBySessionAtom)[sessionId]?.lastEventSeq ?? 0;
    // 补漏时已经处理过的不再来一遍。
    held?.filter((event) => (eventSeq(event) ?? Infinity) > last)
      .forEach((event) => gatewayBridge?.dispatchEvent(event));
  };
  // 补漏迟迟没有结果就不等了；中间缺的一段由序号跳变标出来，用历史补。
  const timer = setTimeout(release, HOLD_LIMIT_MS);
  return release;
}

interface ReplayResult {
  session_id?: unknown;
  events?: unknown;
  reset?: unknown;
  truncated?: unknown;
}

/** 把断线期间漏掉的事件按序号补上；补不全时标记当前回复不完整。 */
function applyMissedEvents(sessionId: string, replay: ReplayResult | undefined): void {
  const store = getDefaultStore();
  const usable = replay && replay.session_id === sessionId && replay.reset !== true && Array.isArray(replay.events);
  if (!usable || replay.truncated === true) store.set(markReplyIncompleteAtom, sessionId);
  if (!usable) return;
  gatewayBridge?.flushPendingDeltas();
  for (const raw of replay.events as Record<string, unknown>[]) {
    const event = parseGatewayFrameParams(raw);
    const seq = eventSeq(event);
    const last = store.get(chatRuntimeBySessionAtom)[sessionId]?.lastEventSeq ?? 0;
    if (event.session_id === sessionId && seq !== undefined && seq > last) gatewayBridge?.applyEvent(event);
  }
}

function isTurnInFlight(status: string | undefined): boolean {
  return status === "streaming" || status === "connecting";
}

/**
 * 断开或窗口收起期间结束的回合（F-19）：结束事件页面没收到，运行时还停在「进行中」
 * （「正在唤醒 Hermes…」或「连接断开，正在重新连接…」），Core 却说没有回合在跑。
 * 回复已经在历史里：先重新拉历史，再清掉这个会话残留的实时状态，和刷新页面后看到的一样。
 * 拉历史期间这个会话又有事件进来（回合其实还在收尾，或用户又发了一条），就不动它。
 */
export async function settleTurnEndedWhileDetached(sessionIds: string[]): Promise<void> {
  const store = getDefaultStore();
  const before = store.get(chatRuntimeBySessionAtom);
  const stale = [...new Set(sessionIds)]
    .filter((id) => isTurnInFlight(before[id]?.streamStatus))
    .map((id) => [id, before[id]!] as const);
  if (stale.length === 0) return;
  try {
    await appQueryClient.invalidateQueries({ queryKey: ["session-messages"] });
  } catch {
    // 历史拉不到也照样收尾：卡在「进行中」比暂时看不到回复更糟，下次打开对话会再拉。
  }
  const after = store.get(chatRuntimeBySessionAtom);
  for (const [id, runtime] of stale) {
    const current = after[id];
    if (!current || !isTurnInFlight(current.streamStatus)) continue;
    if (
      current.activeAssistantId !== runtime.activeAssistantId ||
      current.turnStartedAt !== runtime.turnStartedAt ||
      current.updatedAt !== runtime.updatedAt
    ) continue;
    store.set(resetChatSessionAtom, id);
  }
}

/** 窗口重新显示时要不要核对当前对话：有回合在进行，或有一条「可能已发送」。 */
export function activeSessionNeedsResync(): boolean {
  const store = getDefaultStore();
  const active = store.get(gwSessionIdAtom);
  if (!active) return false;
  if (isTurnInFlight(store.get(chatRuntimeBySessionAtom)[active]?.streamStatus)) return true;
  return Object.values(store.get(promptNoticesAtom)).some(
    (notice) => notice.sessionId === active && notice.status === "uncertain",
  );
}

/**
 * 窗口收起后重新显示（F-19）：连接还在时直接在这条连接上 session.resume，
 * 回合还在跑就重新接上，已经结束就按历史收尾。连接已经断了就交给原来的重连流程，
 * 它连上后会自己 resume；正在连时什么都不做。
 */
export async function resyncActiveSessionAfterHidden(reason: string): Promise<void> {
  const client = getGatewayClient();
  if (client.state === "open") {
    await reattachActiveSessionAfterReconnect();
    void appQueryClient.invalidateQueries({ queryKey: ["session-messages"] });
    return;
  }
  if (client.state === "connecting") return;
  client.forceReconnect(`resync:${reason}`);
}

// On a transport reconnect, re-pin the active session's live backend turn by
// re-issuing session.resume (the gateway has no socket-level replay). Runs
// against the default jotai store so it stays single-owner regardless of how
// many components call useGateway(); guarded so overlapping reconnects don't
// fire concurrent resumes. See docs/gateway-connection-overhaul.md (C2).
export async function reattachActiveSessionAfterReconnect(): Promise<void> {
  if (reattachInFlight) return;
  reattachInFlight = true;
  const store = getDefaultStore();
  let replay: ReplayResult | undefined;
  let resumedYolo: boolean | undefined;
  let failedSessionIds: string[] = [];
  let release = () => {};
  try {
    await reattachAfterReconnect({
      getActiveSessionId: () => store.get(gwSessionIdAtom),
      resolvePersistentId: (id) => resolvePersistentSessionId(id) ?? id,
      // 先按断开前连着的网关会话找档案，不按持久 id（见 attachedSessionOwner）。
      resolveOwner: attachedSessionOwner,
      resume: async (persistentId, owner) => {
        // 别的档案的对话要带上它的档案，否则内核会去当前档案里找，找不到。
        const profile = wireProfile(owner);
        const client = getGatewayClient();
        const attachedId = store.get(gwSessionIdAtom);
        failedSessionIds = [attachedId, persistentId].filter((id): id is string => Boolean(id));
        const lastSeq = attachedId ? store.get(chatRuntimeBySessionAtom)[attachedId]?.lastEventSeq : undefined;
        if (attachedId && lastSeq !== undefined) release = holdEvents(attachedId);
        const result = SessionResumeResult.parse(
          // Resuming can rebuild the agent server-side (minutes-scale, runs in
          // the gateway's long-handler pool) — give it far more than the
          // default request timeout; the UI already shows a transient
          // "reconnecting" state while this is pending.
          await client.request(
            "session.resume",
            {
              session_id: persistentId,
              ...(profile ? { profile } : {}),
              ...(lastSeq === undefined ? {} : {
                since_seq: lastSeq,
                since_session_id: attachedId,
                ...(client.replayEpoch ? { epoch: client.replayEpoch } : {}),
              }),
            },
            { timeoutMs: 300_000 },
          ),
        );
        replay = (result as { replay?: ReplayResult }).replay;
        resumedYolo =
          typeof result.info?.yolo === "boolean"
            ? result.info.yolo
            : typeof result.yolo === "boolean"
              ? result.yolo
              : undefined;
        return result;
      },
      onResumed: (gatewaySessionId, persistentId, pendingClarify, turnStartedAt, owner) => {
        // 新网关会话属于刚才恢复时用的档案。
        rememberSessionProfiles([[gatewaySessionId, owner ?? sessionProfileOf(persistentId)]]);
        rememberSessionMapping(gatewaySessionId, persistentId);
        mirrorSessionWorkspaceMapping(gatewaySessionId, persistentId);
        store.set(gwSessionIdAtom, gatewaySessionId);
        applyMissedEvents(gatewaySessionId, replay);
        release();
        // 刷新页面后运行时是空的：回合还在进行就标回「进行中」，显示「停止」，
        // 回合结束时的 busy→idle 才能把排队消息自动发出去。
        if (turnStartedAt !== undefined || resumedYolo !== undefined) {
          store.set(applyGatewayEventAtom, {
            type: "session.info",
            session_id: gatewaySessionId,
            payload: {
              ...(turnStartedAt !== undefined ? { running: true, turn_started_at: turnStartedAt } : {}),
              ...(resumedYolo !== undefined ? { yolo: resumedYolo } : {}),
            },
          });
        }
        store.set(restorePendingClarificationAtom, gatewaySessionId, pendingClarify);
      },
      onTurnNotRunning: (previousGatewaySessionId, gatewaySessionId) => {
        void settleTurnEndedWhileDetached([previousGatewaySessionId, gatewaySessionId]);
      },
      onResumeFailed: (error) => {
        // A timeout or temporarily wedged backend does not mean the persistent
        // session vanished. Keep the runtime in reconnecting state so it stays
        // visible and can recover on the next reconnect. Only an explicit
        // server-side "session missing" response is terminal — and only for
        // the missing session itself, never terminating unrelated live turns.
        if (isDefinitiveMissingSessionError(error)) {
          if (failedSessionIds.length > 0) {
            for (const id of new Set(failedSessionIds)) {
              store.set(terminateSessionStreamAtom, id);
            }
          } else {
            store.set(terminateAllStreamsAtom);
          }
        }
      },
    });
  } finally {
    release();
    reattachInFlight = false;
    // 断线期间落库的内容。
    void appQueryClient.invalidateQueries({ queryKey: ["session-messages"] });
    void invalidateSessionListQueries(appQueryClient);
  }
}

function ensureGatewayBridge(): GatewaySubscriptionBridge {
  if (gatewayBridge) return gatewayBridge;

  const bridge: GatewaySubscriptionBridge = {
    subscribers: [],
    unsubscribeState: () => {},
    unsubscribeAny: () => {},
    unsubscribeDisconnect: () => {},
    unsubscribeVisibleResync: () => {},
    flushPendingDeltas: () => {},
    dispatchEvent: () => {},
    applyEvent: () => {},
  };
  const client = getGatewayClient();
  client.enableAutoReconnect();

  // Coalesce streaming message.delta into one apply per animation frame (see
  // lib/gateway-delta-coalescer). apply() resolves the primary subscriber lazily
  // so a buffered flush always lands on the current chat-store binding.
  const coalescer = createDeltaCoalescer((event) =>
    primarySubscriber(bridge)?.applyGatewayEvent(event),
  );
  bridge.flushPendingDeltas = coalescer.flush;
  bridge.dispatchEvent = coalescer.dispatch;
  bridge.applyEvent = (event) => primarySubscriber(bridge)?.applyGatewayEvent(event);

  // Re-issue session.resume only after a disconnect, never on the very first
  // connect (there is no in-flight state to re-pin yet). `gateway.disconnected`
  // is synthesized by GatewayClient on every unintentional socket close, so
  // arming here and consuming on the next `open` covers exactly the reconnect
  // case. The server re-pins events to the new socket only via session.resume —
  // without it the remaining deltas of an in-flight turn are silently dropped.
  // See docs/gateway-connection-overhaul.md (C2).
  //
  // However, after a page refresh (F5) the module-level state is reset. If
  // gwSessionIdAtom was persisted to the UI store (via Bug #3 fix), we can
  // recover the in-flight turn on the very first connect after page load.
  let needsResumeOnReopen = false;
  let isFirstConnect = true;

  bridge.unsubscribeState = client.onState((state) => {
    forEachSubscriber(bridge, (sub) => sub.setConnectionState(state));
    if (state === "open") {
      void invalidateSessionListQueries(appQueryClient);
      // First connect after page load: check if a persisted gateway session
      // ID was restored, and if so attempt to reattach the in-flight turn.
      // As a fallback, also check activeSessionIdAtom (persisted via Bug #2)
      // through the session map to find a recoverable gateway session ID.
      if (isFirstConnect) {
        isFirstConnect = false;
        const store = getDefaultStore();
        let restoredGwId = store.get(gwSessionIdAtom);
        if (!restoredGwId) {
          // Fallback: activeSessionId → resolveGatewaySessionId
          const activeId = store.get(activeSessionIdAtom);
          if (activeId) {
            restoredGwId = resolveGatewaySessionId(activeId) ?? null;
          }
        }
        if (restoredGwId) {
          void reattachActiveSessionAfterReconnect();
        }
      }
    }
    if (state === "open" && needsResumeOnReopen) {
      needsResumeOnReopen = false;
      void reattachActiveSessionAfterReconnect();
    }
  });
  bridge.unsubscribeAny = client.onAny((event) => {
    const held = event.session_id ? heldEvents.get(event.session_id) : undefined;
    if (held) held.push(event);
    else coalescer.dispatch(event);
  });
  // 窗口收进托盘再打开（F-19）：收起期间页面可能没处理到网关帧，连接却没断，
  // 上面的「断线后 resume」不会触发。窗口重新显示时核对一次当前对话。
  const desktop = typeof window !== "undefined" ? window.hermesDesktop : undefined;
  const onMainWindowShown = desktop?.onMainWindowShown?.bind(desktop);
  bridge.unsubscribeVisibleResync = installVisibleResync({
    subscribeVisibility: subscribeAppVisibility,
    onMainWindowShown,
    now: () => Date.now(),
    needsResync: activeSessionNeedsResync,
    resync: resyncActiveSessionAfterHidden,
  });
  bridge.unsubscribeDisconnect = client.on("gateway.disconnected", () => {
    // A disconnect that the transport could not silently recover. Flush any
    // buffered deltas first so the in-flight turn's last tokens aren't stranded,
    // keep the turn alive (don't freeze it as an error), and arm a one-shot
    // session.resume for when the connection comes back.
    coalescer.flush();
    needsResumeOnReopen = true;
    getDefaultStore().set(markStreamsReconnectingAtom);
  });

  gatewayBridge = bridge;
  return bridge;
}

function subscribeGateway(
  setConnectionState: (state: GatewayState) => void,
  applyGatewayEvent: (event: GatewayEvent) => void,
  terminateAllStreams: () => void,
): () => void {
  const bridge = ensureGatewayBridge();
  const subscriber = { setConnectionState, applyGatewayEvent, terminateAllStreams };
  bridge.subscribers.push(subscriber);
  setConnectionState(getGatewayClient().state);

  return () => {
    const isLastSubscriber =
      bridge.subscribers.length === 1 &&
      bridge.subscribers[0] === subscriber &&
      gatewayBridge === bridge;
    // Flush buffered text deltas BEFORE removing the sole sink so final tokens
    // are never dropped when the last React subscriber unmounts.
    if (isLastSubscriber) {
      bridge.flushPendingDeltas();
    }
    const index = bridge.subscribers.indexOf(subscriber);
    if (index >= 0) {
      bridge.subscribers.splice(index, 1);
    }
    if (bridge.subscribers.length === 0 && gatewayBridge === bridge) {
      bridge.unsubscribeState();
      bridge.unsubscribeAny();
      bridge.unsubscribeDisconnect();
      bridge.unsubscribeVisibleResync();
      getGatewayClient().disableAutoReconnect();
      gatewayBridge = null;
    }
  };
}

function errorMessage(error: unknown): string {
  return humanizeGatewayError(error);
}

function errorMessageFromUnknown(error: unknown): string {
  return humanizeGatewayError(error);
}

async function rememberPersistentSessionKey(gatewaySessionId: string) {
  try {
    const result = parseGatewayResult(
      SessionTitleResult,
      await getGatewayClient().request("session.title", {
        session_id: gatewaySessionId,
      }),
      "session.title",
    );
    if (result.session_key) {
      rememberSessionProfiles([[result.session_key, sessionProfileOf(gatewaySessionId)]]);
      rememberSessionMapping(gatewaySessionId, result.session_key);
      mirrorSessionWorkspaceMapping(gatewaySessionId, result.session_key);
    }
  } catch {}
}

interface CreateSessionOptions {
  activate?: boolean;
  cwd?: string;
  /** 在哪个档案里新建；不传或等于当前档案时不带 `profile`，和以前一样。 */
  profile?: string | null;
  /** Composer thinking-effort to bake into the session at create time
   * (backend `session.create` param `reasoning_effort`, per-session override
   * — see lib/session-create.ts). Without it the backend builds the first
   * turn with its default (medium). */
  reasoningEffort?: ReasoningEffort | null;
  /** 建立时就定下的标题（智能体的常驻对话用 `Bot Chat`）。 */
  title?: string;
  /** 不出现在普通对话列表里。 */
  hidden?: boolean;
  /** 一直跟着档案当前的模型走（常驻对话用）。 */
  followProfileConfig?: boolean;
}

export interface CreateBranchSessionOptions {
  parentSessionId: string;
  cwd?: string | null;
  messages: SessionBranchMessage[];
}

export interface CreatedBranchSession {
  runtimeSessionId: string;
  storedSessionId: string;
}

export function useGateway() {
  const store = useStore();
  const queryClient = useQueryClient();
  const connectionState = useAtomValue(gwConnectionAtom);
  const gwSessionId = useAtomValue(gwSessionIdAtom);
  // Subscribe only to the active session's discrete streamStatus string rather
  // than the full chatRuntimeBySessionAtom map, so pure RPC callers (sidebar,
  // settings, agents, history, composer) never re-render at 60 FPS on deltas.
  const streamStatus = useAtomValue(activeGwStreamStatusAtom);
  const setRuntimeBySession = useSetAtom(chatRuntimeBySessionAtom);
  const setConnectionState = useSetAtom(gwConnectionAtom);
  const setGwSessionId = useSetAtom(gwSessionIdAtom);
  const applyGatewayEvent = useSetAtom(applyGatewayEventAtom);
  const ensureChatSession = useSetAtom(ensureChatSessionAtom);
  const resetChatSession = useSetAtom(resetChatSessionAtom);
  const restorePendingClarification = useSetAtom(restorePendingClarificationAtom);
  const markSessionInterrupted = useSetAtom(markSessionInterruptedAtom);
  const startPromptInStore = useSetAtom(startPromptAtom);
  const bindPromptReceipt = useSetAtom(bindPromptReceiptAtom);
  const activeProfile = useAtomValue(activeProfileAtom);
  const startPrompt = useCallback((params: Parameters<typeof startPromptInStore>[0]) => {
    const persistentId = resolvePersistentSessionId(params.sessionId) ?? params.sessionId;
    const owner = sessionProfileOf(persistentId) ?? activeProfile;
    const history = queryClient.getQueryData<MessagesResponse>(["session-messages", owner, persistentId]);
    startPromptInStore({
      ...params,
      // Core 会在这一回合的事件和落库的提问上原样带回它。
      clientMessageId: params.clientMessageId ?? newClientMessageId(),
      // Capture at submission, before a refetch can include this new turn.
      // Keep the boundary local to this profile and persistent conversation.
      historyBoundaryId: history ? messagesResponseToHermesUIMessages(history).at(-1)?.id ?? null : undefined,
    });
  }, [activeProfile, queryClient, startPromptInStore]);
  const setSessionError = useSetAtom(setSessionErrorAtom);
  const setSessionYoloInStore = useSetAtom(setSessionYoloAtom);
  const setSessionTipRedirect = useSetAtom(sessionTipRedirectAtom);
  const terminateAllStreams = useSetAtom(terminateAllStreamsAtom);

  const applyGatewayEventAndSync = useCallback((event: GatewayEvent) => {
    applyGatewayEvent(event);
    if (gatewayEventChangesSessionList(event)) {
      void invalidateSessionListQueries(queryClient);
    }
    if (event.type === "message.complete") {
      // The kernel posts completion before its usage writer has necessarily flushed.
      setTimeout(() => void queryClient.invalidateQueries({ queryKey: ["analytics", activeProfile] }), 500);
    }
    if (
      event.type === "artifact.created" ||
      event.type === "artifact.updated" ||
      event.type === "artifact.deleted"
    ) {
      void queryClient.invalidateQueries({ queryKey: ["artifacts"] });
    }
  }, [activeProfile, applyGatewayEvent, queryClient]);

  useEffect(() => {
    return subscribeGateway(setConnectionState, applyGatewayEventAndSync, terminateAllStreams);
  }, [applyGatewayEventAndSync, setConnectionState, terminateAllStreams]);

  const ensureSubscribed = useCallback(() => {
    ensureGatewayBridge();
  }, []);

  const connect = useCallback(async () => {
    ensureSubscribed();
    await getGatewayClient().connect();
  }, [ensureSubscribed]);

  // Pin an already-created gateway session as the live one: target for
  // reconnect-resume (getActiveSessionId reads gwSessionIdAtom), reset its chat
  // runtime, and remember it as the persistent key. Shared by createSession's
  // default activation path and the composer's draft-prewarm reuse, so a
  // pre-created draft is adopted with the exact same state as a fresh create.
  const adoptCreatedSession = useCallback((sessionId: string) => {
    setGwSessionId(sessionId);
    resetChatSession(sessionId);
    void rememberPersistentSessionKey(sessionId);
    void invalidateSessionListQueries(queryClient);
  }, [queryClient, resetChatSession, setGwSessionId]);

  const createSession = useCallback(async (options?: CreateSessionOptions): Promise<string> => {
    ensureSubscribed();
    const profile = wireProfile(options?.profile);
    const result = parseGatewayResult(
      SessionCreateResult,
      await getGatewayClient().request(
        "session.create",
        {
          ...sessionCreateParams(options?.cwd, options?.reasoningEffort),
          ...(profile ? { profile } : {}),
          ...(options?.title ? { title: options.title } : {}),
          ...(options?.hidden ? { hidden: true } : {}),
          ...(options?.followProfileConfig ? { follow_profile_config: true } : {}),
        },
      ),
      "session.create",
    );
    if (profile) {
      rememberSessionProfiles([
        [result.session_id, profile],
        [result.stored_session_id, profile],
      ]);
    }
    if (options?.activate !== false) {
      adoptCreatedSession(result.session_id);
    }
    return result.session_id;
  }, [adoptCreatedSession, ensureSubscribed]);

  const createBranchSession = useCallback(async (
    options: CreateBranchSessionOptions,
  ): Promise<CreatedBranchSession> => {
    const parentSessionId = options.parentSessionId.trim();
    if (!parentSessionId) throw new Error("缺少待分叉的会话 ID");
    if (options.messages.length === 0) throw new Error("当前对话还没有内容，无法分叉");

    ensureSubscribed();
    // 分叉留在原对话的档案里。
    const parentProfile = sessionProfileOf(parentSessionId);
    const profile = wireProfile(parentProfile);
    const result = parseGatewayResult(
      SessionCreateResult,
      await getGatewayClient().request(
        "session.create",
        { ...sessionBranchCreateParams(parentSessionId, options.cwd, options.messages), ...(profile ? { profile } : {}) },
      ),
      "session.create",
    );
    const storedSessionId = result.stored_session_id?.trim() || result.session_id;
    rememberSessionProfiles([
      [result.session_id, parentProfile],
      [storedSessionId, parentProfile],
    ]);

    rememberSessionMapping(result.session_id, storedSessionId);
    setGwSessionId(result.session_id);
    setRuntimeBySession((state) => ({
      ...state,
      [result.session_id]: {
        ...createEmptyChatRuntime(),
        messages: branchRuntimeMessages(options.messages, result.session_id),
      },
    }));

    return {
      runtimeSessionId: result.session_id,
      storedSessionId,
    };
  }, [ensureSubscribed, setGwSessionId, setRuntimeBySession]);

  const closeSession = useCallback(async (sessionId: string) => {
    if (!sessionId) return;
    ensureSubscribed();
    await getGatewayClient().request("session.close", { session_id: sessionId });
    if (gwSessionId === sessionId) setGwSessionId(null);
    void invalidateSessionListQueries(queryClient);
  }, [ensureSubscribed, gwSessionId, queryClient, setGwSessionId]);

  const beginPrompt = useCallback(
    (sessionId: string, text: string, now?: number, images?: ImageEntry[], retry?: boolean) => {
      ensureSubscribed();
      ensureChatSession(sessionId);
      startPrompt({ sessionId, text, now, images, retry });
    },
    [ensureChatSession, ensureSubscribed, startPrompt],
  );

  const failPrompt = useCallback(
    (sessionId: string, error: unknown, since?: number) => {
      setSessionError({ sessionId, message: errorMessageFromUnknown(error), since });
    },
    [setSessionError],
  );

  const resumeSession = useCallback(async (persistentSessionId: string, ownerProfile?: string | null): Promise<string> => {
    ensureSubscribed();
    const owner = ownerProfile ?? sessionProfileOf(persistentSessionId);
    const profile = wireProfile(owner);
    const result = parseGatewayResult(
      SessionResumeResult,
      await getGatewayClient().request("session.resume", {
        session_id: persistentSessionId,
        ...(profile ? { profile } : {}),
      }),
      "session.resume",
    );
    const resumed = result.resumed ?? persistentSessionId;
    rememberSessionProfiles([
      [persistentSessionId, owner],
      [resumed, owner],
      [result.session_id, owner],
    ]);
    rememberSessionMapping(result.session_id, resumed);
    mirrorSessionWorkspaceMapping(result.session_id, resumed);
    setGwSessionId(result.session_id);
    resetChatSession(result.session_id);
    // 回合进行中 resume：沿用 Core 记录的回合开始时间（计时不归零、TTFT 不记成 0），并同步 info.yolo。
    const turnStartedAt = runningTurnStartedAt(result);
    const resumedYolo =
      typeof result.info?.yolo === "boolean"
        ? result.info.yolo
        : typeof result.yolo === "boolean"
          ? result.yolo
          : undefined;
    if (turnStartedAt !== undefined || resumedYolo !== undefined) {
      applyGatewayEvent({
        type: "session.info",
        session_id: result.session_id,
        payload: {
          ...(turnStartedAt !== undefined ? { running: true, turn_started_at: turnStartedAt } : {}),
          ...(resumedYolo !== undefined ? { yolo: resumedYolo } : {}),
        },
      });
    }
    restorePendingClarification(result.session_id, result.pending_clarify);
    // Compression rotated the conversation onto a new continuation: the backend
    // followed the chain and resumed a different persistent id than we asked
    // for. Record it so the detail route can project onto the live tip instead
    // of stranding the user on the now-empty pre-compression id (issue #305).
    setSessionTipRedirect((prev) => recordTipRedirect(prev, persistentSessionId, result.resumed));
    void invalidateSessionListQueries(queryClient);
    return result.session_id;
  }, [applyGatewayEvent, ensureSubscribed, queryClient, resetChatSession, restorePendingClarification, setGwSessionId, setSessionTipRedirect]);

  const sendPrompt = useCallback(
    async (
      sessionId: string,
      text: string,
      options?: {
        displayText?: string;
        images?: string[];
        displayImages?: ImageEntry[];
        skipOptimisticStart?: boolean;
        afterStop?: boolean;
        dispatch?: GatewayDispatchObserver;
      },
    ) => {
      ensureSubscribed();
      ensureChatSession(sessionId);
      const stop = store.get(stoppingTurnsAtom)[sessionId];
      const outcome = stop ? await stop.done : undefined;
      if (outcome === "failed") throw new Error("没能停止上一条回复，请重新发送");
      // If Core never reported a terminal frame, let its queue own the prompt.
      // Starting an optimistic bubble here could let A's late completion close B.
      if (!options?.skipOptimisticStart && outcome !== "timed-out") {
        startPrompt({
          sessionId,
          text: options?.displayText ?? text,
          images: options?.displayImages,
        });
      }

      try {
        const clientMessageId = store.get(chatRuntimeBySessionAtom)[sessionId]?.messages.filter((message) =>
          message.role === "assistant" && message.status === "streaming" && !message.metadata?.gatewayTurnId)
          .at(-1)?.metadata?.clientMessageId;
        const params = PromptSubmitParams.parse({
          session_id: sessionId,
          text,
          ...(clientMessageId ? { client_message_id: clientMessageId } : {}),
          ...((stop || options?.afterStop) ? { queued: true } : {}),
          ...(options?.images?.length ? { images: options.images } : {}),
        });

        const receipt = await getGatewayClient().request<PromptReceipt>(
          "prompt.submit", params, options?.dispatch ? { dispatch: options.dispatch } : undefined,
        );
        if (clientMessageId) bindPromptReceipt({ sessionId, clientMessageId, receipt: receipt ?? {} });

        // `prompt.submit` has already acknowledged the turn. Session-title
        // lookup is only mapping maintenance and may contend with the active
        // turn's database write, so it must not delay composer cleanup.
        void rememberPersistentSessionKey(sessionId);
      } catch (error) {
        if (!options?.dispatch) setSessionError({ sessionId, message: errorMessage(error) });
        throw error;
      }
    },
    [bindPromptReceipt, ensureChatSession, ensureSubscribed, setSessionError, startPrompt, store],
  );

  const getSessionUsage = useCallback(
    async (sessionId: string): Promise<SessionUsageResult> => {
      ensureSubscribed();
      return parseGatewayResult(
        SessionUsageResult,
        await getGatewayClient().request("session.usage", { session_id: sessionId }),
        "session.usage",
      );
    },
    [ensureSubscribed],
  );

  const compressSession = useCallback(
    async (
      sessionId: string,
      focusTopic?: string,
    ): Promise<SessionCompressResult> => {
      ensureSubscribed();
      const focus = focusTopic?.trim();
      return parseGatewayResult(
        SessionCompressResult,
        await getGatewayClient().request(
          "session.compress",
          {
            session_id: sessionId,
            ...(focus ? { focus_topic: focus } : {}),
          },
          // Compaction summarises the whole history through the model; the
          // backend classifies it as a slow handler, so give it room.
          { timeoutMs: 180_000 },
        ),
        "session.compress",
      );
    },
    [ensureSubscribed],
  );

  const getModelOptions = useCallback(
    async (sessionId?: string, profileName?: string | null): Promise<ModelOptionsResult> => {
      ensureSubscribed();
      // 没有会话时（新对话）按选中的档案列模型：别的档案配的服务商可能不一样。
      const profile = sessionId ? undefined : wireProfile(profileName);
      return getCachedModelOptions(
        sessionId ?? (profile ? `profile:${profile}` : undefined),
        async () => parseGatewayResult(
          ModelOptionsResult,
          await getGatewayClient().request(
            "model.options",
            {
              slug_filter: MODEL_OPTIONS_SLUG_FILTER,
              ...(sessionId ? { session_id: sessionId } : {}),
              ...(profile ? { profile } : {}),
            },
          ),
          "model.options",
        ),
      );
    },
    [ensureSubscribed],
  );

  const completeSlash = useCallback(
    async (text: string): Promise<SlashCompletionResult> => {
      ensureSubscribed();
      return parseGatewayResult(
        SlashCompletionResult,
        await getGatewayClient().request("complete.slash", { text }),
        "complete.slash",
      );
    },
    [ensureSubscribed],
  );

  const getCommandsCatalog = useCallback(
    async (opts?: {
      sessionId?: string;
      cwd?: string;
      profile?: string | null;
    }): Promise<CommandsCatalogResult> => {
      ensureSubscribed();
      const profile = wireProfile(opts?.profile);
      return parseGatewayResult(
        CommandsCatalogResult,
        await getGatewayClient().request("commands.catalog", {
          ...(opts?.sessionId ? { session_id: opts.sessionId } : {}),
          ...(opts?.cwd ? { cwd: opts.cwd } : {}),
          ...(profile ? { profile } : {}),
        }),
        "commands.catalog",
      );
    },
    [ensureSubscribed],
  );

  const execSlashCommand = useCallback(
    async (
      sessionId: string,
      command: string,
      opts?: { profile?: string | null },
    ): Promise<SlashExecResult> => {
      ensureSubscribed();
      const profile = wireProfile(opts?.profile);
      return parseGatewayResult(
        SlashExecResult,
        await getGatewayClient().request(
          "slash.exec",
          {
            session_id: sessionId,
            command,
            ...(profile ? { profile } : {}),
          },
          { timeoutMs: 120_000 },
        ),
        "slash.exec",
      );
    },
    [ensureSubscribed],
  );

  const branchLiveSession = useCallback(
    async (
      sessionId: string,
      opts?: {
        name?: string;
        beforeRowId?: number;
        throughRowId?: number;
        count?: number;
        idempotencyKey?: string;
      },
    ): Promise<SessionBranchResult> => {
      ensureSubscribed();
      const result = parseGatewayResult(
        SessionBranchResult,
        await getGatewayClient().request(
          "session.branch",
          {
            session_id: sessionId,
            ...(opts?.name ? { name: opts.name } : {}),
            ...(opts?.beforeRowId !== undefined ? { before_row_id: opts.beforeRowId } : {}),
            ...(opts?.throughRowId !== undefined ? { through_row_id: opts.throughRowId } : {}),
            ...(opts?.count !== undefined ? { count: opts.count } : {}),
            ...(opts?.idempotencyKey ? { idempotency_key: opts.idempotencyKey } : {}),
          },
          { timeoutMs: 60_000 },
        ),
        "session.branch",
      );
      const owner = sessionProfileOf(sessionId);
      rememberSessionProfiles([
        [result.session_id, owner],
        [result.stored_session_id, owner],
      ]);
      rememberSessionMapping(result.session_id, result.stored_session_id);
      setGwSessionId(result.session_id);
      resetChatSession(result.session_id);
      void invalidateSessionListQueries(queryClient);
      return result;
    },
    [ensureSubscribed, queryClient, resetChatSession, setGwSessionId],
  );

  const editSessionMessage = useCallback(
    async (
      sessionId: string,
      params: {
        rowId: number;
        text: string;
        keepOriginal?: boolean;
        branchName?: string;
      },
    ): Promise<SessionEditResult> => {
      ensureSubscribed();
      ensureChatSession(sessionId);
      const result = parseGatewayResult(
        SessionEditResult,
        await getGatewayClient().request(
          "session.edit",
          {
            session_id: sessionId,
            row_id: params.rowId,
            text: params.text,
            ...(params.keepOriginal ? { keep_original: true } : {}),
            ...(params.branchName ? { branch_name: params.branchName } : {}),
          },
          { timeoutMs: 120_000 },
        ),
        "session.edit",
      );
      resetChatSession(sessionId);
      const clientMessageId = newClientMessageId();
      startPrompt({ sessionId, text: params.text, clientMessageId });
      bindPromptReceipt({
        sessionId,
        clientMessageId,
        receipt: {
          turn_id: result.turn_id,
          message_id: result.message_id,
          client_message_id: result.client_message_id ?? clientMessageId,
        },
      });
      void queryClient.invalidateQueries({ queryKey: ["session-messages"] });
      void invalidateSessionListQueries(queryClient);
      return result;
    },
    [bindPromptReceipt, ensureChatSession, ensureSubscribed, queryClient, resetChatSession, startPrompt],
  );

  const regenerateSessionMessage = useCallback(
    async (sessionId: string): Promise<SessionRegenerateResult> => {
      ensureSubscribed();
      ensureChatSession(sessionId);
      const result = parseGatewayResult(
        SessionRegenerateResult,
        await getGatewayClient().request(
          "session.regenerate",
          { session_id: sessionId },
          { timeoutMs: 120_000 },
        ),
        "session.regenerate",
      );
      resetChatSession(sessionId);
      const clientMessageId = newClientMessageId();
      startPrompt({ sessionId, text: result.text, clientMessageId });
      bindPromptReceipt({
        sessionId,
        clientMessageId,
        receipt: {
          turn_id: result.turn_id,
          message_id: result.message_id,
          client_message_id: clientMessageId,
        },
      });
      void queryClient.invalidateQueries({ queryKey: ["session-messages"] });
      void invalidateSessionListQueries(queryClient);
      return result;
    },
    [bindPromptReceipt, ensureChatSession, ensureSubscribed, queryClient, resetChatSession, startPrompt],
  );

  const undoSessionTurns = useCallback(
    async (
      sessionId: string,
      opts?: { turns?: number; intent?: "undo" | "retry" },
    ): Promise<SessionUndoResult> => {
      ensureSubscribed();
      const result = parseGatewayResult(
        SessionUndoResult,
        await getGatewayClient().request(
          "session.undo",
          {
            session_id: sessionId,
            ...(opts?.turns !== undefined ? { turns: opts.turns } : {}),
            ...(opts?.intent ? { intent: opts.intent } : {}),
          },
          { timeoutMs: 60_000 },
        ),
        "session.undo",
      );
      resetChatSession(sessionId);
      await queryClient.invalidateQueries({ queryKey: ["session-messages"] });
      void invalidateSessionListQueries(queryClient);
      return result;
    },
    [ensureSubscribed, queryClient, resetChatSession],
  );

  // `@`-reference completion (files / folders / url / git starters). Mirrors the
  // backend `complete.path` used by the official desktop: a bare "@" returns the
  // reference starters, "@file:<basename>" fuzzy-matches repo files. `cwd` scopes
  // the search to the composer's selected workspace; both args are optional.
  const completePath = useCallback(
    async (
      word: string,
      opts?: { sessionId?: string; cwd?: string },
    ): Promise<SlashCompletionResult> => {
      ensureSubscribed();
      const params: { word: string; session_id?: string; cwd?: string } = { word };
      if (opts?.sessionId) params.session_id = opts.sessionId;
      if (opts?.cwd) params.cwd = opts.cwd;
      return parseGatewayResult(
        SlashCompletionResult,
        await getGatewayClient().request("complete.path", params),
        "complete.path",
      );
    },
    [ensureSubscribed],
  );

  const dispatchCommand = useCallback(
    async (
      sessionId: string,
      name: string,
      arg = "",
    ): Promise<CommandDispatchResult> => {
      ensureSubscribed();
      return parseGatewayResult(
        CommandDispatchResult,
        await getGatewayClient().request("command.dispatch", {
          session_id: sessionId,
          name,
          arg,
        }),
        "command.dispatch",
      );
    },
    [ensureSubscribed],
  );

  const probeProvider = useCallback(
    async (params: {
      provider: string;
      api_key?: string;
      base_url?: string;
      /** "anthropic_messages" 让后端用 Anthropic 协议（x-api-key + /v1/models）探测。 */
      api_mode?: string;
      timeout_ms?: number;
    }): Promise<ProviderProbeResult> => {
      ensureSubscribed();
      return parseGatewayResult(
        ProviderProbeResult,
        await getGatewayClient().request("provider.probe", params),
        "provider.probe",
      );
    },
    [ensureSubscribed],
  );

  // List a provider's full model set from the backend (which has no
  // external-request SSRF guard), so a self-hosted provider on a LAN IP — and
  // the web shell, which can't fetch it cross-origin — can refresh the picker.
  const listProviderModels = useCallback(
    async (params: {
      provider: string;
      profile?: string;
      api_key?: string;
      base_url?: string;
      /** "anthropic_messages" 让后端用 Anthropic 协议（x-api-key + /v1/models）列模型。 */
      api_mode?: string;
      timeout_ms?: number;
    }): Promise<ProviderModelsListResult> => {
      ensureSubscribed();
      return parseGatewayResult(
        ProviderModelsListResult,
        await getGatewayClient().request("provider.models", params),
        "provider.models",
      );
    },
    [ensureSubscribed],
  );

  const setSessionModel = useCallback(
    async (
      sessionId: string,
      model: string,
      provider?: string,
      confirmed = false,
    ): Promise<ConfigSetResult> => {
      ensureSubscribed();
      const value = buildGatewayModelConfigValue(model, provider);
      const result = parseGatewayResult(
        ConfigSetResult,
        await getGatewayClient().request("config.set", {
          session_id: sessionId,
          key: "model",
          value,
          ...(confirmed ? { confirm_expensive_model: true } : {}),
        }),
        "config.set",
      );
      if (result.confirm_required) return result;
      invalidateModelOptionsCache(sessionId);
      // The gateway has applied the model. Refreshing views must not hold the next prompt.
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: ["sessions"] }),
        queryClient.invalidateQueries({ queryKey: ["session"] }),
        queryClient.invalidateQueries({ queryKey: ["model-info"] }),
      ]);
      return result;
    },
    [ensureSubscribed, queryClient],
  );

  const setRuntimeModel = useCallback(
    async (
      model: string,
      provider?: string,
    ): Promise<ConfigSetResult> => {
      ensureSubscribed();
      const result = parseGatewayResult(
        ConfigSetResult,
        await getGatewayClient().request("config.set", {
          key: "model",
          value: buildGatewayModelConfigValue(model, provider),
        }),
        "config.set",
      );
      invalidateModelOptionsCache();
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["sessions"] }),
        queryClient.invalidateQueries({ queryKey: ["session"] }),
        queryClient.invalidateQueries({ queryKey: ["model-info"] }),
      ]);
      return result;
    },
    [ensureSubscribed, queryClient],
  );

  // 思考强度走和模型选择同一条路：网关 config.set（key="reasoning"）。
  // 带 session_id 时只改这个对话（下一轮生效，并存进它的 model_config），
  // 不写 config.yaml，所以要刷新的是会话详情。
  const setPickedEffort = useSetAtom(pickedEffortsAtom);
  const setSessionReasoningEffort = useCallback(
    async (sessionId: string, effort: ReasoningEffort): Promise<ConfigSetResult> => {
      ensureSubscribed();
      const result = parseGatewayResult(
        ConfigSetResult,
        await getGatewayClient().request("config.set", {
          session_id: sessionId,
          key: "reasoning",
          value: effort,
        }),
        "config.set",
      );
      setPickedEffort([sessionId], effort);
      // 不等刷新完：新对话的详情要等首条消息发出后才有，等它会卡住发送。
      void queryClient.invalidateQueries({ queryKey: ["session"] });
      return result;
    },
    [ensureSubscribed, queryClient, setPickedEffort],
  );

  // P0-2: Save an expired approval's proposed rule for future commands without re-running the expired action.
  const saveExpiredApprovalRule = useCallback(
    async (
      sessionId: string,
      requestId: string,
      opts?: { profile?: string | null },
    ): Promise<ApprovalSaveRuleResult> => {
      ensureSubscribed();
      const profile = wireProfile(opts?.profile);
      return parseGatewayResult(
        ApprovalSaveRuleResult,
        await getGatewayClient().request("approval.save_rule", {
          session_id: sessionId,
          request_id: requestId,
          ...(profile ? { profile } : {}),
        }),
        "approval.save_rule",
      );
    },
    [ensureSubscribed],
  );

  // P0-2: Query per-session restart-free YOLO state (`config.get("yolo")`).
  const getSessionYolo = useCallback(
    async (
      sessionId: string,
      opts?: { profile?: string | null },
    ): Promise<SessionYoloConfigResult> => {
      ensureSubscribed();
      const profile = wireProfile(opts?.profile);
      const result = parseGatewayResult(
        SessionYoloConfigResult,
        await getGatewayClient().request("config.get", {
          session_id: sessionId,
          key: "yolo",
          ...(profile ? { profile } : {}),
        }),
        "config.get",
      );
      setSessionYoloInStore({ sessionId, enabled: result.value === "1" });
      return result;
    },
    [ensureSubscribed, setSessionYoloInStore],
  );

  // P0-2: Toggle per-session restart-free YOLO state (`config.set("yolo")`).
  const setSessionYolo = useCallback(
    async (
      sessionId: string,
      enabled?: boolean,
      opts?: { profile?: string | null },
    ): Promise<SessionYoloConfigResult> => {
      ensureSubscribed();
      const profile = wireProfile(opts?.profile);
      const result = parseGatewayResult(
        SessionYoloConfigResult,
        await getGatewayClient().request("config.set", {
          session_id: sessionId,
          key: "yolo",
          ...(enabled !== undefined ? { value: enabled ? "1" : "0" } : {}),
          ...(profile ? { profile } : {}),
        }),
        "config.set",
      );
      setSessionYoloInStore({ sessionId, enabled: result.value === "1" });
      return result;
    },
    [ensureSubscribed, setSessionYoloInStore],
  );

  const attachImage = useCallback(
    async (sessionId: string, path: string): Promise<ImageAttachResult> => {
      ensureSubscribed();
      return parseGatewayResult(
        ImageAttachResult,
        await getGatewayClient().request("image.attach", {
          session_id: sessionId,
          path,
        }),
        "image.attach",
      );
    },
    [ensureSubscribed],
  );

  // Attach an image by uploading its bytes over the gateway (image.attach_bytes),
  // mirroring the official desktop's remote path. Used when the image is an
  // in-browser File with no gateway-readable filesystem path (e.g. a pasted
  // screenshot) — avoids the fork-only REST /api/upload endpoint, which keeps
  // getting dropped/restored across Core upstream syncs.
  const attachImageBytes = useCallback(
    async (
      sessionId: string,
      contentBase64: string,
      filename?: string,
    ): Promise<ImageAttachResult> => {
      ensureSubscribed();
      return parseGatewayResult(
        ImageAttachResult,
        await getGatewayClient().request("image.attach_bytes", {
          session_id: sessionId,
          content_base64: contentBase64,
          ...(filename ? { filename } : {}),
        }),
        "image.attach_bytes",
      );
    },
    [ensureSubscribed],
  );

  const attachFile = useCallback(
    async (
      sessionId: string,
      path?: string,
      dataUrl?: string,
      name?: string,
    ): Promise<FileAttachResult> => {
      ensureSubscribed();
      return parseGatewayResult(
        FileAttachResult,
        await getGatewayClient().request("file.attach", {
          session_id: sessionId,
          ...(path ? { path } : {}),
          ...(dataUrl ? { data_url: dataUrl } : {}),
          ...(name ? { name } : {}),
        }),
        "file.attach",
      );
    },
    [ensureSubscribed],
  );

  const detectDroppedPath = useCallback(
    async (sessionId: string, path: string): Promise<InputDetectDropResult> => {
      ensureSubscribed();
      return parseGatewayResult(
        InputDetectDropResult,
        await getGatewayClient().request("input.detect_drop", {
          session_id: sessionId,
          text: path,
        }),
        "input.detect_drop",
      );
    },
    [ensureSubscribed],
  );

  const interruptSession = useCallback(
    async (sessionId: string) => {
      const gatewaySessionId = resolveGatewaySessionId(sessionId) ?? sessionId;
      if (!gatewaySessionId) return;
      ensureSubscribed();
      const stop = store.set(beginStoppingTurnAtom, gatewaySessionId);
      void stop.done.then(outcome => {
        if (outcome === "timed-out") markSessionInterrupted(gatewaySessionId);
      });

      try {
        await getGatewayClient().request(
          "session.interrupt",
          { session_id: gatewaySessionId },
          { timeoutMs: 10_000 },
        );
      } catch (error) {
        stop.finish("failed");
        setSessionError({ sessionId: gatewaySessionId, message: errorMessage(error) });
        throw error;
      }

      if (store.get(stoppingTurnsAtom)[gatewaySessionId]?.done === stop.done) {
        markSessionInterrupted(gatewaySessionId);
      }
    },
    [ensureSubscribed, markSessionInterrupted, setSessionError, store],
  );

  /**
   * 「立即发送」：回复进行中把一条纯文字消息即时送达 agent（Core
   * session.redirect，见 protocol SessionRedirectResult）。被接受时把它作为
   * steer part 挂到当前回复上；回合已结束、旧运行时没有这个方法、或网关
   * 报错时返回 "rejected"，调用方保留排队，等回复结束后照常发送。
   */
  const redirectSession = useCallback(
    async (sessionId: string, text: string): Promise<"redirected" | "queued" | "rejected"> => {
      const gatewaySessionId = resolveGatewaySessionId(sessionId) ?? sessionId;
      const trimmed = text.trim();
      if (!gatewaySessionId || !trimmed) return "rejected";
      ensureSubscribed();
      let status: "redirected" | "queued" | "rejected";
      try {
        status = parseGatewayResult(
          SessionRedirectResult,
          await getGatewayClient().request(
            "session.redirect",
            { session_id: gatewaySessionId, text: trimmed },
            { timeoutMs: 10_000 },
          ),
          "session.redirect",
        ).status;
      } catch (error) {
        console.warn("session.redirect failed; keeping the prompt queued:", error);
        return "rejected";
      }
      if (status !== "rejected") {
        store.set(appendSteerAtom, { sessionId: gatewaySessionId, text: trimmed });
      }
      return status;
    },
    [ensureSubscribed, store],
  );

  const setSessionTitle = useCallback(
    async (sessionId: string, title: string) => {
      const cleanTitle = title.trim();
      if (!sessionId || !cleanTitle) return;
      ensureSubscribed();
      const result = parseGatewayResult(
        SessionTitleResult,
        await getGatewayClient().request("session.title", {
          session_id: sessionId,
          title: cleanTitle,
        }),
        "session.title",
      );
      if (result.session_key) {
        rememberSessionProfiles([[result.session_key, sessionProfileOf(sessionId)]]);
        rememberSessionMapping(sessionId, result.session_key);
        mirrorSessionWorkspaceMapping(sessionId, result.session_key);
      }
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["sessions"] }),
        queryClient.invalidateQueries({ queryKey: ["session"] }),
      ]);
      return result.title ?? cleanTitle;
    },
    [ensureSubscribed, queryClient],
  );

  const disconnect = useCallback(() => {
    getGatewayClient().close();
    setGwSessionId(null);
  }, [setGwSessionId]);

  return {
    connectionState,
    gwSessionId,
    streamStatus,
    connect,
    createSession,
    createBranchSession,
    adoptCreatedSession,
    closeSession,
    beginPrompt,
    failPrompt,
    resumeSession,
    sendPrompt,
    getSessionUsage,
    compressSession,
    getModelOptions,
    completeSlash,
    getCommandsCatalog,
    execSlashCommand,
    completePath,
    dispatchCommand,
    branchLiveSession,
    editSessionMessage,
    regenerateSessionMessage,
    undoSessionTurns,
    probeProvider,
    listProviderModels,
    setSessionModel,
    setRuntimeModel,
    setSessionReasoningEffort,
    saveExpiredApprovalRule,
    getSessionYolo,
    setSessionYolo,
    attachImage,
    attachImageBytes,
    attachFile,
    detectDroppedPath,
    interruptSession,
    redirectSession,
    setSessionTitle,
    disconnect,
  };
}

/** Uses the existing session transport so Core can verify child ownership. */
export function useSubagentControl(sessionId?: string) {
  const steer = useCallback(async (subagentId: string, text: string) => {
    if (!sessionId) throw new Error("请先打开一个对话。");
    return parseGatewayResult(SubagentSteerResult,
      await getGatewayClient().request("subagent.steer", {
        session_id: sessionId, subagent_id: subagentId, text,
      }), "subagent.steer");
  }, [sessionId]);
  const stop = useCallback(async (subagentId: string) => {
    if (!sessionId) throw new Error("请先打开一个对话。");
    return parseGatewayResult(SubagentInterruptResult,
      await getGatewayClient().request("subagent.interrupt", {
        session_id: sessionId, subagent_id: subagentId,
      }), "subagent.interrupt");
  }, [sessionId]);
  return { steer, stop };
}
