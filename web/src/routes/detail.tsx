import { stoppingTurnsAtom, type StopOutcome } from "@/stores/stopping-turn";
import { confirmSessionModel } from "@/lib/confirm-session-model";
import { useOptionalConfirm } from "@/lib/use-confirm";
import {
  isGatewaySessionAttached,
  persistentSessionIdOf,
  resolveGatewaySessionId,
  resolvePersistentSessionId,
} from "@/lib/session-map";
import { useEffect, useMemo, useCallback, useRef, useState, type CSSProperties } from "react";
import { useAtom, useAtomValue, useSetAtom, useStore } from "jotai";
import { useQueryClient } from "@tanstack/react-query";
import type { SessionsResponse } from "@hermes/protocol";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import {
  ChatCopyIcon,
  ChatPreviewRailIcon,
  ChatSearchIcon,
  CtrlCheckIcon,
  ModelBrandIcon,
  NavAgentIcon,
  SysClockIcon,
} from "@hermes/icons";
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
  answerClarificationQuestionAtom,
  appendNoticeAtom,
  nextClarificationIndex,
  recoverCompletedTurnFromStoredMessagesAtom,
  removeClarificationAtom,
  removeSecretPromptAtom,
  type PendingClarification,
  type PendingSecretPrompt,
} from "@/stores/chat";
import { openPendingMemoryDialogAtom } from "@/stores/pending-memory";
import {
  ApprovalCard,
  SessionYoloBanner,
  SessionYoloToggle,
  useSessionYolo,
} from "@/components/chat/approval";
import { useSession, useSessionMessages, useSessions } from "@/hooks/use-sessions";
import { useSkills } from "@/hooks/use-skills";
import { useCommandsCatalog } from "@/hooks/use-commands-catalog";
import { useMessageActions } from "@/hooks/use-message-actions";
import { useCheckpointDrawerState } from "@/hooks/use-checkpoint-drawer-state";
import { listWorkspaceFsEntries, useWorkspaceGitStatus } from "@/hooks/use-workspace-git-status";
import { isOpenFindShortcut } from "@/lib/chat-find";
import { registerGlobalShortcut } from "@/lib/shortcut-registry";
import { detectHostOS } from "@/lib/runtime";
import { parseSlashExecution } from "@/lib/slash-catalog";
import { isMethodUnsupportedError } from "@/lib/message-actions";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { gatewaySessionMatchesProfile, rememberSessionProfile, sessionRoute, useSessionProfile, wireProfile } from "@/lib/session-profile";
import { CONTEXT_INVENTORY_KEY, type ContextInspector } from "@/hooks/use-context-inventory";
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
import { useAgents } from "@/hooks/use-agents";
import { chatAgentOf, isFreshStartCommand } from "@/lib/bots/bot-chat";
import { BotChatNote } from "@/components/bots/bot-chat-note";
import { useAgentAvatarUrl } from "@/components/bots/agent-avatar";
import { AssistantIdentityContext, type AssistantIdentity } from "@/components/chat/assistant-identity";
import { formatCompressNotice } from "@/lib/compress-feedback";
import { formatElapsedTimer } from "@/lib/format";
import { getGatewayClient } from "@/lib/gateway-client";
import { clarifyChoiceLabel } from "@/lib/gateway-server-requests";
import { useSessionTurnStats } from "@/hooks/use-session-turn-stats";
import {
  buildComposerContextUsage,
  estimateRenderedContextTokens,
} from "@/lib/context-usage";
import { resolveModelContextWindow } from "@/lib/model-context";
import { pickedEffortsAtom, reasoningEffortFromConfig, reasoningEffortFromSession, type ReasoningEffort } from "@/lib/reasoning-effort";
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
  composerQueueStorageKey,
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
import { MessageTimeline } from "@/components/chat/message-timeline";
import { promptNoticesAtom } from "@/stores/prompt-recovery";
import { useSubmitRecoverablePrompt } from "@/hooks/use-submit-recoverable-prompt";
import { StallNotice } from "@/components/chat/stall-notice";
import { SubagentPanel, useSessionCliDelegations, useSessionSubagents } from "@/components/chat/subagent-panel";
import { CheckpointDrawer } from "@/components/chat/checkpoint-drawer";
import { RewindConfirmDialog, useRewindConfirmDialog } from "@/components/chat/rewind-confirm-dialog";
import { PreviewRail } from "@/components/chat/preview-rail/preview-rail";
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
import { activeCliDelegationCount, clearFinishedCliDelegationsAtom } from "@/stores/cli-delegations";
import { activeSubagentCount, clearFinishedSubagentsAtom } from "@/stores/subagents";
import { ConversationWidthControl } from "@/components/chat/conversation-width-control";
import {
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
    execSlashCommand,
    undoSessionTurns,
    regenerateSessionMessage,
  } = gateway;
  const { data: modelOptionsCache } = useModelOptions();
  const activeProfile = useActiveProfileName();
  const preview = useSessionPreviewPanel(activeProfile, resolvePersistentSessionId(urlTaskId));
  const [pickedModel, setPickedModel] = useState<{ sessionId: string; selection: ComposerModelSelection } | null>(null);
  const selectedModel = useMemo(() => {
    if (!taskId) return null;
    return pickedModel?.sessionId === taskId ? pickedModel.selection : readSessionModelOverride(taskId);
  }, [pickedModel, taskId]);
  // 思考强度是每个对话自己的：先看刚在这个对话里选的，再看会话详情里存的，
  // 没单独设过的看全局配置。
  const [pickedEfforts, setPickedEffort] = useAtom(pickedEffortsAtom);
  const [sessionIdCopyState, setSessionIdCopyState] = useState<"idle" | "copied" | "error">("idle");
  const [sessionTitleOverrides, setSessionTitleOverrides] = useState(readSessionTitleOverrides);
  const [findOpen, setFindOpen] = useState(false);
  const [findFocusNonce, setFindFocusNonce] = useState(0);
  const sessionIdCopyTimer = useRef<number | null>(null);
  const recoverCompletedTurnFromStoredMessages = useSetAtom(recoverCompletedTurnFromStoredMessagesAtom);
  const appendNotice = useSetAtom(appendNoticeAtom);
  const openPendingMemoryDialog = useSetAtom(openPendingMemoryDialogAtom);

  // 这个对话属于哪个档案。第一次渲染时记录可能还没写进去，先用链接上的 ?profile=。
  // 同一个 id 可能在几个档案里（导入备份），运行时和续聊用的网关会话也按它挑。
  const recordedProfile = useSessionProfile(resolvePersistentSessionId(taskId) ?? taskId);
  const ownerProfile = routeProfile && urlTaskId === taskId ? routeProfile : recordedProfile;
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
  useEffect(() => {
    if (restSessionId && messagesData) {
      for (const notice of deliveryNotices) notice.observeHistory(restSessionId, messagesData);
    }
  }, [deliveryNotices, restSessionId, messagesData]);
  const { data: sessionsData } = useSessions(50, 0, { profile: ownerProfile });
  const sessionData = session;
  const { agents } = useAgents();
  const sessionSummary = sessionsData?.sessions.find(
    (item) => item.id === restSessionId || item.id === taskId,
  );
  // 智能体的常驻对话：标题是 `Bot Chat`，或者名册登记的就是这个会话。
  const chatAgent = chatAgentOf(agents, {
    profile: ownerProfile,
    title: sessionData?.title ?? sessionSummary?.title,
    sessionIds: [restSessionId, taskId, sessionData?.id, sessionSummary?.id],
  });
  const chatAgentAvatarUrl = useAgentAvatarUrl(chatAgent);
  const assistantIdentity = useMemo<AssistantIdentity | null>(
    () => (chatAgent
      ? { name: chatAgent.label, avatarUrl: chatAgentAvatarUrl, profile: chatAgent.name, handle: chatAgent.handle }
      : null),
    [chatAgent, chatAgentAvatarUrl],
  );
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
  const recordedModel = useMemo(() => storedSessionModel(sessionData), [sessionData]);
  const { model: contextSelection, confirm, status } = useSessionModelConfirmation({
    profile: ownerProfile, sessionId: restSessionId, detail: recordedModel, selected: selectedModel,
    history: historyModel, usage: sessionUsage, refresh: refreshUsage,
  });
  const model = contextSelection?.model;
  const unresolvedModelStatus = status ?? (sessionQuery.isError ? "failed"
    : sessionData || !restSessionId ? "unrecorded" : "loading");
  const copyableSessionId = sessionData?.id ?? sessionSummary?.id ?? restSessionId ?? taskId ?? "";

  // Only Core can establish the directory used by this conversation's tools.
  const storedSession = sessionData ?? sessionSummary;
  const backendWorkspace = storedSession?.cwd?.trim() || "";
  const storedSessionId = storedSession?.id;
  // 文件夹被挪走后，内核续聊时会把对话的 cwd 换成上级目录写回库里（见 healedWorkspaceOrigin）。
  // 内核的 cwd 是本地记录路径的上级、且本地记的文件夹确实不存在时：仍按原文件夹显示并提示失效，
  // 也不把对话改记到上级目录，免得它从原项目里消失。其余情况以内核为准。
  const [workspaceRecordVersion, setWorkspaceRecordVersion] = useState(0);
  useEffect(() => subscribeWorkspaceChanges(() => setWorkspaceRecordVersion((version) => version + 1)), []);
  const recordedWorkspace = useMemo(
    () => resolveSessionWorkspace(null, [storedSessionId, restSessionId, taskId]),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 本地记录变了要重读
    [restSessionId, storedSessionId, taskId, workspaceRecordVersion],
  );
  const driftedFrom = healedWorkspaceOrigin(recordedWorkspace, backendWorkspace);
  const driftedFromStatus = useFolderStatus(driftedFrom, ownerProfile);
  const sessionWorkspace = driftedFrom && driftedFromStatus === "missing" ? driftedFrom : backendWorkspace;
  useEffect(() => {
    // The Projects view indexes sessions by their confirmed workspace.
    if (!storedSessionId || !backendWorkspace) return;
    if (driftedFrom && driftedFromStatus !== "ok") return;
    rememberSessionWorkspace(storedSessionId, backendWorkspace);
  }, [backendWorkspace, driftedFrom, driftedFromStatus, storedSessionId]);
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
  const composerDraftKey = useMemo(
    () => composerDraftStorageKey({
      kind: "session",
      sessionId: restSessionId ?? taskId,
      profile: ownerProfile,
    }),
    [ownerProfile, restSessionId, taskId],
  );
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

  const openFindBar = useCallback(() => {
    setFindOpen(true);
    setFindFocusNonce((nonce) => nonce + 1);
  }, []);

  useEffect(() => {
    setFindOpen(false);
  }, [taskId]);

  useEffect(() => {
    return registerGlobalShortcut({
      id: "detail.preview-and-find",
      priority: 50,
      handler: (event) => {
        if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "b") {
          event.preventDefault();
          preview.toggle();
          return true;
        }
        if (isOpenFindShortcut(event)) {
          event.preventDefault();
          openFindBar();
          return true;
        }
      },
    });
  }, [openFindBar, preview.toggle]);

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
      // 只用这个档案那一份的网关会话：同一个 id 在别的档案里的那份可能也连着。
      const attachedId = resolveGatewaySessionId(restSessionId, (id) => gatewaySessionMatchesProfile(id, ownerProfile));
      if (!attachedId || !isGatewaySessionAttached(attachedId)) return await resumeSession(restSessionId, ownerProfile);
      return attachedId;
    }
    return activeMappedGatewaySessionId ?? taskId;
  }, [activeMappedGatewaySessionId, ownerProfile, restSessionId, resumeSession, taskId]);

  const connectForPrompt = useCallback(() => confirm(ensureGatewaySession), [confirm, ensureGatewaySession]);

  const sessionYolo = useSessionYolo({
    runtimeSessionId,
    runtimeSessionYolo: runtime.sessionYolo,
    ownerProfile,
    config,
    ensureGatewaySession,
    gateway,
  });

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

  const chatMessages = useMemo(() => {
    const canonical = mergeHermesUIMessages(
      storedMessages,
      isLiveSession ? runtime.messages : [],
    );
    return hermesUIMessagesToChatMessages(canonical);
  }, [
    isLiveSession,
    runtime.messages,
    storedMessages,
  ]);

  const commandsCatalog = useCommandsCatalog({
    sessionId: runtimeSessionId ?? undefined,
    cwd: effectiveWorkspace || undefined,
    profile: ownerProfile,
    skillsAvailable: true,
    includeSessionCommands: true,
  });
  const isGitRepo = useWorkspaceGitStatus(effectiveWorkspace);
  const [composerPrefill, setComposerPrefill] = useState<ComposerPrefillState>({ text: "", nonce: 0 });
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
  const checkpoints = useCheckpointDrawerState({
    taskId,
    ownerProfile,
    ensureGatewaySession,
  });
  const messageActions = useMessageActions({
    taskId,
    restSessionId,
    ownerProfile,
    sessionSummary: storedSession,
    workspacePath: effectiveWorkspace,
    messages: chatMessages,
    gateway,
    ensureGatewaySession,
    onPrefillComposer: prefillComposerText,
    onBeforeMutate: () => setFindOpen(false),
    confirmRewind: rewindDialog.ask,
  });
  const onStopRef = useRef<() => Promise<void>>(async () => {});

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

  const submitPayload = useCallback(async (
    payload: ComposerSubmitPayload,
    updateAttachment: ComposerSubmitControls["updateAttachment"] = () => {},
    delivery: { queued?: boolean; stoppedTurn?: Promise<StopOutcome> } = {},
  ) => {
    if (!taskId) return;
    await submitRecoverable({
      kind: "existing", sessionId: taskId, persistentId: restSessionId, connect: connectForPrompt, ...delivery,
    }, {
      ...payload,
      workspacePath: (sessionWorkspaceMissing ? "" : sessionWorkspace) || undefined,
    }, { updateAttachment });
  }, [connectForPrompt, restSessionId, sessionWorkspace, sessionWorkspaceMissing, submitRecoverable, taskId]);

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
    // 常驻对话只有一个：/new、/reset 改成压缩上下文，不另开新对话（和官方桌面端一致）。
    if (builtin?.name === "compress" || (chatAgent && isFreshStartCommand(payload.text))) {
      const sessionId = await ensureGatewaySession();
      void runManualCompress(sessionId, builtin?.arg ?? "");
      return;
    }
    const slashExec = parseSlashExecution(payload.text, commandsCatalog.commands);
    if (slashExec) {
      if (slashExec.mode === "client") {
        if (slashExec.action === "new") {
          navigate("/");
          return;
        }
        if (slashExec.action === "history") {
          navigate("/history");
          return;
        }
        if (slashExec.action === "stop") {
          await onStopRef.current();
          return;
        }
        if (slashExec.action === "memory_pending") {
          openPendingMemoryDialog(ownerProfile);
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
          const turns = /^\d+$/.test(slashExec.arg) ? Math.max(1, Number(slashExec.arg)) : 1;
          const sessionId = await ensureGatewaySession();
          try {
            const result = await undoSessionTurns(sessionId, { turns, intent: "undo" });
            if (result.text?.trim()) prefillComposerText(result.text.trim());
            checkpoints.reportUndoResult(sessionId, result, turns);
          } catch (error) {
            appendNotice({
              sessionId,
              text: `撤回失败：${error instanceof Error ? error.message : String(error)}`,
              level: "error",
            });
          }
          return;
        }
        if (slashExec.action === "retry") {
          const sessionId = await ensureGatewaySession();
          try {
            await regenerateSessionMessage(sessionId);
          } catch (error) {
            appendNotice({
              sessionId,
              text: `重新生成失败：${error instanceof Error ? error.message : String(error)}`,
              level: "error",
            });
          }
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
          const text = [result.output, result.display, result.notice, result.warning]
            .map((part) => (typeof part === "string" ? part.trim() : ""))
            .filter(Boolean)
            .join("\n\n");
          appendNotice({
            sessionId,
            text: text || `已执行 ${slashExec.command}。`,
            level: result.warning && !result.output ? "warning" : "system",
          });
        } catch (error) {
          appendNotice({
            sessionId,
            text: isMethodUnsupportedError(error)
              ? `当前内核暂不支持执行 ${slashExec.command}。`
              : `执行 ${slashExec.command} 失败：${error instanceof Error ? error.message : String(error)}`,
            level: isMethodUnsupportedError(error) ? "info" : "error",
          });
        }
        return;
      }
    }
    // Queue before releasing the tool: the turn can settle as soon as the
    // gateway processes the skip, and that transition drains the queue.
    if (runtimeIsBusy) {
      const { deliveryMode, ...queued } = payload;
      const entry = enqueueQueuedPrompt(queueKey, { ...queued, ownerProfile }, Date.now());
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
  }, [
    appendNotice,
    chatAgent,
    chatMessages,
    checkpoints,
    commandsCatalog.commands,
    ensureGatewaySession,
    execSlashCommand,
    messageActions,
    navigate,
    openPendingMemoryDialog,
    ownerProfile,
    pendingClarification,
    prefillComposerText,
    queueKey,
    regenerateSessionMessage,
    removeClarification,
    runManualCompress,
    runtimeIsBusy,
    runtimeSessionId,
    stop,
    submitPayload,
    taskId,
    undoSessionTurns,
  ]);

  // 错误卡上的「重试」：把这一轮的提问原样再发一次（附件不重发）。
  const retryLastPrompt = useCallback(() => {
    const lastUser = [...chatMessages].reverse().find((message) => message.role === "user" && message.text?.trim());
    if (!lastUser?.text) return;
    void onSend({ text: lastUser.text, attachments: [] }, { updateAttachment: () => {} });
  }, [chatMessages, onSend]);

  // ---- Send queue (drain on settle, send-now / edit / delete) --------------
  const queuedPrompts = useQueuedPrompts(queueKey);
  const drainingRef = useRef(false);
  const normalCompletions = runtime.normalCompletionCount ?? 0;
  const previousTurnRef = useRef({ queueKey, taskId, busy: runtimeIsBusy, normalCompletions });
  const userInterruptedRef = useRef(false);

  const drainEntry = useCallback(async (entry: QueuedPromptEntry, onAccepted?: () => void) => {
    if (!taskId || !queueKey || drainingRef.current) return;
    // Guard against cross-profile auto-drain when equal session IDs exist in multiple profiles.
    if (entry.ownerProfile && entry.ownerProfile !== ownerProfile) return;
    drainingRef.current = true;
    try {
      await submitPayload({
        ...entry,
        skillCommandNames: entry.skillCommandNames ?? enabledSkills.map((skill) => skill.name),
      }, undefined, { queued: true });
      onAccepted?.();
      removeQueuedPrompt(queueKey, entry.id);
    } catch (error) {
      console.error("Failed to drain queued prompt:", error);
    } finally {
      drainingRef.current = false;
    }
  }, [enabledSkills, ownerProfile, queueKey, submitPayload, taskId]);

  // Auto-drain the next queued prompt when the agent settles (busy → idle),
  // unless an explicit Stop just interrupted the turn.
  useEffect(() => {
    const previous = previousTurnRef.current;
    previousTurnRef.current = { queueKey, taskId, busy: runtimeIsBusy, normalCompletions };
    if (previous.queueKey !== queueKey || previous.taskId !== taskId) {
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
  }, [drainEntry, normalCompletions, queueKey, queuedPrompts, runtimeIsBusy, taskId]);

  // 「立即发送」：空闲时照旧直接发送；回复进行中则把纯文字消息即时送达
  // agent（session.redirect，Claude Desktop 式 steering）。没送达（回合恰好
  // 结束、旧内核不支持）就留在队列里，回复结束后照常自动发送。
  const [steeringQueuedId, setSteeringQueuedId] = useState<string | null>(null);
  const [steerNotice, setSteerNotice] = useState<string | undefined>(undefined);
  const steerQueuedEntry = useCallback((entry: QueuedPromptEntry) => {
    if (!taskId || !queueKey || !canSteerQueuedEntry(entry) || steeringQueuedId) return;
    if (entry.ownerProfile && entry.ownerProfile !== ownerProfile) return;
    setSteerNotice(undefined);
    setSteeringQueuedId(entry.id);
    void redirectSession(runtimeSessionId ?? taskId, entry.text)
      .then((status) => {
        if (status === "rejected") {
          setSteerNotice("这条消息没能立即送达，会在这次回复结束后自动发送。");
          return;
        }
        removeQueuedPrompt(queueKey, entry.id);
        timelineRef.current?.();
      })
      .finally(() => setSteeringQueuedId(null));
  }, [ownerProfile, queueKey, redirectSession, runtimeSessionId, steeringQueuedId, taskId]);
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
  }, [queueKey, taskId]);

  const onQueueEdit = useCallback((entry: QueuedPromptEntry) => {
    setComposerPrefill((prefill) => ({
      text: entry.text,
      attachments: entry.attachments,
      nonce: prefill.nonce + 1,
      sessionId: taskId,
    }));
    removeQueuedPrompt(queueKey, entry.id);
  }, [queueKey, taskId]);

  const onQueueDelete = useCallback((id: string) => {
    removeQueuedPrompt(queueKey, id);
  }, [queueKey]);

  const handleCloseFind = useCallback(() => setFindOpen(false), []);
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
    () => (isOtherProfile ? getModelOptions(undefined, ownerProfile) : getModelOptions()),
    [getModelOptions, isOtherProfile, ownerProfile],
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
  const sessionReasoningEffort = useMemo(() => reasoningEffortFromSession(session), [session]);
  const reasoningEffort = pickedEfforts[runtimeSessionId ?? ""] ?? pickedEfforts[taskId ?? ""]
    ?? sessionReasoningEffort ?? configReasoningEffort;

  const onReasoningEffortSelect = useCallback(async (effort: ReasoningEffort) => {
    setPickedEffort([runtimeSessionId, taskId], effort);
    try {
      const gatewaySessionId = await ensureGatewaySession();
      await setSessionReasoningEffort(gatewaySessionId, effort);
    } catch (error) {
      // 没设成功：退回显示这个对话实际用的档位。
      setPickedEffort([runtimeSessionId, taskId], null);
      console.error("设置思考强度失败：", error);
    }
  }, [ensureGatewaySession, runtimeSessionId, setPickedEffort, setSessionReasoningEffort, taskId]);

  const onStop = useCallback(async () => {
    const sessionId = runtimeSessionId ?? taskId;
    if (!sessionId || !runtimeIsBusy) return;
    // A deliberate Stop suppresses exactly one auto-drain so the queue doesn't
    // immediately re-fire the turn the user just halted.
    userInterruptedRef.current = true;
    await interruptSession(sessionId);
  }, [interruptSession, runtimeIsBusy, runtimeSessionId, taskId]);
  onStopRef.current = onStop;

  const title = chatAgent
    ? chatAgent.label
    : sessionData || sessionSummary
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
  const pendingSecret = runtime.pendingSecrets?.[0] ?? null;

  const composerTick = useComposerTimer(runtimeIsBusy, runtime.turnStartedAt);
  // Task-level stall watchdog: detects a turn wedged on a dead provider call
  // (the connection heartbeat can't — the gateway keeps answering pings).
  const stall = useStallWatchdog(runtime);

  const composerLoadingPlaceholder = runtimeIsBusy && runtime.turnStartedAt
    ? `${assistantIdentity?.name ?? assistantDisplayName} 思考中 · ${formatElapsedTimer(composerTick)}`
    : undefined;

  // 错误已经作为时间线里的错误卡出现，底部状态行不再重复一遍（P0-3）。
  const timelineStatus =
    (runtime.statusKind === "error" ? undefined : runtime.statusMessage) ||
    (runtimeIsBusy && chatMessages.length === 0 ? "正在处理，请稍候…" : undefined) ||
    historyLoadFailureStatus(messagesQuery.isError && !messagesData, messagesQuery.error, chatMessages.length);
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
        "--conversation-font-size": font.fontSize,
        "--conversation-line-height": font.lineHeight,
      } as CSSProperties;
    },
    [conversationFontSizeMode, conversationWidthMode],
  );

  const setActiveArtifact = useSetAtom(activeArtifactSelectionAtom);
  const openChatArtifact = useCallback((selection: ActiveArtifactSelection) => {
    setActiveArtifact(selection);
    preview.select("artifacts");
  }, [preview, setActiveArtifact]);
  const artifactChatContextValue = useMemo<ArtifactChatContextValue>(
    () => ({
      sessionId: restSessionId ?? taskId ?? undefined,
      sessionTitle: title,
      openArtifact: openChatArtifact,
    }),
    [openChatArtifact, restSessionId, taskId, title],
  );

  const isMac = detectHostOS() === "macos";

  const topBarPrefix = chatAgent
    ? `常驻对话 · @${chatAgent.handle}`
    : isOtherProfile
      ? `档案 ${ownerProfile}`
      : "";
  const topBarSub = topBarPrefix || model ? (
    <span className={s.topBarSub}>
      {topBarPrefix ? <span>{topBarPrefix}</span> : null}
      {topBarPrefix && model ? <span aria-hidden="true">·</span> : null}
      {model ? (
        <span className={s.topBarModelBadge} title={`当前模型 ${model}`}>
          <ModelBrandIcon
            model={model}
            provider={contextSelection?.provider}
            size={16}
            className={s.topBarModelIcon}
            aria-hidden="true"
          />
          <span className={s.topBarModelName}>{model}</span>
        </span>
      ) : null}
    </span>
  ) : undefined;

  return (
    <div className={s.page} data-conversation-width={conversationWidthMode} style={pageStyle}>
      <TopBar
        title={title}
        sub={topBarSub}
        right={
          <>
            <SessionYoloToggle
              sessionYolo={sessionYolo.sessionYolo}
              globalYolo={sessionYolo.globalYolo}
              busy={sessionYolo.busy}
              unsupported={sessionYolo.unsupported}
              onToggle={(next) => void sessionYolo.toggle(next)}
              onOpenGlobalSettings={() => navigate("/common#approval-mode")}
            />
            <ConversationWidthControl
              value={conversationWidthMode}
              onChange={setConversationWidthMode}
            />
            <TopBarActionButton
              onClick={openFindBar}
              data-active={findOpen ? "true" : undefined}
              title={isMac ? "查找对话内容（⌘F）" : "查找对话内容（Ctrl+F）"}
              aria-label="查找对话内容"
              aria-pressed={findOpen}
            >
              <ChatSearchIcon size={12} aria-hidden="true" />
            </TopBarActionButton>
            <TopBarActionButton
              onClick={checkpoints.toggle}
              data-active={checkpoints.isOpen ? "true" : undefined}
              title="文件检查点"
              aria-label="文件检查点"
              aria-pressed={checkpoints.isOpen}
              data-testid="topbar-checkpoints-btn"
            >
              <SysClockIcon size={12} aria-hidden="true" />
            </TopBarActionButton>
            {copyableSessionId ? (
              <TopBarActionButton
                onClick={copySessionId}
                title={`复制会话 ID：${copyableSessionId}`}
                aria-label={`复制会话 ID ${copyableSessionId}`}
              >
                {sessionIdCopyState === "copied" ? (
                  <CtrlCheckIcon size={12} aria-hidden="true" />
                ) : (
                  <ChatCopyIcon size={12} aria-hidden="true" />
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
              <NavAgentIcon size={12} aria-hidden="true" />
              <span>子 Agent</span>
              {subagentTotal > 0 ? (
                <span className={s.subagentBadge} data-active={subagentActive > 0 ? "true" : undefined}>
                  {subagentActive > 0 ? subagentActive : subagentTotal}
                </span>
              ) : null}
            </TopBarActionButton>
            <TopBarActionButton
              onClick={preview.toggle}
              data-active={preview.panel ? "true" : undefined}
              title={isMac ? "预览面板（⌘B）" : "预览面板（Ctrl+B）"}
              aria-label="预览面板"
              aria-pressed={Boolean(preview.panel)}
            >
              <ChatPreviewRailIcon size={12} aria-hidden="true" />
              <span>预览</span>
            </TopBarActionButton>
            <TopBarActions />
          </>
        }
      />
      <div className={s.workArea}>
        <div className={s.chatColumn}>
          {chatAgent ? <BotChatNote label={chatAgent.label} /> : null}
          {/* 常驻对话里助手的名字和头像换成这个智能体的。
              key={taskId}：切会话强制重挂载时间线。layout effect 在首帧绘制前就
              把滚动定位到底部，避免新会话内容先以上一个会话的滚动位置绘制、再
              在 650ms 的滚动校正窗口里反复跳动（用户感知为"闪烁两下"）。 */}
          <AssistantIdentityContext.Provider value={assistantIdentity}>
            <ArtifactChatContext.Provider value={artifactChatContextValue}>
              <MessageTimeline
              jumpRef={timelineRef}
              key={`${ownerProfile}:${taskId ?? ""}`}
              messages={chatMessages}
              deliveryNotices={deliveryNotices}
              loading={isLoading && runtime.messages.length === 0}
              statusMessage={timelineStatus}
              pendingApproval={
                pendingApproval || pendingClarification || pendingSecret ? <>
                  {pendingApproval && <ApprovalCard approval={pendingApproval} profile={ownerProfile} />}
                  {pendingSecret && <SecretPromptDialog key={pendingSecret.requestId} request={pendingSecret} />}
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
              findOpen={findOpen}
              findFocusNonce={findFocusNonce}
              onCloseFind={handleCloseFind}
              messageActions={timelineMessageActions}
            />
            </ArtifactChatContext.Provider>
          </AssistantIdentityContext.Provider>
          <div className={s.composerArea}>
            <SessionYoloBanner
              sessionYolo={sessionYolo.sessionYolo}
              globalYolo={sessionYolo.globalYolo}
              busy={sessionYolo.busy}
              notice={sessionYolo.notice}
              onTurnOff={() => void sessionYolo.toggle(false)}
              onDismissNotice={sessionYolo.dismissNotice}
            />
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
              sessionWorkspaceMissing={sessionWorkspaceMissing}
              onChangeSessionWorkspace={restSessionId || runtimeSessionId ? onChangeSessionWorkspace : undefined}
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
                initialOptions: isOtherProfile ? null : modelOptionsCache ?? null,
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
              slashCatalog={{
                commands: commandsCatalog.commands,
                loading: commandsCatalog.loading,
              }}
              mentionPicker={{
                completePath: (word, cwd) =>
                  completePath(word, {
                    sessionId: runtimeSessionId ?? undefined,
                    cwd: cwd || effectiveWorkspace || undefined,
                  }),
                sessions: sessionsData?.sessions,
                profile: activeProfile,
                agents: mentionAgents,
                isGitRepo,
                listWorkspaceEntries: listWorkspaceFsEntries,
                disabled: runtimeIsBusy,
              }}
              contextUsage={contextUsage}
              contextInspector={contextInspector}
            />
          </div>
        </div>
        {preview.panel && taskId ? (
          <PreviewRail
            sessionId={taskId}
            workspaceRoot={effectiveWorkspace}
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

        <CheckpointDrawer
          open={checkpoints.isOpen}
          ensureGatewaySession={ensureGatewaySession}
          ownerProfile={ownerProfile}
          messages={chatMessages}
          busy={runtimeIsBusy}
          initialTargetHash={checkpoints.targetHash}
          highlightFiles={checkpoints.highlightFiles}
          onClose={checkpoints.close}
          onHistoryRewound={checkpoints.handleHistoryRewound}
        />
        <RewindConfirmDialog
          {...rewindDialog.dialogProps}
          ensureGatewaySession={ensureGatewaySession}
          ownerProfile={ownerProfile}
          onOpenCheckpoints={checkpoints.open}
        />
      </div>
    </div>
  );
}

/* ── Approval Dialog ──────────────────────────────────────────────────── */

function ClarificationOptions({ options, multiple, chosen, disabled, name, onChange }: {
  options: string[];
  multiple: boolean;
  chosen: string[];
  disabled: boolean;
  name: string;
  onChange: (chosen: string[]) => void;
}) {
  const toggle = (option: string, checked: boolean) => {
    if (!multiple) onChange([option]);
    else onChange(checked ? [...chosen, option] : chosen.filter((item) => item !== option));
  };
  return (
    <div className={s.clarificationChoices}>
      {options.map((option) => (
        <label key={option}>
          <input
            type={multiple ? "checkbox" : "radio"}
            name={name}
            checked={chosen.includes(option)}
            disabled={disabled}
            onChange={(event) => toggle(option, event.target.checked)}
          />
          {clarifyChoiceLabel(option)}
        </label>
      ))}
    </div>
  );
}

/** 手写的回答优先；多选交 JSON 数组，单选交选项原文。什么都没填时返回 null。 */
function clarificationAnswer(typed: string, chosen: string[], multiple: boolean): string | null {
  const written = typed.trim();
  if (written) return written;
  if (chosen.length === 0) return null;
  return multiple ? JSON.stringify(chosen) : chosen[0];
}

/** 送出一个回答，返回这组提问是否还有没答的题；单题（没有 qid）总是 false。 */
async function sendClarificationAnswer(request: PendingClarification, answer: string, qid?: string): Promise<boolean> {
  const params = { session_id: request.sessionId, request_id: request.requestId, answer };
  const reply = await getGatewayClient().request<{ remaining?: unknown } | null>(
    "clarify.respond",
    qid === undefined ? params : { ...params, question_id: qid },
  );
  return qid !== undefined && Array.isArray(reply?.remaining) && reply.remaining.length > 0;
}

function ClarificationDialog({ request }: { request: PendingClarification }) {
  const closeCard = useSetAtom(removeClarificationAtom);
  const saveAnswer = useSetAtom(answerClarificationQuestionAtom);
  const [chosen, setChosen] = useState<string[]>([]);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");

  const step = nextClarificationIndex(request);
  const batchItem = request.questions?.[step];
  const current = batchItem ?? request;
  const total = request.questions?.length ?? 0;
  const progress = batchItem && total > 1 ? `（第 ${step + 1}/${total} 题）` : "";
  const answer = clarificationAnswer(typed, chosen, current.multiSelect);

  const submitAnswer = async () => {
    if (busy || answer === null) return;
    setBusy(true);
    setFailure("");
    try {
      const hasMore = await sendClarificationAnswer(request, answer, batchItem?.qid);
      if (hasMore && batchItem) {
        saveAnswer({ sessionId: request.sessionId, requestId: request.requestId, qid: batchItem.qid, answer });
        setChosen([]);
        setTyped("");
      } else {
        closeCard(request);
      }
    } catch (cause) {
      setFailure(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className={s.approvalCard}
      aria-label="补充信息"
      onSubmit={(event) => {
        event.preventDefault();
        void submitAnswer();
      }}
    >
      <div className={s.approvalHeader}>{current.question}{progress}</div>
      <ClarificationOptions
        options={current.choices}
        multiple={current.multiSelect}
        chosen={chosen}
        disabled={busy}
        name={request.requestId}
        onChange={setChosen}
      />
      <textarea
        className={s.clarificationInput}
        aria-label="补充回答"
        placeholder="也可以输入自己的回答"
        value={typed}
        onChange={(event) => setTyped(event.target.value)}
        disabled={busy}
      />
      {failure && <div className={s.approvalError}>发送失败：{failure}</div>}
      <div className={s.approvalActions}>
        <button className={s.approvalApprove} type="submit" disabled={busy || answer === null}>
          {busy ? "发送中…" : "提交回答"}
        </button>
      </div>
    </form>
  );
}

// sudo 密码 / 密钥输入。旧内核走 sudo.respond {password} / secret.respond {value}，
// 新内核由 GatewayClient 按 request_id 改成服务端请求的 response 帧。空字符串 = 跳过。
function SecretPromptDialog({ request }: { request: PendingSecretPrompt }) {
  const remove = useSetAtom(removeSecretPromptAtom);
  const [value, setValue] = useState("");
  const [sending, setSending] = useState<"submit" | "skip" | null>(null);
  const [error, setError] = useState("");
  const isSudo = request.kind === "sudo";
  const respond = async (answer: string, action: "submit" | "skip") => {
    if (sending) return;
    setSending(action);
    setError("");
    try {
      await getGatewayClient().request(isSudo ? "sudo.respond" : "secret.respond", {
        request_id: request.requestId,
        ...(isSudo ? { password: answer } : { value: answer }),
      });
      setValue("");
      remove(request);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSending(null);
    }
  };
  const title = isSudo ? "需要 sudo 密码" : `需要填写 ${request.envVar || "密钥"}`;
  return (
    <form className={s.approvalCard} aria-label={title} onSubmit={(event) => { event.preventDefault(); if (value) void respond(value, "submit"); }}>
      <div className={s.approvalHeader}>🔒 {title}</div>
      {isSudo && request.command && <div className={s.approvalCommand}>{request.command}</div>}
      {!isSudo && request.prompt && <div className={s.approvalReason}>{request.prompt}</div>}
      <input
        className={s.clarificationInput}
        style={{ minHeight: 0 }}
        type="password"
        autoComplete="off"
        aria-label={isSudo ? "sudo 密码" : "密钥"}
        placeholder={isSudo ? "输入本机登录密码，只用于这条命令" : "粘贴后提交，会写入当前档案的 .env"}
        value={value}
        onChange={(event) => setValue(event.target.value)}
        disabled={sending !== null}
        autoFocus
      />
      {error && <div className={s.approvalError}>发送失败：{error}</div>}
      <div className={s.approvalActions}>
        <button className={s.approvalApprove} type="submit" disabled={sending !== null || !value}>
          {sending === "submit" ? "发送中…" : "提交"}
        </button>
        <button className={s.approvalDeny} type="button" onClick={() => void respond("", "skip")} disabled={sending !== null}>
          {sending === "skip" ? "发送中…" : "跳过"}
        </button>
      </div>
    </form>
  );
}

// #739：历史消息接口失败（如后端 500）时，之前会退化成「还没有消息」空态，
// 用户以为对话被清空。这里给出明确提示；记录本身仍在后端，修好或重试后可再打开。
export function historyLoadFailureStatus(
  failed: boolean,
  error: unknown,
  renderedCount: number,
): string | undefined {
  if (!failed || renderedCount > 0) return undefined;
  const reason = error instanceof Error && error.message ? `（${error.message}）` : "";
  return `历史消息加载失败${reason}。对话记录没有被删除，请稍后重新打开这个对话，或到「高级 → 日志」查看原因。`;
}
