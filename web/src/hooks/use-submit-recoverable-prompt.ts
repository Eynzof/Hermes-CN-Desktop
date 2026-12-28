import { useCallback } from "react";
import { MessagesResponse, type FileAttachResult, type HermesUIMessage } from "@hermes/protocol";
import { useStore } from "jotai";
import type { useGateway } from "@/hooks/use-gateway";
import type {
  ComposerSubmitControls,
  ComposerSubmitPayload,
} from "@/components/chat/composer-types";
import type { StopOutcome } from "@/stores/stopping-turn";
import { activeProfileAtom } from "@/stores/ui";
import { rememberSessionProfile, sessionProfileOf, wireProfile, withProfileQuery } from "@/lib/session-profile";
import { chatRuntimeBySessionAtom } from "@/stores/chat";
import { findQueuedPrompt, findQueuedPromptById } from "@/stores/composer-queue";
import {
  clearPromptNoticesForQueueEntry,
  clearPromptNoticesForRecovery,
  promptNoticeKey,
  promptNoticesAtom,
} from "@/stores/prompt-recovery";
import {
  bindPendingRouteSubmissionAdmission,
  clearRouteMismatchAtom,
  currentRouteMismatchSeq,
  deletePendingRouteSubmission,
  readSessionRouteFromStore,
  recordSessionRouteAtom,
  registerPendingRouteSubmission,
  setRouteMismatchAtom,
} from "@/stores/session-route";
import {
  effectiveRouteTargetOf,
  expectedRouteTokenOf,
  extractRouteMismatch,
  RouteMismatchError,
  RouteUnconfirmedError,
} from "@/lib/session-route";
import { mergeHermesUIMessages, messagesResponseToHermesUIMessages } from "@/components/chat/message-adapter";
import { markRecentlySentUserMessage } from "@/components/chat/send-transition";
import { hasPromptReceipt, submitRecoverablePrompt } from "@/lib/prompt-delivery";
import { resolvePersistentSessionId } from "@/lib/session-map";
import { getGatewayClient } from "@/lib/gateway-client";
import { fetchSessionMessages } from "@/hooks/use-sessions";
import { queryClient } from "@/lib/query-client";
import { buildComposerDisplayText, prepareComposerPrompt } from "@/lib/composer-prompt";
import { resolveComposerSkillCommand } from "@/lib/composer-skills";
import { fetchJSON, isRemoteConnection, readFileDataUrl, readImageBytesFromPath, uploadAttachmentFile } from "@/lib/transport";
import {
  rememberAnnouncedWorkspace,
  rememberSessionWorkspace,
  rememberWorkspaceProject,
  workspaceNeedsAnnouncement,
} from "@/lib/workspaces";


type Target = {
  sessionId: string;
  ownerProfile?: string;
  expectedRoute?: string;
  expectedSelection?: ComposerSubmitPayload["modelSelection"] | null;
  defaultModel?: ComposerSubmitPayload["modelSelection"] | null;
  onUnconfirmedRoute?: (payload: ComposerSubmitPayload, error: RouteUnconfirmedError) => void;
  /** Called once when delivery is confirmed (initial admission, late receipt, or manual resend) so queued entries settle exactly once (P1-4). */
  onDelivered?: () => void;
  /** When true, awaits the initial admission receipt before resolving (used by interactive 4009 recovery so draft clears only after admission, P1-6). */
  awaitAdmission?: boolean;
  /** Banner recovery correlation group ID so succeeding clears earlier busy notices (P1-6). */
  recoveryGroupId?: string;
} & (
  | { kind: "new"; open(): void }
  | {
      kind: "existing";
      persistentId?: string;
      connect(): Promise<string>;
      queued?: boolean;
      queuedEntryId?: string;
      queueKey?: string;
      stoppedTurn?: Promise<StopOutcome>;
    }
);

// A fresh snapshot prevents an earlier identical prompt from looking like delivery of this one.
// An unavailable history disables row-based proof. RPC receipts remain usable.
async function readPreSendBoundary(
  id: string,
  ownerProfile: string,
  previous?: HermesUIMessage,
): Promise<number | undefined> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3000);
  try {
    const limit = previous ? 24 : 1;
    const history = await fetchJSON(
      withProfileQuery(
        `/api/sessions/${encodeURIComponent(id)}/messages?order=latest&limit=${limit}&inline_images=false`,
        ownerProfile || sessionProfileOf(id),
      ),
      { signal: controller.signal }, MessagesResponse,
    );
    if (previous) {
      const combined = mergeHermesUIMessages(messagesResponseToHermesUIMessages(history), [previous]);
      if (combined.some((m) => m.id === previous.id && m.metadata?.persistedId == null)) return undefined;
    }
    return history.messages.filter((row) => row.session_id === id).at(-1)?.id;
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

function readFileAsDataUrl(file: File): Promise<string | undefined> {
  if (typeof FileReader === "undefined") return Promise.resolve(undefined);
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.addEventListener("load", () => {
      resolve(typeof reader.result === "string" ? reader.result : undefined);
    }, { once: true });
    reader.addEventListener("error", () => resolve(undefined), { once: true });
    reader.readAsDataURL(file);
  });
}

let lastSubmissionTime = 0;

function newAttemptSubmissionId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `sub-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function useSubmitRecoverablePrompt(gateway: ReturnType<typeof useGateway>) {
  const store = useStore();
  const {
    beginPrompt, failPrompt, sendPrompt, setSessionReasoningEffort,
    dispatchCommand, attachImage, attachImageBytes, attachFile, detectDroppedPath,
  } = gateway;

  return useCallback(async (target: Target, payload: ComposerSubmitPayload, controls: ComposerSubmitControls) => {
    const submittedAt = Math.max(Date.now(), lastSubmissionTime + 1);
    lastSubmissionTime = submittedAt;
    const workspacePath = payload.workspacePath?.trim();
    const activeProfile = store.get(activeProfileAtom);
    const ownerProfile =
      target.ownerProfile?.trim() ||
      sessionProfileOf(target.sessionId) ||
      activeProfile;
    // Keep the draft editable until this session's previous Stop has settled.
    const stopOutcome = target.kind === "existing" && target.stoppedTurn ? await target.stoppedTurn : undefined;
    if (stopOutcome === "failed") throw new Error("没能停止上一条回复，请重新发送");
    requireOriginalProfile();
    let sessionId = target.sessionId;
    const optimisticDisplayText = buildComposerDisplayText(payload);
    const optimisticDisplayImages = await Promise.all(payload.attachments
      .filter((attachment) => attachment.kind === "image")
      .map(async (attachment) => ({
        url: attachment.file
          ? await readFileAsDataUrl(attachment.file)
          : attachment.previewUrl || attachment.path,
        alt: attachment.name,
        title: attachment.name,
        name: attachment.name,
        mimeType: attachment.mimeType,
      })));

    const userId = `live-user-${submittedAt}`;
    const assistantId = `live-assistant-${submittedAt}`;
    const initialSubmissionId = newAttemptSubmissionId();
    if (target.kind === "new") {
      // 乐观打开：先切到新会话、显示用户消息和「工作中」，模型确认（首次
      // config.set 要解析 provider 目录，实测冷启动约 2s，provider 多时更久）、
      // 附件上传和 prompt.submit 都在下面的 send() 里后台进行。受保护模型的
      // 确认框照常弹出，确认前什么都不会发给模型；取消时这条消息标为未发送，
      // 可以「重新发送」。
      requireOriginalProfile();
      markRecentlySentUserMessage(userId, {
        origin: "home",
        sessionId,
        routeSessionId: target.sessionId,
        assistantMessageId: assistantId,
      });
      beginPrompt(
        sessionId,
        optimisticDisplayText,
        submittedAt,
        optimisticDisplayImages,
        false,
        initialSubmissionId,
      );
      if (workspacePath) {
        rememberWorkspaceProject(workspacePath, undefined, { implicit: true });
        rememberSessionWorkspace(sessionId, workspacePath);
      }
      target.open();
    }
    const noticeKey = promptNoticeKey(ownerProfile, target.sessionId, userId);
    let localCount = target.kind === "new" ? 1 : undefined;
    let boundary: number | null | undefined = target.kind === "new" ? null : undefined;
    let optimisticSessionId = target.kind === "new" ? sessionId : undefined;
    const paths = new Map<string, string>();
    const files = new Map<string, FileAttachResult>();
    const sentPrompts = new Set<string>();
    function requireOriginalProfile() {
      if (store.get(activeProfileAtom) !== activeProfile) throw new Error("档案已切换，请切回原档案后重新发送");
    }
    let persistentSessionId = (target.kind === "existing" && target.persistentId) || resolvePersistentSessionId(sessionId);
    function matchesHistory(id: string, history: MessagesResponse) {
      if (store.get(activeProfileAtom) !== activeProfile || !id || id !== persistentSessionId) return false;
      const currentCount = store.get(chatRuntimeBySessionAtom)[sessionId]?.localPromptCount;
      return localCount !== undefined && (currentCount ?? 0) === localCount && hasPromptReceipt(history.messages, id, boundary, sentPrompts);
    }
    async function wasDelivered() {
      if (!sentPrompts.size || store.get(activeProfileAtom) !== activeProfile) return false;
      persistentSessionId = resolvePersistentSessionId(sessionId) ?? persistentSessionId;
      if (!persistentSessionId || persistentSessionId === sessionId) {
        const title = await getGatewayClient().request<{ session_key?: string }>(
          "session.title",
          {
            session_id: sessionId,
            ...(wireProfile(ownerProfile) ? { profile: wireProfile(ownerProfile) } : {}),
          },
          { timeoutMs: 4000, connectTimeoutMs: 4000 },
        );
        persistentSessionId = title.session_key || sessionId;
        rememberSessionProfile(persistentSessionId, sessionProfileOf(sessionId) ?? ownerProfile);
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      try {
        const history = await fetchSessionMessages(persistentSessionId, controller.signal, ownerProfile);
        if (!matchesHistory(persistentSessionId, history)) return false;
        queryClient.setQueryData(
          ["session-messages", ownerProfile, persistentSessionId],
          history,
        );
        return true;
      } finally {
        clearTimeout(timer);
      }
    }
    async function refreshAfterTurn() {
      try {
        if (await wasDelivered()) confirmDelivery();
      } catch {
        // An unavailable history keeps the explicit check and resend actions available.
      }
    }
    let staging: ReturnType<typeof prepareComposerPrompt> | undefined;
    let resolveInitial: (() => void) | undefined;
    let rejectInitial: ((error: unknown) => void) | undefined;
    const waitForInitial =
      target.awaitAdmission === true || (target.kind === "existing" && target.queued === true);
    const initialDone = waitForInitial
      ? new Promise<void>((resolve, reject) => {
          resolveInitial = resolve;
          rejectInitial = reject;
        })
      : undefined;
    const confirmDelivery = submitRecoverablePrompt({
      onInitialSettled: waitForInitial
        ? (error) => {
            if (error !== undefined) rejectInitial?.(error);
            else resolveInitial?.();
          }
        : undefined,
      async send(dispatch, retry) {
        const attemptStartedAt = Date.now();
        const attemptMismatchSeq = currentRouteMismatchSeq();
        // Reuse the exact same submission/clientMessageId across optimistic bubble,
        // pendingRouteSubmission, prompt.submit, and bindPromptReceipt (H192 P0 #1).
        const attemptSubmissionId =
          !retry && target.kind === "new" ? initialSubmissionId : newAttemptSubmissionId();
        requireOriginalProfile();
        dispatch.beforeSend();
        // H192 P1-5: Validate that a queued busy retry respects the live queue entry's
        // route binding / pause state so external drift (A -> B) or awaiting_confirm cannot be bypassed.
        const assertQueuedRetryNotPaused = (
          routeRecord: ReturnType<typeof readSessionRouteFromStore>,
        ): { token?: string; selection?: ComposerSubmitPayload["modelSelection"] } | null => {
          if (!retry || target.kind !== "existing" || (!target.queuedEntryId && !target.queued)) {
            return null;
          }
          const routeTarget = effectiveRouteTargetOf(routeRecord?.route);
          if (routeTarget?.awaitingConfirm) {
            throw new RouteUnconfirmedError("待切换模型尚需确认，请先完成确认后再发送。");
          }
          const liveEntry = target.queuedEntryId
            ? (findQueuedPrompt(target.queueKey, target.queuedEntryId) ??
              findQueuedPromptById(target.queuedEntryId))
            : undefined;
          if (liveEntry) {
            if (routeRecord?.fromWireRouteView && !liveEntry.routeToken) {
              throw new RouteUnconfirmedError("该排队消息尚未绑定当前会话模型，请先在队列确认后再发送。");
            }
            if (
              liveEntry.routeToken &&
              routeRecord?.fromWireRouteView &&
              (!routeTarget?.token || liveEntry.routeToken !== routeTarget.token)
            ) {
              throw new RouteUnconfirmedError("会话模型已变更，该排队消息已暂停，请先在队列确认后再发送。");
            }
            return {
              token:
                liveEntry.routeToken ??
                (routeRecord?.fromWireRouteView ? routeTarget?.token : undefined),
              selection: liveEntry.routeModel
                ? { model: liveEntry.routeModel, provider: liveEntry.routeProvider }
                : routeTarget
                  ? { model: routeTarget.model, provider: routeTarget.provider }
                  : undefined,
            };
          }
          if (
            target.expectedRoute &&
            routeRecord?.fromWireRouteView &&
            (!routeTarget?.token || target.expectedRoute !== routeTarget.token)
          ) {
            throw new RouteUnconfirmedError("会话模型已变更，该排队消息已暂停，请先在队列确认后再发送。");
          }
          return null;
        };
        // H192 P0-4: On manual retry, freeze what the user saw at click time BEFORE
        // connect/dispatchCommand/attachment staging so mid-staging drift (B -> C)
        // never silently submits on C.
        let frozenRetryToken: string | undefined;
        let frozenRetrySelection: ComposerSubmitPayload["modelSelection"] | undefined;
        if (retry) {
          const entryRouteRecord = readSessionRouteFromStore(store, ownerProfile, [
            sessionId,
            persistentSessionId,
            target.sessionId,
          ]);
          const entryTarget = effectiveRouteTargetOf(entryRouteRecord?.route);
          if (entryTarget?.awaitingConfirm) {
            throw new RouteUnconfirmedError("待切换模型尚需确认，请先完成确认后再重新发送。");
          }
          const queuedFrozen = assertQueuedRetryNotPaused(entryRouteRecord);
          frozenRetryToken =
            queuedFrozen?.token ??
            (entryRouteRecord?.fromWireRouteView ? entryTarget?.token : undefined);
          frozenRetrySelection =
            queuedFrozen?.selection ??
            (entryTarget
              ? { model: entryTarget.model, provider: entryTarget.provider }
              : undefined);
        }
        if (target.kind === "existing") {
          try {
            sessionId = await target.connect();
          } catch (error) {
            if (error instanceof RouteUnconfirmedError) {
              target.onUnconfirmedRoute?.(payload, error);
            }
            throw error;
          }
          requireOriginalProfile();
          dispatch.beforeSend();
          const mappedPersistent = resolvePersistentSessionId(sessionId);
          persistentSessionId =
            (mappedPersistent && mappedPersistent !== sessionId ? mappedPersistent : undefined) ??
            target.persistentId ??
            mappedPersistent;
          const afterConnectRecord = readSessionRouteFromStore(store, ownerProfile, [
            sessionId,
            persistentSessionId,
            target.sessionId,
          ]);
          const afterConnectTarget = effectiveRouteTargetOf(afterConnectRecord?.route);
          // H192 P1-2: Normal send & retry alike must abort when resume flips pending to awaiting_confirm.
          if (afterConnectTarget?.awaitingConfirm) {
            const err = new RouteUnconfirmedError("待切换模型尚需确认，请先完成确认后再发送。");
            target.onUnconfirmedRoute?.(payload, err);
            throw err;
          }
          if (retry) {
            const queuedFrozen = assertQueuedRetryNotPaused(afterConnectRecord);
            if (frozenRetryToken === undefined) {
              frozenRetryToken =
                queuedFrozen?.token ??
                (afterConnectRecord?.fromWireRouteView ? afterConnectTarget?.token : undefined);
              frozenRetrySelection =
                queuedFrozen?.selection ??
                (afterConnectTarget
                  ? { model: afterConnectTarget.model, provider: afterConnectTarget.provider }
                  : frozenRetrySelection);
            }
          }
        }
        // If Core is still stopping, it owns the queue. A local assistant row
        // for this send would let the previous turn finish the wrong bubble.
        if (!retry && stopOutcome === "timed-out") {
          localCount = store.get(chatRuntimeBySessionAtom)[sessionId]?.localPromptCount ?? 0;
        } else if (retry || target.kind === "existing") {
          const current = store.get(chatRuntimeBySessionAtom)[sessionId];
          if (current?.activeAssistantId && current.activeAssistantId !== `live-assistant-${submittedAt}`) {
            throw new Error("请等当前回复结束后重新发送");
          }
          const sameAttempt = optimisticSessionId === sessionId;
          if (!retry) {
            markRecentlySentUserMessage(userId, {
              origin: "detail",
              sessionId,
              routeSessionId: target.sessionId,
              assistantMessageId: assistantId,
            });
          }
          beginPrompt(
            sessionId,
            optimisticDisplayText,
            submittedAt,
            optimisticDisplayImages,
            sameAttempt,
            attemptSubmissionId,
          );
          if (!sameAttempt) localCount = store.get(chatRuntimeBySessionAtom)[sessionId]?.localPromptCount;
          optimisticSessionId = sessionId;
        }
        if (workspacePath && target.kind === "existing") {
          rememberWorkspaceProject(workspacePath, undefined, { implicit: true });
          rememberSessionWorkspace(sessionId, workspacePath);
          rememberSessionWorkspace(target.sessionId, workspacePath);
          if (persistentSessionId) rememberSessionWorkspace(persistentSessionId, workspacePath);
        }
        // H192 P0-4 / P0-6: NEVER call setSessionModel inside useSubmitRecoverablePrompt
        // (neither on initial new/existing/queued sends nor on any manual retry).
        // New-session guarded model confirmation already ran before submitPrompt;
        // once a session exists, retries always follow existing-session route semantics.
        dispatch.beforeSend();
        if (payload.reasoningEffort && (target.kind === "new" || retry || (target.kind === "existing" && target.queued))) {
          await setSessionReasoningEffort(sessionId, payload.reasoningEffort, ownerProfile);
        }
        dispatch.beforeSend();
        // H192 P0-5: Explicit caller-captured ownerProfile ALWAYS takes precedence
        // over the global sessionProfileOf registry (same session ID across profiles).
        const stagingProfile = ownerProfile || sessionProfileOf(sessionId) || activeProfile;
        let transportText: string | undefined;
        const skillCommand = resolveComposerSkillCommand(
          payload.text,
          payload.skillCommandNames,
        );
        if (skillCommand) {
          const dispatched = await dispatchCommand(
            sessionId,
            skillCommand.name,
            skillCommand.arg,
            stagingProfile,
          );
          if (dispatched.type === "skill" && dispatched.message?.trim()) {
            transportText = dispatched.message;
          }
        }
        dispatch.beforeSend();
        // Wait for any old attachment RPC to settle before reusing its staged path.
        if (staging) {
          await staging.catch(() => undefined);
          dispatch.beforeSend();
        }
        let historyBoundary: Promise<number | undefined> | undefined;
        if (target.kind === "existing" && !sentPrompts.size && persistentSessionId) {
          // Another unacknowledged write could still arrive at the same position.
          const pendingEarlier = Object.values(store.get(promptNoticesAtom)).some((notice) =>
            notice.profile === ownerProfile && notice.messageId !== userId && notice.status !== "unsent" &&
            resolvePersistentSessionId(notice.sessionId) === persistentSessionId);
          if (!pendingEarlier) {
            const previous = store.get(chatRuntimeBySessionAtom)[sessionId]?.messages
              .filter((message) => message.role === "user" && message.id !== userId).at(-1);
            historyBoundary = readPreSendBoundary(persistentSessionId, stagingProfile, previous);
          } else {
            boundary = undefined;
          }
        }
        const workspaceSessionIds = [sessionId, target.sessionId, persistentSessionId];
        const announceWorkspace = workspaceNeedsAnnouncement(workspaceSessionIds, workspacePath);
        const wiredOwner = wireProfile(stagingProfile);
        const canonicalGateway = getGatewayClient().isCanonicalGateway;
        const preparation = prepareComposerPrompt(sessionId, payload, {
          attachImage: (sid, p) => attachImage(sid, p, stagingProfile),
          attachImageBytes: (sid, b64, name) => attachImageBytes(sid, b64, name, stagingProfile),
          attachFile: (sid, p, dataUrl, name) => attachFile(sid, p, dataUrl, name, stagingProfile),
          remote: isRemoteConnection(),
          canonicalGateway,
          readImageBytes: readImageBytesFromPath,
          readFileDataUrl,
          detectDroppedPath: (sid, p) => detectDroppedPath(sid, p, stagingProfile),
          uploadFile: (sid, file, onProgress) => uploadAttachmentFile(sid, file, onProgress, stagingProfile),
          onAttachmentUpdate(id, patch) {
            if (patch.uploadedPath) paths.set(id, patch.uploadedPath);
            if (!retry) controls.updateAttachment(id, patch);
          },
        }, {
          transportText,
          beforeAttachment: () => { requireOriginalProfile(); dispatch.beforeSend(); },
          previousPaths: retry ? paths : undefined,
          stagedFiles: retry ? files : undefined,
          onFileStaged: (id, result) => files.set(id, result),
          detachImage: canonicalGateway
            ? undefined
            : (sid, path) =>
                getGatewayClient().request("image.detach", {
                  session_id: sid,
                  path,
                  ...(wiredOwner ? { profile: wiredOwner } : {}),
                }),
          announceWorkspace,
        });
        staging = preparation;
        const prepared = await preparation.finally(() => {
          if (staging === preparation) staging = undefined;
        });
        dispatch.beforeSend();
        if (historyBoundary) {
          boundary = await historyBoundary;
          dispatch.beforeSend();
        }
        const liveRouteRecord = readSessionRouteFromStore(store, stagingProfile, [
          sessionId,
          persistentSessionId,
          target.sessionId,
        ]);
        const liveTarget = effectiveRouteTargetOf(liveRouteRecord?.route);
        // H192 P1-2: Re-check live pending.state right before prompt.submit so an
        // awaiting_confirm transition during resume/staging NEVER reuses an old token B.
        if (liveTarget?.awaitingConfirm) {
          const err = new RouteUnconfirmedError("待切换模型尚需确认，请先完成确认后再发送。");
          target.onUnconfirmedRoute?.(payload, err);
          throw err;
        }
        if (retry) {
          assertQueuedRetryNotPaused(liveRouteRecord);
        }
        // On initial send, keep frozen target.expectedRoute; on manual retry, keep
        // frozenRetryToken captured at click time BEFORE attachment staging (H192 P0-4).
        const effectiveExpectedRoute = retry
          ? frozenRetryToken
          : (target.expectedRoute ??
            (liveRouteRecord?.fromWireRouteView ? expectedRouteTokenOf(liveRouteRecord.route) : undefined));
        const expectedSelection = retry
          ? (frozenRetrySelection ?? target.expectedSelection)
          : (target.expectedSelection ??
            payload.modelSelection ??
            (liveTarget ? { model: liveTarget.model, provider: liveTarget.provider } : undefined));

        const mismatchSessionId =
          (target.kind === "existing" ? target.persistentId : undefined) ??
          persistentSessionId ??
          target.sessionId;
        const actionKind = target.kind === "existing" && target.queued ? "queue" : "send";
        const queuedEntryId = target.kind === "existing" ? target.queuedEntryId : undefined;
        registerPendingRouteSubmission({
          profile: stagingProfile,
          sessionIds: [sessionId, persistentSessionId ?? "", target.sessionId].filter(Boolean),
          submissionId: attemptSubmissionId,
          actionKind,
          expectedModel: expectedSelection?.model,
          expectedProvider: expectedSelection?.provider,
          expectedToken: effectiveExpectedRoute,
          draft: {
            text: payload.text,
            attachments: payload.attachments,
            workspacePath: payload.workspacePath,
            reasoningEffort: payload.reasoningEffort,
            skillCommandNames: payload.skillCommandNames,
          },
          queuedEntryId,
          userMessageId: userId,
          assistantMessageId: assistantId,
          createdAt: attemptStartedAt,
        });

        try {
          await sendPrompt(sessionId, prepared.promptText, {
            afterStop: !retry && stopOutcome !== undefined,
            expectedRoute: effectiveExpectedRoute,
            profile: stagingProfile,
            submissionId: attemptSubmissionId,
            onReceipt: (receipt) => {
              const admissionId =
                (typeof (receipt as { admission_id?: unknown }).admission_id === "string"
                  ? (receipt as { admission_id: string }).admission_id
                  : undefined) ??
                (typeof receipt.turn_id === "string" ? receipt.turn_id : undefined);
              if (admissionId) {
                bindPendingRouteSubmissionAdmission(stagingProfile, attemptSubmissionId, admissionId);
              }
            },
            dispatch: {
              lateReceipt: dispatch.lateReceipt,
              beforeSend() { requireOriginalProfile(); dispatch.beforeSend(); },
              onDispatched() {
                dispatch.onDispatched();
                sentPrompts.add(prepared.promptText);
                if (announceWorkspace) rememberAnnouncedWorkspace(workspaceSessionIds, workspacePath);
              },
            },
            displayText: prepared.displayText,
            displayImages: prepared.displayImages,
            attachments: prepared.attachments,
            skipOptimisticStart: true,
          });
          target.onDelivered?.();
          if (queuedEntryId) {
            clearPromptNoticesForQueueEntry(store, ownerProfile, target.sessionId, queuedEntryId);
          }
          if (target.recoveryGroupId || queuedEntryId) {
            clearPromptNoticesForRecovery(
              store,
              ownerProfile,
              [sessionId, persistentSessionId, target.sessionId],
              { recoveryGroupId: target.recoveryGroupId, queuedEntryId },
            );
          }
          // H192 P1-6: Compare strictly monotonic mismatch seq instead of wall-clock Date.now()
          // so even a delayed receipt arriving in the exact same millisecond never wipes a newer mismatch.
          store.set(clearRouteMismatchAtom, {
            profile: stagingProfile,
            sessionIds: [sessionId, persistentSessionId, target.sessionId],
            onlyIfSeqAtMost: attemptMismatchSeq,
          });
        } catch (error) {
          deletePendingRouteSubmission(stagingProfile, attemptSubmissionId);
          const mismatch = extractRouteMismatch(error);
          if (mismatch) {
            // Sync Composer immediately to Core's authoritative RouteView, drop the
            // unadmitted optimistic bubbles, retain full draft, and surface 2-button recovery.
            store.set(recordSessionRouteAtom, {
              profile: stagingProfile,
              sessionIds: [sessionId, persistentSessionId, target.sessionId],
              route: mismatch.actualRoute,
              fromWireRouteView: Boolean(mismatch.actualRoute.token),
              origin: "route_mismatch",
            });
            store.set(chatRuntimeBySessionAtom, (state) => {
              const current = state[sessionId];
              if (!current) return state;
              return {
                ...state,
                [sessionId]: {
                  ...current,
                  streamStatus: "idle",
                  statusMessage: "",
                  statusKind: undefined,
                  activeAssistantId: undefined,
                  turnStartedAt: undefined,
                  messages: current.messages.filter(
                    (message) => message.id !== userId && message.id !== assistantId,
                  ),
                },
              };
            });
            store.set(setRouteMismatchAtom, {
              profile: stagingProfile,
              sessionId: mismatchSessionId,
              expectedModel: expectedSelection?.model,
              expectedProvider: expectedSelection?.provider,
              expectedToken: mismatch.expectedToken ?? effectiveExpectedRoute,
              actualRoute: mismatch.actualRoute,
              submissionId: mismatch.submissionId ?? attemptSubmissionId,
              draft: {
                text: payload.text,
                attachments: payload.attachments,
                workspacePath: payload.workspacePath,
                reasoningEffort: payload.reasoningEffort,
                skillCommandNames: payload.skillCommandNames,
              },
              actionKind,
              queuedEntryId,
              ...(target.recoveryGroupId ? { recoveryGroupId: target.recoveryGroupId } : {}),
              createdAt: Date.now(),
            });
            throw new RouteMismatchError(mismatch, expectedSelection);
          }
          throw error;
        }
      },
      wasDelivered,
      failed(error) { failPrompt(sessionId, error, submittedAt); },
      recovered() {
        target.onDelivered?.();
        if (target.kind === "existing" && target.queuedEntryId) {
          clearPromptNoticesForQueueEntry(store, ownerProfile, target.sessionId, target.queuedEntryId);
        }
        if (target.recoveryGroupId || (target.kind === "existing" && target.queuedEntryId)) {
          clearPromptNoticesForRecovery(
            store,
            ownerProfile,
            [sessionId, persistentSessionId, target.sessionId],
            {
              recoveryGroupId: target.recoveryGroupId,
              queuedEntryId: target.kind === "existing" ? target.queuedEntryId : undefined,
            },
          );
        }
        // Clear only this attempt's error. Later prompts own their own status.
        store.set(chatRuntimeBySessionAtom, (state) => {
          const current = state[sessionId];
          if (!current || current.streamStatus !== "error" ||
              current.messages.at(-1)?.id !== `live-assistant-${submittedAt}`) return state;
          return { ...state, [sessionId]: { ...current, streamStatus: "idle", statusMessage: "",
            statusKind: undefined, messages: current.messages.at(-1)?.parts.length
              ? current.messages : current.messages.slice(0, -1) } };
        });
      },
      show(notice) {
        store.set(promptNoticesAtom, (state) => {
          if (!notice && !state[noticeKey]) return state;
          const next = { ...state };
          if (notice) next[noticeKey] = {
            profile: ownerProfile, sessionId: target.sessionId,
            ...(target.kind === "existing" && target.queuedEntryId ? { queuedEntryId: target.queuedEntryId } : {}),
            ...(target.recoveryGroupId ? { recoveryGroupId: target.recoveryGroupId } : {}),
            ...notice, messageId: userId, text: optimisticDisplayText, refreshAfterTurn,
            observeHistory(id, history) {
              if (matchesHistory(id, history)) confirmDelivery();
            },
          };
          else delete next[noticeKey];
          return next;
        });
      },
    });
    if (initialDone) await initialDone;
  }, [
    store, beginPrompt, failPrompt, sendPrompt, setSessionReasoningEffort,
    dispatchCommand, attachImage, attachImageBytes, attachFile, detectDroppedPath,
  ]);
}
