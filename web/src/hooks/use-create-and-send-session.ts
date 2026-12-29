import { useCallback } from "react";
import { useSetAtom, useStore } from "jotai";
import { useNavigate } from "react-router-dom";
import { useGateway } from "@/hooks/use-gateway";
import type {
  ComposerSubmitControls,
  ComposerSubmitPayload,
} from "@/components/chat/composer-types";
import { activeProfileAtom, activeSessionIdAtom } from "@/stores/ui";
import { rememberSessionModelOverride } from "@/lib/session-model-override";
import { titleFromPrompt, titleWithSessionSuffix } from "@/lib/session-title";
import { useSubmitRecoverablePrompt } from "@/hooks/use-submit-recoverable-prompt";
import { confirmSessionModel, ModelSelectionCancelled } from "@/lib/confirm-session-model";
import { useOptionalConfirm } from "@/lib/use-confirm";
import { awaitRoutePreload } from "@/lib/route-preload";
import { sessionRoute } from "@/lib/session-profile";
import {
  effectiveRouteTargetOf,
  expectedRouteTokenOf,
  parseRouteView,
  sameRouteTarget,
} from "@/lib/session-route";
import {
  readSessionRouteFromStore,
  setRouteMismatchAtom,
} from "@/stores/session-route";

const declineGuardedModel = async () => false;

interface CreateAndSendOptions {
  defaultModel?: ComposerSubmitPayload["modelSelection"] | null;
  /** An unclaimed, default-route draft from a legacy managed dashboard. */
  draftSessionId?: string;
  /** 在哪个档案里新建对话；不传是当前档案。 */
  profile?: string | null;
  /** Abort a late create or model confirmation if Home has gone away. */
  isCurrent?: () => boolean;
  /** Invoked synchronously right before switching route into the newly created session. */
  onBeforeOpen?: (sessionId: string, meta?: { title?: string }) => void;
}

function selectionsMatch(
  route: { model?: string | null; provider?: string | null } | null | undefined,
  desired: { model?: string | null; provider?: string | null } | null | undefined,
): boolean {
  if (!route?.model?.trim() || !desired?.model?.trim()) return true;
  if (desired.provider?.trim() && route.provider?.trim()) {
    return sameRouteTarget(route, desired);
  }
  return route.model.trim() === desired.model.trim();
}

export function useCreateAndSendSession() {
  const store = useStore();
  const navigate = useNavigate();
  const gateway = useGateway();
  const submitPrompt = useSubmitRecoverablePrompt(gateway);
  const confirm = useOptionalConfirm()?.confirm ?? declineGuardedModel;
  const { createSession, adoptCreatedSession, closeSession, setSessionModel, setSessionTitle, clearModelConfirmToken } = gateway;
  const setActiveSessionId = useSetAtom(activeSessionIdAtom);

  return useCallback(async (
    payload: ComposerSubmitPayload,
    controls: ComposerSubmitControls,
    options?: CreateAndSendOptions,
  ) => {
    const startedAt = performance.now();
    const workspacePath = payload.workspacePath?.trim() || undefined;
    const initialProfile = store.get(activeProfileAtom);
    const ownerProfile = options?.profile?.trim() || initialProfile;
    const isCurrent = () => store.get(activeProfileAtom) === initialProfile && (options?.isCurrent?.() ?? true);

    // H192 P0-6: NEVER bake an unconfirmed non-default model/provider into
    // session.create (Core skips _selection_guard_refusal on session.create and
    // exempts same-route mutations). Create the lazy default-profile session first,
    // then run guarded confirmSessionModel -> session.mutate(model) BEFORE opening
    // or submitting the first prompt.
    const [sessionId] = await Promise.all([
      options?.draftSessionId ?? createSession({
        cwd: workspacePath,
        activate: false,
        ...(payload.reasoningEffort
          ? { reasoningEffort: payload.reasoningEffort }
          : {}),
        ...(options?.profile ? { profile: options.profile } : {}),
      }),
      awaitRoutePreload("detail", 250),
      awaitRoutePreload("markdown-renderer", 250),
    ]);
    const createdMs = Math.round(performance.now() - startedAt);
    const title = titleFromPrompt(payload.text || payload.attachments[0]?.name || "");
    const desiredSelection = payload.modelSelection ?? options?.defaultModel ?? null;

    let frozenRecord = readSessionRouteFromStore(store, ownerProfile, [sessionId]);
    let frozenRoute = frozenRecord?.route ?? null;
    const initialTarget = effectiveRouteTargetOf(frozenRoute);
    const explicitSelection = payload.modelSelection?.model?.trim() ? payload.modelSelection : null;
    const needsGuardedModelSwitch = Boolean(
      explicitSelection &&
        (!frozenRoute ||
          Boolean(frozenRoute.pending) ||
          !selectionsMatch(initialTarget, explicitSelection)),
    );

    if (!isCurrent()) {
      await closeSession(sessionId, ownerProfile).catch(() => {});
      throw new ModelSelectionCancelled();
    }
    if (needsGuardedModelSwitch && explicitSelection) {
      try {
        const switched = await confirmSessionModel(
          (sid, model, provider, confirmed) => {
            if (!isCurrent()) throw new ModelSelectionCancelled();
            return setSessionModel(sid, model, provider, confirmed, ownerProfile);
          },
          (dialog) => isCurrent() ? confirm(dialog) : Promise.resolve(false),
          sessionId,
          explicitSelection.model,
          explicitSelection.provider,
          {
            profile: ownerProfile,
            onCancel: () => clearModelConfirmToken?.(sessionId, ownerProfile),
          },
        );
        if (!isCurrent()) throw new ModelSelectionCancelled();
        const wireRoute = parseRouteView(switched?.route);
        if (wireRoute) {
          frozenRoute = wireRoute;
          frozenRecord = {
            route: wireRoute,
            fromWireRouteView: true,
            origin: "rpc_mutate",
            observedAt: Date.now(),
            observedSeq: 0,
          };
        } else {
          frozenRecord = readSessionRouteFromStore(store, ownerProfile, [sessionId]);
          frozenRoute = frozenRecord?.route ?? null;
        }
      } catch (error) {
        // User declined cost/data-policy confirmation or switch failed before sending:
        // drop the empty session, keep the Home composer draft, and never open/send.
        await closeSession(sessionId, ownerProfile).catch(() => {});
        throw error;
      }
    }

    adoptCreatedSession(sessionId);
    let opened = false;
    const openSession = () => {
      options?.onBeforeOpen?.(sessionId, { title });
      setActiveSessionId(sessionId);
      navigate(sessionRoute(sessionId, options?.profile));
      opened = true;
      console.debug(
        `[new-session] opened after ${Math.round(performance.now() - startedAt)}ms (create ${createdMs}ms)`,
      );
    };

    // H192 P0-4: Verify the effective authoritative wire target (pending ?? active,
    // NOT only active route.model) matches what Home Composer displayed and is not
    // awaiting confirmation. On any drift or injected pending mismatch, open with
    // RouteMismatchBanner + preserved draft instead of sending on the wrong model.
    const effectiveTarget = effectiveRouteTargetOf(frozenRoute);
    const hasUnmatchedPending = Boolean(
      frozenRoute?.pending &&
        (!desiredSelection?.model || !selectionsMatch(effectiveTarget, desiredSelection)),
    );
    if (
      frozenRecord?.fromWireRouteView &&
      frozenRoute &&
      (Boolean(effectiveTarget?.awaitingConfirm) ||
        hasUnmatchedPending ||
        (desiredSelection?.model && !selectionsMatch(effectiveTarget, desiredSelection)))
    ) {
      store.set(setRouteMismatchAtom, {
        profile: ownerProfile,
        sessionId,
        expectedModel: desiredSelection?.model,
        expectedProvider: desiredSelection?.provider,
        actualRoute: frozenRoute,
        draft: {
          text: payload.text,
          attachments: payload.attachments,
          workspacePath: payload.workspacePath,
          reasoningEffort: payload.reasoningEffort,
          skillCommandNames: payload.skillCommandNames,
        },
        actionKind: "send",
        createdAt: Date.now(),
      });
      openSession();
      return sessionId;
    }

    if (explicitSelection) {
      rememberSessionModelOverride(sessionId, explicitSelection);
    }

    const frozenExpectedRoute = frozenRecord?.fromWireRouteView
      ? expectedRouteTokenOf(frozenRoute)
      : undefined;

    try {
      // Strip modelSelection from payload so useSubmitRecoverablePrompt NEVER replays
      // setSessionModel on initial send or on any subsequent retry (H192 P0-4).
      const { modelSelection: _appliedSelection, ...sendPayload } = payload;
      await submitPrompt(
        {
          kind: "new",
          sessionId,
          ownerProfile,
          expectedRoute: frozenExpectedRoute,
          expectedSelection: desiredSelection,
          open: openSession,
        },
        sendPayload,
        controls,
      );
    } catch (error) {
      if (!opened) {
        await closeSession(sessionId, ownerProfile).catch(() => {});
      }
      throw error;
    }

    if (title) {
      void setSessionTitle(sessionId, title, ownerProfile).catch((titleError) => {
        const fallbackTitle = titleWithSessionSuffix(title, sessionId);
        if (!fallbackTitle || fallbackTitle === title) {
          console.warn("Failed to set session title:", titleError);
          return;
        }
        void setSessionTitle(sessionId, fallbackTitle, ownerProfile).catch(() => {
          console.warn("Failed to set fallback session title:", titleError);
        });
      });
    }

    return sessionId;
  }, [
    adoptCreatedSession,
    clearModelConfirmToken,
    closeSession,
    confirm,
    createSession,
    navigate,
    setActiveSessionId,
    setSessionModel,
    setSessionTitle,
    store,
    submitPrompt,
  ]);
}
