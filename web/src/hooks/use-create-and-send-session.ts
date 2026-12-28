import { useCallback } from "react";
import { useSetAtom } from "jotai";
import { useNavigate } from "react-router-dom";
import { useGateway } from "@/hooks/use-gateway";
import type {
  ComposerSubmitControls,
  ComposerSubmitPayload,
} from "@/components/chat/composer-types";
import type { ReasoningEffort } from "@/lib/reasoning-effort";
import { activeSessionIdAtom } from "@/stores/ui";
import { rememberSessionModelOverride } from "@/lib/session-model-override";
import { titleFromPrompt, titleWithSessionSuffix } from "@/lib/session-title";
import { useSubmitRecoverablePrompt } from "@/hooks/use-submit-recoverable-prompt";
import { ModelSelectionCancelled } from "@/lib/confirm-session-model";
import { awaitRoutePreload } from "@/lib/route-preload";
import { sessionRoute } from "@/lib/session-profile";

interface CreateAndSendOptions {
  defaultModel?: ComposerSubmitPayload["modelSelection"] | null;
  createSession?: (options?: {
    cwd?: string;
    reasoningEffort?: ReasoningEffort | null;
    model?: string | null;
    provider?: string | null;
    profile?: string | null;
  }) => Promise<string>;
  /** 在哪个档案里新建对话；不传是当前档案。 */
  profile?: string | null;
  /** Invoked synchronously right before switching route into the newly created session. */
  onBeforeOpen?: (sessionId: string, meta?: { title?: string }) => void;
}


export function useCreateAndSendSession() {
  const navigate = useNavigate();
  const gateway = useGateway();
  const submitPrompt = useSubmitRecoverablePrompt(gateway);
  const { createSession, closeSession, setSessionTitle } = gateway;
  const setActiveSessionId = useSetAtom(activeSessionIdAtom);

  return useCallback(async (
    payload: ComposerSubmitPayload,
    controls: ComposerSubmitControls,
    options?: CreateAndSendOptions,
  ) => {
    const startedAt = performance.now();
    const workspacePath = payload.workspacePath?.trim() || undefined;
    // Bake the composer's thinking-effort into session.create so the backend
    // builds the first-turn agent with the user's effort instead of its
    // medium default (lib/session-create.ts). The later config.set below
    // remains as a hot-update for adopted draft sessions and live agents.
    // Wait in parallel for in-flight DetailRoute/markdown preloads (capped at
    // 250ms) so switching routes never flashes a Suspense loading blank.
    const createModel = payload.modelSelection?.model?.trim() || undefined;
    const createProvider = createModel
      ? (payload.modelSelection?.provider?.trim() || undefined)
      : undefined;
    const [sessionId] = await Promise.all([
      (options?.createSession ?? createSession)({
        cwd: workspacePath,
        ...(payload.reasoningEffort
          ? { reasoningEffort: payload.reasoningEffort }
          : {}),
        ...(createModel ? { model: createModel } : {}),
        ...(createProvider ? { provider: createProvider } : {}),
        ...(options?.profile ? { profile: options.profile } : {}),
      }),
      awaitRoutePreload("detail", 250),
      awaitRoutePreload("markdown-renderer", 250),
    ]);
    const createdMs = Math.round(performance.now() - startedAt);
    const title = titleFromPrompt(payload.text || payload.attachments[0]?.name || "");
    if (payload.modelSelection?.model) {
      rememberSessionModelOverride(sessionId, payload.modelSelection);
    }
    try {
      await submitPrompt({
        kind: "new",
        sessionId,
        ownerProfile: options?.profile ?? undefined,
        defaultModel: options?.defaultModel,
        expectedSelection: payload.modelSelection ?? options?.defaultModel,
        open() {
          options?.onBeforeOpen?.(sessionId, { title });
          setActiveSessionId(sessionId);
          navigate(sessionRoute(sessionId, options?.profile));
          console.debug(`[new-session] opened after ${Math.round(performance.now() - startedAt)}ms (create ${createdMs}ms)`);
        },
      }, payload, controls);
    } catch (error) {
      // A pre-send failure before the chat opened (e.g. the profile switched):
      // drop the empty session this call created; the composer keeps the draft.
      if (error instanceof ModelSelectionCancelled) await closeSession(sessionId).catch(() => {});
      throw error;
    }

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
  }, [closeSession, createSession, submitPrompt, navigate, setActiveSessionId, setSessionTitle]);
}
