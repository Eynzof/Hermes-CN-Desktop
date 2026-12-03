import { useCallback } from "react";
import { useSetAtom } from "jotai";
import { useNavigate } from "react-router-dom";
import { useGateway } from "@/hooks/use-gateway";
import { GatewayResultError, humanizeGatewayError } from "@/lib/gateway-result";
import type {
  ComposerSubmitControls,
  ComposerSubmitPayload,
} from "@/components/chat/composer-types";
import type { ReasoningEffort } from "@/lib/reasoning-effort";
import { activeSessionIdAtom } from "@/stores/ui";
import { rememberSessionModelOverride } from "@/lib/session-model-override";
import { titleFromPrompt, titleWithSessionSuffix } from "@/lib/session-title";
import { useSubmitRecoverablePrompt } from "@/hooks/use-submit-recoverable-prompt";

interface CreateAndSendOptions {
  defaultModel?: ComposerSubmitPayload["modelSelection"] | null;
  createSession?: (options?: { cwd?: string; reasoningEffort?: ReasoningEffort | null }) => Promise<string>;
}


export function useCreateAndSendSession() {
  const navigate = useNavigate();
  const gateway = useGateway();
  const submitPrompt = useSubmitRecoverablePrompt(gateway);
  const { createSession, setSessionTitle } = gateway;
  const setActiveSessionId = useSetAtom(activeSessionIdAtom);

  return useCallback(async (
    payload: ComposerSubmitPayload,
    controls: ComposerSubmitControls,
    options?: CreateAndSendOptions,
  ) => {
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
    if (payload.modelSelection?.model) {
      rememberSessionModelOverride(sessionId, payload.modelSelection);
    }
    await submitPrompt({
      kind: "new", sessionId, defaultModel: options?.defaultModel,
      open() {
        setActiveSessionId(sessionId);
        navigate(`/tasks/${sessionId}`);
      },
    }, payload, controls);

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

    await submitted;
    return sessionId;
  }, [createSession, submitPrompt, navigate, setActiveSessionId, setSessionTitle]);
}
