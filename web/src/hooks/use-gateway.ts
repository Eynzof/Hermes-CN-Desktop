import { useCallback, useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useAtomValue, useSetAtom, useStore } from "jotai";
import {
  ConfigSetResult,
  type PromptSubmitParams,
  SessionBranchResult,
  SessionCreateResult,
  SessionEditResult,
  SessionRegenerateResult,
  SessionUndoResult,
  SessionYoloConfigResult,
  type SessionSwarmMode,
  type SessionSwarmModeConfigResult,
  type MessagesResponse,
} from "@hermes/protocol";
import { messagesResponseToHermesUIMessages } from "@/components/chat/message-adapter";
import {
  getGatewayClient,
  type GatewayDispatchObserver,
} from "@/lib/gateway-client";
import { humanizeGatewayError, parseGatewayResult } from "@/lib/gateway-result";
import { recordFeatureUsed } from "@/lib/telemetry-features";
import {
  requestAttachFile,
  requestAttachImage,
  requestAttachImageBytes,
  requestCommandsCatalog,
  requestCompletePath,
  requestCompleteSlash,
  requestConfigSet,
  requestDetectDroppedPath,
  requestDispatchCommand,
  requestExecSlashCommand,
  requestGetSessionYolo,
  requestListProviderModels,
  requestModelOptions,
  requestProbeProvider,
  requestRedirectSession,
  requestRetryNowSession,
  requestSaveExpiredApprovalRule,
  requestSessionCompress,
  requestSessionTitle,
  requestSessionUsage,
  requestSetSessionModel,
  requestSetSessionSwarmMode,
  requestSetSessionYolo,
} from "@/lib/gateway-rpc";
import {
  requestRollbackDiff,
  requestRollbackList,
  requestRollbackRestore,
  requestRollbackSessionDiff,
} from "@/lib/rollback-rpc";
import {
  requestResilientBranch,
  requestResilientEdit,
  requestResilientRegenerate,
  requestResilientUndo,
  type ResilientBranchParams,
  type ResilientEditParams,
  type ResilientRegenerateParams,
  type ResilientUndoParams,
} from "@/lib/session-rewind-rpc";
import {
  acquireGatewayRuntime,
  attachedSession as findAttachedSession,
  activeSessionNeedsResync,
  ensureGatewayRuntime,
  resumeMountedSession,
  reattachActiveSessionAfterReconnect,
  resyncActiveSessionAfterHidden,
  settleTurnEndedWhileDetached,
} from "@/lib/gateway-runtime";
import { invalidateModelOptionsCache } from "@/lib/model-options-cache";
import { buildGatewayModelConfigValue } from "@/lib/provider-id";
import { pickedEffortsAtom, type ReasoningEffort } from "@/lib/reasoning-effort";
import { extractRouteFromSessionPayload } from "@/lib/session-route";
import {
  recordRouteFromConfigSetResult,
  recordSessionRouteAtom,
} from "@/stores/session-route";
import {
  branchRuntimeMessages,
  sessionBranchCreateParams,
  type SessionBranchMessage,
} from "@/lib/session-branch";
import { sessionCreateParams } from "@/lib/session-create";
import {
  detachGatewaySession,
  rememberSessionAlias,
  rememberSessionMapping,
  sessionAttachment,
  resolveGatewaySessionId,
  resolvePersistentSessionId,
} from "@/lib/session-map";
import { rememberSessionProfiles, sessionProfileOf, wireProfile } from "@/lib/session-profile";
import { invalidateSessionListQueries } from "@/lib/session-query-sync";
import { recordTipRedirect } from "@/lib/session-tip-redirect";
import { mirrorSessionWorkspaceMapping } from "@/lib/workspaces";
import {
  activeGwStreamStatusAtom,
  appendSteerAtom,
  bindPromptReceiptAtom,
  chatRuntimeBySessionAtom,
  createEmptyChatRuntime,
  ensureChatSessionAtom,
  gwConnectionAtom,
  gwSessionIdAtom,
  markSessionInterruptedAtom,
  resetChatSessionAtom,
  setSessionErrorAtom,
  setSessionSwarmModeAtom,
  setSessionYoloAtom,
  startPromptAtom,
  type ImageEntry,
  type PromptReceipt,
} from "@/stores/chat";
import { beginStoppingTurnAtom, stoppingTurnsAtom } from "@/stores/stopping-turn";
import { activeProfileAtom, sessionTipRedirectAtom } from "@/stores/ui";

const trackedSessionCompress: typeof requestSessionCompress = (...args) => {
  recordFeatureUsed("model_context");
  return requestSessionCompress(...args);
};

const trackedExecSlashCommand: typeof requestExecSlashCommand = (...args) => {
  recordFeatureUsed("chat_slash_cmd");
  return requestExecSlashCommand(...args);
};

const trackedProbeProvider: typeof requestProbeProvider = (...args) => {
  recordFeatureUsed("model_speed_test");
  return requestProbeProvider(...args);
};

export {
  activeSessionNeedsResync,
  reattachActiveSessionAfterReconnect,
  resyncActiveSessionAfterHidden,
  settleTurnEndedWhileDetached,
};

/** 网页端可能走不带加密的局域网地址，那里没有 randomUUID。 */
const newClientMessageId = () =>
  typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `cm-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;

function errorMessage(error: unknown): string {
  return humanizeGatewayError(error);
}

function errorMessageFromUnknown(error: unknown): string {
  return humanizeGatewayError(error);
}

async function rememberPersistentSessionKey(gatewaySessionId: string) {
  try {
    const result = await requestSessionTitle(gatewaySessionId);
    if (result.session_key) {
      const owner = sessionProfileOf(gatewaySessionId);
      rememberSessionProfiles([[result.session_key, owner]]);
      rememberSessionAlias(gatewaySessionId, result.session_key);
      mirrorSessionWorkspaceMapping(gatewaySessionId, result.session_key, owner);
    }
  } catch {}
}

interface CreateSessionOptions {
  activate?: boolean;
  cwd?: string;
  /** 在哪个档案里新建；不传或等于当前档案时不带 `profile`，和以前一样。 */
  profile?: string | null;
  /** Composer model/provider to bake into session.create. */
  model?: string | null;
  provider?: string | null;
  /** Composer thinking-effort to bake into the session at create time. */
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
  profile?: string | null;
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
  // than the full chatRuntimeBySessionAtom map, so pure RPC callers never
  // re-render at 60 FPS on streaming deltas.
  const streamStatus = useAtomValue(activeGwStreamStatusAtom);
  const setRuntimeBySession = useSetAtom(chatRuntimeBySessionAtom);
  const setGwSessionId = useSetAtom(gwSessionIdAtom);
  const ensureChatSession = useSetAtom(ensureChatSessionAtom);
  const resetChatSession = useSetAtom(resetChatSessionAtom);
  const markSessionInterrupted = useSetAtom(markSessionInterruptedAtom);
  const startPromptInStore = useSetAtom(startPromptAtom);
  const bindPromptReceipt = useSetAtom(bindPromptReceiptAtom);
  const setSessionError = useSetAtom(setSessionErrorAtom);
  const setSessionYoloInStore = useSetAtom(setSessionYoloAtom);
  const setSessionSwarmModeInStore = useSetAtom(setSessionSwarmModeAtom);
  const setSessionTipRedirect = useSetAtom(sessionTipRedirectAtom);
  const setPickedEffort = useSetAtom(pickedEffortsAtom);

  // Acquire a ref-counted lease on the app-level GatewayRuntimeController.
  // Deps intentionally omit `activeProfile` so profile switches never tear down
  // and recreate the singleton bridge.
  useEffect(() => acquireGatewayRuntime(store, queryClient), [queryClient, store]);

  const ensureSubscribed = useCallback(() => {
    ensureGatewayRuntime();
  }, []);

  const startPrompt = useCallback(
    (params: Parameters<typeof startPromptInStore>[0]) => {
      const persistentId = resolvePersistentSessionId(params.sessionId) ?? params.sessionId;
      const owner = params.ownerProfile ?? sessionAttachment(params.sessionId)?.owner ?? sessionProfileOf(params.sessionId) ?? store.get(activeProfileAtom);
      const history = queryClient.getQueryData<MessagesResponse>([
        "session-messages",
        owner,
        persistentId,
      ]);
      startPromptInStore({
        ...params,
        ownerProfile: owner,
        clientMessageId: params.clientMessageId ?? newClientMessageId(),
        historyBoundaryId: history
          ? messagesResponseToHermesUIMessages(history).at(-1)?.id ?? null
          : undefined,
      });
    },
    [queryClient, startPromptInStore, store],
  );

  const connect = useCallback(async () => {
    ensureSubscribed();
    await getGatewayClient().connect();
  }, [ensureSubscribed]);

  const adoptCreatedSession = useCallback(
    (sessionId: string) => {
      setGwSessionId(sessionId);
      resetChatSession(sessionId);
      void rememberPersistentSessionKey(sessionId);
      void invalidateSessionListQueries(queryClient);
    },
    [queryClient, resetChatSession, setGwSessionId],
  );

  const createSession = useCallback(
    async (options?: CreateSessionOptions): Promise<string> => {
      ensureSubscribed();
      const profile = wireProfile(options?.profile);
      const result = parseGatewayResult(
        SessionCreateResult,
        await getGatewayClient().request("session.create", {
          ...sessionCreateParams(options?.cwd, options?.reasoningEffort, {
            model: options?.model,
            provider: options?.provider,
          }),
          ...(profile ? { profile } : {}),
          ...(options?.title ? { title: options.title } : {}),
          ...(options?.hidden ? { hidden: true } : {}),
          ...(options?.followProfileConfig ? { follow_profile_config: true } : {}),
        }),
        "session.create",
      );
      const owner = options?.profile ?? profile ?? store.get(activeProfileAtom);
      if (profile) {
        rememberSessionProfiles([
          [result.session_id, profile],
          [result.stored_session_id, profile],
        ]);
      }
      rememberSessionMapping(result.session_id, result.stored_session_id ?? result.session_id, owner, result);
      const createdRoute = extractRouteFromSessionPayload(result);
      if (createdRoute) {
        store.set(recordSessionRouteAtom, {
          profile: owner,
          sessionIds: [result.session_id, result.stored_session_id],
          route: createdRoute.route,
          fromWireRouteView: createdRoute.fromWireRouteView,
          origin: "rpc_create",
        });
      }
      if (options?.activate !== false) {
        adoptCreatedSession(result.session_id);
      }
      return result.session_id;
    },
    [adoptCreatedSession, ensureSubscribed, store],
  );

  const createBranchSession = useCallback(
    async (options: CreateBranchSessionOptions): Promise<CreatedBranchSession> => {
      const parentSessionId = options.parentSessionId.trim();
      if (!parentSessionId) throw new Error("缺少待分叉的会话 ID");
      if (options.messages.length === 0) throw new Error("当前对话还没有内容，无法分叉");

      ensureSubscribed();
      const parentProfile = options.profile?.trim() || sessionProfileOf(parentSessionId);
      const owner = parentProfile || store.get(activeProfileAtom);
      const profile = wireProfile(parentProfile);
      const isCanonical = Boolean(getGatewayClient().isCanonicalGateway);
      let runtimeSessionId: string;
      let storedSessionId: string;
      if (isCanonical) {
        const branched = await requestResilientBranch(parentSessionId, {
          profile: parentProfile,
        });
        runtimeSessionId = branched.session_id;
        storedSessionId = branched.stored_session_id?.trim() || branched.session_id;
      } else {
        const result = parseGatewayResult(
          SessionCreateResult,
          await getGatewayClient().request("session.create", {
            ...sessionBranchCreateParams(parentSessionId, options.cwd, options.messages),
            ...(profile ? { profile } : {}),
          }),
          "session.create",
        );
        runtimeSessionId = result.session_id;
        storedSessionId = result.stored_session_id?.trim() || result.session_id;
      }
      rememberSessionProfiles([
        [runtimeSessionId, parentProfile],
        [storedSessionId, parentProfile],
      ]);

      rememberSessionMapping(runtimeSessionId, storedSessionId);
      setGwSessionId(runtimeSessionId);
      if (isCanonical) {
        resetChatSession(runtimeSessionId);
        void queryClient.invalidateQueries({ queryKey: ["session-messages", owner, storedSessionId] });
        void queryClient.invalidateQueries({ queryKey: ["session-messages", storedSessionId] });
        void invalidateSessionListQueries(queryClient);
      } else {
        setRuntimeBySession((state) => ({
          ...state,
          [runtimeSessionId]: {
            ...createEmptyChatRuntime(),
            messages: branchRuntimeMessages(options.messages, runtimeSessionId),
          },
        }));
      }

      return {
        runtimeSessionId,
        storedSessionId,
      };
    },
    [ensureSubscribed, queryClient, resetChatSession, setGwSessionId, setRuntimeBySession, store],
  );

  const closeSession = useCallback(
    async (sessionId: string, ownerProfile?: string | null) => {
      if (!sessionId) return;
      ensureSubscribed();
      const owner = ownerProfile?.trim() || sessionProfileOf(sessionId);
      const profile = wireProfile(owner);
      const attachment = sessionAttachment(sessionId);
      await getGatewayClient().request("session.close", {
        session_id: sessionId,
        ...(profile ? { profile } : {}),
      });
      if (sessionAttachment(sessionId) !== attachment || (owner && attachment?.owner && owner !== attachment.owner)) return;
      detachGatewaySession(sessionId, owner);
      // Read after the detach completes. Capturing gwSessionId here also
      // restarts Home's prewarm effect whenever a draft is adopted.
      if (store.get(gwSessionIdAtom) === sessionId) setGwSessionId(null);
      void invalidateSessionListQueries(queryClient);
    },
    [ensureSubscribed, queryClient, setGwSessionId, store],
  );

  const beginPrompt = useCallback(
    (sessionId: string, text: string, now?: number, images?: ImageEntry[], retry?: boolean, clientMessageId?: string, ownerProfile?: string, attachments?: import("@/lib/user-attachments").UserMessageAttachment[]) => {
      ensureSubscribed();
      ensureChatSession(sessionId);
      startPrompt({ sessionId, text, now, images, retry, clientMessageId, ownerProfile, attachments });
    },
    [ensureChatSession, ensureSubscribed, startPrompt],
  );

  const failPrompt = useCallback(
    (sessionId: string, error: unknown, since?: number) => {
      setSessionError({ sessionId, message: errorMessageFromUnknown(error), since });
    },
    [setSessionError],
  );

  const attachedSession = useCallback(
    (id: string, owner: string) => findAttachedSession(store, id, owner),
    [store],
  );

  const resumeSession = useCallback(
    async (persistentSessionId: string, ownerProfile?: string | null): Promise<string> => {
      ensureSubscribed();
      const owner = ownerProfile?.trim() || sessionProfileOf(persistentSessionId);
      const result = await resumeMountedSession(store, queryClient, persistentSessionId, owner);
      setSessionTipRedirect(prev => recordTipRedirect(prev, persistentSessionId, result.resumed));
      return result.session_id;
    },
    [ensureSubscribed, queryClient, setSessionTipRedirect, store],
  );

  const sendPrompt = useCallback(
    async (
      sessionId: string,
      text: string,
      options?: {
        displayText?: string;
        images?: string[];
        attachments?: Array<{ path: string; mime: string }>;
        displayImages?: ImageEntry[];
        displayAttachments?: import("@/lib/user-attachments").UserMessageAttachment[];
        skipOptimisticStart?: boolean;
        afterStop?: boolean;
        dispatch?: GatewayDispatchObserver;
        expectedRoute?: string;
        profile?: string | null;
        submissionId?: string;
        onReceipt?: (receipt: PromptReceipt) => void;
      },
    ) => {
      ensureSubscribed();
      ensureChatSession(sessionId);
      const stop = store.get(stoppingTurnsAtom)[sessionId];
      const outcome = stop ? await stop.done : undefined;
      if (outcome === "failed") throw new Error("没能停止上一条回复，请重新发送");
      if (!options?.skipOptimisticStart && outcome !== "timed-out") {
        startPrompt({
          sessionId,
          text: options?.displayText ?? text,
          clientMessageId: options?.submissionId,
          images: options?.displayImages,
          attachments: options?.displayAttachments,
        });
      }

      try {
        const clientMessageId =
          options?.submissionId?.trim() ||
          store
            .get(chatRuntimeBySessionAtom)
            [sessionId]?.messages.filter(
              (message) =>
                message.role === "assistant" &&
                message.status === "streaming" &&
                !message.metadata?.gatewayTurnId,
            )
            .at(-1)?.metadata?.clientMessageId;
        const ownerProfile = wireProfile(
          options?.profile?.trim() || sessionProfileOf(sessionId),
        );
        const gateway = getGatewayClient();
        // Always pass expectedRoute through to GatewayClient so it is never stripped
        // before runtime.describe completes (H192 P0-1). GatewayClient + canonical
        // adapter enforce route-guard-v1 or strip cleanly for confirmed legacy Core.
        const explicitAttachments =
          gateway.isCanonicalGateway &&
          !options?.images?.length &&
          Array.isArray(options?.attachments) &&
          options.attachments.length > 0
            ? options.attachments
            : undefined;
        const expectedRoute = options?.expectedRoute?.trim() || undefined;
        const params = {
          session_id: sessionId,
          text,
          ...(ownerProfile ? { profile: ownerProfile } : {}),
          ...(clientMessageId ? { client_message_id: clientMessageId } : {}),
          ...(stop || options?.afterStop ? { queued: true } : {}),
          ...(options?.images?.length ? { images: options.images } : {}),
          ...(explicitAttachments ? { attachments: explicitAttachments } : {}),
          ...(expectedRoute ? { expected_route: expectedRoute } : {}),
        } satisfies PromptSubmitParams;

        const receipt = await gateway.request<PromptReceipt>(
          "prompt.submit",
          params,
          options?.dispatch ? { dispatch: options.dispatch } : undefined,
        );
        if (receipt) options?.onReceipt?.(receipt);
        if (clientMessageId) bindPromptReceipt({ sessionId, clientMessageId, receipt: receipt ?? {} });
        if (receipt?.status === "terminal" && clientMessageId) {
          const rt = store.get(chatRuntimeBySessionAtom)[sessionId];
          const active = rt?.messages.find(m => m.id === rt.activeAssistantId);
          if (active?.metadata?.clientMessageId === clientMessageId) {
            void settleTurnEndedWhileDetached([sessionId], { store, queryClient });
          }
        }
        void rememberPersistentSessionKey(sessionId);
      } catch (error) {
        if (!options?.dispatch) setSessionError({ sessionId, message: errorMessage(error) });
        throw error;
      }
    },
    [bindPromptReceipt, ensureChatSession, ensureSubscribed, queryClient, setSessionError, startPrompt, store],
  );

  const branchLiveSession = useCallback(
    async (
      sessionId: string,
      opts?: ResilientBranchParams,
    ): Promise<SessionBranchResult> => {
      ensureSubscribed();
      const result = await requestResilientBranch(sessionId, opts);
      const owner = opts?.profile?.trim() || sessionProfileOf(sessionId);
      rememberSessionProfiles([
        [result.session_id, owner],
        [result.stored_session_id, owner],
      ]);
      rememberSessionMapping(result.session_id, result.stored_session_id);
      setGwSessionId(result.session_id);
      resetChatSession(result.session_id);
      const cacheOwner = owner || store.get(activeProfileAtom);
      void queryClient.invalidateQueries({ queryKey: ["session-messages", cacheOwner, result.stored_session_id] });
      void queryClient.invalidateQueries({ queryKey: ["session-messages", result.stored_session_id] });
      void invalidateSessionListQueries(queryClient);
      return result;
    },
    [ensureSubscribed, queryClient, resetChatSession, setGwSessionId, store],
  );

  const finishRewrite = useCallback(
    (sessionId: string, result: SessionEditResult | SessionRegenerateResult, text: string) => {
      const clientMessageId = result.client_message_id ?? newClientMessageId();
      // Early start/delta/complete may have won the race with the RPC receipt.
      const early = store.get(chatRuntimeBySessionAtom)[sessionId]?.messages.some(m =>
        m.role === "assistant" && ((result.admission_id && result.admission_id === m.metadata?.admissionId) ||
          (result.turn_id && result.turn_id === m.metadata?.gatewayTurnId) ||
          m.metadata?.clientMessageId === clientMessageId));
      if (!early) resetChatSession(sessionId);
      if (!early && result.status !== "terminal") {
        startPrompt({ sessionId, text, clientMessageId });
        bindPromptReceipt({ sessionId, clientMessageId, receipt: result });
      }
      void queryClient.invalidateQueries({ queryKey: ["session-messages"] });
      void invalidateSessionListQueries(queryClient);
    },
    [bindPromptReceipt, queryClient, resetChatSession, startPrompt, store],
  );

  const editSessionMessage = useCallback(
    async (sessionId: string, params: ResilientEditParams): Promise<SessionEditResult> => {
      ensureSubscribed();
      ensureChatSession(sessionId);
      const result = await requestResilientEdit(sessionId, params);
      finishRewrite(sessionId, result, params.text);
      return result;
    },
    [ensureChatSession, ensureSubscribed, finishRewrite],
  );

  const regenerateSessionMessage = useCallback(
    async (sessionId: string, opts?: ResilientRegenerateParams): Promise<SessionRegenerateResult> => {
      ensureSubscribed();
      ensureChatSession(sessionId);
      const result = await requestResilientRegenerate(sessionId, opts);
      finishRewrite(sessionId, result, result.text);
      return result;
    },
    [ensureChatSession, ensureSubscribed, finishRewrite],
  );

  const undoSessionTurns = useCallback(
    async (
      sessionId: string,
      opts?: ResilientUndoParams,
    ): Promise<SessionUndoResult> => {
      ensureSubscribed();
      const result = await requestResilientUndo(sessionId, opts ?? {});
      resetChatSession(sessionId);
      await queryClient.invalidateQueries({ queryKey: ["session-messages"] });
      void invalidateSessionListQueries(queryClient);
      return result;
    },
    [ensureSubscribed, queryClient, resetChatSession],
  );

  const setSessionModel = useCallback(
    async (
      sessionId: string,
      model: string,
      provider?: string,
      confirmed = false,
      ownerProfile?: string | null,
    ): Promise<ConfigSetResult> => {
      const result = await requestSetSessionModel(sessionId, model, provider, confirmed, ownerProfile);
      if (result.confirm_required) return result;
      recordFeatureUsed("chat_model_switch");
      recordRouteFromConfigSetResult(store, {
        profile: ownerProfile ?? sessionProfileOf(sessionId) ?? store.get(activeProfileAtom),
        sessionIds: [sessionId, resolvePersistentSessionId(sessionId)],
        model,
        provider,
        result,
      });
      invalidateModelOptionsCache(sessionId);
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: ["sessions"] }),
        queryClient.invalidateQueries({ queryKey: ["session"] }),
        queryClient.invalidateQueries({ queryKey: ["model-info"] }),
      ]);
      return result;
    },
    [queryClient, store],
  );

  const setRuntimeModel = useCallback(
    async (model: string, provider?: string): Promise<ConfigSetResult> => {
      const result = await requestConfigSet({
        key: "model",
        value: buildGatewayModelConfigValue(model, provider),
      });
      recordFeatureUsed("chat_model_switch");
      invalidateModelOptionsCache();
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["sessions"] }),
        queryClient.invalidateQueries({ queryKey: ["session"] }),
        queryClient.invalidateQueries({ queryKey: ["model-info"] }),
      ]);
      return result;
    },
    [queryClient],
  );

  const setSessionReasoningEffort = useCallback(
    async (
      sessionId: string,
      effort: ReasoningEffort | null,
      ownerProfile?: string | null,
    ): Promise<ConfigSetResult> => {
      const result = await requestConfigSet({
        session_id: sessionId,
        key: "reasoning",
        value: effort ?? "",
        ...(ownerProfile ? { profile: ownerProfile } : {}),
      });
      setPickedEffort([sessionId], effort);
      void queryClient.invalidateQueries({ queryKey: ["session"] });
      return result;
    },
    [queryClient, setPickedEffort],
  );

  const getSessionYolo = useCallback(
    async (
      sessionId: string,
      opts?: { profile?: string | null },
    ): Promise<SessionYoloConfigResult> => {
      const sid = sessionId.trim();
      if (!sid) throw new Error("缺少有效会话 ID，无法读取单会话 YOLO 状态");
      ensureSubscribed();
      const result = await requestGetSessionYolo(sid, opts?.profile);
      setSessionYoloInStore({ sessionId: sid, enabled: result.value === "1" });
      return result;
    },
    [ensureSubscribed, setSessionYoloInStore],
  );

  const setSessionYolo = useCallback(
    async (
      sessionId: string,
      enabled?: boolean,
      opts?: { profile?: string | null },
    ): Promise<SessionYoloConfigResult> => {
      const sid = sessionId.trim();
      if (!sid) throw new Error("缺少有效会话 ID，无法切换单会话 YOLO 状态");
      ensureSubscribed();
      const result = await requestSetSessionYolo(sid, enabled, opts?.profile);
      setSessionYoloInStore({ sessionId: sid, enabled: result.value === "1" });
      return result;
    },
    [ensureSubscribed, setSessionYoloInStore],
  );

  const setSessionSwarmMode = useCallback(
    async (
      sessionId: string,
      mode: SessionSwarmMode,
      opts?: { scope?: string; profile?: string | null },
    ): Promise<SessionSwarmModeConfigResult> => {
      const sid = sessionId.trim();
      if (!sid) throw new Error("缺少有效会话 ID，无法切换蜂群模式");
      ensureSubscribed();
      const result = await requestSetSessionSwarmMode(
        sid,
        mode,
        opts?.scope ?? "session",
        opts?.profile,
      );
      setSessionSwarmModeInStore({ sessionId: sid, mode: result.value });
      return result;
    },
    [ensureSubscribed, setSessionSwarmModeInStore],
  );

  const interruptSession = useCallback(
    async (sessionId: string, ownerProfile?: string) => {
      const owner = ownerProfile ?? store.get(chatRuntimeBySessionAtom)[sessionId]?.ownerProfile ?? sessionProfileOf(sessionId);
      const gatewaySessionId = resolveGatewaySessionId(sessionId, id => !owner || sessionProfileOf(id) === owner) ?? sessionId;
      if (!gatewaySessionId) return;
      ensureSubscribed();
      const current = () => store.get(chatRuntimeBySessionAtom)[gatewaySessionId];
      const turn = current();
      if (owner && turn?.ownerProfile && owner !== turn.ownerProfile) throw new Error("当前对话已切换");
      const sameTurn = () => current()?.ownerProfile === turn?.ownerProfile &&
        current()?.activeAssistantId === turn?.activeAssistantId;
      const stop = store.set(beginStoppingTurnAtom, gatewaySessionId);
      void stop.done.then((outcome) => {
        if (outcome === "timed-out" && sameTurn()) markSessionInterrupted(gatewaySessionId);
      });

      try {
        const profile = wireProfile(owner);
        const client = getGatewayClient();
        const generation = turn?.executionGeneration;
        await client.request(
          "session.interrupt",
          {
            session_id: gatewaySessionId,
            ...(profile ? { profile } : {}),
            ...(client.isCanonicalGateway && generation != null ? { execution_generation: generation } : {}),
          },
          { timeoutMs: 10_000 },
        );
      } catch (error) {
        stop.finish("failed");
        if (sameTurn()) setSessionError({ sessionId: gatewaySessionId, message: errorMessage(error) });
        throw error;
      }

      if (sameTurn() && store.get(stoppingTurnsAtom)[gatewaySessionId]?.done === stop.done) {
        markSessionInterrupted(gatewaySessionId);
      }
    },
    [ensureSubscribed, markSessionInterrupted, setSessionError, store],
  );

  const retryNowSession = useCallback(
    async (sessionId: string, ownerProfile?: string | null): Promise<{ ok: boolean; woke: boolean; unsupported?: boolean }> => {
      const gid = resolveGatewaySessionId(sessionId, (id) => !ownerProfile || sessionProfileOf(id) === ownerProfile) ?? sessionId;
      if (!gid) return { ok: false, woke: false };
      ensureSubscribed();
      return requestRetryNowSession(gid, ownerProfile);
    },
    [ensureSubscribed],
  );

  const redirectSession = useCallback(
    async (sessionId: string, text: string, ownerProfile?: string | null): Promise<"redirected" | "queued" | "rejected"> => {
      const gid = resolveGatewaySessionId(sessionId, (id) => !ownerProfile || sessionProfileOf(id) === ownerProfile) ?? sessionId;
      const trimmed = text.trim();
      if (!gid || !trimmed) return "rejected";
      ensureSubscribed();
      const status = await requestRedirectSession(gid, trimmed, ownerProfile);
      if (status !== "rejected") store.set(appendSteerAtom, { sessionId: gid, text: trimmed });
      return status;
    },
    [ensureSubscribed, store],
  );

  const setSessionTitle = useCallback(
    async (sessionId: string, title: string, ownerProfile?: string | null) => {
      const cleanTitle = title.trim();
      if (!sessionId || !cleanTitle) return;
      ensureSubscribed();
      const result = await requestSessionTitle(sessionId, cleanTitle, ownerProfile);
      const owner = ownerProfile?.trim() || sessionProfileOf(sessionId);
      if (result.session_key) {
        rememberSessionProfiles([[result.session_key, owner]]);
        rememberSessionAlias(sessionId, result.session_key);
        mirrorSessionWorkspaceMapping(sessionId, result.session_key, owner);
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

  const hasRouteGuard = useCallback(() => {
    const client = getGatewayClient();
    return Boolean(
      client.supportsRouteGuard ||
        (client.isCanonicalGateway && !client.confirmedWithoutRouteGuard),
    );
  }, []);

  const clearModelConfirmToken = useCallback((sessionId: string, ownerProfile?: string | null) => {
    getGatewayClient().clearModelConfirmToken?.(sessionId, ownerProfile ?? undefined);
  }, []);

  return {
    connectionState,
    gwSessionId,
    streamStatus,
    hasRouteGuard,
    clearModelConfirmToken,
    connect,
    createSession,
    createBranchSession,
    adoptCreatedSession,
    closeSession,
    beginPrompt,
    failPrompt,
    attachedSession,
    canonicalOpen: connectionState === "open" && getGatewayClient().isCanonicalGateway,
    resumeSession,
    sendPrompt,
    getSessionUsage: requestSessionUsage,
    compressSession: trackedSessionCompress,
    getModelOptions: requestModelOptions,
    completeSlash: requestCompleteSlash,
    getCommandsCatalog: requestCommandsCatalog,
    execSlashCommand: trackedExecSlashCommand,
    completePath: requestCompletePath,
    dispatchCommand: requestDispatchCommand,
    branchLiveSession,
    editSessionMessage,
    regenerateSessionMessage,
    undoSessionTurns,
    rollbackList: requestRollbackList,
    rollbackDiff: requestRollbackDiff,
    rollbackRestore: requestRollbackRestore,
    rollbackSessionDiff: requestRollbackSessionDiff,
    probeProvider: trackedProbeProvider,
    listProviderModels: requestListProviderModels,
    setSessionModel,
    setRuntimeModel,
    setSessionReasoningEffort,
    saveExpiredApprovalRule: requestSaveExpiredApprovalRule,
    getSessionYolo,
    setSessionYolo,
    setSessionSwarmMode,
    attachImage: requestAttachImage,
    attachImageBytes: requestAttachImageBytes,
    attachFile: requestAttachFile,
    detectDroppedPath: requestDetectDroppedPath,
    interruptSession,
    retryNowSession,
    redirectSession,
    setSessionTitle,
    disconnect,
  };
}

export { useSubagentControl } from "./use-subagent-control";
