import { useArchiveChatShortcut } from "@/hooks/use-archive-chat-shortcut";
import { stoppingTurnsAtom, type StopOutcome } from "@/stores/stopping-turn";
import { isSubscriptionProviderSlug } from "@/lib/subscription-providers";
import { useOptionalConfirm } from "@/lib/use-confirm";
import {
  persistentSessionIdOf,
  resolvePersistentSessionId,
} from "@/lib/session-map";
import { useEffect, useMemo, useCallback, useRef, useState, type CSSProperties } from "react";
import { useAtom, useAtomValue, useSetAtom, useStore } from "jotai";
import { useQueryClient } from "@tanstack/react-query";
import type { SessionsResponse } from "@hermes/protocol";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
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
  removeClarificationAtom,
} from "@/stores/chat";
import { openPendingMemoryDialogAtom } from "@/stores/pending-memory";
import {
  SessionYoloNoticeToast,
  useSessionYolo,
} from "@/components/chat/approval";
import { useSession, useSessionMessages, useSessions } from "@/hooks/use-sessions";
import { useSkills } from "@/hooks/use-skills";
import { useCommandsCatalog } from "@/hooks/use-commands-catalog";
import { useChatOpenPerf } from "@/lib/telemetry-perf-routes";
import { useMessageActions } from "@/hooks/use-message-actions";
import { useCheckpointDrawerState } from "@/hooks/use-checkpoint-drawer-state";
import { listWorkspaceFsEntries, useWorkspaceGitStatus } from "@/hooks/use-workspace-git-status";
import { detectHostOS } from "@/lib/runtime";
import { parseSlashExecution, UNSUPPORTED_SWARM_SLASH_NOTICE } from "@/lib/slash-catalog";
import { isMethodUnsupportedError } from "@/lib/message-actions";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { rememberSessionProfile, sessionRoute, useSessionProfile, wireProfile } from "@/lib/session-profile";
import { CONTEXT_INVENTORY_KEY, type ContextInspector } from "@/hooks/use-context-inventory";
import { useGateway } from "@/hooks/use-gateway";
import { useConfig, useModelInfo } from "@/hooks/use-config";
import { useModelOptions } from "@/hooks/use-model-options";
import { useThrottledContextEstimate } from "@/hooks/use-throttled-context-estimate";
import { useSessionResolution } from "@/hooks/use-session-resolution";
import { useSessionUsagePolling } from "@/hooks/use-session-usage-polling";
import { useRouteMismatchRecovery } from "@/hooks/use-route-mismatch-recovery";
import { useRetryModelSwitch } from "@/hooks/use-retry-model-switch";
import { DetailComposerBanners } from "./detail-composer-banners";
import { currentRouteObservationSeq, useMidTurnRouteControls } from "@/stores/session-route";
import { useBtwSession } from "@/components/chat/btw-session";
import { extractRecallHistory } from "@/components/chat/use-composer-recall";
import { dismissPromptNotice, pullPromptNoticeToComposer } from "@/lib/prompt-recovery";
import { effectiveRouteTargetOf } from "@/lib/session-route";
import { useDetailRouteGuard } from "./use-detail-route-guard";
import {
  composerDraftStorageKey,
  readComposerDraftByKey,
  writeComposerDraftByKey,
} from "@/lib/composer-drafts";
import { parseBuiltinComposerCommand } from "@/lib/builtin-commands";
import { useAgents } from "@/hooks/use-agents";
import { chatAgentOf, isFreshStartCommand } from "@/lib/bots/bot-chat";
import { isChiefOfStaffAgent } from "@/lib/bots/default-chief-of-staff";
import { BotChatNote } from "@/components/bots/bot-chat-note";
import { ChiefOfStaffWelcome } from "@/components/bots/chief-of-staff-welcome";
import { useDetailAssistantIdentity } from "@/hooks/use-detail-assistant-identity";
import { useChatBlobMotionState } from "@/components/bots/use-blob-motion-state";
import { AssistantIdentityContext } from "@/components/chat/assistant-identity";
import { formatCompressNotice } from "@/lib/compress-feedback";
import { humanizeGatewayError } from "@/lib/gateway-result";
import { formatSlashCommandOutput } from "@/lib/slash-feedback";
import { requestClarifyRespond } from "@/lib/gateway-rpc";
import { DetailPendingOverlays } from "./detail-prompts";
import { clearSettledDecisionsForSessionAtom } from "@/stores/settled-decisions";
import { useSessionTurnStats } from "@/hooks/use-session-turn-stats";
import { buildComposerContextUsage } from "@/lib/context-usage";
import { resolveModelContextWindow } from "@/lib/model-context";
import { pickedEffortsAtom, readPickedEffort, reasoningEffortFromConfig, reasoningEffortFromSession } from "@/lib/reasoning-effort";
import { sessionOwnerKey } from "@/lib/connection-scope";
import { sessionDisplayTitle } from "@/lib/session-title";
import {
  readSessionTitleOverrides,
  resolveSessionTitleOverride,
  subscribeSessionUiStateChanges,
} from "@/lib/session-ui-state";
import { voiceAutoTtsModeFromConfig } from "@/lib/voice";
import { buildRetryPromptPayload, consumeSessionVoiceAutoTts, getRecordedPromptForSession, recordLastSubmittedPrompt, updateRecordedPromptAttachment } from "@/lib/retry-last-prompt";
import { ChatFrostedHeader } from "@/components/chat/chat-frosted-header";
import { SessionMoaHeaderPill } from "@/components/chat/moa-header-pill";
import { BotChatIdentityBar } from "@/components/bots/bot-chat-identity-bar";
import { GooseComposer } from "@/components/chat/goose-composer";
import { SendFlightOverlay } from "@/components/chat/send-flight-overlay";
import { useHomeSendChromeEnter } from "@/components/chat/send-transition";
import { buildDetailComposerTelemetry } from "@/components/chat/composer-telemetry-ribbon";
import {
  formatPreviewToggleTitle,
  historyLoadFailureStatus,
  jumpToTraceMessage,
  resolveDetailTimelineStatus,
} from "./detail-status";
import { useDetailFindController } from "./use-detail-find-controller";
import { useDetailH232Controls } from "./use-detail-h232-controls";
import { useDetailSendQueue } from "./use-detail-send-queue";
import type { ComposerTelemetryProps } from "@/components/chat/composer-types";
import {
  composerQueueStorageKey,
  enqueueQueuedPrompt,
  type QueuedPromptEntry,
} from "@/stores/composer-queue";
import type {
  ComposerAttachment,
  ComposerModelSelection,
  ComposerSubmitControls,
  ComposerSubmitPayload,
} from "@/components/chat/composer-types";
import { TimelinePool, evictTimelinePoolEntry } from "@/components/chat/timeline-pool";
import { promptNoticesAtom } from "@/stores/prompt-recovery";
import { useSubmitRecoverablePrompt } from "@/hooks/use-submit-recoverable-prompt";
import { SubagentChatContext } from "@/components/chat/subagent-panel";
import { SubagentDrilldown } from "@/components/chat/subagent-drilldown";
import { appendComposerQuote, useDetailSubagents } from "@/hooks/use-detail-subagents";
import { useSessionSwarmMode } from "@/components/chat/use-session-swarm-mode";
import { CheckpointDrawer } from "@/components/chat/checkpoint-drawer";
import { useMergedRightOverlay } from "@/components/chat/use-right-panel-layout";
import { RewindConfirmDialog, useRewindConfirmDialog } from "@/components/chat/rewind-confirm-dialog";
import { PreviewRail } from "@/components/chat/preview-rail/preview-rail";
import { ReviewChatContext, useDetailReview } from "@/hooks/use-detail-review";
import {
  TraceChatContext,
  type TraceChatContextValue,
  type TraceFocusRequest,
} from "@/components/chat/preview-rail/trace-context";
import { ArtifactChatContext, type ArtifactChatContextValue } from "@/components/artifacts/artifact-card";
import { activeArtifactSelectionAtom, type ActiveArtifactSelection } from "@/hooks/use-artifacts";
import {
  healedWorkspaceOrigin,
  normalizeWorkspacePath,
  projectForWorkspace,
  readWorkspaceProjects,
  rememberSessionWorkspace,
  resolveSessionWorkspace,
  sessionIdsInWorkspace,
  subscribeWorkspaceChanges,
  workspaceFolderOwner,
} from "@/lib/workspaces";
import { useFolderStatus } from "@/hooks/use-folder-status";
import { describeRelocateResult, useWorkspaceActions } from "@/hooks/use-workspace-actions";
import { settleStoppingTurn } from "@/lib/session-workspace";
import { readSessionTurnState } from "@/stores/session-turn-state";
import { useSessionPreviewPanel } from "@/hooks/use-session-preview-panel";
import { useComposerBottomInset } from "@/hooks/use-composer-bottom-inset";
import { useLiveVoiceCall } from "@/hooks/use-live-voice-call";
import {
  chatMessageProjectionOptionsFromRuntime,
  hermesUIMessagesToChatMessages,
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
  // 别的档案的对话，链接上带 ?profile=（见 lib/session-profile.ts）。
  const [searchParams] = useSearchParams();
  const routeProfile = searchParams.get("profile")?.trim() || undefined;
  const navigate = useNavigate();
  const [activeSessionId, setActiveId] = useAtom(activeSessionIdAtom);
  const [conversationWidthMode, setConversationWidthMode] = useAtom(conversationWidthModeAtom);
  const conversationFontSizeMode = useAtomValue(conversationFontSizeAtom);
  const assistantDisplayName = useAtomValue(assistantDisplayNameAtom);
  const taskId = activeSessionId ?? urlTaskId;
  // 这个对话属于哪个档案。第一次渲染时记录可能还没写进去，先用链接上的 ?profile=。
  // 同一个 id 可能在几个档案里（导入备份），运行时和续聊用的网关会话也按它挑。
  const recordedProfile = useSessionProfile(resolvePersistentSessionId(taskId) ?? taskId);
  const ownerProfile = routeProfile && urlTaskId === taskId ? routeProfile : recordedProfile;
  const turnStats = useSessionTurnStats(taskId, ownerProfile);

  const timelineRef = useRef<(() => void) | null>(null);
  const timelinePinRef = useRef<(() => void) | null>(null);
  const chatColumnRef = useRef<HTMLDivElement>(null);
  const composerDockRef = useRef<HTMLDivElement>(null);
  const handleComposerInsetChange = useCallback(() => {
    timelinePinRef.current?.();
  }, []);
  useComposerBottomInset(chatColumnRef, composerDockRef, {
    onInsetChange: handleComposerInsetChange,
  });
  const gateway = useGateway();
  const submitRecoverable = useSubmitRecoverablePrompt(gateway);
  const {
    closeSession, resumeSession, interruptSession, retryNowSession, redirectSession,
    getSessionUsage, compressSession, getModelOptions, setSessionModel,
    setSessionReasoningEffort, completePath, execSlashCommand,
    undoSessionTurns, regenerateSessionMessage, branchLiveSession, createBranchSession,
  } = gateway;
  const { data: modelOptionsCache } = useModelOptions();
  const activeProfile = useActiveProfileName();
  const preview = useSessionPreviewPanel(ownerProfile, resolvePersistentSessionId(urlTaskId));
  const [dismissedConflictKey, setDismissedConflictKey] = useState<string | null>(null);
  const [switchingModel, setSwitchingModel] = useState(false);
  // 思考强度是每个对话自己的：先看刚在这个对话里选的，再看会话详情里存的，
  // 没单独设过的看全局配置。
  const [pickedEfforts, setPickedEffort] = useAtom(pickedEffortsAtom);
  const [sessionTitleOverrides, setSessionTitleOverrides] = useState(readSessionTitleOverrides);
  const [traceFocus, setTraceFocus] = useState<TraceFocusRequest | null>(null);
  const clearTraceFocus = useCallback(() => setTraceFocus(null), []);
  const find = useDetailFindController({
    taskId,
    previewPanel: preview.panel,
    selectPreviewPanel: preview.select,
    togglePreviewPanel: preview.toggle,
    onSessionReset: clearTraceFocus,
  });
  const recoverCompletedTurnFromStoredMessages = useSetAtom(recoverCompletedTurnFromStoredMessagesAtom);
  const appendNotice = useSetAtom(appendNoticeAtom);
  const openPendingMemoryDialog = useSetAtom(openPendingMemoryDialogAtom);
  const clearSettledDecisions = useSetAtom(clearSettledDecisionsForSessionAtom);

  const {
    restSessionId,
    activeMappedGatewaySessionId,
    runtimeSessionId,
    usageGatewaySessionId,
    runtime,
    runtimeIsBusy,
    isLiveSession,
  } = useSessionResolution(taskId, ownerProfile);
  const stop = useAtomValue(stoppingTurnsAtom)[runtimeSessionId ?? taskId ?? ""];
  const notices = useAtomValue(promptNoticesAtom);
  const deliveryNotices = useMemo(() => Object.values(notices).filter((notice) =>
    notice.profile === ownerProfile && (
      [taskId, runtimeSessionId, activeMappedGatewaySessionId, restSessionId].includes(notice.sessionId) ||
      resolvePersistentSessionId(notice.sessionId) === restSessionId
    )),
  [notices, ownerProfile, taskId, runtimeSessionId, activeMappedGatewaySessionId, restSessionId]);
  const [sessionUsage, setSessionUsage, refreshUsage, usageRequestSeq] = useSessionUsagePolling({
    gatewaySessionId: usageGatewaySessionId,
    restSessionId,
    ownerProfile,
    runtimeIsBusy,
    getSessionUsage,
  });

  const openSubagentPanel = useCallback(() => preview.select("subagents"), [preview]);
  const {
    subagents,
    cliDelegations,
    subagentActive,
    clearFinishedDelegationRows,
    composerSubagents,
    openSubagentDetail,
    subagentChatContextValue,
    drilldownProps,
  } = useDetailSubagents({
    taskId,
    runtimeSessionId,
    activeMappedGatewaySessionId,
    usageGatewaySessionId,
    ownerProfile,
    onOpenSubagentPanel: openSubagentPanel,
  });
  const isOtherProfile = ownerProfile !== activeProfile;
  // 别的档案的对话：全局配置（思考强度、上下文窗口、朗读）按那个档案读。
  const { data: config } = useConfig(true, isOtherProfile ? ownerProfile : undefined);
  const { data: modelInfo } = useModelInfo(isOtherProfile ? ownerProfile : undefined);
  // 技能菜单也按对话所属的档案列。
  const skillsQuery = useSkills(isOtherProfile ? ownerProfile : undefined);
  const enabledSkills = useMemo(
    () => (skillsQuery.data ?? []).filter((skill) => skill.enabled),
    [skillsQuery.data],
  );
  useEffect(() => {
    if (urlTaskId && routeProfile) rememberSessionProfile(urlTaskId, routeProfile);
  }, [routeProfile, urlTaskId]);
  const sessionQuery = useSession(restSessionId, ownerProfile);
  const session = sessionQuery.data;
  const messagesQuery = useSessionMessages(restSessionId, ownerProfile);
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
  const { data: sessionsData } = useSessions(50, 0, { profile: ownerProfile });
  const sessionData = session;
  const { agents, profiles: rosterProfiles } = useAgents();
  const sessionSummary = sessionsData?.sessions.find(
    (item) => item.id === restSessionId || item.id === taskId,
  );
  // 智能体的常驻对话：标题是 `Bot Chat`，或者名册登记的就是这个会话。
  const chatAgent = chatAgentOf(agents, {
    profile: ownerProfile,
    title: sessionData?.title ?? sessionSummary?.title,
    sessionIds: [restSessionId, taskId, sessionData?.id, sessionSummary?.id],
  });
  const assistantIdentity = useDetailAssistantIdentity({ agents, profiles: rosterProfiles, chatAgent, ownerProfile });
  const mentionAgents = useMemo(
    () => (chatAgent
      ? agents
        .filter((agent) => agent.name !== chatAgent.name)
        .map((agent) => ({ handle: agent.handle, label: agent.label, role: agent.description }))
      : undefined),
    [agents, chatAgent],
  );
  const queryClient = useQueryClient();
  const historyModel = useMemo(() => {
    if (sessionSummary?.model) return sessionSummary.model;
    // History also caches archived sessions and pages outside the sidebar's first page.
    const pages = queryClient.getQueriesData<SessionsResponse>({ queryKey: ["sessions", ownerProfile] });
    for (const [, page] of pages) {
      const row = page?.sessions.find((item) => item.id === restSessionId || item.id === taskId);
      if (row?.model) return row.model;
    }
    return undefined;
  }, [ownerProfile, queryClient, restSessionId, sessionSummary, taskId]);
  const ensureGatewaySession = useCallback(async (): Promise<string> => {
    if (!restSessionId) throw new Error("缺少会话 ID");
    return gateway.attachedSession?.(restSessionId, ownerProfile) ?? resumeSession(restSessionId, ownerProfile);
  }, [gateway.attachedSession, ownerProfile, restSessionId, resumeSession]);

  // A cold canonical tab has no local busy flag. Attach only the selected
  // conversation, never a background timeline or a prefetched sidebar entry.
  useEffect(() => {
    if (gateway.canonicalOpen && taskId === urlTaskId && restSessionId) void ensureGatewaySession().catch(() => {});
  }, [ensureGatewaySession, gateway.canonicalOpen, restSessionId, taskId, urlTaskId]);

  const [composerPrefill, setComposerPrefill] = useState<ComposerPrefillState>({ text: "", nonce: 0 });
  const composerDraftKey = useMemo(
    () => composerDraftStorageKey({
      kind: "session",
      sessionId: restSessionId ?? taskId,
      profile: ownerProfile,
    }),
    [ownerProfile, restSessionId, taskId],
  );
  const {
    route: authoritativeRoute,
    model: contextSelection,
    modelName: model,
    pendingRoute,
    conflict: routeConflict,
    expectedRouteToken,
    effectiveModelStatus,
    connectForPrompt,
    confirmRouteForWrite,
    draftControllerRef,
    restoreComposerDraft,
    clearComposerDraft,
    readLiveDraft,
  } = useDetailRouteGuard({
    ownerProfile,
    taskId,
    restSessionId,
    usageGatewaySessionId,
    sessionData,
    sessionFetching: sessionQuery.isFetching,
    sessionUpdatedAt: sessionQuery.dataUpdatedAt,
    sessionError: sessionQuery.isError,
    historyModel,
    sessionUsage,
    usageRequestSeq,
    switchingModel,
    supportsRouteGuard: gateway.hasRouteGuard?.() ?? false,
    hasRouteGuard: gateway.hasRouteGuard,
    refreshUsage,
    ensureGatewaySession,
    composerDraftKey,
    setComposerPrefill,
  });
  const conflictKey = routeConflict
    ? `${authoritativeRoute?.token ?? ""}:${routeConflict.dropped_model}:${routeConflict.reason}`
    : null;
  const visibleRouteConflict = routeConflict && conflictKey !== dismissedConflictKey ? routeConflict : null;

  // Only Core can establish the directory used by this conversation's tools.
  const storedSession = sessionData ?? sessionSummary;
  useArchiveChatShortcut(restSessionId, ownerProfile, storedSession?.archived);
  const backendWorkspace = storedSession?.cwd?.trim() || "";
  const storedSessionId = storedSession?.id;
  // 文件夹被挪走后，内核续聊时会把对话的 cwd 换成上级目录写回库里（见 healedWorkspaceOrigin）。
  // 内核的 cwd 是本地记录路径的上级、且本地记的文件夹确实不存在时：仍按原文件夹显示并提示失效，
  // 也不把对话改记到上级目录，免得它从原项目里消失。其余情况以内核为准。
  const [workspaceRecordVersion, setWorkspaceRecordVersion] = useState(0);
  useEffect(() => subscribeWorkspaceChanges(() => setWorkspaceRecordVersion((version) => version + 1)), []);
  const recordedWorkspace = useMemo(
    () => resolveSessionWorkspace(null, [storedSessionId, restSessionId, taskId], ownerProfile),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 本地记录变了要重读
    [ownerProfile, restSessionId, storedSessionId, taskId, workspaceRecordVersion],
  );
  const driftedFrom = healedWorkspaceOrigin(recordedWorkspace, backendWorkspace);
  const driftedFromStatus = useFolderStatus(driftedFrom, ownerProfile);
  const sessionWorkspace = driftedFrom && driftedFromStatus === "missing" ? driftedFrom : backendWorkspace;
  useEffect(() => {
    // The Projects view indexes sessions by their confirmed workspace.
    if (!storedSessionId || !backendWorkspace) return;
    if (driftedFrom && driftedFromStatus !== "ok") return;
    rememberSessionWorkspace(storedSessionId, backendWorkspace, ownerProfile);
  }, [backendWorkspace, driftedFrom, driftedFromStatus, ownerProfile, storedSessionId]);
  const sessionWorkspaceMissing = useFolderStatus(sessionWorkspace, ownerProfile) === "missing";
  // 文件夹不存在时不把它当工作区告诉模型，工具实际用的是内核的 cwd。
  const effectiveWorkspace = sessionWorkspaceMissing ? backendWorkspace : sessionWorkspace;
  const workspaceActions = useWorkspaceActions();
  const workspaceConfirm = useOptionalConfirm()?.confirm;
  // 选文件夹要花时间（系统选择框开着时这一轮可能已经结束，也可能切到了别的对话），
  // 改目录时按这个对话自己的 key 从 store 读最新的回复状态。
  const store = useStore();
  // 输入框里的“更改工作目录”。文件夹已经不存在、又是某个项目的文件夹时，按“文件夹挪了位置”
  // 处理：整个项目换成新路径，项目里记在旧路径下的对话一起迁过去（先确认，和项目页一样）。
  const onChangeSessionWorkspace = useCallback(async (path: string) => {
    const sessionIds = [taskId, restSessionId, runtimeSessionId, storedSessionId];
    // 刚点了“停止回复”：输入框已经能用，这一轮还在收尾。等它结束再改，不拿停止前的“正在回复”拒绝。
    const now = readSessionTurnState(store, runtimeSessionId ?? taskId ?? "");
    const turn = await settleStoppingTurn(now.stop, now.busy);
    const changeThisSession = () => workspaceActions.changeSessionCwd({
      cwd: path,
      runtimeSessionId,
      storedSessionId: storedSessionId ?? restSessionId,
      profile: ownerProfile,
      busy: turn.busy,
      settleMs: turn.settleMs,
      sessionIds,
    });
    if (sessionWorkspaceMissing && sessionWorkspace && !turn.busy) {
      const project = projectForWorkspace(readWorkspaceProjects(), sessionWorkspace);
      if (project) {
        const target = normalizeWorkspacePath(path);
        const owner = workspaceFolderOwner(target, project.id);
        const others = new Set(sessionIdsInWorkspace(sessionWorkspace).map(persistentSessionIdOf)).size;
        const ok = !workspaceConfirm || await workspaceConfirm({
          title: "重新选择文件夹",
          body: [
            `项目「${project.name}」的文件夹 ${sessionWorkspace} 会换成 ${target}，`
              + `记在旧文件夹下的 ${Math.max(others, 1)} 个对话会一起迁过去。`,
            owner ? `${target} 现在属于项目「${owner.name}」，换过来后它下面的对话也会归到「${project.name}」。` : "",
          ].filter(Boolean).join(" "),
          confirmLabel: "换过去",
        });
        if (!ok) return;
        // 先改这个对话：它改不了（这一轮还没收尾、新文件夹不存在）就到此为止，项目一点都不动，
        // 不会出现项目迁了一半、说明却被“请先停止”盖掉的情况。
        const changed = await changeThisSession();
        const own = new Set(sessionIds.filter(Boolean).map((id) => persistentSessionIdOf(id!)));
        const outcome = await workspaceActions.relocateProjectFolder(
          project,
          sessionWorkspace,
          changed.cwd,
          (sessionsData?.sessions ?? []).filter((row) => !own.has(row.id)),
          ownerProfile,
        );
        if (outcome.keptOldFolder) throw new Error(describeRelocateResult(outcome).text);
        return;
      }
    }
    await changeThisSession();
  }, [
    ownerProfile, restSessionId, runtimeSessionId, sessionWorkspace, sessionWorkspaceMissing,
    sessionsData?.sessions, store, storedSessionId, taskId, workspaceActions, workspaceConfirm,
  ]);
  const routeDraftKey = useMemo(
    () => composerDraftStorageKey({ kind: "session", sessionId: taskId, profile: ownerProfile }),
    [ownerProfile, taskId],
  );
  const queueKey = useMemo(
    () => composerQueueStorageKey(restSessionId ?? taskId, ownerProfile),
    [ownerProfile, restSessionId, taskId],
  );
  const storedComposerDraft = useMemo(
    () => readComposerDraftByKey(routeDraftKey) || readComposerDraftByKey(composerDraftKey),
    [routeDraftKey, composerDraftKey],
  );
  const onComposerDraftChange = useCallback((text: string) => {
    writeComposerDraftByKey(composerDraftKey, text);
    if (routeDraftKey !== composerDraftKey) writeComposerDraftByKey(routeDraftKey, "");
  }, [composerDraftKey, routeDraftKey]);

  // Sync URL → atom on mount and whenever URL changes (browser back/forward
  // or a deep-link entry). Read activeSessionId imperatively from the store so
  // optimistic sidebar clicks (setActiveId(B) + navigate(B)) do not bounce back
  // to stale urlTaskId A during React Router's transition commit.
  useEffect(() => {
    if (urlTaskId && store.get(activeSessionIdAtom) !== urlTaskId) {
      setActiveId(urlTaskId);
    }
  }, [urlTaskId, setActiveId, store]);

  useEffect(() => {
    return subscribeSessionUiStateChanges(() => {
      setSessionTitleOverrides(readSessionTitleOverrides());
    });
  }, []);

  const sessionYolo = useSessionYolo({
    runtimeSessionId,
    runtimeSessionYolo: runtime.sessionYolo,
    ownerProfile,
    config,
    ensureGatewaySession,
    gateway,
  });
  const sessionSwarmMode = useSessionSwarmMode({ runtimeSessionId, runtimeSessionSwarmMode: runtime.sessionSwarmMode, ownerProfile, ensureGatewaySession, gateway });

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
    // Compression tip redirect supersedes the old pre-compression timeline pane.
    if (taskId) evictTimelinePoolEntry(`${ownerProfile}:${taskId}`);
    // The URL effect selects the tip after navigation. Selecting it early lets
    // the previous URL restore the old session while the navigation is pending.
    navigate(sessionRoute(tip, ownerProfile), { replace: true });
  }, [tipRedirects, urlTaskId, taskId, restSessionId, activeSessionId, navigate, ownerProfile]);

  const storedMessages = useMemo(
    () => attachTurnStatsMetadata(messagesResponseToHermesUIMessages(messagesData), turnStats),
    [messagesData, turnStats],
  );

  useEffect(() => {
    const sessionId = runtimeSessionId ?? taskId;
    // 空的已存历史也要调用：回合结束后迟到事件留下的空 streaming 残片只靠
    // 本地状态就能识别（新会话第一轮时历史可能还没拉到）。
    if (!sessionId || !runtimeIsBusy) return;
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

  const hasActiveBlocker =
    runtime.pendingApprovals.some((item) => !item.expired) ||
    (runtime.pendingClarifications?.length ?? 0) > 0 ||
    (runtime.pendingSecrets?.length ?? 0) > 0;
  const activeProjectionOptions = useMemo(
    () => (isLiveSession ? chatMessageProjectionOptionsFromRuntime({
      streamStatus: runtime.streamStatus,
      activeAssistantId: runtime.activeAssistantId,
      interrupted: runtime.interrupted,
      hasActiveBlocker,
      statusMessage: runtime.statusMessage,
      statusKind: runtime.statusKind,
    }) : undefined),
    [hasActiveBlocker, isLiveSession, runtime.activeAssistantId, runtime.interrupted, runtime.statusKind, runtime.statusMessage, runtime.streamStatus],
  );
  const chatMessages = useMemo(() => {
    const canonical = mergeHermesUIMessages(storedMessages, isLiveSession ? runtime.messages : []);
    return hermesUIMessagesToChatMessages(canonical, activeProjectionOptions);
  }, [activeProjectionOptions, isLiveSession, runtime.messages, storedMessages]);
  const recallHistory = useMemo(() => extractRecallHistory(chatMessages), [chatMessages]);
  useChatOpenPerf(taskId === urlTaskId && (chatMessages.length > 0 || Boolean(messagesData)));
  const btw = useBtwSession({ ownerProfile, taskId, restSessionId, runtimeSessionId, sessionWorkspace: effectiveWorkspace, chatMessages, ensureGatewaySession, branchLiveSession, createBranchSession });

  const commandsCatalog = useCommandsCatalog({
    sessionId: runtimeSessionId ?? undefined,
    cwd: effectiveWorkspace || undefined,
    profile: ownerProfile,
    skillsAvailable: true,
    includeSessionCommands: true,
  });
  const isGitRepo = useWorkspaceGitStatus(effectiveWorkspace, ownerProfile);
  const prefillComposerText = useCallback(
    (text: string) => {
      setComposerPrefill((prefill) => ({
        text,
        nonce: prefill.nonce + 1,
        sessionId: taskId,
      }));
    },
    [taskId],
  );
  const rewindDialog = useRewindConfirmDialog();
  const closePreviewForCheckpoints = useCallback(() => preview.select(null), [preview]);
  const checkpoints = useCheckpointDrawerState({
    taskId, restSessionId, ownerProfile, busy: runtimeIsBusy,
    ensureGatewaySession, closeSession, resumeSession, onBeforeOpen: closePreviewForCheckpoints,
  });
  const rightOverlay = useMergedRightOverlay(preview.panel, checkpoints.isOpen, checkpoints.close);
  const openSubagentDetailFromRail = useCallback((id: string) => {
    if (rightOverlay.isOverlayActive) preview.select(null);
    openSubagentDetail(id);
  }, [openSubagentDetail, preview, rightOverlay.isOverlayActive]);
  const messageActions = useMessageActions({
    taskId,
    restSessionId,
    ownerProfile,
    expectedRouteToken,
    currentModelSelection: contextSelection,
    sessionSummary: storedSession,
    workspacePath: effectiveWorkspace,
    messages: chatMessages,
    gateway,
    ensureGatewaySession,
    confirmRouteForWrite,
    onPrefillComposer: prefillComposerText,
    onBeforeMutate: find.closeFindTab,
    confirmRewind: rewindDialog.ask,
  });
  const onStopRef = useRef<() => Promise<void>>(async () => {});

  // Manual context compaction (/compress). Fire-and-forget so the composer
  // clears immediately; the backend pins a "正在压缩上下文…" status while it
  // works and we surface the before/after result as a system notice.
  const runManualCompress = useCallback(async (sessionId: string, focus: string) => {
    try {
      const result = await compressSession(sessionId, focus, ownerProfile);
      appendNotice({ sessionId, text: formatCompressNotice(result, focus), level: "system" });
      // session.compress also emits session.info, but the composer indicator
      // reads polled session.usage — refresh it so the bar/count update now.
      const reqSeq = currentRouteObservationSeq();
      await getSessionUsage(sessionId, ownerProfile).then((u) => setSessionUsage(u, reqSeq)).catch(() => {});
    } catch (error) {
      // copy-allow: only checks session-busy sentinel; user text uses humanizeGatewayError
      const rawMessage = error instanceof Error ? error.message : String(error);
      const busy = rawMessage.toLowerCase().includes("session busy");
      appendNotice({
        sessionId,
        text: busy
          ? "Hermes 正在回复，请先停止再压缩上下文。"
          : `压缩上下文失败：${humanizeGatewayError(error)}`,
        level: busy ? "info" : "error",
      });
    }
  }, [appendNotice, compressSession, getSessionUsage, ownerProfile, setSessionUsage]);

  // 打开占用分析时才接上这个对话，不发消息、不影响正在进行的回复。
  const contextInspector = useMemo<ContextInspector | undefined>(() => {
    if (!taskId) return undefined;
    const key = `${ownerProfile ?? ""}:${restSessionId || taskId}`;
    return {
      key,
      resolveSession: ensureGatewaySession,
      profile: wireProfile(ownerProfile),
      onCompress: async () => runManualCompress(await ensureGatewaySession(), ""),
      onSettingsChanged: () => {
        void queryClient.invalidateQueries({ queryKey: [CONTEXT_INVENTORY_KEY, key] });
      },
    };
  }, [ensureGatewaySession, ownerProfile, queryClient, restSessionId, runManualCompress, taskId]);

  const effectiveSelection = useMemo(() => {
    const target = effectiveRouteTargetOf(authoritativeRoute);
    return target ? { model: target.model, provider: target.provider } : contextSelection;
  }, [authoritativeRoute, contextSelection]);

  const submitPayload = useCallback(async (
    payload: ComposerSubmitPayload,
    updateAttachment: ComposerSubmitControls["updateAttachment"] = () => {},
    delivery: {
      queued?: boolean;
      queuedEntryId?: string;
      queueKey?: string;
      expectedRoute?: string;
      onDelivered?: () => void;
      awaitAdmission?: boolean;
      recoveryGroupId?: string;
      stoppedTurn?: Promise<StopOutcome>;
    } = {},
  ) => {
    if (!taskId) return;
    const sessionKeys = [taskId, restSessionId, runtimeSessionId];
    clearSettledDecisions({ profile: ownerProfile, sessionIds: [...sessionKeys, activeMappedGatewaySessionId] });
    recordLastSubmittedPrompt(sessionKeys, payload, ownerProfile);
    const wrappedUpdateAttachment: ComposerSubmitControls["updateAttachment"] = (id, patch) => {
      updateRecordedPromptAttachment(sessionKeys, id, patch, ownerProfile);
      updateAttachment(id, patch);
    };
    const frozenExpectedRoute = delivery.expectedRoute ?? expectedRouteToken;
    await submitRecoverable({
      kind: "existing",
      sessionId: taskId,
      persistentId: restSessionId,
      ownerProfile,
      expectedRoute: frozenExpectedRoute,
      expectedSelection: effectiveSelection,
      onUnconfirmedRoute: (failedPayload) => {
        restoreComposerDraft({ text: failedPayload.text, attachments: failedPayload.attachments });
      },
      connect: connectForPrompt,
      ...delivery,
      ...(delivery.queued || delivery.queuedEntryId
        ? { queueKey: delivery.queueKey ?? queueKey ?? undefined }
        : {}),
    }, {
      ...payload,
      workspacePath: (sessionWorkspaceMissing ? "" : sessionWorkspace) || undefined,
    }, { updateAttachment: wrappedUpdateAttachment });
  }, [
    activeMappedGatewaySessionId, clearSettledDecisions, connectForPrompt,
    effectiveSelection,
    expectedRouteToken,
    ownerProfile,
    restSessionId,
    restoreComposerDraft,
    runtimeSessionId,
    sessionWorkspace,
    sessionWorkspaceMissing,
    submitRecoverable,
    taskId,
  ]);

  const pendingClarification = runtime.pendingClarifications?.[0];
  const removeClarification = useSetAtom(removeClarificationAtom);

  // onSend 在 steerQueuedEntry / routeMismatchRecovery 之前定义，经 ref 调用。
  const steerQueuedEntryRef = useRef<(entry: QueuedPromptEntry) => void>(() => {});
  const runSlashRetryRef = useRef<
    (params: {
      confirmRouteForWrite: typeof confirmRouteForWrite;
      targetRowId?: number;
      targetText?: string;
      userOrdinal?: number;
      fallbackSessionId: string;
    }) => Promise<void>
  >(async () => {});
  const onSend = useCallback(async (
    payload: ComposerSubmitPayload,
    controls: ComposerSubmitControls,
  ) => {
    if (!taskId) return;
    const builtin = parseBuiltinComposerCommand(payload.text);
    if (builtin?.name === "btw") {
      await btw.ask(builtin.arg);
      return;
    }
    const followAcceptedSend = timelineRef.current;
    if (stop) {
      await submitPayload(payload, controls.updateAttachment, { stoppedTurn: stop.done });
      followAcceptedSend?.();
      return;
    }
    // 常驻对话只有一个：/new、/reset 改成压缩上下文，不另开新对话（和官方桌面端一致）。
    if (builtin?.name === "compress" || (chatAgent && isFreshStartCommand(payload.text))) {
      const sessionId = await ensureGatewaySession();
      void runManualCompress(sessionId, builtin?.arg ?? "");
      return;
    }
    const slashExec = parseSlashExecution(payload.text, commandsCatalog.commands);
    if (slashExec) {
      if (slashExec.mode === "client") {
        if (slashExec.action === "new") { navigate("/"); return; }
        if (slashExec.action === "history") { navigate("/history"); return; }
        if (slashExec.action === "stop") { await onStopRef.current(); return; }
        if (slashExec.action === "memory_pending") { openPendingMemoryDialog(ownerProfile); return; }
        if (slashExec.action === "unsupported_swarm") {
          appendNotice({ sessionId: runtimeSessionId ?? taskId, text: UNSUPPORTED_SWARM_SLASH_NOTICE, level: "info" });
          return;
        }
        if (slashExec.action === "branch") {
          const last = chatMessages.at(-1);
          if (last) {
            await messageActions.forkFromMessage(last, chatMessages.length - 1);
          } else {
            appendNotice({
              sessionId: runtimeSessionId ?? taskId,
              text: "当前对话还没有消息，无法分叉。",
              level: "info",
            });
          }
          return;
        }
        if (slashExec.action === "rollback") {
          await checkpoints.runSlash(slashExec.arg);
          return;
        }
        if (slashExec.action === "undo") {
          try {
            const confirmed = await confirmRouteForWrite();
            const turns = /^\d+$/.test(slashExec.arg) ? Math.max(1, Number(slashExec.arg)) : 1;
            const result = await undoSessionTurns(confirmed.sessionId, {
              turns,
              intent: "undo",
              expectedRoute: confirmed.expectedRoute,
              persistentSessionId: restSessionId,
              profile: ownerProfile,
            });
            if (result.text?.trim()) prefillComposerText(result.text.trim());
            checkpoints.reportUndoResult(confirmed.sessionId, result, turns);
          } catch (error) {
            appendNotice({ sessionId: runtimeSessionId ?? taskId, text: `撤回失败：${humanizeGatewayError(error)}`, level: "error" });
          }
          return;
        }
        if (slashExec.action === "retry") {
          const users = chatMessages.filter((m) => m.role === "user" && !m.compacted);
          const lastUser = users.at(-1);
          await runSlashRetryRef.current({
            confirmRouteForWrite,
            targetRowId: lastUser?.rowId,
            targetText: lastUser?.text,
            userOrdinal: users.length > 0 ? users.length - 1 : undefined,
            fallbackSessionId: runtimeSessionId ?? taskId,
          });
          return;
        }
      } else {
        const sessionId = await ensureGatewaySession();
        try {
          const result = await execSlashCommand(sessionId, slashExec.command, { profile: ownerProfile });
          if ((result.type === "send" || result.type === "skill") && result.message?.trim()) {
            await submitPayload({ ...payload, text: result.message }, controls.updateAttachment);
            followAcceptedSend?.();
            return;
          }
          const text = formatSlashCommandOutput(
            [result.output, result.display, result.notice, result.warning]
              .map((part) => (typeof part === "string" ? part.trim() : ""))
              .filter(Boolean)
              .join("\n\n"),
          );
          appendNotice({
            sessionId,
            text: text || `已执行 ${slashExec.command}。`,
            level: result.warning && !result.output ? "warning" : "system",
          });
        } catch (error) {
          const unsupported = isMethodUnsupportedError(error);
          appendNotice({
            sessionId,
            text: unsupported ? `当前内核暂不支持执行 ${slashExec.command}。` : `执行 ${slashExec.command} 失败：${humanizeGatewayError(error)}`,
            level: unsupported ? "info" : "error",
          });
        }
        return;
      }
    }
    // Queue before releasing the tool: the turn can settle as soon as the
    // gateway processes the skip, and that transition drains the queue.
    clearSettledDecisions({ profile: ownerProfile, sessionIds: [taskId, restSessionId, runtimeSessionId, activeMappedGatewaySessionId] });
    if (runtimeIsBusy) {
      const { deliveryMode, ...queued } = payload;
      const entry = enqueueQueuedPrompt(
        queueKey,
        {
          ...queued,
          ownerProfile,
          routeToken: expectedRouteToken,
          routeModel: pendingRoute?.model ?? model,
          routeProvider: pendingRoute?.provider ?? contextSelection?.provider,
        },
        Date.now(),
      );
      // Enter 默认立即送达（steer）；未绑定路由令牌或送不到就留在队列里。
      if (entry && deliveryMode === "steer" && (!(gateway.hasRouteGuard?.()) || entry.routeToken)) {
        steerQueuedEntryRef.current(entry);
      }
    }
    if (pendingClarification) {
      const skip = requestClarifyRespond(pendingClarification, ownerProfile, "")
        .then(() => removeClarification(pendingClarification));
      if (runtimeIsBusy) {
        // The queue already owns this draft. Leave the card available on error.
        void skip.catch((error) => console.error("Failed to skip pending clarification:", error));
      } else {
        await skip;
      }
    }
    if (!runtimeIsBusy) await submitPayload(payload, controls.updateAttachment);
    followAcceptedSend?.();
  }, [
    activeMappedGatewaySessionId, appendNotice, clearSettledDecisions,
    btw,
    chatAgent,
    chatMessages,
    checkpoints,
    commandsCatalog.commands,
    contextSelection?.provider,
    ensureGatewaySession,
    execSlashCommand,
    expectedRouteToken,
    messageActions,
    model,
    navigate,
    openPendingMemoryDialog,
    ownerProfile,
    pendingClarification,
    pendingRoute?.model,
    pendingRoute?.provider,
    prefillComposerText,
    queueKey,
    regenerateSessionMessage,
    removeClarification,
    runManualCompress,
    runtimeIsBusy,
    runtimeSessionId,
    restSessionId,
    stop,
    submitPayload,
    taskId,
    undoSessionTurns,
  ]);

  // 错误卡上的「重试」与报错切模型自动重发：保留这一轮提问的原文与原有附件（含图片/文件）重新发送。
  const resendLastPrompt = useCallback(async (): Promise<boolean> => {
    const lastUser = [...chatMessages]
      .reverse()
      .find((m) => m.role === "user" && (m.text?.trim() || m.images?.length || m.attachments?.length));
    const recorded = getRecordedPromptForSession([taskId, restSessionId, runtimeSessionId], ownerProfile);
    const retryPayload = buildRetryPromptPayload(lastUser, recorded);
    if (!retryPayload) return false;
    await onSend(retryPayload, { updateAttachment: () => {} });
    return true;
  }, [chatMessages, onSend, ownerProfile, restSessionId, runtimeSessionId, taskId]);
  const retryLastPrompt = useCallback(() => {
    void resendLastPrompt().catch(() => {});
  }, [resendLastPrompt]);

  // 上下文超限错误卡一键执行 `/compress`：走现有压缩链路且按会话防连点重入，不留脏草稿。
  const compressInFlightRef = useRef<Set<string>>(new Set());
  const compressFromError = useCallback(() => {
    if (!taskId || runtimeIsBusy || stop) return;
    const lockKey = `${ownerProfile}:${restSessionId ?? taskId}`;
    if (compressInFlightRef.current.has(lockKey)) return;
    compressInFlightRef.current.add(lockKey);
    void ensureGatewaySession()
      .then((sid) => runManualCompress(sid, ""))
      .catch((error) => {
        appendNotice({ sessionId: runtimeSessionId ?? taskId, text: `压缩上下文失败：${humanizeGatewayError(error)}`, level: "error" });
      })
      .finally(() => { compressInFlightRef.current.delete(lockKey); });
  }, [appendNotice, ensureGatewaySession, ownerProfile, restSessionId, runManualCompress, runtimeIsBusy, runtimeSessionId, stop, taskId]);

  // ---- Send queue (drain on settle, send-now / edit / delete) --------------
  const enabledSkillNames = useMemo(() => enabledSkills.map((skill) => skill.name), [enabledSkills]);
  const onPrefillQueuedEntry = useCallback((entry: { text: string; attachments?: ComposerAttachment[] }) => {
    setComposerPrefill((prefill) => ({
      text: entry.text,
      attachments: entry.attachments,
      nonce: prefill.nonce + 1,
      sessionId: taskId,
    }));
  }, [taskId]);
  const sendQueue = useDetailSendQueue({
    queueKey,
    taskId,
    ownerProfile,
    runtimeSessionId,
    runtimeIsBusy,
    normalCompletions: runtime.normalCompletionCount ?? 0,
    enabledSkillNames,
    currentRouteToken: expectedRouteToken,
    currentRouteModel: pendingRoute?.model ?? model,
    currentRouteProvider: pendingRoute?.provider ?? contextSelection?.provider,
    supportsRouteGuard: gateway.hasRouteGuard?.() ?? false,
    submitPayload,
    redirectSession,
    timelineRef,
    onPrefillQueuedEntry,
  });
  steerQueuedEntryRef.current = sendQueue.steerQueuedEntry;
  const timelineMessageActions = useMemo(
    () => ({
      capabilities: messageActions.capabilities,
      busy: runtimeIsBusy,
      isBotChat: Boolean(chatAgent),
      busyMessageId: messageActions.busyMessageId,
      onEditResend: messageActions.editAndResend,
      onRegenerate: messageActions.regenerate,
      onFork: messageActions.forkFromMessage,
      onRewind: messageActions.rewindToMessage,
      onOpenCheckpoints: checkpoints.open,
    }),
    [
      chatAgent,
      checkpoints.open,
      messageActions.busyMessageId,
      messageActions.capabilities,
      messageActions.editAndResend,
      messageActions.forkFromMessage,
      messageActions.regenerate,
      messageActions.rewindToMessage,
      runtimeIsBusy,
    ],
  );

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
  // 别的档案的对话按那个档案列模型（服务商、密钥可能不一样）。
  const loadModelOptions = useCallback(
    () => getModelOptions(undefined, ownerProfile),
    [getModelOptions, ownerProfile],
  );

  const confirmModel = useOptionalConfirm()?.confirm ?? declineGuardedModel;
  const routeMismatchRecovery = useRouteMismatchRecovery({
    ownerProfile, taskId, restSessionId, runtimeSessionId, queueKey, enabledSkillNames,
    ensureGatewaySession, setSessionModel, confirmModel, submitPayload,
    editSessionMessage: gateway.editSessionMessage, regenerateSessionMessage,
    getSessionUsage, setSessionUsage, onRestoreDraft: restoreComposerDraft,
    onClearDraft: clearComposerDraft, readLiveDraft, onSwitchingChange: setSwitchingModel, runtimeIsBusy, retryWaitActive: Boolean(runtimeIsBusy && runtime.retryWait),
  });
  runSlashRetryRef.current = routeMismatchRecovery.runSlashRetry;
  const onModelSelect = routeMismatchRecovery.onModelSelect;

  const onConfigureProvider = useCallback((providerId: string) => {
    const base = isSubscriptionProviderSlug(providerId) ? "/subscriptions" : "/models";
    navigate(`${base}#provider-${encodeURIComponent(providerId)}`);
  }, [navigate]);

  const configReasoningEffort = useMemo(() => reasoningEffortFromConfig(config, contextSelection?.model ?? model), [config, contextSelection?.model, model]);
  const sessionReasoningEffort = useMemo(() => reasoningEffortFromSession(session), [session]);
  const pickedReasoning = readPickedEffort(pickedEfforts, [runtimeSessionId, taskId]);
  const explicitReasoningEffort = pickedReasoning.found ? pickedReasoning.effort : sessionReasoningEffort;
  const reasoningEffort = explicitReasoningEffort ?? configReasoningEffort;
  const { pendingReasoningEffort, canCancelPendingRoute, onReasoningEffortSelect, onCancelPendingReasoning, onCancelPendingRoute } =
    useMidTurnRouteControls({
      ownerProfile, taskId, restSessionId, runtimeSessionId, queueKey, runtimeIsBusy,
      authoritativeRoute, activeReasoningEffort: explicitReasoningEffort, ensureGatewaySession,
      setSessionModel, clearModelConfirmToken: gateway.clearModelConfirmToken,
      setSessionReasoningEffort, setPickedEffort, appendNotice,
    });
  const onEditDeliveryNotice = useCallback((n: (typeof deliveryNotices)[number]) => pullPromptNoticeToComposer(store, n, prefillComposerText, () => readLiveDraft()?.text ?? storedComposerDraft), [prefillComposerText, readLiveDraft, store, storedComposerDraft]);
  const quoteToMainComposer = useCallback((quoteText: string) => prefillComposerText(appendComposerQuote(readLiveDraft()?.text ?? storedComposerDraft, quoteText)), [prefillComposerText, readLiveDraft, storedComposerDraft]);
  const onDismissDeliveryNotice = useCallback((n: (typeof deliveryNotices)[number]) => dismissPromptNotice(store, n), [store]);

  const onStop = useCallback(async () => {
    const sessionId = runtimeSessionId ?? taskId;
    if (!sessionId || !runtimeIsBusy) return;
    // A deliberate Stop suppresses exactly one auto-drain so the queue doesn't
    // immediately re-fire the turn the user just halted.
    sendQueue.markUserInterrupted();
    await interruptSession(sessionId, ownerProfile);
  }, [interruptSession, ownerProfile, runtimeIsBusy, runtimeSessionId, sendQueue, taskId]);
  onStopRef.current = onStop;

  const onRetryNow = useCallback(() => {
    const id = runtimeSessionId ?? taskId;
    return id && runtimeIsBusy ? retryNowSession(id, ownerProfile) : Promise.resolve({ ok: false, woke: false });
  }, [ownerProfile, retryNowSession, runtimeIsBusy, runtimeSessionId, taskId]);
  const retryModelSwitch = useRetryModelSwitch({ sessionId: taskId, restSessionId, runtimeSessionId, ownerProfile, runtime, runtimeIsBusy, pendingRoute, activeRouteModel: authoritativeRoute?.model, chatMessages, queuedPrompts: sendQueue.queuedPrompts, interruptSession, onDrainQueuedPrompt: sendQueue.drainQueuedEntryIdle, onResendLastPrompt: resendLastPrompt, appendNotice });

  const homeSendEnter = useHomeSendChromeEnter(taskId);
  const liveTitle = runtime.sessionTitle && runtime.sessionTitle.id === restSessionId &&
    runtime.sessionTitle.ownerKey === sessionOwnerKey(ownerProfile, restSessionId)
    ? runtime.sessionTitle.title : undefined;
  const title = chatAgent
    ? chatAgent.label
    : sessionData || sessionSummary
    ? sessionDisplayTitle({
        id: sessionData?.id ?? sessionSummary?.id ?? taskId ?? "",
        title:
          resolveSessionTitleOverride(sessionTitleOverrides, sessionData?.id, ownerProfile) ??
          resolveSessionTitleOverride(sessionTitleOverrides, sessionSummary?.id, ownerProfile) ??
          resolveSessionTitleOverride(sessionTitleOverrides, restSessionId, ownerProfile) ??
          sessionData?.title ??
          sessionSummary?.title ?? liveTitle,
        preview: sessionData?.preview ?? sessionSummary?.preview,
      })
    : liveTitle || homeSendEnter.optimisticTitle || "对话详情";
  const selectedContextMax = useMemo(
    () => resolveModelContextWindow(config, contextSelection),
    [config, contextSelection],
  );
  const pendingApproval = runtime.pendingApprovals[0] ?? null;
  const pendingSecret = runtime.pendingSecrets?.[0] ?? null;

  const composerLoadingPlaceholderPrefix = `${assistantIdentity?.name ?? assistantDisplayName} 思考中`;

  const hasStreamingAssistant = chatMessages.some(
    (m) => m.role === "assistant" && m.status === "streaming",
  );
  const timelineStatus = resolveDetailTimelineStatus({
    runtimeIsBusy,
    interrupted: runtime.interrupted,
    hasActiveBlocker,
    hasStreamingAssistant,
    statusKind: runtime.statusKind,
    statusMessage: runtime.statusMessage,
    historyLoadFailed: messagesQuery.isError && !messagesData,
    historyLoadError: messagesQuery.error,
    renderedCount: chatMessages.length,
  });
  // `session.usage.context_used` 是运行时回报的当前上下文窗口用量，最准确。
  // 已有 >0 实时值时跳过全量 JSON.stringify 估算；回退场景在流式期间按 1s 节流。
  const hasLiveContextUsed =
    typeof sessionUsage?.context_used === "number" &&
    Number.isFinite(sessionUsage.context_used) &&
    sessionUsage.context_used > 0;
  const estimatedContextUsed = useThrottledContextEstimate(
    chatMessages,
    hasLiveContextUsed,
    runtimeIsBusy,
    taskId,
  );
  const contextUsage = buildComposerContextUsage({
    live: sessionUsage,
    modelInfo,
    session: sessionData,
    selectedModel: contextSelection,
    selectedContextMax,
    estimatedUsed: estimatedContextUsed,
  });
  const composerTelemetry = useMemo(
    () =>
      buildDetailComposerTelemetry({
        running: runtimeIsBusy && !stop,
        messages: chatMessages,
        session: sessionData,
        turnStartedAt: runtime.turnStartedAt,
        statusKind: runtime.statusKind,
        sessionUsage,
        contextUsage,
        contextInspector,
      }),
    [
      chatMessages,
      contextInspector,
      contextUsage,
      runtime.statusKind,
      runtime.turnStartedAt,
      runtimeIsBusy,
      sessionData,
      sessionUsage,
      stop,
    ],
  );
  const autoTtsMode = voiceAutoTtsModeFromConfig(config);
  const autoTts = autoTtsMode !== "off";
  const consumeVoiceAutoTts = useCallback(() => consumeSessionVoiceAutoTts([taskId, restSessionId, runtimeSessionId], ownerProfile), [ownerProfile, restSessionId, runtimeSessionId, taskId]);
  const hasActiveComposerPrefill = composerPrefill.sessionId === taskId && composerPrefill.nonce > 0;
  const composerInitial = hasActiveComposerPrefill ? composerPrefill.text : storedComposerDraft;
  const composerInitialNonce = hasActiveComposerPrefill ? composerPrefill.nonce : 0;
  const pageStyle = useMemo(
    () => {
      const font = conversationFontSizeVars(conversationFontSizeMode);
      return {
        // min(档位, 100% - 64px)：窗口不够宽（或"满"档）时整条会话列（时间线 +
        // composer 共用此变量）两侧各让出 32px，给右侧轮次定位条
        // (turnRail) 一条不压内容的专属出血带；余量充足时与档位宽完全一致。
        "--conversation-max-width": `min(${conversationWidthMaxWidth(conversationWidthMode)}, 100% - 64px)`,
        "--conversation-font-size": font.fontSize,
        "--conversation-line-height": font.lineHeight,
      } as CSSProperties;
    },
    [conversationFontSizeMode, conversationWidthMode],
  );

  const setActiveArtifact = useSetAtom(activeArtifactSelectionAtom);
  const openChatArtifact = useCallback((selection: ActiveArtifactSelection) => { setActiveArtifact(selection); preview.select("artifacts"); }, [preview, setActiveArtifact]);
  const openTraceForMessage = useCallback(
    (target: { messageId?: string; turnIndex?: number }) => {
      setTraceFocus((prev) => ({ messageId: target.messageId, turnIndex: target.turnIndex, nonce: (prev?.nonce ?? 0) + 1 }));
      preview.select("logs");
    },
    [preview],
  );
  const traceChatContextValue = useMemo<TraceChatContextValue>(() => ({ openTraceForMessage }), [openTraceForMessage]);
  const openReviewPanel = useCallback(() => preview.select("review"), [preview]);
  const detailReview = useDetailReview({ sessionId: taskId, runtimeSessionId, workspaceRoot: effectiveWorkspace, busy: runtimeIsBusy, onOpenReviewPanel: openReviewPanel, onOpenCheckpoints: checkpoints.open, onAskAgentFix: prefillComposerText });
  const artifactChatContextValue = useMemo<ArtifactChatContextValue>(
    () => ({ sessionId: restSessionId ?? taskId ?? undefined, sessionTitle: title, profile: ownerProfile, openArtifact: openChatArtifact }),
    [openChatArtifact, ownerProfile, restSessionId, taskId, title],
  );

  const chatBlobState = useChatBlobMotionState({
    sessionKey: taskId,
    streamStatus: runtime.streamStatus,
    busy: runtimeIsBusy,
    hasAttention: Boolean(pendingApproval || pendingClarification || pendingSecret),
    messages: chatMessages,
  });

  const topBarSub = !chatAgent && isOtherProfile ? `档案 ${ownerProfile}` : undefined;
  const h232 = useDetailH232Controls({ sessionId: restSessionId ?? taskId, runtimeSessionId, ownerProfile, title, sessionData, sessionSummary, pendingAdmissions: runtime.pendingAdmissions, runtimeSurfaceMode: runtime.sessionSurfaceMode, runtimeIsBusy, stopping: Boolean(stop?.waiting), isBotChat: Boolean(chatAgent), onStop });
  const liveVoiceCall = useLiveVoiceCall({ profile: ownerProfile, sessionKey: taskId, config, disabled: h232.composerLocked, messages: chatMessages });
  const previewToggleTitle = formatPreviewToggleTitle(detectHostOS() === "macos", subagentActive);
  const sessionYoloControl = {
    sessionYolo: sessionYolo.sessionYolo, globalYolo: sessionYolo.globalYolo,
    busy: sessionYolo.busy, unsupported: sessionYolo.unsupported, disabled: h232.composerLocked,
    onToggle: (next: boolean) => { if (!h232.composerLocked) void sessionYolo.toggle(next); },
    onOpenGlobalSettings: () => navigate("/common#approval-mode"),
  };

  return (
    <div className={s.page} data-conversation-width={conversationWidthMode} style={pageStyle}>
      <div className={s.workArea}>
        <div
          ref={chatColumnRef}
          className={s.chatColumn}
          data-part="chat-column"
          data-drilldown-open={drilldownProps ? "true" : undefined}
          data-right-overlay={rightOverlay.isOverlayActive ? "true" : undefined}
          data-home-send-enter={homeSendEnter.active ? "true" : undefined}
        >
          <ChatFrostedHeader
            title={title}
            sub={topBarSub}
            botIdentity={chatAgent ? <BotChatIdentityBar agent={chatAgent} motionState={chatBlobState} /> : undefined}
            sourceIdentity={h232.sourceIdentity}
            homeChannelAction={h232.homeChannelAction}
            sessionExport={restSessionId || taskId ? h232.sessionExport : undefined}
            moaIdentity={!chatAgent ? <SessionMoaHeaderPill selection={contextSelection} /> : undefined}
            previewOpen={Boolean(preview.panel)}
            previewOverlay={rightOverlay.isOverlayActive}
            rightOverlayInset={rightOverlay.headerRightInset}
            previewToggleTitle={previewToggleTitle}
            subagentActive={subagentActive}
            onTogglePreview={preview.toggle}
            sessionYolo={sessionYoloControl}
            conversationWidthMode={conversationWidthMode}
            onConversationWidthChange={setConversationWidthMode}
            checkpointsOpen={checkpoints.isOpen}
            onToggleCheckpoints={checkpoints.toggle}
          />
          {chatAgent ? <BotChatNote label={chatAgent.label} /> : null}
          {/* 常驻对话里助手的名字和头像换成这个智能体的。
              key={taskId}：切会话强制重挂载时间线。layout effect 在首帧绘制前就
              把滚动定位到底部，避免新会话内容先以上一个会话的滚动位置绘制、再
              在 650ms 的滚动校正窗口里反复跳动（用户感知为"闪烁两下"）。 */}
          <AssistantIdentityContext.Provider value={assistantIdentity}>
            <SubagentChatContext.Provider value={subagentChatContextValue}>
              <ArtifactChatContext.Provider value={artifactChatContextValue}>
                <TraceChatContext.Provider value={traceChatContextValue}>
                  <ReviewChatContext.Provider value={detailReview.chatContextValue}>
                  <TimelinePool
                    activeKey={taskId ? `${ownerProfile}:${taskId}` : ""}
                    layoutKey={conversationWidthMode}
                    activeProps={{
                      jumpRef: timelineRef,
                      pinRef: timelinePinRef,
                      messages: chatMessages,
                      sessionId: runtimeSessionId ?? taskId,
                      profile: ownerProfile,
                      deliveryNotices,
                      onEditDeliveryNotice,
                      onDismissDeliveryNotice,
                      loading: isLoading && chatMessages.length === 0 && runtime.messages.length === 0,
                      statusMessage: timelineStatus,
                      retryWait: runtimeIsBusy ? runtime.retryWait : undefined,
                      onRetryNow: runtimeIsBusy ? onRetryNow : undefined, retryModelSwitch: retryModelSwitch.action,
                      pendingApproval: (
                        <DetailPendingOverlays
                          pendingApproval={pendingApproval}
                          pendingSecret={pendingSecret}
                          pendingClarification={pendingClarification}
                          ownerProfile={ownerProfile}
                          sessionId={runtimeSessionId ?? taskId}
                          sessionIds={[taskId, restSessionId, runtimeSessionId, activeMappedGatewaySessionId]}
                          runtimeIsBusy={runtimeIsBusy}
                          streamStatus={runtime.streamStatus}
                          settledTurnAt={runtime.settledTurn?.at}
                          messages={chatMessages}
                        />
                      ),
                      hasPendingOverlay: Boolean(pendingApproval || pendingClarification || pendingSecret),
                      turnStartedAt: runtimeIsBusy ? runtime.turnStartedAt : undefined,
                      sessionUsage: runtimeIsBusy ? sessionUsage : undefined,
                      progressModel: runtimeIsBusy ? model || undefined : undefined,
                      autoTts,
                      autoTtsMode,
                      onConsumeVoiceAutoTts: consumeVoiceAutoTts,
                      ownerProfile,
                      onRetryError: runtimeIsBusy || h232.composerLocked ? undefined : retryLastPrompt,
                      onCompress: runtimeIsBusy || stop || h232.composerLocked ? undefined : compressFromError,
                      compressDisabled: Boolean(runtimeIsBusy || stop || h232.composerLocked),
                      findExternal: find.timelineFindExternal,
                      messageActions: h232.guardTimelineActions(timelineMessageActions),
                      emptyState:
                        chatAgent && isChiefOfStaffAgent(chatAgent) ? (
                          <ChiefOfStaffWelcome agent={chatAgent} onSelectPrompt={prefillComposerText} />
                        ) : undefined,
                      hasMoreOlderFromServer: messagesQuery.hasMoreOlder,
                      isLoadingOlderFromServer: messagesQuery.isLoadingOlder,
                      onLoadOlderFromServer: messagesQuery.loadOlderMessages,
                    }}
                  />
                  </ReviewChatContext.Provider>
                </TraceChatContext.Provider>
              </ArtifactChatContext.Provider>
            </SubagentChatContext.Provider>
          </AssistantIdentityContext.Provider>
          <div ref={composerDockRef} className={s.composerDock} data-part="composer-dock">
            <div className={s.composerBackdrop} data-part="composer-backdrop" aria-hidden="true" />
            <div className={s.composerArea} data-part="composer-area" data-tour="chat-composer">
              <DetailComposerBanners
                visibleRouteConflict={visibleRouteConflict}
                activeModel={model ?? authoritativeRoute?.model ?? ""}
                onDismissConflict={() => setDismissedConflictKey(conflictKey)}
                routeMismatchRecovery={routeMismatchRecovery}
                sendQueue={sendQueue}
                btw={btw}
                runtimeIsBusy={runtimeIsBusy}
                stopWaiting={stop?.waiting}
                composerLocked={h232.composerLocked}
                imSurfaceDock={h232.imSurfaceDock}
                liveVoiceCallBar={liveVoiceCall.barProps}
              />
              {!h232.composerLocked && <GooseComposer
                draftScopeKey={routeDraftKey ?? taskId ?? ""} draftControllerRef={draftControllerRef}
                recallHistory={recallHistory} onCancelPendingRoute={canCancelPendingRoute ? onCancelPendingRoute : undefined} retryModelSwitch={retryModelSwitch.action}
                pendingReasoningEffort={pendingReasoningEffort} onCancelPendingReasoning={onCancelPendingReasoning}
                transitionSessionId={taskId} flushBottom sessionWorkspacePath={sessionWorkspace}
                sessionWorkspaceMissing={sessionWorkspaceMissing}
                onChangeSessionWorkspace={restSessionId || runtimeSessionId ? onChangeSessionWorkspace : undefined}
                initial={composerInitial} initialNonce={composerInitialNonce}
                initialAttachments={hasActiveComposerPrefill ? composerPrefill.attachments : undefined}
                onDraftChange={onComposerDraftChange} onSend={onSend}
                loadingPlaceholderPrefix={composerLoadingPlaceholderPrefix}
                loadingTurnStartedAt={runtimeIsBusy ? runtime.turnStartedAt : undefined}
                showMeta={false} loading={runtimeIsBusy && !stop}
                busySubmitMode={pendingClarification ? "follow-up" : "queue"} onStop={onStop}
                voiceConfig={config ?? null} voiceProfile={ownerProfile}
              modelPicker={{
                selected: contextSelection,
                pendingRoute,
                sessionBusy: runtimeIsBusy,
                profileScope: ownerProfile,
                sessionModelStatus: effectiveModelStatus,
                onRetrySessionModel: () => {
                  void sessionQuery.refetch();
                  if (usageGatewaySessionId) void refreshUsage(usageGatewaySessionId);
                },
                loadOptions: loadModelOptions,
                initialOptions: isOtherProfile ? null : modelOptionsCache ?? null,
                onSelect: onModelSelect,
                onConfigureProvider,
                disabled: switchingModel || h232.composerLocked,
              }}
              reasoningPicker={{
                value: reasoningEffort, override: explicitReasoningEffort,
                onSelect: onReasoningEffortSelect,
                disabled: h232.composerLocked,
              }}
              skillPicker={{
                skills: enabledSkills,
                loading: skillsQuery.isLoading || skillsQuery.isFetching,
                error: skillsQuery.isError
                  ? (skillsQuery.error instanceof Error ? skillsQuery.error.message : "技能加载失败")
                  : undefined,
                disabled: runtimeIsBusy,
              }}
              slashCatalog={{
                commands: commandsCatalog.commands,
                loading: commandsCatalog.loading,
              }}
              mentionPicker={{
                completePath: (word, cwd) =>
                  completePath(word, {
                    sessionId: runtimeSessionId ?? undefined,
                    cwd: cwd || effectiveWorkspace || undefined,
                    profile: ownerProfile,
                  }),
                sessions: sessionsData?.sessions,
                profile: ownerProfile,
                agents: mentionAgents,
                isGitRepo,
                listWorkspaceEntries: (dir) => listWorkspaceFsEntries(dir, ownerProfile),
                disabled: runtimeIsBusy,
              }}
              contextUsage={contextUsage}
              contextInspector={contextInspector}
              telemetry={composerTelemetry}
              subagents={composerSubagents}
              sessionYolo={sessionYoloControl}
              liveVoiceCall={liveVoiceCall.composerControl}
            />}
            </div>
          </div>
          <SendFlightOverlay sessionId={taskId} />
          {drilldownProps ? <SubagentDrilldown {...drilldownProps} onQuoteToMain={h232.composerLocked ? undefined : quoteToMainComposer} /> : null}
        </div>
        {taskId ? (
          <PreviewRail
            sessionId={taskId}
            ownerProfile={ownerProfile}
            workspaceRoot={effectiveWorkspace}
            open={Boolean(preview.panel) && !checkpoints.isOpen}
            instantClose={checkpoints.isOpen}
            active={preview.panel}
            onSelect={preview.select}
            onClose={() => preview.select(null)}
            onOverlayStateChange={rightOverlay.reportPreview}
            reviewTab={detailReview.reviewTabProps}
            traceTab={{
              sessionId: restSessionId ?? taskId,
              gatewaySessionId: runtimeSessionId || activeMappedGatewaySessionId || usageGatewaySessionId || undefined,
              ownerProfile,
              rawMessages: messagesData?.messages,
              runtimeMessages: isLiveSession ? runtime.messages : undefined,
              chatMessages,
              turnStats,
              sessionDetail: sessionData,
              sessionUsage,
              contextInspector,
              subagents,
              cliDelegations,
              isLiveSession,
              runtimeIsBusy,
              turnStartedAt: runtime.turnStartedAt,
              turnFirstTokenAt: runtime.turnFirstTokenAt,
              focusRequest: traceFocus,
              onJumpToMessage: jumpToTraceMessage,
            }}
            subagentTab={{
              gatewaySessionId: runtimeSessionId || activeMappedGatewaySessionId || usageGatewaySessionId || undefined,
              ownerProfile,
              subagents,
              cliDelegations,
              activeCount: subagentActive,
              onClearFinished: clearFinishedDelegationRows,
              swarmMode: sessionSwarmMode,
              onOpenSubagentDetail: openSubagentDetailFromRail,
            }}
            findTab={{
              query: find.query,
              activeIndex: find.activeIndex,
              matches: find.matches,
              assistantName: assistantIdentity?.name ?? assistantDisplayName,
              focusNonce: find.focusNonce,
              onQueryChange: find.handleQueryChange,
              onSelectMatch: find.handleSelectMatch,
              onNext: find.handleNext,
              onPrevious: find.handlePrevious,
              onEscape: find.closeFindTab,
            }}
          />
        ) : null}

        <CheckpointDrawer
          open={checkpoints.isOpen}
          ensureGatewaySession={ensureGatewaySession}
          recycleGatewaySession={checkpoints.recycleGatewaySession}
          ownerProfile={ownerProfile}
          messages={chatMessages}
          busy={runtimeIsBusy}
          initialTargetHash={checkpoints.targetHash}
          highlightFiles={checkpoints.highlightFiles}
          onClose={checkpoints.close}
          onOverlayStateChange={rightOverlay.reportCheckpoint}
          onHistoryRewound={checkpoints.handleHistoryRewound}
        />
        <RewindConfirmDialog
          {...rewindDialog.dialogProps}
          ensureGatewaySession={ensureGatewaySession}
          ownerProfile={ownerProfile}
          onOpenCheckpoints={checkpoints.open}
        />
      </div>
      <SessionYoloNoticeToast
        notice={sessionYolo.notice}
        onDismiss={sessionYolo.dismissNotice}
      />
    </div>
  );
}

export { historyLoadFailureStatus, resolveDetailTimelineStatus };
