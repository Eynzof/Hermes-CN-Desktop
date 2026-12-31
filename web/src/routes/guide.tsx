import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { formatOperationError } from "@/lib/error-normalizer";
import { useSetAtom } from "jotai";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Alert } from "@hermes/shared-ui";
import { useCommunityFeed } from "@/hooks/use-community-feed";
import { useModelInfo } from "@/hooks/use-config";
import { useGateway } from "@/hooks/use-gateway";
import {
  CHIEF_OF_STAFF_DEFAULT_TITLE,
  provisionDefaultChiefOfStaff,
} from "@/lib/bots/default-chief-of-staff";
import { openExternalUrl } from "@/lib/external-links";
import {
  hasConfiguredModel,
  markOnboardingCompleted,
  markOnboardingSkipped,
  readOnboardingState,
  resolveInitialGuideStep,
  setDefaultAgentSeed,
  setOnboardingLastStep,
  type OnboardingStep,
} from "@/lib/onboarding-state";
import { runtime } from "@/lib/runtime";
import { enterDemoMode } from "@/demo/flag";
import { activeSessionIdAtom } from "@/stores/ui";
import { ExternalConnectionDrawer } from "@/components/onboarding/external-connection-drawer";
import { OnboardingHeader } from "@/components/onboarding/onboarding-header";
import { StepModelSetup } from "@/components/onboarding/step-model-setup";
import { StepQuickTour } from "@/components/onboarding/step-quick-tour";
import { StepWelcome } from "@/components/onboarding/step-welcome";
import s from "./guide.module.css";

function subscribeRuntime(listener: () => void) {
  window.addEventListener("hermes-runtime-changed", listener);
  return () => window.removeEventListener("hermes-runtime-changed", listener);
}

export function GuideRoute() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const setActiveSessionId = useSetAtom(activeSessionIdAtom);
  const { createSession, setSessionTitle } = useGateway();
  const [searchParams] = useSearchParams();
  const community = useCommunityFeed();
  const backendReady = useSyncExternalStore(subscribeRuntime, () => runtime.isBackendReady());
  const { data: modelInfo } = useModelInfo();
  const hasModel = hasConfiguredModel(modelInfo);

  const replay = searchParams.get("replay") === "1";
  const explicitStep = searchParams.get("step");
  const showChiefOfStaffCard = !replay && readOnboardingState().defaultAgentSeed === "unseeded";
  const modelSavedInGuideRef = useRef(false);
  const [createChiefOfStaff, setCreateChiefOfStaff] = useState(true);
  const [chiefOfStaffTitle, setChiefOfStaffTitle] = useState(CHIEF_OF_STAFF_DEFAULT_TITLE);

  const [step, setStep] = useState<OnboardingStep>(() =>
    resolveInitialGuideStep({
      explicitStep,
      replay,
      state: readOnboardingState(),
      hasModel,
    }),
  );
  // Only auto-advance Step 2 → Step 3 when the user *reopened* the app at
  // lastStep === 2 with a model already saved — never when they explicitly
  // clicked from Step 1 into Step 2 during this session.
  const resumedAtStep2Ref = useRef(
    !replay && !explicitStep && readOnboardingState().lastStep === 2,
  );
  const [externalOpen, setExternalOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  // If the user explicitly linked to ?step=2|3 while already mounted on /guide,
  // honor the requested step.
  useEffect(() => {
    if (explicitStep === "1") setStep(1);
    else if (explicitStep === "2") setStep(2);
    else if (explicitStep === "3") setStep(3);
  }, [explicitStep]);

  // If a first-run user saved a model at Step 2 before closing the app and
  // modelInfo finishes loading shortly after mount, jump smoothly to Step 3.
  useEffect(() => {
    if (!resumedAtStep2Ref.current) return;
    if (step === 2 && hasModel) {
      resumedAtStep2Ref.current = false;
      setStep(3);
    }
  }, [hasModel, step]);

  // Poll desktop control state gently while local engine is still warming up in
  // the background so Step 1 status dot flips to ready without user interaction.
  useEffect(() => {
    if (backendReady || runtime.platform === "web") return;
    const desktop = window.hermesDesktop;
    if (!desktop?.getDesktopControlState) return;
    let alive = true;
    const poll = async () => {
      try {
        const snapshot = await desktop.getDesktopControlState?.();
        if (alive && snapshot?.ok) runtime.applyRuntimeControlResult(snapshot);
      } catch {
        // Ignore transient startup errors while engine boots.
      }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), 2000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [backendReady]);

  const goStep = useCallback(
    (nextStep: OnboardingStep) => {
      resumedAtStep2Ref.current = false;
      setStep(nextStep);
      setError("");
      if (!replay) setOnboardingLastStep(nextStep);
    },
    [replay],
  );

  const persistGuideState = useCallback(
    async (target: "completed" | "deferred") => {
      const shouldPersistFirstCompletion =
        target === "completed" &&
        modelSavedInGuideRef.current &&
        readOnboardingState().completedAt === null;
      if (replay && !shouldPersistFirstCompletion) return;
      const desktop = typeof window === "undefined" ? undefined : window.hermesDesktop;
      if (desktop?.setGuideState) {
        const result = await desktop.setGuideState(target);
        if (!result.ok) {
          throw new Error(result.error ?? "没能保存引导进度，请重试。");
        }
        runtime.applyRuntimeControlResult(result);
      } else if (typeof window !== "undefined" && window.__HERMES_RUNTIME__) {
        window.__HERMES_RUNTIME__.guideState = target;
        window.dispatchEvent(new Event("hermes-runtime-changed"));
      }
    },
    [replay],
  );

  const leaveGuide = useCallback(
    async (outcome: "completed" | "deferred", targetPath: string) => {
      setBusy(true);
      setError("");
      try {
        await persistGuideState(outcome);
        let destination = targetPath;
        const shouldMarkFirstCompletion =
          outcome === "completed" &&
          modelSavedInGuideRef.current &&
          readOnboardingState().completedAt === null;
        if (!replay || shouldMarkFirstCompletion) {
          if (outcome === "completed") {
            markOnboardingCompleted();
            if (!replay && showChiefOfStaffCard) {
              if (!createChiefOfStaff) {
                setDefaultAgentSeed("skipped");
              } else {
                try {
                  const seeded = await provisionDefaultChiefOfStaff({
                    title: chiefOfStaffTitle,
                    source: "onboarding",
                    replay,
                    sessionCreator: { createSession, setSessionTitle },
                    queryClient,
                  });
                  const modelReady = hasModel || modelSavedInGuideRef.current;
                  if (
                    targetPath === "/" &&
                    modelReady &&
                    seeded.status === "created" &&
                    seeded.route
                  ) {
                    if (seeded.sessionId) setActiveSessionId(seeded.sessionId);
                    destination = seeded.route;
                  }
                } catch (provisionError) {
                  // Never block entering the workbench; seed remains unseeded for manual retry.
                  console.warn("引导结束时创建默认幕僚长失败，已跳过", provisionError);
                }
              }
            }
          } else {
            markOnboardingSkipped();
            if (readOnboardingState().defaultAgentSeed === "unseeded") {
              setDefaultAgentSeed("skipped");
            }
          }
        }
        navigate(destination, { replace: true });
      } catch (cause) {
        setError(formatOperationError(cause, "保存引导状态"));
      } finally {
        setBusy(false);
      }
    },
    [
      chiefOfStaffTitle,
      createChiefOfStaff,
      createSession,
      hasModel,
      navigate,
      persistGuideState,
      queryClient,
      replay,
      setActiveSessionId,
      setSessionTitle,
      showChiefOfStaffCard,
    ],
  );

  const handleExternalApplied = useCallback(async () => {
    setBusy(true);
    setError("");
    try {
      await persistGuideState("completed");
      if (!replay) markOnboardingCompleted();
      setExternalOpen(false);
      if (runtime.platform === "web") {
        navigate("/", { replace: true });
        return;
      }
      // External/remote connection switched the underlying backend target;
      // reload the shell to bind cleanly to the new host.
      window.location.hash = "#/";
      window.location.reload();
    } catch (cause) {
      setError(formatOperationError(cause, "切换连接配置", "connection"));
    } finally {
      setBusy(false);
    }
  }, [navigate, persistGuideState, replay]);

  return (
    <main className={s.page} data-testid="guide-scroll-container">
      <OnboardingHeader
        currentStep={step}
        replay={replay}
        busy={busy}
        onSelectStep={goStep}
        onSkip={() => void leaveGuide(replay ? "completed" : "deferred", "/")}
      />

      <div className={s.body}>
        {error && (
          <div className={s.errorBar}>
            <Alert tone="danger" size="sm">{error}</Alert>
          </div>
        )}

        {step === 1 && (
          <StepWelcome
            backendReady={backendReady}
            replay={replay}
            onStart={() => goStep(2)}
            onEnterDemo={() =>
              void enterDemoMode({
                returnPath: replay ? "/guide?replay=1" : "/guide",
                enteredFromGuide: true,
                hadConfiguredModel: hasModel,
                navigate,
              })
            }
            onOpenExternalConnection={() => setExternalOpen(true)}
            onOpenCommunity={() => void openExternalUrl(community.groupsPageUrl)}
          />
        )}

        {step === 2 && (
          <StepModelSetup
            backendReady={backendReady}
            replay={replay}
            onBack={() => goStep(1)}
            onSkip={() => {
              if (replay) {
                goStep(3);
              } else {
                void leaveGuide("deferred", "/");
              }
            }}
            onSaved={() => {
              modelSavedInGuideRef.current = true;
              goStep(3);
            }}
          />
        )}

        {step === 3 && (
          <StepQuickTour
            replay={replay}
            busy={busy}
            showChiefOfStaffCard={showChiefOfStaffCard}
            createChiefOfStaff={createChiefOfStaff}
            chiefOfStaffTitle={chiefOfStaffTitle}
            onToggleChiefOfStaff={setCreateChiefOfStaff}
            onChiefOfStaffTitleChange={setChiefOfStaffTitle}
            onBack={() => goStep(2)}
            onBindImNow={() => void leaveGuide("completed", "/im/feishu")}
            onFinish={() => void leaveGuide("completed", "/")}
          />
        )}
      </div>

      <ExternalConnectionDrawer
        open={externalOpen}
        onOpenChange={setExternalOpen}
        onApplied={handleExternalApplied}
      />
    </main>
  );
}
