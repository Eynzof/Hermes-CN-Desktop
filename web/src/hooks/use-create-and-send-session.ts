import { useCallback } from "react";
import type { FileAttachResult, MessagesResponse } from "@hermes/protocol";
import { useSetAtom, useStore } from "jotai";
import { useNavigate } from "react-router-dom";
import { useGateway } from "@/hooks/use-gateway";
import type {
  ComposerSubmitControls,
  ComposerSubmitPayload,
} from "@/components/chat/composer-types";
import type { ReasoningEffort } from "@/lib/reasoning-effort";
import { activeProfileAtom, activeSessionIdAtom } from "@/stores/ui";
import { chatRuntimeBySessionAtom } from "@/stores/chat";
import { firstPromptNoticeKey, firstPromptNoticesAtom } from "@/stores/first-prompt-recovery";
import { hasFirstPromptReceipt, submitFirstPrompt } from "@/lib/first-prompt-delivery";
import { resolvePersistentSessionId } from "@/lib/session-map";
import { getGatewayClient } from "@/lib/gateway-client";
import { fetchSessionMessages } from "@/hooks/use-sessions";
import { queryClient } from "@/lib/query-client";
import { buildComposerDisplayText, prepareComposerPrompt } from "@/lib/composer-prompt";
import { resolveComposerSkillCommand } from "@/lib/composer-skills";
import { rememberSessionModelOverride } from "@/lib/session-model-override";
import { titleFromPrompt, titleWithSessionSuffix } from "@/lib/session-title";
import { isRemoteConnection, readFileDataUrl, readImageBytesFromPath, uploadAttachmentFile } from "@/lib/transport";
import {
  rememberSessionWorkspace,
  rememberWorkspaceProject,
} from "@/lib/workspaces";

interface CreateAndSendOptions {
  defaultModel?: ComposerSubmitPayload["modelSelection"] | null;
  createSession?: (options?: { cwd?: string; reasoningEffort?: ReasoningEffort | null }) => Promise<string>;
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

export function useCreateAndSendSession() {
  const navigate = useNavigate();
  const store = useStore();
  const {
    createSession,
    beginPrompt,
    failPrompt,
    sendPrompt,
    setSessionTitle,
    setSessionModel,
    setSessionReasoningEffort,
    dispatchCommand,
    attachImage,
    attachImageBytes,
    attachFile,
    detectDroppedPath,
  } = useGateway();
  const setActiveSessionId = useSetAtom(activeSessionIdAtom);

  return useCallback(async (
    payload: ComposerSubmitPayload,
    controls: ComposerSubmitControls,
    options?: CreateAndSendOptions,
  ) => {
    const submittedAt = Date.now();
    const workspacePath = payload.workspacePath?.trim() || undefined;
    // Bake the composer's thinking-effort into session.create so the backend
    // builds the first-turn agent with the user's effort instead of its
    // medium default (lib/session-create.ts). The later config.set below
    // remains as a hot-update for adopted draft sessions and live agents.
    const sessionId = await (options?.createSession ?? createSession)({
      cwd: workspacePath,
      ...(payload.reasoningEffort
        ? { reasoningEffort: payload.reasoningEffort }
        : {}),
    });
    const title = titleFromPrompt(payload.text || payload.attachments[0]?.name || "");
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

    if (payload.modelSelection?.model) {
      rememberSessionModelOverride(sessionId, payload.modelSelection);
    }
    if (workspacePath) {
      rememberWorkspaceProject(workspacePath);
      rememberSessionWorkspace(sessionId, workspacePath);
    }

    beginPrompt(sessionId, optimisticDisplayText, submittedAt, optimisticDisplayImages);
    setActiveSessionId(sessionId);
    navigate(`/tasks/${sessionId}`);

    const profile = store.get(activeProfileAtom);
    const noticeKey = firstPromptNoticeKey(profile, sessionId);
    const userId = `live-user-${submittedAt}`;
    const paths = new Map<string, string>();
    const files = new Map<string, FileAttachResult>();
    const sentPrompts = new Set<string>();
    function requireOriginalProfile() {
      if (store.get(activeProfileAtom) !== profile) throw new Error("请返回原档案重新发送");
    }
    let persistentSessionId = resolvePersistentSessionId(sessionId);
    function matchesHistory(id: string, history: MessagesResponse) {
      if (store.get(activeProfileAtom) !== profile || !id || id !== persistentSessionId) return false;
      return hasFirstPromptReceipt(history.messages, id, store.get(chatRuntimeBySessionAtom)[sessionId]?.localPromptCount, sentPrompts);
    }
    async function wasDelivered() {
      if (!sentPrompts.size || store.get(activeProfileAtom) !== profile) return false;
      persistentSessionId = resolvePersistentSessionId(sessionId);
      if (!persistentSessionId || persistentSessionId === sessionId) {
        const title = await getGatewayClient().request<{ session_key?: string }>(
          "session.title", { session_id: sessionId }, { timeoutMs: 4000, connectTimeoutMs: 4000 },
        );
        persistentSessionId = title.session_key || sessionId;
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      try {
        const history = await fetchSessionMessages(persistentSessionId, controller.signal);
        if (!matchesHistory(persistentSessionId, history)) return false;
        queryClient.setQueryData(["session-messages", profile, persistentSessionId], history);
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
    const confirmDelivery = submitFirstPrompt({
      async send(dispatch, retry) {
        requireOriginalProfile();
        dispatch.beforeSend();
        if (retry) {
          const current = store.get(chatRuntimeBySessionAtom)[sessionId];
          if (current?.activeAssistantId && current.activeAssistantId !== `live-assistant-${submittedAt}`) {
            throw new Error("请等当前回复结束后重新发送");
          }
          beginPrompt(sessionId, optimisticDisplayText, submittedAt, optimisticDisplayImages, true);
        }
        const selection = payload.modelSelection ?? (retry ? options?.defaultModel : undefined);
        if (selection?.model) {
          // Composer selection is the user's explicit source of truth.  Do not
          // skip this just because /api/model/info already reports the same
          // model: that REST value comes from config.yaml, while the live
          // gateway process may still carry an older HERMES_MODEL or a
          // prewarmed draft session built before the config save.
          await setSessionModel(
            sessionId,
            selection.model,
            selection.provider,
          );
        }
        dispatch.beforeSend();
        if (payload.reasoningEffort) {
          await setSessionReasoningEffort(sessionId, payload.reasoningEffort);
        }
        dispatch.beforeSend();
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
        const preparation = prepareComposerPrompt(sessionId, payload, {
          attachImage,
          attachImageBytes,
          attachFile,
          remote: isRemoteConnection(),
          readImageBytes: readImageBytesFromPath,
          readFileDataUrl,
          detectDroppedPath,
          uploadFile: uploadAttachmentFile,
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
          detachImage: (sid, path) => getGatewayClient().request("image.detach", { session_id: sid, path }),
        });
        staging = preparation;
        const prepared = await preparation.finally(() => {
          if (staging === preparation) staging = undefined;
        });
        dispatch.beforeSend();
        await sendPrompt(sessionId, prepared.promptText, {
          dispatch: {
            lateReceipt: dispatch.lateReceipt,
            beforeSend() { requireOriginalProfile(); dispatch.beforeSend(); },
            onDispatched() {
              dispatch.onDispatched();
              sentPrompts.add(prepared.promptText);
            },
          },
          displayText: prepared.displayText,
          displayImages: prepared.displayImages,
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
        store.set(firstPromptNoticesAtom, (state) => {
          if (!notice && !state[noticeKey]) return state;
          const next = { ...state };
          if (notice) next[noticeKey] = {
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

    if (title) {
      void setSessionTitle(sessionId, title).catch((titleError) => {
        const fallbackTitle = titleWithSessionSuffix(title, sessionId);
        if (!fallbackTitle || fallbackTitle === title) {
          console.warn("Failed to set session title:", titleError);
          return;
        }
        void setSessionTitle(sessionId, fallbackTitle).catch(() => {
          console.warn("Failed to set fallback session title:", titleError);
        });
      });
    }

    return sessionId;
  }, [
    attachImage,
    attachImageBytes,
    attachFile,
    beginPrompt,
    createSession,
    detectDroppedPath,
    dispatchCommand,
    failPrompt,
    navigate,
    store,
    sendPrompt,
    setActiveSessionId,
    setSessionModel,
    setSessionReasoningEffort,
    setSessionTitle,
  ]);
}
