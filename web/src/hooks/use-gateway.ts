import { useCallback, useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useAtomValue, useSetAtom, useStore } from "jotai";
import {
  ConfigSetResult,
  PromptSubmitParams,
  SessionBranchResult,
  SessionCreateResult,
  SessionEditResult,
  SessionRedirectResult,
  SessionRegenerateResult,
  SessionResumeResult,
  SessionRetryNowResult,
  SessionTitleResult,
  SessionUndoResult,
  SessionYoloConfigResult,
  type MessagesResponse,
} from "@hermes/protocol";
import { messagesResponseToHermesUIMessages } from "@/components/chat/message-adapter";
import {
  GatewayRpcError,
  getGatewayClient,
  type GatewayDispatchObserver,
} from "@/lib/gateway-client";
import { runningTurnStartedAt } from "@/lib/gateway-reconnect";
import { humanizeGatewayError, parseGatewayResult } from "@/lib/gateway-result";
import {
  requestAttachFile,
  requestAttachImage,
  requestAttachImageBytes,
  requestCommandsCatalog,
  requestCompletePath,
  requestCompleteSlash,
  requestAgentBuildStart,
  requestConfigSet,
  requestDetectDroppedPath,
  requestDispatchCommand,
  requestExecSlashCommand,
  requestListProviderModels,
  requestModelOptions,
  requestProbeProvider,
  requestSaveExpiredApprovalRule,
  requestSessionCompress,
  requestSessionUsage,
  requestSubagentInterrupt,
  requestSubagentSteer,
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
  requestResilientUndo,
  type ResilientBranchParams,
  type ResilientEditParams,
  type ResilientUndoParams,
} from "@/lib/session-rewind-rpc";
import {
  acquireGatewayRuntime,
  activeSessionNeedsResync,
  ensureGatewayRuntime,
  reattachActiveSessionAfterReconnect,
  resyncActiveSessionAfterHidden,
  settleTurnEndedWhileDetached,
} from "@/lib/gateway-runtime";
import { invalidateModelOptionsCache } from "@/lib/model-options-cache";
import { buildGatewayModelConfigValue } from "@/lib/provider-id";
import { pickedEffortsAtom, type ReasoningEffort } from "@/lib/reasoning-effort";
import {
  branchRuntimeMessages,
  sessionBranchCreateParams,
  type SessionBranchMessage,
} from "@/lib/session-branch";
import { sessionCreateParams } from "@/lib/session-create";
import {
  detachGatewaySession,
  rememberSessionMapping,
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
  applyGatewayEventAtom,
  bindPromptReceiptAtom,
  chatRuntimeBySessionAtom,
  createEmptyChatRuntime,
  ensureChatSessionAtom,
  gwConnectionAtom,
  gwSessionIdAtom,
  markSessionInterruptedAtom,
  resetChatSessionAtom,
  restorePendingClarificationAtom,
  setSessionErrorAtom,
  setSessionYoloAtom,
  startPromptAtom,
  type ImageEntry,
  type PromptReceipt,
} from "@/stores/chat";
import { beginStoppingTurnAtom, stoppingTurnsAtom } from "@/stores/stopping-turn";
import { activeProfileAtom, sessionTipRedirectAtom } from "@/stores/ui";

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
  const applyGatewayEvent = useSetAtom(applyGatewayEventAtom);
  const ensureChatSession = useSetAtom(ensureChatSessionAtom);
  const resetChatSession = useSetAtom(resetChatSessionAtom);
  const restorePendingClarification = useSetAtom(restorePendingClarificationAtom);
  const markSessionInterrupted = useSetAtom(markSessionInterruptedAtom);
  const startPromptInStore = useSetAtom(startPromptAtom);
  const bindPromptReceipt = useSetAtom(bindPromptReceiptAtom);
  const setSessionError = useSetAtom(setSessionErrorAtom);
  const setSessionYoloInStore = useSetAtom(setSessionYoloAtom);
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
      const owner = sessionProfileOf(persistentId) ?? store.get(activeProfileAtom);
      const history = queryClient.getQueryData<MessagesResponse>([
        "session-messages",
        owner,
        persistentId,
      ]);
      startPromptInStore({
        ...params,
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
          ...sessionCreateParams(options?.cwd, options?.reasoningEffort),
          ...(profile ? { profile } : {}),
          ...(options?.title ? { title: options.title } : {}),
          ...(options?.hidden ? { hidden: true } : {}),
          ...(options?.followProfileConfig ? { follow_profile_config: true } : {}),
        }),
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
    },
    [adoptCreatedSession, ensureSubscribed],
  );

  const createBranchSession = useCallback(
    async (options: CreateBranchSessionOptions): Promise<CreatedBranchSession> => {
      const parentSessionId = options.parentSessionId.trim();
      if (!parentSessionId) throw new Error("缺少待分叉的会话 ID");
      if (options.messages.length === 0) throw new Error("当前对话还没有内容，无法分叉");

      ensureSubscribed();
      const parentProfile = sessionProfileOf(parentSessionId);
      const profile = wireProfile(parentProfile);
      let runtimeSessionId: string;
      let storedSessionId: string;
      if (getGatewayClient().isCanonicalGateway) {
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
      setRuntimeBySession((state) => ({
        ...state,
        [runtimeSessionId]: {
          ...createEmptyChatRuntime(),
          messages: branchRuntimeMessages(options.messages, runtimeSessionId),
        },
      }));

      return {
        runtimeSessionId,
        storedSessionId,
      };
    },
    [ensureSubscribed, setGwSessionId, setRuntimeBySession],
  );

  const closeSession = useCallback(
    async (sessionId: string) => {
      if (!sessionId) return;
      ensureSubscribed();
      await getGatewayClient().request("session.close", { session_id: sessionId });
      detachGatewaySession(sessionId);
      if (gwSessionId === sessionId) setGwSessionId(null);
      void invalidateSessionListQueries(queryClient);
    },
    [ensureSubscribed, gwSessionId, queryClient, setGwSessionId],
  );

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

  const resumeSession = useCallback(
    async (persistentSessionId: string, ownerProfile?: string | null): Promise<string> => {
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
      setSessionTipRedirect((prev) => recordTipRedirect(prev, persistentSessionId, result.resumed));
      void invalidateSessionListQueries(queryClient);
      return result.session_id;
    },
    [
      applyGatewayEvent,
      ensureSubscribed,
      queryClient,
      resetChatSession,
      restorePendingClarification,
      setGwSessionId,
      setSessionTipRedirect,
    ],
  );

  const sendPrompt = useCallback(
    async (
      sessionId: string,
      text: string,
      options?: {
        displayText?: string;
        images?: string[];
        attachments?: Array<{ path: string; mime?: string }>;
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
      if (!options?.skipOptimisticStart && outcome !== "timed-out") {
        startPrompt({
          sessionId,
          text: options?.displayText ?? text,
          images: options?.displayImages,
        });
      }

      try {
        const clientMessageId = store
          .get(chatRuntimeBySessionAtom)
          [sessionId]?.messages.filter(
            (message) =>
              message.role === "assistant" &&
              message.status === "streaming" &&
              !message.metadata?.gatewayTurnId,
          )
          .at(-1)?.metadata?.clientMessageId;
        const ownerProfile = wireProfile(sessionProfileOf(sessionId));
        const gateway = getGatewayClient();
        // Legacy tui_gateway PromptSubmitParams rejects unknown `attachments` with
        // extra_forbidden; only attach explicit descriptors on canonical gateways (#5).
        const sendExplicitAttachments =
          gateway.isCanonicalGateway && Boolean(options?.attachments?.length);
        const params = PromptSubmitParams.parse({
          session_id: sessionId,
          text,
          ...(ownerProfile ? { profile: ownerProfile } : {}),
          ...(clientMessageId ? { client_message_id: clientMessageId } : {}),
          ...(stop || options?.afterStop ? { queued: true } : {}),
          ...(options?.images?.length ? { images: options.images } : {}),
          ...(sendExplicitAttachments ? { attachments: options?.attachments } : {}),
        });

        const receipt = await gateway.request<PromptReceipt>(
          "prompt.submit",
          params,
          options?.dispatch ? { dispatch: options.dispatch } : undefined,
        );
        if (clientMessageId) bindPromptReceipt({ sessionId, clientMessageId, receipt: receipt ?? {} });
        void rememberPersistentSessionKey(sessionId);
      } catch (error) {
        if (!options?.dispatch) setSessionError({ sessionId, message: errorMessage(error) });
        throw error;
      }
    },
    [bindPromptReceipt, ensureChatSession, ensureSubscribed, setSessionError, startPrompt, store],
  );

  const branchLiveSession = useCallback(
    async (
      sessionId: string,
      opts?: ResilientBranchParams,
    ): Promise<SessionBranchResult> => {
      ensureSubscribed();
      const result = await requestResilientBranch(sessionId, opts);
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
      params: ResilientEditParams,
    ): Promise<SessionEditResult> => {
      ensureSubscribed();
      ensureChatSession(sessionId);
      const result = await requestResilientEdit(sessionId, params);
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
    ): Promise<ConfigSetResult> => {
      const value = buildGatewayModelConfigValue(model, provider);
      const pick = { session_id: sessionId, key: "model", value, ...(confirmed ? { confirm_expensive_model: true } : {}) };
      const first = await requestConfigSet(pick);
      let result = first;
      // Core can acknowledge a pick the session never runs on: a new chat's agent build may already have
      // read the old model, and a reopened chat always builds from its stored one. So make sure the build
      // has started and set the pick again: Core then waits for it and switches the agent it made.
      // `deferred: false`: the pick is queued behind the build and applied when the turn starts, which
      // resets the thinking effort sent in between. Asked once more, Core waits for the build; if that
      // outlasts its 30 s wait (5032), the queued pick still decides the model.
      if (!first.confirm_required && !first.deferred) {
        await requestAgentBuildStart(sessionId);
        result = await requestConfigSet(pick);
        if (result.deferred === false) {
          const queued = result;
          result = await requestConfigSet(pick).catch((error: { code?: unknown } | undefined) => {
            if (error?.code !== 5032) throw error;
            return queued;
          });
        }
        result = { ...result, warning: result.warning || first.warning };
      }
      if (result.confirm_required) return result;
      invalidateModelOptionsCache(sessionId);
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: ["sessions"] }),
        queryClient.invalidateQueries({ queryKey: ["session"] }),
        queryClient.invalidateQueries({ queryKey: ["model-info"] }),
      ]);
      return result;
    },
    [queryClient],
  );

  const setRuntimeModel = useCallback(
    async (model: string, provider?: string): Promise<ConfigSetResult> => {
      const result = await requestConfigSet({
        key: "model",
        value: buildGatewayModelConfigValue(model, provider),
      });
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
    async (sessionId: string, effort: ReasoningEffort): Promise<ConfigSetResult> => {
      const result = await requestConfigSet({
        session_id: sessionId,
        key: "reasoning",
        value: effort,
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
      const profile = wireProfile(opts?.profile);
      const result = parseGatewayResult(
        SessionYoloConfigResult,
        await getGatewayClient().request("config.get", {
          session_id: sid,
          key: "yolo",
          ...(profile ? { profile } : {}),
        }),
        "config.get",
      );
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
      const profile = wireProfile(opts?.profile);
      const result = parseGatewayResult(
        SessionYoloConfigResult,
        await getGatewayClient().request("config.set", {
          session_id: sid,
          key: "yolo",
          ...(enabled !== undefined ? { value: enabled ? "1" : "0" } : {}),
          ...(profile ? { profile } : {}),
        }),
        "config.set",
      );
      setSessionYoloInStore({ sessionId: sid, enabled: result.value === "1" });
      return result;
    },
    [ensureSubscribed, setSessionYoloInStore],
  );

  const interruptSession = useCallback(
    async (sessionId: string) => {
      const gatewaySessionId = resolveGatewaySessionId(sessionId) ?? sessionId;
      if (!gatewaySessionId) return;
      ensureSubscribed();
      const stop = store.set(beginStoppingTurnAtom, gatewaySessionId);
      void stop.done.then((outcome) => {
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

  const retryNowSession = useCallback(
    async (sessionId: string): Promise<{ ok: boolean; woke: boolean; unsupported?: boolean }> => {
      const gatewaySessionId = resolveGatewaySessionId(sessionId) ?? sessionId;
      if (!gatewaySessionId) return { ok: false, woke: false };
      ensureSubscribed();
      try {
        const raw = await getGatewayClient().request(
          "session.retry_now",
          { session_id: gatewaySessionId },
          { timeoutMs: 10_000 },
        );
        const parsed = parseGatewayResult(SessionRetryNowResult, raw, "session.retry_now");
        return { ok: parsed.ok, woke: parsed.woke };
      } catch (error) {
        const isUnsupported =
          (error instanceof GatewayRpcError && error.code === -32601) ||
          /unknown method|method not found|-32601/i.test(
            error instanceof Error ? error.message : String(error),
          );
        if (isUnsupported) {
          return { ok: false, woke: false, unsupported: true };
        }
        console.warn("session.retry_now failed:", error);
        return { ok: false, woke: false };
      }
    },
    [ensureSubscribed],
  );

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
    getSessionUsage: requestSessionUsage,
    compressSession: requestSessionCompress,
    getModelOptions: requestModelOptions,
    completeSlash: requestCompleteSlash,
    getCommandsCatalog: requestCommandsCatalog,
    execSlashCommand: requestExecSlashCommand,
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
    probeProvider: requestProbeProvider,
    listProviderModels: requestListProviderModels,
    setSessionModel,
    setRuntimeModel,
    setSessionReasoningEffort,
    saveExpiredApprovalRule: requestSaveExpiredApprovalRule,
    getSessionYolo,
    setSessionYolo,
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

/** Uses the existing session transport so Core can verify child ownership. */
export function useSubagentControl(sessionId?: string) {
  const steer = useCallback(
    async (subagentId: string, text: string) => {
      if (!sessionId) throw new Error("请先打开一个对话。");
      return requestSubagentSteer(sessionId, subagentId, text);
    },
    [sessionId],
  );
  const stop = useCallback(
    async (subagentId: string) => {
      if (!sessionId) throw new Error("请先打开一个对话。");
      return requestSubagentInterrupt(sessionId, subagentId);
    },
    [sessionId],
  );
  return { steer, stop };
}
