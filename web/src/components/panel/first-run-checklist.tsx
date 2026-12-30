import { useEffect, useState } from "react";
import { useSetAtom } from "jotai";
import { useNavigate } from "react-router-dom";
import {
  AiSkillsIcon,
  CtrlArrowRightIcon,
  CtrlCheckIcon,
  CtrlCloseIcon,
} from "@hermes/icons";
import { Button } from "@hermes/shared-ui";
import { MemoryBridgeHint } from "@/components/memory/memory-bridge-hint";
import { AgentBlobAvatar } from "@/components/bots/agent-avatar";
import { useAgents, useProvisionChiefOfStaff } from "@/hooks/use-agents";
import { useModelInfo } from "@/hooks/use-config";
import { useStatus } from "@/hooks/use-status";
import {
  CHIEF_OF_STAFF_DEFAULT_BLOB,
  CHIEF_OF_STAFF_PROFILE,
} from "@/lib/bots/default-chief-of-staff";
import {
  dismissOnboardingChecklist,
  resolveChecklistProgress,
  shouldShowFirstRunChecklist,
  useOnboardingState,
} from "@/lib/onboarding-state";
import {
  addBookmarkedWorkspace,
  readBookmarkedWorkspaces,
  subscribeSessionFoldersChanges,
} from "@/lib/session-folders";
import {
  readWorkspaceProjects,
  subscribeWorkspaceChanges,
  writeWorkspacePath,
  type WorkspaceProject,
} from "@/lib/workspaces";
import { WorkspacePickerModal } from "@/components/composer/workspace-picker";
import { composerPrefillAtom } from "@/stores/panel";
import { enterDemoMode, isDemoMode } from "@/demo/flag";
import { trackDemoModeEntryClick } from "@/lib/telemetry-hooks";
import { formatFriendlyModelLabel } from "@/components/onboarding/onboarding-presets";
import s from "./first-run-checklist.module.css";

export const FIRST_RUN_PROMPT_CHIPS = [
  "帮我整理桌面文件夹方案",
  "把会议纪要做成可预览网页",
  "列出你现在能帮我做什么",
] as const;

export interface FirstRunChecklistProps {
  sessionsCount: number;
  sessionsLoading?: boolean;
}

export function FirstRunChecklist({
  sessionsCount,
  sessionsLoading = false,
}: FirstRunChecklistProps) {
  const navigate = useNavigate();
  const setPrefill = useSetAtom(composerPrefillAtom);
  const { data: modelInfo, isLoading: modelLoading } = useModelInfo();
  const { data: status } = useStatus();
  const { profiles, isLoading: agentsLoading } = useAgents();
  const provisionChief = useProvisionChiefOfStaff();
  const onboardingState = useOnboardingState();
  const [projects, setProjects] = useState<WorkspaceProject[]>(readWorkspaceProjects);
  const [bookmarkedWorkspaces, setBookmarkedWorkspaces] = useState<string[]>(
    readBookmarkedWorkspaces,
  );
  const [pickerOpen, setPickerOpen] = useState(false);

  useEffect(
    () => subscribeWorkspaceChanges(() => setProjects(readWorkspaceProjects())),
    [],
  );
  useEffect(
    () =>
      subscribeSessionFoldersChanges(() =>
        setBookmarkedWorkspaces(readBookmarkedWorkspaces()),
      ),
    [],
  );

  const progress = resolveChecklistProgress({
    modelInfo,
    sessionCount: sessionsCount,
    status,
    projects,
    bookmarkedWorkspaces,
  });

  // Once all 3 items are complete, permanently hide the checklist across restarts.
  useEffect(() => {
    if (!modelLoading && !sessionsLoading && progress.allComplete && !onboardingState.checklistDismissed) {
      dismissOnboardingChecklist();
    }
  }, [modelLoading, onboardingState.checklistDismissed, progress.allComplete, sessionsLoading]);

  const visible = shouldShowFirstRunChecklist({
    state: onboardingState,
    progress,
    loading: modelLoading || sessionsLoading,
  });

  if (!visible) return null;

  const modelName = modelInfo?.model ? formatFriendlyModelLabel(modelInfo.model) : "";
  const activeStep = !progress.hasModel ? 1 : !progress.hasSession ? 2 : 3;
  const showChiefOfStaffPromo =
    progress.hasModel &&
    !agentsLoading &&
    !profiles.some((profile) => profile.name === CHIEF_OF_STAFF_PROFILE);

  const handlePrefillPrompt = (prompt: string) => {
    setPrefill({ text: prompt, nonce: Date.now() });
  };

  const handlePickFolder = async () => {
    const picker = typeof window !== "undefined" ? window.hermesDesktop?.pickDirectory : undefined;
    if (picker) {
      try {
        const result = await picker();
        if (!result.canceled && result.paths[0]) {
          writeWorkspacePath(result.paths[0]);
          addBookmarkedWorkspace(result.paths[0]);
          return;
        }
        return;
      } catch {
        // Fall through to in-app directory picker modal if native dialog fails.
      }
    }
    setPickerOpen(true);
  };

  return (
    <section
      className={s.card}
      aria-labelledby="first-run-checklist-title"
      data-testid="first-run-checklist"
    >
      <header className={s.header}>
        <div className={s.headerLeft}>
          <AiSkillsIcon size={16} aria-hidden="true" />
          <h2 id="first-run-checklist-title" className={s.title}>3 步快速上手</h2>
          <span className={s.countPill}>已完成 {progress.completedCount} / {progress.totalCount}</span>
          <div className={s.progressBar} aria-hidden="true">
            {[0, 1, 2].map((index) => (
              <span
                key={index}
                className={s.progressSeg}
                data-filled={index < progress.completedCount ? "true" : undefined}
              />
            ))}
          </div>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          {!isDemoMode() ? (
            <button
              type="button"
              className={s.dismissBtn}
              data-testid="checklist-enter-demo-btn"
              onClick={() => {
                trackDemoModeEntryClick();
                void enterDemoMode({
                  returnPath: "/",
                  enteredFromGuide: false,
                  hadConfiguredModel: progress.hasModel,
                  navigate,
                });
              }}
            >
              <span>先逛逛演示模式</span>
            </button>
          ) : null}
          <button
            type="button"
            className={s.dismissBtn}
            onClick={() => dismissOnboardingChecklist()}
          >
            <span>我知道了，收起</span>
            <CtrlCloseIcon size={12} aria-hidden="true" />
          </button>
        </div>
      </header>

      {!sessionsCount && <MemoryBridgeHint />}
      <div className={s.steps}>
        {/* Step 1: Connect a model */}
        <div
          className={s.stepRow}
          data-done={progress.hasModel ? "true" : undefined}
          data-active={activeStep === 1 ? "true" : undefined}
        >
          <span className={s.stepBadge} data-done={progress.hasModel ? "true" : undefined} data-active={activeStep === 1 ? "true" : undefined}>
            {progress.hasModel ? <CtrlCheckIcon size={12} aria-hidden="true" /> : "1"}
          </span>
          <div className={s.stepMain}>
            <div className={s.stepTitleRow}>
              <strong className={s.stepTitle}>接通第一个大模型</strong>
              {progress.hasModel && <span className={s.doneTag}>已自动完成</span>}
            </div>
            <p className={s.stepSub}>
              {progress.hasModel
                ? `当前已接通 ${modelName}，随时可在「配置 → 模型」新增更多服务商。`
                : "2 分钟选好国内主流模型或本机模型"}
            </p>
          </div>
          <div className={s.stepActions}>
            {progress.hasModel ? (
              <button
                type="button"
                className={s.textActionBtn}
                onClick={() => navigate("/models")}
              >
                切换模型
              </button>
            ) : (
              <Button
                variant="solid"
                tone="accent"
                size="sm"
                trailingIcon={<CtrlArrowRightIcon size={12} />}
                onClick={() => navigate(onboardingState.completedAt ? "/guide?replay=1&step=2" : "/guide?step=2")}
              >
                去接通
              </Button>
            )}
          </div>
        </div>

        {/* Step 2: First task conversation */}
        <div
          className={s.stepRow}
          data-done={progress.hasSession ? "true" : undefined}
          data-active={activeStep === 2 ? "true" : undefined}
        >
          <span className={s.stepBadge} data-done={progress.hasSession ? "true" : undefined} data-active={activeStep === 2 ? "true" : undefined}>
            {progress.hasSession ? <CtrlCheckIcon size={12} aria-hidden="true" /> : "2"}
          </span>
          <div className={s.stepMain}>
            <div className={s.stepTitleRow}>
              <strong className={s.stepTitle}>发起你的第一条任务对话</strong>
              {progress.hasSession && <span className={s.doneTag}>已自动完成</span>}
            </div>
            <p className={s.stepSub}>
              {progress.hasSession
                ? "已开始和 Hermes 协作，随时在上方输入框派发新任务。"
                : "不知道先问什么？点下面任意一句直接填入输入框试试："}
            </p>
            {!progress.hasSession && (
              <div className={s.chipRow}>
                {FIRST_RUN_PROMPT_CHIPS.map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    className={s.promptChip}
                    onClick={() => handlePrefillPrompt(prompt)}
                  >
                    <span className={s.chipArrow} aria-hidden="true">↳</span>
                    <span>{prompt}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Step 3: Optional remote IM or local workspace */}
        <div
          className={s.stepRow}
          data-done={progress.hasRemoteOrWorkspace ? "true" : undefined}
          data-active={activeStep === 3 ? "true" : undefined}
        >
          <span className={s.stepBadge} data-done={progress.hasRemoteOrWorkspace ? "true" : undefined} data-active={activeStep === 3 ? "true" : undefined}>
            {progress.hasRemoteOrWorkspace ? <CtrlCheckIcon size={12} aria-hidden="true" /> : "3"}
          </span>
          <div className={s.stepMain}>
            <div className={s.stepTitleRow}>
              <strong className={s.stepTitle}>手机遥控电脑，或体验本地文件任务</strong>
              {progress.hasRemoteOrWorkspace
                ? <span className={s.doneTag}>已自动完成</span>
                : <span className={s.optionalTag}>可选</span>}
            </div>
            <p className={s.stepSub}>
              {progress.hasImConnected
                ? "已接通手机消息平台，出门在外也能随时远程派活。"
                : progress.hasWorkspaceProject
                  ? "已添加本地工作区文件夹，随时可以让 AI 动手处理本地文件。"
                  : "扫码连上飞书 / 微信，合上窗口也能远程派活；或选定文件夹让 AI 动手改文件。"}
            </p>
          </div>
          {!progress.hasRemoteOrWorkspace && (
            <div className={s.stepActions}>
              <Button
                variant="outline"
                size="sm"
                trailingIcon={<CtrlArrowRightIcon size={12} />}
                onClick={() => navigate("/im/feishu")}
              >
                扫码绑飞书 / 微信
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => void handlePickFolder()}
              >
                选文件夹试试
              </Button>
            </div>
          )}
        </div>

        {showChiefOfStaffPromo && (
          <div className={s.cosPromoRow} data-testid="checklist-chief-of-staff-promo">
            <AgentBlobAvatar
              agent={{ name: CHIEF_OF_STAFF_PROFILE, blob: CHIEF_OF_STAFF_DEFAULT_BLOB }}
              size={28}
            />
            <div className={s.stepMain}>
              <div className={s.stepTitleRow}>
                <strong className={s.stepTitle}>启用默认「幕僚长」长期助理</strong>
                <span className={s.optionalTag}>可选</span>
              </div>
              <p className={s.stepSub}>
                独立长期记忆与常驻对话，自动沿用当前主模型，适合日常事项跟进与正式交付。
              </p>
              {provisionChief.error && (
                <p className={s.cosPromoError} role="alert">
                  启用失败：{provisionChief.error.message}
                </p>
              )}
            </div>
            <div className={s.stepActions}>
              <Button
                variant="outline"
                size="sm"
                loading={provisionChief.isPending}
                data-testid="checklist-enable-chief-of-staff-btn"
                onClick={() => provisionChief.mutate()}
              >
                一键启用默认幕僚长
              </Button>
            </div>
          </div>
        )}
      </div>
      {pickerOpen ? (
        <WorkspacePickerModal
          open={pickerOpen}
          onConfirm={(absPath) => {
            writeWorkspacePath(absPath);
            addBookmarkedWorkspace(absPath);
            setPickerOpen(false);
          }}
          onCancel={() => setPickerOpen(false)}
        />
      ) : null}
    </section>
  );
}
