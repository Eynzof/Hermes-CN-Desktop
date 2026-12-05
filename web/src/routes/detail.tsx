import { stoppingTurnsAtom, type StopOutcome } from "@/stores/stopping-turn";
import { confirmSessionModel } from "@/lib/confirm-session-model";
import { useOptionalConfirm } from "@/lib/use-confirm";
import { isGatewaySessionAttached, resolveGatewaySessionId, resolvePersistentSessionId } from "@/lib/session-map";
import { ApprovalRespondParams } from "@hermes/protocol";
import { useEffect, useMemo, useCallback, useRef, useState, type CSSProperties } from "react";
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { useQueryClient } from "@tanstack/react-query";
import type { SessionsResponse } from "@hermes/protocol";
import { useNavigate, useParams } from "react-router-dom";
import { Bot, Check, Copy, PanelRight } from "lucide-react";
import {
  activeSessionIdAtom,
  assistantDisplayNameAtom,
  conversationFontSizeAtom,
  conversationFontSizeVars,
  conversationWidthMaxWidth,
  conversationWidthModeAtom,
  sessionTipRedirectAtom,
} from "@/stores/ui";
import { pickTipRedirect } from "@/lib/session-tip-redirect";
import {
  appendNoticeAtom,
  recoverCompletedTurnFromStoredMessagesAtom,
  removeApprovalAtom,
  removeClarificationAtom,
  recordClarificationAnswerAtom,
  type PendingClarification,
} from "@/stores/chat";
import { useSession, useSessionMessages, useSessions } from "@/hooks/use-sessions";
import { useSkills } from "@/hooks/use-skills";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { useGateway } from "@/hooks/use-gateway";
import { useConfig, useModelInfo } from "@/hooks/use-config";
import { useModelOptions } from "@/hooks/use-model-options";
import { useComposerTimer } from "@/hooks/use-composer-timer";
import { useStallWatchdog } from "@/hooks/use-stall-watchdog";
import { useSessionResolution } from "@/hooks/use-session-resolution";
import { useSessionModelConfirmation } from "@/hooks/use-session-model-confirmation";
import { useSessionUsagePolling } from "@/hooks/use-session-usage-polling";
import { recordModelUsage } from "@/lib/model-usage-log";
import { readSessionModelOverride, storedSessionModel } from "@/lib/session-model-override";
import {
  composerDraftStorageKey,
  readComposerDraftByKey,
  writeComposerDraftByKey,
} from "@/lib/composer-drafts";
import { parseBuiltinComposerCommand } from "@/lib/builtin-commands";
import { formatCompressNotice } from "@/lib/compress-feedback";
import { formatElapsedTimer } from "@/lib/format";
import { getGatewayClient } from "@/lib/gateway-client";
import { useSessionTurnStats } from "@/hooks/use-session-turn-stats";
import {
  buildComposerContextUsage,
  estimateRenderedContextTokens,
} from "@/lib/context-usage";
import { resolveModelContextWindow } from "@/lib/model-context";
import { REASONING_EFFORT_LABELS, reasoningEffortFromConfig, type ReasoningEffort } from "@/lib/reasoning-effort";
import { exportSessionJson } from "@/lib/session-export";
import { useConversationActions } from "@/hooks/use-conversation-actions";
import type { MessageActionHandlers } from "@/components/chat/message-timeline";
import { sessionDisplayTitle } from "@/lib/session-title";
import {
  readSessionTitleOverrides,
  subscribeSessionUiStateChanges,
} from "@/lib/session-ui-state";
import { voiceAutoTtsFromConfig } from "@/lib/voice";
import { TopBar, TopBarActionButton, TopBarActions } from "@/components/top-bar/top-bar";
import { GooseComposer } from "@/components/chat/goose-composer";
import { QueuePanel } from "@/components/composer/queue-panel";
import {
  canSteerQueuedEntry,
  enqueueQueuedPrompt,
  removeQueuedPrompt,
  shouldAutoDrainOnSettle,
  useQueuedPrompts,
  type QueuedPromptEntry,
} from "@/stores/composer-queue";
import type {
  ComposerAttachment,
  ComposerModelSelection,
  ComposerSubmitControls,
  ComposerSubmitPayload,
} from "@/components/chat/composer-types";
import { MessageTimeline, type TimelineActivity } from "@/components/chat/message-timeline";
import { activityEventMessageIds, toActivityEvents, turnActivitySummaries } from "@/components/chat/activity-events";
import { ActivityLineSlot, ActivityPanelSlot } from "@/components/chat/activity-slot";
import { RightPanel } from "@/components/app-shell/right-panel";
import { rightPanelOpenAtom } from "@/components/app-shell/shell-state";
import { promptNoticesAtom } from "@/stores/prompt-recovery";
import { useSubmitRecoverablePrompt } from "@/hooks/use-submit-recoverable-prompt";
import { StallNotice } from "@/components/chat/stall-notice";
import { SubagentPanel, useSessionCliDelegations, useSessionSubagents } from "@/components/chat/subagent-panel";
import { PreviewRail } from "@/components/chat/preview-rail/preview-rail";
import { rememberSessionWorkspace } from "@/lib/workspaces";
import { useSessionPreviewPanel } from "@/hooks/use-session-preview-panel";
import { activeCliDelegationCount, clearFinishedCliDelegationsAtom } from "@/stores/cli-delegations";
import { activeSubagentCount, clearFinishedSubagentsAtom } from "@/stores/subagents";
import { ConversationWidthMenu } from "@/components/chat/conversation-width-control";
import {
  createChatMessageProjector,
  attachTurnStatsMetadata,
  mergeHermesUIMessages,
  messagesResponseToHermesUIMessages,
} from "@/components/chat/message-adapter";
import s from "./detail.module.css";

interface ComposerPrefillState {
  text: string;
  attachments?: ComposerAttachment[];
  nonce: number;
  sessionId?: string;
}

const declineGuardedModel = async () => false;

export function DetailRoute() {
  // URL drives the *initial* selection (deep links, browser back/forward),
  // but `activeSessionIdAtom` is the runtime source of truth. This lets
  // sidebar / history / panel clicks update the atom synchronously and
  // keeps async work (resumeSession, RPCs) from racing the route.
  // See issue #53.
  const { taskId: urlTaskId } = useParams<{ taskId: string }>();
  const navigate = useNavigate();
  const [activeSessionId, setActiveId] = useAtom(activeSessionIdAtom);
  const [conversationWidthMode, setConversationWidthMode] = useAtom(conversationWidthModeAtom);
  const conversationFontSizeMode = useAtomValue(conversationFontSizeAtom);
  const assistantDisplayName = useAtomValue(assistantDisplayNameAtom);
  const taskId = activeSessionId ?? urlTaskId;
  const turnStats = useSessionTurnStats(taskId);

  const timelineRef = useRef<(() => void) | null>(null);
  const gateway = useGateway();
  const submitRecoverable = useSubmitRecoverablePrompt(gateway);
  const {
    resumeSession,
    interruptSession,
    redirectSession,
    getSessionUsage,
    compressSession,
    getModelOptions,
    setSessionModel,
    setSessionReasoningEffort,
    completePath,
  } = gateway;
  const { data: config } = useConfig();
  const { data: modelInfo } = useModelInfo();
  const { data: modelOptionsCache } = useModelOptions();
  const skillsQuery = useSkills();
  const activeProfile = useActiveProfileName();
  const preview = useSessionPreviewPanel(activeProfile, resolvePersistentSessionId(urlTaskId));
  const enabledSkills = useMemo(
    () => (skillsQuery.data ?? []).filter((skill) => skill.enabled),
    [skillsQuery.data],
  );
  const [pickedModel, setPickedModel] = useState<{ sessionId: string; selection: ComposerModelSelection } | null>(null);
  const selectedModel = useMemo(() => {
    if (!taskId) return null;
    return pickedModel?.sessionId === taskId ? pickedModel.selection : readSessionModelOverride(taskId);
  }, [pickedModel, taskId]);
  // 思考强度是全局配置（agent.reasoning_effort），不分会话；本地态仅用于
  // 选中后即时反馈，等 config 重新拉到后两者一致。null 表示尚未本地改过，
  // 以配置里的值为准（再读不到则回落到后端默认）。
  const [reasoningEffortOverride, setReasoningEffortOverride] = useState<ReasoningEffort | null>(null);
  const [sessionIdCopyState, setSessionIdCopyState] = useState<"idle" | "copied" | "error">("idle");
  const [sessionTitleOverrides, setSessionTitleOverrides] = useState(readSessionTitleOverrides);
  const sessionIdCopyTimer = useRef<number | null>(null);
  const recoverCompletedTurnFromStoredMessages = useSetAtom(recoverCompletedTurnFromStoredMessagesAtom);
  const appendNotice = useSetAtom(appendNoticeAtom);

  const {
    restSessionId,
    activeMappedGatewaySessionId,
    runtimeSessionId,
    usageGatewaySessionId,
    runtime,
    runtimeIsBusy,
    isLiveSession,
  } = useSessionResolution(taskId);
  const stop = useAtomValue(stoppingTurnsAtom)[runtimeSessionId ?? taskId ?? ""];
  const notices = useAtomValue(promptNoticesAtom);
  const deliveryNotices = useMemo(() => Object.values(notices).filter((notice) =>
    notice.profile === activeProfile && (
      [taskId, runtimeSessionId, activeMappedGatewaySessionId, restSessionId].includes(notice.sessionId) ||
      resolvePersistentSessionId(notice.sessionId) === restSessionId
    )),
  [notices, activeProfile, taskId, runtimeSessionId, activeMappedGatewaySessionId, restSessionId]);
  const [sessionUsage, setSessionUsage, refreshUsage] = useSessionUsagePolling({
    gatewaySessionId: usageGatewaySessionId,
    restSessionId,
    runtimeIsBusy,
    getSessionUsage,
  });

  // 子代理监视（issue #238）：面板按会话 id 读取 subagent 树。store 按事件 session_id
  // (网关会话 id) keyed，故按 detail 解析出的多个候选 id 取首个命中（覆盖 resume 后
  // 持久 id / 网关 id 的形态差异）。
  const [subagentPanelOpen, setSubagentPanelOpen] = useState(false);
  const subagents = useSessionSubagents([
    runtimeSessionId,
    activeMappedGatewaySessionId,
    usageGatewaySessionId,
    taskId,
  ]);
  // 外部 CLI 委派（Claude Code / Codex，P-047）与内部子代理同面板展示。
  const cliDelegations = useSessionCliDelegations([
    runtimeSessionId,
    activeMappedGatewaySessionId,
    usageGatewaySessionId,
    taskId,
  ]);
  const subagentActive = activeSubagentCount(subagents) + activeCliDelegationCount(cliDelegations);
  const subagentTotal = subagents.length + cliDelegations.length;
  const clearFinishedSubagents = useSetAtom(clearFinishedSubagentsAtom);
  const clearFinishedCliDelegations = useSetAtom(clearFinishedCliDelegationsAtom);
  const clearFinishedDelegationRows = useCallback(() => {
    const candidates = [runtimeSessionId, activeMappedGatewaySessionId, usageGatewaySessionId, taskId];
    clearFinishedSubagents(candidates);
    clearFinishedCliDelegations(candidates);
  }, [
    activeMappedGatewaySessionId,
    clearFinishedCliDelegations,
    clearFinishedSubagents,
    runtimeSessionId,
    taskId,
    usageGatewaySessionId,
  ]);
  const sessionQuery = useSession(restSessionId);
  const session = sessionQuery.data;
  const messagesQuery = useSessionMessages(restSessionId);
  const { data: messagesData, isLoading } = messagesQuery;
  useEffect(() => {
    if (!deliveryNotices.length || runtime.streamStatus !== "complete") return;
    const timers = [300, 1500, 4000].map((delay) => window.setTimeout(() => {
      for (const notice of deliveryNotices) {
        if (notice.status === "uncertain") void notice.refreshAfterTurn();
      }
    }, delay));
    return () => timers.forEach(window.clearTimeout);
  }, [deliveryNotices, runtime.streamStatus]);
  useEffect(() => {
    if (restSessionId && messagesData) {
      for (const notice of deliveryNotices) notice.observeHistory(restSessionId, messagesData);
    }
  }, [deliveryNotices, restSessionId, messagesData]);
  const { data: sessionsData } = useSessions();
  const sessionData = session;
  const sessionSummary = sessionsData?.sessions.find(
    (item) => item.id === restSessionId || item.id === taskId,
  );
  const queryClient = useQueryClient();
  const historyModel = useMemo(() => {
    if (sessionSummary?.model) return sessionSummary.model;
    // History also caches archived sessions and pages outside the sidebar's first page.
    const pages = queryClient.getQueriesData<SessionsResponse>({ queryKey: ["sessions", activeProfile] });
    for (const [, page] of pages) {
      const row = page?.sessions.find((item) => item.id === restSessionId || item.id === taskId);
      if (row?.model) return row.model;
    }
    return undefined;
  }, [activeProfile, queryClient, restSessionId, sessionSummary, taskId]);
  const recordedModel = useMemo(() => storedSessionModel(sessionData), [sessionData]);
  const { model: contextSelection, confirm, status } = useSessionModelConfirmation({
    profile: activeProfile, sessionId: restSessionId, detail: recordedModel, selected: selectedModel,
    history: historyModel, usage: sessionUsage, refresh: refreshUsage,
  });
  const model = contextSelection?.model;
  const unresolvedModelStatus = status ?? (sessionQuery.isError ? "failed"
    : sessionData || !restSessionId ? "unrecorded" : "loading");
  const copyableSessionId = sessionData?.id ?? sessionSummary?.id ?? restSessionId ?? taskId ?? "";

  // Only Core can establish the directory used by this conversation's tools.
  const storedSession = sessionData ?? sessionSummary;
  const sessionWorkspace = storedSession?.cwd?.trim() || "";
  const storedSessionId = storedSession?.id;
  useEffect(() => {
    // The Projects view indexes sessions by their confirmed workspace.
    if (storedSessionId && sessionWorkspace) rememberSessionWorkspace(storedSessionId, sessionWorkspace);
  }, [storedSessionId, sessionWorkspace]);
  const composerDraftKey = useMemo(
    () => composerDraftStorageKey({
      kind: "session",
      sessionId: restSessionId ?? taskId,
      profile: activeProfile,
    }),
    [activeProfile, restSessionId, taskId],
  );
  const routeDraftKey = useMemo(
    () => composerDraftStorageKey({ kind: "session", sessionId: taskId, profile: activeProfile }),
    [activeProfile, taskId],
  );
  const storedComposerDraft = useMemo(
    () => readComposerDraftByKey(routeDraftKey) || readComposerDraftByKey(composerDraftKey),
    [routeDraftKey, composerDraftKey],
  );
  // 草稿落盘做 300ms 防抖（perf：长会话里每次按键都写 ui-store，会通知所有
  // 订阅者、序列化整个缓存，按键到上屏 p95 到 200–400ms）。换会话、卸载、
  // 窗口隐藏时立即写，不丢草稿。
  const pendingDraftRef = useRef<{ key: string | null; routeKey: string | null; text: string } | null>(null);
  const draftTimerRef = useRef<number | null>(null);
  const flushComposerDraft = useCallback(() => {
    if (draftTimerRef.current !== null) {
      window.clearTimeout(draftTimerRef.current);
      draftTimerRef.current = null;
    }
    const pending = pendingDraftRef.current;
    pendingDraftRef.current = null;
    if (!pending) return;
    writeComposerDraftByKey(pending.key, pending.text);
    if (pending.routeKey !== pending.key) writeComposerDraftByKey(pending.routeKey, "");
  }, []);
  const onComposerDraftChange = useCallback((text: string) => {
    const pending = pendingDraftRef.current;
    if (pending && pending.key !== composerDraftKey) flushComposerDraft();
    pendingDraftRef.current = { key: composerDraftKey, routeKey: routeDraftKey, text };
    if (draftTimerRef.current !== null) window.clearTimeout(draftTimerRef.current);
    draftTimerRef.current = window.setTimeout(flushComposerDraft, 300);
  }, [composerDraftKey, flushComposerDraft, routeDraftKey]);
  useEffect(() => flushComposerDraft, [composerDraftKey, flushComposerDraft]);
  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === "hidden") flushComposerDraft();
    };
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", flushComposerDraft);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", flushComposerDraft);
    };
  }, [flushComposerDraft]);

  // Sync URL → atom on mount and whenever URL changes (browser back/forward
  // or a deep-link entry). Sidebar / history clicks already update the atom
  // synchronously *before* navigating, so this only matters for the cases
  // where atom was empty/stale when this component mounted.
  useEffect(() => {
    if (urlTaskId && urlTaskId !== activeSessionId) setActiveId(urlTaskId);
  }, [urlTaskId, activeSessionId, setActiveId]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "b") {
        event.preventDefault();
        preview.toggle();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [preview.toggle]);

  useEffect(() => {
    return subscribeSessionUiStateChanges(() => {
      setSessionTitleOverrides(readSessionTitleOverrides());
    });
  }, []);

  useEffect(() => {
    return () => {
      if (sessionIdCopyTimer.current !== null) {
        window.clearTimeout(sessionIdCopyTimer.current);
      }
    };
  }, []);

  const markSessionIdCopyState = useCallback((state: "copied" | "error") => {
    setSessionIdCopyState(state);
    if (sessionIdCopyTimer.current !== null) {
      window.clearTimeout(sessionIdCopyTimer.current);
    }
    sessionIdCopyTimer.current = window.setTimeout(() => {
      setSessionIdCopyState("idle");
      sessionIdCopyTimer.current = null;
    }, 2200);
  }, []);

  const copySessionId = useCallback(async () => {
    if (!copyableSessionId) return;
    try {
      await navigator.clipboard.writeText(copyableSessionId);
      markSessionIdCopyState("copied");
    } catch {
      markSessionIdCopyState("error");
    }
  }, [copyableSessionId, markSessionIdCopyState]);

  const ensureGatewaySession = useCallback(async (): Promise<string> => {
    if (!taskId) throw new Error("缺少会话 ID");
    if (restSessionId) {
      const attachedId = resolveGatewaySessionId(restSessionId);
      if (!attachedId || !isGatewaySessionAttached(attachedId)) return await resumeSession(restSessionId);
      return attachedId;
    }
    return activeMappedGatewaySessionId ?? taskId;
  }, [activeMappedGatewaySessionId, restSessionId, resumeSession, taskId]);

  const connectForPrompt = useCallback(() => confirm(ensureGatewaySession), [confirm, ensureGatewaySession]);

  // Follow the backend's compression tip (issue #305). When a session.resume is
  // redirected to a live continuation (recorded in sessionTipRedirectAtom), the
  // detail route is still pinned to the pre-compression id whose messages have
  // moved — so the conversation looks like it vanished while a #2/#3 duplicate
  // surfaces in the sidebar. Re-project onto the tip here, at the route layer
  // (not inside the async ensureGatewaySession closure, which was the #52
  // closure-stale hazard): a synchronous effect reacting to atom state, with a
  // replace navigate. pickTipRedirect never returns the current id, so once the
  // route reaches the tip this is a no-op (no navigation loop).
  const tipRedirects = useAtomValue(sessionTipRedirectAtom);
  useEffect(() => {
    // A new URL can commit before its selection catches up. Only redirect the
    // conversation still named by the URL.
    if (urlTaskId !== taskId) return;
    const tip = pickTipRedirect(tipRedirects, { taskId, restSessionId, activeSessionId });
    if (!tip) return;
    // The URL effect selects the tip after navigation. Selecting it early lets
    // the previous URL restore the old session while the navigation is pending.
    navigate(`/tasks/${tip}`, { replace: true });
  }, [tipRedirects, urlTaskId, taskId, restSessionId, activeSessionId, navigate]);

  const storedMessages = useMemo(
    () => attachTurnStatsMetadata(messagesResponseToHermesUIMessages(messagesData), turnStats),
    [messagesData, turnStats],
  );

  useEffect(() => {
    const sessionId = runtimeSessionId ?? taskId;
    if (!sessionId || !runtimeIsBusy || storedMessages.length === 0) return;
    recoverCompletedTurnFromStoredMessages({
      sessionId,
      storedMessages,
    });
  }, [
    recoverCompletedTurnFromStoredMessages,
    runtimeIsBusy,
    runtimeSessionId,
    storedMessages,
    taskId,
  ]);

  const canonicalMessages = useMemo(
    () => mergeHermesUIMessages(storedMessages, isLiveSession ? runtime.messages : []),
    [isLiveSession, runtime.messages, storedMessages],
  );
  // 结构共享：没变的消息保持同一个对象，行组件才能按引用跳过重渲染。切换会话时换一个新投影器。
  const chatMessageProjector = useMemo(() => {
    void taskId;
    return createChatMessageProjector();
  }, [taskId]);
  const chatMessages = useMemo(
    () => chatMessageProjector(canonicalMessages),
    [chatMessageProjector, canonicalMessages],
  );

  // 右侧「执行历史」（规格 §7）：和聊天栏用同一份归一消息，两边永远对得上。
  // 执行历史挂在壳层右栏（#712）：展开状态由壳层持久化，顶栏的展开/收起按钮也由壳层提供。
  const setActivityOpen = useSetAtom(rightPanelOpenAtom);
  const [activityFocusId, setActivityFocusId] = useState<string | undefined>(undefined);
  // gateway 会话 id（与 chat store 的 key 一致）：状态行和面板尾部据此读 useTurnPhase。
  const activitySessionId = runtimeSessionId ?? taskId ?? undefined;
  const activityEvents = useMemo(() => toActivityEvents(canonicalMessages), [canonicalMessages]);
  const activitySummaries = useMemo(() => turnActivitySummaries(canonicalMessages), [canonicalMessages]);
  const openActivity = useCallback((focusId?: string) => {
    setActivityFocusId(focusId);
    setActivityOpen(true);
  }, [setActivityOpen]);
  // onStop 定义在下面（依赖较多），状态行的「停止」通过 ref 拿最新的那个。
  const onStopRef = useRef<(() => Promise<void>) | null>(null);
  const timelineActivity = useMemo<TimelineActivity>(
    () => ({
      summaries: activitySummaries,
      line: (
        <ActivityLineSlot
          events={activityEvents}
          running={runtimeIsBusy}
          sessionId={activitySessionId}
          onOpen={() => openActivity()}
          onStop={() => void onStopRef.current?.()}
        />
      ),
      onOpen: openActivity,
    }),
    [activityEvents, activitySessionId, activitySummaries, openActivity, runtimeIsBusy],
  );
  const jumpToActivityMessage = useCallback(
    (eventId: string) => {
      const messageId = activityEventMessageIds(canonicalMessages).get(eventId);
      if (!messageId) return;
      const row = document.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(messageId)}"]`);
      row?.scrollIntoView({ block: "center", behavior: "smooth" });
    },
    [canonicalMessages],
  );

  // Manual context compaction (/compress). Fire-and-forget so the composer
  // clears immediately; the backend pins a "正在压缩上下文…" status while it
  // works and we surface the before/after result as a system notice.
  const runManualCompress = useCallback(async (sessionId: string, focus: string) => {
    try {
      const result = await compressSession(sessionId, focus);
      appendNotice({ sessionId, text: formatCompressNotice(result, focus), level: "system" });
      // session.compress also emits session.info, but the composer indicator
      // reads polled session.usage — refresh it so the bar/count update now.
      await getSessionUsage(sessionId).then(setSessionUsage).catch(() => {});
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const busy = message.toLowerCase().includes("session busy");
      appendNotice({
        sessionId,
        text: busy
          ? "Hermes 正在回复，请先停止再压缩上下文。"
          : `压缩上下文失败：${message}`,
        level: busy ? "info" : "error",
      });
    }
  }, [appendNotice, compressSession, getSessionUsage, setSessionUsage]);

  const submitPayload = useCallback(async (
    payload: ComposerSubmitPayload,
    updateAttachment: ComposerSubmitControls["updateAttachment"] = () => {},
    delivery: { queued?: boolean; stoppedTurn?: Promise<StopOutcome> } = {},
  ) => {
    if (!taskId) return;
    await submitRecoverable({
      kind: "existing", sessionId: taskId, persistentId: restSessionId, connect: connectForPrompt, ...delivery,
    }, { ...payload, workspacePath: sessionWorkspace || undefined }, { updateAttachment });
  }, [connectForPrompt, restSessionId, sessionWorkspace, submitRecoverable, taskId]);

  const pendingClarification = runtime.pendingClarifications?.[0];
  const removeClarification = useSetAtom(removeClarificationAtom);

  // onSend 在 steerQueuedEntry 之前定义（后者依赖队列状态），经 ref 调用。
  const steerQueuedEntryRef = useRef<(entry: QueuedPromptEntry) => void>(() => {});
  const onSend = useCallback(async (
    payload: ComposerSubmitPayload,
    controls: ComposerSubmitControls,
  ) => {
    if (!taskId) return;
    const followAcceptedSend = timelineRef.current;
    if (stop) {
      await submitPayload(payload, controls.updateAttachment, { stoppedTurn: stop.done });
      followAcceptedSend?.();
      return;
    }
    const builtin = parseBuiltinComposerCommand(payload.text);
    if (builtin?.name === "compress") {
      const sessionId = await ensureGatewaySession();
      void runManualCompress(sessionId, builtin.arg);
      return;
    }
    // Queue before releasing the tool: the turn can settle as soon as the
    // gateway processes the skip, and that transition drains the queue.
    if (runtimeIsBusy) {
      const { deliveryMode, ...queued } = payload;
      const entry = enqueueQueuedPrompt(taskId, queued, Date.now());
      // Enter 默认立即送达（steer）；送不到就留在队列里，回复结束后自动发送。
      if (entry && deliveryMode === "steer") steerQueuedEntryRef.current(entry);
    }
    if (pendingClarification) {
      const skip = getGatewayClient().request("clarify.respond", {
        session_id: pendingClarification.sessionId,
        request_id: pendingClarification.requestId,
        answer: "",
      }).then(() => removeClarification(pendingClarification));
      if (runtimeIsBusy) {
        // The queue already owns this draft. Leave the card available on error.
        void skip.catch((error) => console.error("Failed to skip pending clarification:", error));
      } else {
        await skip;
      }
    }
    if (!runtimeIsBusy) await submitPayload(payload, controls.updateAttachment);
    followAcceptedSend?.();
  }, [ensureGatewaySession, pendingClarification, removeClarification, runManualCompress, runtimeIsBusy, stop, submitPayload, taskId]);

  // 错误卡上的「重试」：把这一轮的提问原样再发一次（附件不重发）。
  const retryLastPrompt = useCallback(() => {
    const lastUser = [...chatMessages].reverse().find((message) => message.role === "user" && message.text?.trim());
    if (!lastUser?.text) return;
    void onSend({ text: lastUser.text, attachments: [] }, { updateAttachment: () => {} });
  }, [chatMessages, onSend]);

  // ---- Send queue (drain on settle, send-now / edit / delete) --------------
  const queuedPrompts = useQueuedPrompts(taskId);
  const [composerPrefill, setComposerPrefill] = useState<ComposerPrefillState>({ text: "", nonce: 0 });
  const drainingRef = useRef(false);
  const normalCompletions = runtime.normalCompletionCount ?? 0;
  const previousTurnRef = useRef({ taskId, busy: runtimeIsBusy, normalCompletions });
  const userInterruptedRef = useRef(false);

  const drainEntry = useCallback(async (entry: QueuedPromptEntry, onAccepted?: () => void) => {
    if (!taskId || drainingRef.current) return;
    drainingRef.current = true;
    try {
      await submitPayload({
        ...entry,
        skillCommandNames: entry.skillCommandNames ?? enabledSkills.map((skill) => skill.name),
      }, undefined, { queued: true });
      onAccepted?.();
      removeQueuedPrompt(taskId, entry.id);
    } catch (error) {
      console.error("Failed to drain queued prompt:", error);
    } finally {
      drainingRef.current = false;
    }
  }, [enabledSkills, submitPayload, taskId]);

  // Auto-drain the next queued prompt when the agent settles (busy → idle),
  // unless an explicit Stop just interrupted the turn.
  useEffect(() => {
    const previous = previousTurnRef.current;
    previousTurnRef.current = { taskId, busy: runtimeIsBusy, normalCompletions };
    if (previous.taskId !== taskId) {
      userInterruptedRef.current = false;
      return;
    }
    const wasBusy = previous.busy;
    if (runtimeIsBusy && !wasBusy) {
      userInterruptedRef.current = false;
      return;
    }
    const interrupted = userInterruptedRef.current;
    if (!runtimeIsBusy && wasBusy && interrupted) {
      userInterruptedRef.current = false;
    }
    if (shouldAutoDrainOnSettle({
      isBusy: runtimeIsBusy,
      wasBusy,
      queueLength: queuedPrompts.length,
      userInterrupted: interrupted,
      completedNormally: normalCompletions > previous.normalCompletions,
    })) {
      void drainEntry(queuedPrompts[0]!);
    }
  }, [drainEntry, normalCompletions, queuedPrompts, runtimeIsBusy, taskId]);

  // 「立即发送」：空闲时照旧直接发送；回复进行中则把纯文字消息即时送达
  // agent（session.redirect，Claude Desktop 式 steering）。没送达（回合恰好
  // 结束、旧内核不支持）就留在队列里，回复结束后照常自动发送。
  const [steeringQueuedId, setSteeringQueuedId] = useState<string | null>(null);
  const [steerNotice, setSteerNotice] = useState<string | undefined>(undefined);
  const steerQueuedEntry = useCallback((entry: QueuedPromptEntry) => {
    if (!taskId || !canSteerQueuedEntry(entry) || steeringQueuedId) return;
    setSteerNotice(undefined);
    setSteeringQueuedId(entry.id);
    void redirectSession(runtimeSessionId ?? taskId, entry.text)
      .then((status) => {
        if (status === "rejected") {
          setSteerNotice("这条消息没能立即送达，会在这次回复结束后自动发送。");
          return;
        }
        removeQueuedPrompt(taskId, entry.id);
        timelineRef.current?.();
      })
      .finally(() => setSteeringQueuedId(null));
  }, [redirectSession, runtimeSessionId, steeringQueuedId, taskId]);
  steerQueuedEntryRef.current = steerQueuedEntry;

  const onQueueSendNow = useCallback((id: string) => {
    const entry = queuedPrompts.find((item) => item.id === id);
    if (!entry || !taskId) return;
    setSteerNotice(undefined);
    if (!runtimeIsBusy) {
      void drainEntry(entry, timelineRef.current ?? undefined);
      return;
    }
    steerQueuedEntry(entry);
  }, [drainEntry, queuedPrompts, runtimeIsBusy, steerQueuedEntry, taskId]);

  useEffect(() => {
    setSteerNotice(undefined);
  }, [taskId]);

  const onQueueEdit = useCallback((entry: QueuedPromptEntry) => {
    setComposerPrefill((prefill) => ({
      text: entry.text,
      attachments: entry.attachments,
      nonce: prefill.nonce + 1,
      sessionId: taskId,
    }));
    removeQueuedPrompt(taskId, entry.id);
  }, [taskId]);

  // ---- P2-6 对话操作：编辑重发 / 重新生成 / 从这里分叉 / 撤销最后一轮 ----------------
  const prefillComposer = useCallback((text: string) => {
    setComposerPrefill((prefill) => ({ text, nonce: prefill.nonce + 1, sessionId: taskId }));
  }, [taskId]);
  const conversationActions = useConversationActions({
    restSessionId: restSessionId ?? undefined,
    profile: activeProfile,
    onPrefill: prefillComposer,
  });
  const confirmUndo = useOptionalConfirm()?.confirm;
  const messageActions = useMemo<MessageActionHandlers | undefined>(() => {
    if (runtimeIsBusy || !taskId) return undefined;
    const withGateway = (run: (gatewaySessionId: string) => Promise<unknown>) => {
      void ensureGatewaySession().then(run).catch((error: unknown) => {
        console.warn("[conversation-actions] 无法连接会话", error);
      });
    };
    return {
      onEdit: (message, text) => withGateway((gw) => conversationActions.edit(gw, message, text)),
      onRegenerate: (lastUser) => withGateway((gw) => conversationActions.regenerate(gw, lastUser)),
      onBranch: (message) => withGateway(async (gw) => {
        const branched = await conversationActions.branch(gw, message);
        if (branched) navigate(`/tasks/${branched.storedSessionId}`);
      }),
      onUndo: () => {
        void (async () => {
          const ok = confirmUndo
            ? await confirmUndo({
                title: "撤销最后一轮？",
                body: "最后一条提问和它的回复会从对话里删掉，提问会放回输入框。",
                confirmLabel: "撤销",
                danger: true,
              })
            : true;
          if (ok) withGateway((gw) => conversationActions.undo(gw));
        })();
      },
    };
  }, [confirmUndo, conversationActions, ensureGatewaySession, navigate, runtimeIsBusy, taskId]);

  const onQueueDelete = useCallback((id: string) => {
    removeQueuedPrompt(taskId, id);
  }, [taskId]);

  // A queued edit belongs to the session that opened it.
  useEffect(() => {
    setComposerPrefill({ text: "", nonce: 0 });
  }, [taskId]);

  // Capability discovery is server-global — don't piggy-back on
  // ensureGatewaySession here. That helper can trigger session.resume, which
  // the backend categorises as a slow handler (tui_gateway/server.py:139,
  // "可达几分钟"). When the underlying agent has crashed or the gateway is
  // mid-reconnect, the resume call hangs and the picker spinner hangs with
  // it. The session_id was only used by the backend to highlight "current
  // model" — useModelInfo gives us that without needing a live session.
  const loadModelOptions = useCallback(
    () => getModelOptions(),
    [getModelOptions],
  );

  const confirmModel = useOptionalConfirm()?.confirm ?? declineGuardedModel;
  const onModelSelect = useCallback(async (selection: ComposerModelSelection) => {
    const gatewaySessionId = await ensureGatewaySession();
    // Guarded (expensive) picks need the user's OK first; a cancel throws and
    // leaves both the session and the displayed model unchanged.
    const result = await confirmSessionModel(setSessionModel, confirmModel, gatewaySessionId, selection.model, selection.provider);
    if (taskId) setPickedModel({
      sessionId: taskId,
      selection: { ...selection, contextWindow: resolveModelContextWindow(config, selection) },
    });
    recordModelUsage(selection);
    if (result.deferred) {
      appendNotice({ sessionId: gatewaySessionId, text: `这次回复结束后，将改用 ${selection.model}。`, level: "info" });
    } else if (result.warning?.trim()) {
      appendNotice({ sessionId: gatewaySessionId, text: result.warning.trim(), level: "warning" });
    }
    await getSessionUsage(gatewaySessionId)
      .then(setSessionUsage)
      .catch(() => {});
  }, [appendNotice, config, confirmModel, ensureGatewaySession, getSessionUsage, setSessionModel, setSessionUsage, taskId]);

  const onConfigureProvider = useCallback((providerId: string) => {
    navigate(`/models#provider-${providerId}`);
  }, [navigate]);

  const configReasoningEffort = useMemo(() => reasoningEffortFromConfig(config), [config]);
  const reasoningEffort = reasoningEffortOverride ?? configReasoningEffort;

  // 执行历史头部第二行（#722）：模型 · 提供商 · 推理深度。空的项面板会跳过。
  const activityAgent = useMemo(
    () => ({
      model: contextSelection?.model ?? null,
      provider: contextSelection?.provider ?? null,
      reasoning: reasoningEffort ? REASONING_EFFORT_LABELS[reasoningEffort] : null,
    }),
    [contextSelection?.model, contextSelection?.provider, reasoningEffort],
  );
  const exportConfirm = useOptionalConfirm()?.confirm;
  const exportActivitySession = useCallback(() => {
    const id = restSessionId ?? taskId;
    if (!id) return;
    void exportSessionJson(id, activeProfile).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : "导出对话失败";
      if (exportConfirm) void exportConfirm({ title: "导出对话失败", body: message, confirmLabel: "知道了" });
      else console.warn("[export] 导出对话失败", error);
    });
  }, [activeProfile, exportConfirm, restSessionId, taskId]);

  const onReasoningEffortSelect = useCallback(async (effort: ReasoningEffort) => {
    setReasoningEffortOverride(effort); // 立即反馈，等 config 重新拉到后一致
    try {
      const gatewaySessionId = await ensureGatewaySession();
      await setSessionReasoningEffort(gatewaySessionId, effort);
    } catch (error) {
      // 失败则回退到配置里的实际值（override 置空 → 用 configReasoningEffort）
      setReasoningEffortOverride(null);
      console.error("设置思考强度失败：", error);
    }
  }, [ensureGatewaySession, setSessionReasoningEffort]);

  const onStop = useCallback(async () => {
    const sessionId = runtimeSessionId ?? taskId;
    if (!sessionId || !runtimeIsBusy) return;
    // A deliberate Stop suppresses exactly one auto-drain so the queue doesn't
    // immediately re-fire the turn the user just halted.
    userInterruptedRef.current = true;
    await interruptSession(sessionId);
  }, [interruptSession, runtimeIsBusy, runtimeSessionId, taskId]);
  onStopRef.current = onStop;

  const title = sessionData || sessionSummary
    ? sessionDisplayTitle({
        id: sessionData?.id ?? sessionSummary?.id ?? taskId ?? "",
        title:
          sessionTitleOverrides[sessionData?.id ?? ""] ??
          sessionTitleOverrides[sessionSummary?.id ?? ""] ??
          sessionTitleOverrides[restSessionId ?? ""] ??
          sessionData?.title ??
          sessionSummary?.title,
        preview: sessionData?.preview ?? sessionSummary?.preview,
      })
    : "对话详情";
  const selectedContextMax = useMemo(
    () => resolveModelContextWindow(config, contextSelection),
    [config, contextSelection],
  );
  const pendingApproval = runtime.pendingApprovals[0] ?? null;

  const composerTick = useComposerTimer(runtimeIsBusy, runtime.turnStartedAt);
  // Task-level stall watchdog: detects a turn wedged on a dead provider call
  // (the connection heartbeat can't — the gateway keeps answering pings).
  const stall = useStallWatchdog(runtime);

  const composerLoadingPlaceholder = runtimeIsBusy && runtime.turnStartedAt
    ? `${assistantDisplayName} 思考中 · ${formatElapsedTimer(composerTick)}`
    : undefined;

  // 错误已经作为时间线里的错误卡出现，底部状态行不再重复一遍（P0-3）。
  const timelineStatus =
    (runtime.statusKind === "error" ? undefined : runtime.statusMessage) ||
    (runtimeIsBusy && chatMessages.length === 0 ? "正在处理，请稍候…" : undefined);
  // `session.usage.context_used` 是运行时回报的当前上下文窗口用量，最准确。
  // 刚 resume 的 gw session 可能暂时返回 0，此时只能用当前已渲染消息做近似估算。
  // 不要再回退到 REST `input_tokens + output_tokens`：那是会话累计账单用量，
  // 多轮对话会重复计算历史 prompt，30K 级别上下文很容易被显示成 1M+。
  const estimatedContextUsed = useMemo(
    () => estimateRenderedContextTokens(chatMessages),
    [chatMessages],
  );
  const contextUsage = buildComposerContextUsage({
    live: sessionUsage,
    modelInfo,
    session: sessionData,
    selectedModel,
    selectedContextMax,
    estimatedUsed: estimatedContextUsed,
  });
  const autoTts = voiceAutoTtsFromConfig(config);
  const hasActiveComposerPrefill = composerPrefill.sessionId === taskId && composerPrefill.nonce > 0;
  const composerInitial = hasActiveComposerPrefill ? composerPrefill.text : storedComposerDraft;
  const composerInitialNonce = hasActiveComposerPrefill ? composerPrefill.nonce : 0;
  const pageStyle = useMemo(
    () => {
      const font = conversationFontSizeVars(conversationFontSizeMode);
      return {
        // min(档位, 100% - 64px)：窗口不够宽（或"满"档）时整条会话列（时间线 +
        // composer + stall-notice 共用此变量）两侧各让出 32px，给右侧轮次定位条
        // (turnRail) 一条不压内容的专属出血带；余量充足时与档位宽完全一致。
        "--conversation-max-width": `min(${conversationWidthMaxWidth(conversationWidthMode)}, 100% - 64px)`,
        // 标准字号跟设计系统的 read 字阶（15/24）走；小 / 大仍是固定档位。
        "--conversation-font-size":
          conversationFontSizeMode === "standard" ? "var(--type-read-size, 15px)" : font.fontSize,
        "--conversation-line-height":
          conversationFontSizeMode === "standard" ? "var(--type-read-line, 24px)" : font.lineHeight,
      } as CSSProperties;
    },
    [conversationFontSizeMode, conversationWidthMode],
  );

  return (
    <div className={s.page} data-conversation-width={conversationWidthMode} style={pageStyle}>
      <TopBar
        title={title}
        sub={model || undefined}
        right={
          <>
            <ConversationWidthMenu
              value={conversationWidthMode}
              onChange={setConversationWidthMode}
            />
            {copyableSessionId ? (
              <TopBarActionButton
                onClick={copySessionId}
                title={`复制会话 ID：${copyableSessionId}`}
                aria-label={`复制会话 ID ${copyableSessionId}`}
              >
                {sessionIdCopyState === "copied" ? (
                  <Check size={12} aria-hidden="true" />
                ) : (
                  <Copy size={12} aria-hidden="true" />
                )}
                {/* P2-2：会话 ID 是排障信息，平时只留图标（悬停可见），复制后才出字。 */}
                {sessionIdCopyState === "copied" || sessionIdCopyState === "error" ? (
                  <span>{sessionIdCopyState === "copied" ? "已复制" : "复制失败"}</span>
                ) : null}
              </TopBarActionButton>
            ) : null}
            <TopBarActionButton
              onClick={() => setSubagentPanelOpen((v) => !v)}
              data-active={subagentPanelOpen ? "true" : undefined}
              title="子 Agent"
              aria-label="子 Agent"
              aria-pressed={subagentPanelOpen}
            >
              <Bot size={16} aria-hidden="true" />
              {subagentTotal > 0 ? (
                <span className={s.subagentBadge} data-active={subagentActive > 0 ? "true" : undefined}>
                  {subagentActive > 0 ? subagentActive : subagentTotal}
                </span>
              ) : null}
            </TopBarActionButton>
            <TopBarActionButton
              onClick={preview.toggle}
              data-active={preview.panel ? "true" : undefined}
              title="预览面板（⌘B）"
              aria-label="预览面板"
              aria-pressed={Boolean(preview.panel)}
            >
              <PanelRight size={16} aria-hidden="true" />
            </TopBarActionButton>
            <TopBarActions />
          </>
        }
      />
      <div className={s.workArea}>
        <div className={s.chatColumn}>
          {/* key={taskId}：切会话强制重挂载时间线。layout effect 在首帧绘制前就
              把滚动定位到底部，避免新会话内容先以上一个会话的滚动位置绘制、再
              在 650ms 的滚动校正窗口里反复跳动（用户感知为"闪烁两下"）。 */}
          <MessageTimeline
            jumpRef={timelineRef}
            key={taskId}
            messageActions={messageActions}
            messages={chatMessages}
            deliveryNotices={deliveryNotices}
            loading={isLoading && runtime.messages.length === 0}
            statusMessage={timelineStatus}
            pendingApproval={
              pendingApproval || pendingClarification ? <>
                {pendingApproval && <ApprovalDialog approval={pendingApproval} />}
                {pendingClarification && (
                  <ClarificationDialog
                    key={`${pendingClarification.requestId}:${Object.keys(pendingClarification.answers ?? {}).length}`}
                    request={pendingClarification}
                  />
                )}
              </> : undefined
            }
            turnStartedAt={runtimeIsBusy ? runtime.turnStartedAt : undefined}
            sessionUsage={runtimeIsBusy ? sessionUsage : undefined}
            progressModel={runtimeIsBusy ? model || undefined : undefined}
            autoTts={autoTts}
            onRetryError={runtimeIsBusy ? undefined : retryLastPrompt}
            activity={timelineActivity}
          />
          <div className={s.composerArea}>
            {runtimeIsBusy && stall.isStalled ? (
              <StallNotice silenceMs={stall.silenceMs} onInterrupt={onStop} />
            ) : null}
            <QueuePanel
              entries={queuedPrompts}
              busy={runtimeIsBusy}
              editingId={null}
              sendingId={steeringQueuedId}
              notice={steerNotice}
              onSendNow={onQueueSendNow}
              onEdit={onQueueEdit}
              onDelete={onQueueDelete}
            />
            {stop?.waiting && <div role="status">正在停止…</div>}
            <GooseComposer
              key={routeDraftKey ?? taskId}
              flushBottom
              sessionWorkspacePath={sessionWorkspace}
              initial={composerInitial}
              initialNonce={composerInitialNonce}
              initialAttachments={hasActiveComposerPrefill ? composerPrefill.attachments : undefined}
              onDraftChange={onComposerDraftChange}
              onSend={onSend}
              loadingPlaceholder={composerLoadingPlaceholder}
              showMeta={false}
              loading={runtimeIsBusy && !stop}
              busySubmitMode={pendingClarification ? "follow-up" : "queue"}
              onStop={onStop}
              voiceConfig={config ?? null}
              modelPicker={{
                selected: contextSelection,
                sessionModelStatus: model ? undefined : unresolvedModelStatus,
                onRetrySessionModel: () => {
                  void sessionQuery.refetch();
                  if (usageGatewaySessionId) void refreshUsage(usageGatewaySessionId);
                },
                loadOptions: loadModelOptions,
                initialOptions: modelOptionsCache ?? null,
                onSelect: onModelSelect,
                onConfigureProvider,
                disabled: runtimeIsBusy,
              }}
              reasoningPicker={{
                value: reasoningEffort,
                onSelect: onReasoningEffortSelect,
                disabled: runtimeIsBusy,
              }}
              skillPicker={{
                skills: enabledSkills,
                loading: skillsQuery.isLoading || skillsQuery.isFetching,
                error: skillsQuery.isError
                  ? (skillsQuery.error instanceof Error ? skillsQuery.error.message : "技能加载失败")
                  : undefined,
                disabled: runtimeIsBusy,
              }}
              mentionPicker={{
                completePath: (word) =>
                  completePath(word, {
                    sessionId: runtimeSessionId ?? undefined,
                    cwd: sessionWorkspace || undefined,
                  }),
                sessions: sessionsData?.sessions,
                profile: activeProfile,
                disabled: runtimeIsBusy,
              }}
              contextUsage={contextUsage}
            />
          </div>
        </div>
        {taskId ? (
          <RightPanel label="执行历史">
            <ActivityPanelSlot
              key={taskId}
              embedded
              events={activityEvents}
              running={runtimeIsBusy}
              focusId={activityFocusId}
              sessionId={activitySessionId}
              onJumpToMessage={jumpToActivityMessage}
              agent={activityAgent}
              usage={sessionUsage}
              onExport={exportActivitySession}
              onRetry={runtimeIsBusy ? undefined : () => retryLastPrompt()}
            />
          </RightPanel>
        ) : null}
        {preview.panel && taskId ? (
          <PreviewRail
            sessionId={taskId}
            workspaceRoot={sessionWorkspace}
            active={preview.panel}
            onSelect={preview.select}
            onClose={() => preview.select(null)}
          />
        ) : null}
        {subagentPanelOpen ? (
          <SubagentPanel
            sessionId={runtimeSessionId || activeMappedGatewaySessionId || usageGatewaySessionId || undefined}
            subagents={subagents}
            cliDelegations={cliDelegations}
            onClose={() => setSubagentPanelOpen(false)}
            onClearFinished={clearFinishedDelegationRows}
          />
        ) : null}

      </div>
    </div>
  );
}

/* ── Approval Dialog ──────────────────────────────────────────────────── */

function ClarificationDialog({ request }: { request: PendingClarification }) {
  const remove = useSetAtom(removeClarificationAtom);
  const recordAnswer = useSetAtom(recordClarificationAnswerAtom);
  const [selected, setSelected] = useState<string[]>([]);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  // Batch clarifies arrive as `questions` (the gateway's native shape) and are
  // answered one question at a time: each `clarify.respond` reply carries the
  // `remaining` qids until every question has an answer.
  const batch = request.questions ?? [];
  const answers = request.answers ?? {};
  const current = batch.length > 0 ? batch.find((q) => !(q.qid in answers)) : undefined;
  const choices = current ? current.choices : request.choices;
  const multiSelect = current ? current.multiSelect : request.multiSelect;
  const question = current ? current.question : request.question;
  const answer = text.trim() || (multiSelect ? JSON.stringify(selected) : selected[0] ?? "");
  const canSend = Boolean(text.trim() || selected.length);
  const progress = batch.length > 1 ? `（第 ${Object.keys(answers).length + 1}/${batch.length} 题）` : "";
  const respond = async () => {
    if (sending || !canSend) return;
    setSending(true);
    setError("");
    try {
      const result = (await getGatewayClient().request("clarify.respond", {
        session_id: request.sessionId,
        request_id: request.requestId,
        answer,
        ...(current ? { question_id: current.qid } : {}),
      })) as { remaining?: unknown } | undefined;
      const remaining = Array.isArray(result?.remaining) ? result.remaining : [];
      if (current && remaining.length > 0) {
        recordAnswer({ sessionId: request.sessionId, requestId: request.requestId, qid: current.qid, answer });
        setSelected([]);
        setText("");
      } else {
        remove(request);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSending(false);
    }
  };
  return (
    <form className={s.approvalCard} aria-label="补充信息" onSubmit={(event) => { event.preventDefault(); void respond(); }}>
      <div className={s.approvalHeader}>{question}{progress}</div>
      <div className={s.clarificationChoices}>
        {choices.map((choice) => (
          <label key={choice}>
            <input type={multiSelect ? "checkbox" : "radio"} name={request.requestId}
              checked={selected.includes(choice)} disabled={sending}
              onChange={(event) => setSelected(multiSelect
                ? event.target.checked ? [...selected, choice] : selected.filter((item) => item !== choice)
                : [choice])} />
            {choice}
          </label>
        ))}
      </div>
      <textarea className={s.clarificationInput} aria-label="补充回答" placeholder="也可以输入自己的回答" value={text} onChange={(event) => setText(event.target.value)} disabled={sending} />
      {error && <div className={s.approvalError}>发送失败：{error}</div>}
      <div className={s.approvalActions}>
        <button className={s.approvalApprove} type="submit" disabled={sending || !canSend}>{sending ? "发送中…" : "提交回答"}</button>
      </div>
    </form>
  );
}

function ApprovalDialog({ approval }: { approval: { requestId: string; sessionId: string; command: string; reason?: string } }) {
  const navigate = useNavigate();
  const removeApproval = useSetAtom(removeApprovalAtom);
  const [responding, setResponding] = useState<"approve" | "deny" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const respond = async (choice: "approve" | "deny") => {
    if (responding) return;
    setResponding(choice);
    setError(null);
    try {
      const params = ApprovalRespondParams.parse({
        session_id: approval.sessionId,
        request_id: approval.requestId,
        choice,
      });
      await getGatewayClient().request("approval.respond", params);
      removeApproval({ sessionId: approval.sessionId, requestId: approval.requestId });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error("Failed to respond to approval:", err);
      setError(message || "没能发送你的选择，请重试");
    } finally {
      setResponding(null);
    }
  };

  return (
    <div className={s.approvalCard}>
      <div className={s.approvalHeader}>⚠ 需要你确认</div>
      <div className={s.approvalCommand}>{approval.command}</div>
      {approval.reason && <div className={s.approvalReason}>{approval.reason}</div>}
      {error && <div className={s.approvalError}>发送失败：{error}</div>}
      <div className={s.approvalActions}>
        <button className={s.approvalApprove} onClick={() => respond("approve")} disabled={responding !== null}>
          {responding === "approve" ? "发送中…" : "允许执行"}
        </button>
        <button className={s.approvalDeny} onClick={() => respond("deny")} disabled={responding !== null}>
          {responding === "deny" ? "发送中…" : "拒绝"}
        </button>
        <button className={s.approvalSettings} onClick={() => navigate("/common#approval-mode")} disabled={responding !== null}>
          调整审批模式
        </button>
      </div>
    </div>
  );
}
