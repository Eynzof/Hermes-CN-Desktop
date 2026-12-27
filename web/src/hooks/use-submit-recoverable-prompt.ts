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
import { promptNoticeKey, promptNoticesAtom, replayModelBySessionAtom } from "@/stores/prompt-recovery";
import { mergeHermesUIMessages, messagesResponseToHermesUIMessages } from "@/components/chat/message-adapter";
import { markRecentlySentUserMessage } from "@/components/chat/send-transition";
import { hasPromptReceipt, submitRecoverablePrompt } from "@/lib/prompt-delivery";
import { confirmSessionModel } from "@/lib/confirm-session-model";
import { useOptionalConfirm } from "@/lib/use-confirm";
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
  defaultModel?: ComposerSubmitPayload["modelSelection"] | null;
} & (
  | { kind: "new"; open(): void }
  | { kind: "existing"; persistentId?: string; connect(): Promise<string>; queued?: boolean; stoppedTurn?: Promise<StopOutcome> }
);

// A fresh snapshot prevents an earlier identical prompt from looking like delivery of this one.
// An unavailable history disables row-based proof. RPC receipts remain usable.
async function readPreSendBoundary(id: string, previous?: HermesUIMessage): Promise<number | undefined> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3000);
  try {
    const limit = previous ? 24 : 1;
    const history = await fetchJSON(
      withProfileQuery(
        `/api/sessions/${encodeURIComponent(id)}/messages?order=latest&limit=${limit}&inline_images=false`,
        sessionProfileOf(id),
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

const declineGuardedModel = async () => false;

export function useSubmitRecoverablePrompt(gateway: ReturnType<typeof useGateway>) {
  const store = useStore();
  // Outside the app shell (isolated widgets/tests) a guarded pick is declined, never silently accepted.
  const confirm = useOptionalConfirm()?.confirm ?? declineGuardedModel;
  const {
    beginPrompt, failPrompt, sendPrompt, setSessionModel, setSessionReasoningEffort,
    dispatchCommand, attachImage, attachImageBytes, attachFile, detectDroppedPath,
  } = gateway;

  return useCallback(async (target: Target, payload: ComposerSubmitPayload, controls: ComposerSubmitControls) => {
    const submittedAt = Math.max(Date.now(), lastSubmissionTime + 1);
    lastSubmissionTime = submittedAt;
    const workspacePath = payload.workspacePath?.trim();
    const profile = store.get(activeProfileAtom);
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
      beginPrompt(sessionId, optimisticDisplayText, submittedAt, optimisticDisplayImages);
      if (workspacePath) {
        rememberWorkspaceProject(workspacePath, undefined, { implicit: true });
        rememberSessionWorkspace(sessionId, workspacePath);
      }
      target.open();
    }
    const noticeKey = promptNoticeKey(profile, target.sessionId, userId);
    let localCount = target.kind === "new" ? 1 : undefined;
    let boundary: number | null | undefined = target.kind === "new" ? null : undefined;
    let optimisticSessionId = target.kind === "new" ? sessionId : undefined;
    const paths = new Map<string, string>();
    const files = new Map<string, FileAttachResult>();
    const sentPrompts = new Set<string>();
    function requireOriginalProfile() {
      if (store.get(activeProfileAtom) !== profile) throw new Error("档案已切换，请切回原档案后重新发送");
    }
    let persistentSessionId = (target.kind === "existing" && target.persistentId) || resolvePersistentSessionId(sessionId);
    function matchesHistory(id: string, history: MessagesResponse) {
      if (store.get(activeProfileAtom) !== profile || !id || id !== persistentSessionId) return false;
      const currentCount = store.get(chatRuntimeBySessionAtom)[sessionId]?.localPromptCount;
      return localCount !== undefined && (currentCount ?? 0) === localCount && hasPromptReceipt(history.messages, id, boundary, sentPrompts);
    }
    async function wasDelivered() {
      if (!sentPrompts.size || store.get(activeProfileAtom) !== profile) return false;
      persistentSessionId = resolvePersistentSessionId(sessionId) ?? persistentSessionId;
      if (!persistentSessionId || persistentSessionId === sessionId) {
        const title = await getGatewayClient().request<{ session_key?: string }>(
          "session.title", { session_id: sessionId }, { timeoutMs: 4000, connectTimeoutMs: 4000 },
        );
        persistentSessionId = title.session_key || sessionId;
        rememberSessionProfile(persistentSessionId, sessionProfileOf(sessionId));
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      try {
        const history = await fetchSessionMessages(persistentSessionId, controller.signal);
        if (!matchesHistory(persistentSessionId, history)) return false;
        queryClient.setQueryData(
          ["session-messages", sessionProfileOf(persistentSessionId) ?? profile, persistentSessionId],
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
    const confirmDelivery = submitRecoverablePrompt({
      async send(dispatch, retry) {
        requireOriginalProfile();
        dispatch.beforeSend();
        if (target.kind === "existing") {
          sessionId = await target.connect();
          requireOriginalProfile();
          dispatch.beforeSend();
          persistentSessionId = resolvePersistentSessionId(sessionId) ?? target.persistentId;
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
          beginPrompt(sessionId, optimisticDisplayText, submittedAt, optimisticDisplayImages, sameAttempt);
          if (!sameAttempt) localCount = store.get(chatRuntimeBySessionAtom)[sessionId]?.localPromptCount;
          optimisticSessionId = sessionId;
        }
        if (workspacePath && target.kind === "existing") {
          rememberWorkspaceProject(workspacePath, undefined, { implicit: true });
          rememberSessionWorkspace(sessionId, workspacePath);
          rememberSessionWorkspace(target.sessionId, workspacePath);
          if (persistentSessionId) rememberSessionWorkspace(persistentSessionId, workspacePath);
        }
        const modelKey = JSON.stringify([profile, persistentSessionId ?? sessionId]);
        const previousReplay = store.get(replayModelBySessionAtom)[modelKey];
        const selected = payload.modelSelection ?? (retry ? target.defaultModel : undefined);
        const replay = retry || (target.kind === "existing" && target.queued);
        const restoreComposerModel = previousReplay && selected &&
          (selected.model !== previousReplay.model || selected.provider !== previousReplay.provider);
        if (selected?.model && (target.kind === "new" || replay || restoreComposerModel)) {
          // A pick accepted earlier for this session is re-sent as confirmed.
          await confirmSessionModel(setSessionModel, confirm, sessionId, selected.model, selected.provider);
        }
        if (replay && selected) {
          store.set(replayModelBySessionAtom, (models) => ({ ...models, [modelKey]: selected }));
        } else if (previousReplay) {
          store.set(replayModelBySessionAtom, (models) => {
            const next = { ...models };
            delete next[modelKey];
            return next;
          });
        }
        dispatch.beforeSend();
        if (payload.reasoningEffort && (target.kind === "new" || retry || target.queued)) {
          await setSessionReasoningEffort(sessionId, payload.reasoningEffort);
        }
        dispatch.beforeSend();
        // Always stage commands and images/files against the target session's
        // owning profile, not the ambient active profile (cross-profile chats
        // run on B while A is active, #5).
        const stagingProfile = sessionProfileOf(sessionId) ?? profile;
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
            notice.profile === profile && notice.messageId !== userId && notice.status !== "unsent" &&
            resolvePersistentSessionId(notice.sessionId) === persistentSessionId);
          if (!pendingEarlier) {
            const previous = store.get(chatRuntimeBySessionAtom)[sessionId]?.messages
              .filter((message) => message.role === "user" && message.id !== userId).at(-1);
            historyBoundary = readPreSendBoundary(persistentSessionId, previous);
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
        await sendPrompt(sessionId, prepared.promptText, {
          afterStop: !retry && stopOutcome !== undefined,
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
      },
      wasDelivered,
      failed(error) { failPrompt(sessionId, error, submittedAt); },
      recovered() {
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
            profile, sessionId: target.sessionId,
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
  }, [
    store, confirm, beginPrompt, failPrompt, sendPrompt, setSessionModel, setSessionReasoningEffort,
    dispatchCommand, attachImage, attachImageBytes, attachFile, detectDroppedPath,
  ]);
}
