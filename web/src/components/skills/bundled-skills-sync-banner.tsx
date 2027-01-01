import { ImRefreshIcon } from "@hermes/icons";
import { Alert, Button } from "@hermes/shared-ui";
import type { BundledSkillsSyncController } from "@/hooks/use-skills-sync";
import s from "./bundled-skills-sync-banner.module.css";

export function BundledSkillsSyncButton({
  controller,
  listFetching,
}: {
  controller: BundledSkillsSyncController;
  listFetching: boolean;
}) {
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      onClick={() => void controller.sync()}
      disabled={listFetching || controller.busy}
      loading={listFetching || controller.syncing}
      leadingIcon={<ImRefreshIcon size={12} />}
      data-testid="skills-sync-bundled-btn"
    >
      同步内置技能
    </Button>
  );
}

export function BundledSkillsSyncBanner({
  controller,
  tab,
  isLoading,
  hasScopeBanner,
}: {
  controller: BundledSkillsSyncController;
  tab: string;
  isLoading: boolean;
  hasScopeBanner: boolean;
}) {
  const showRestoreBanner = tab === "builtin" && !isLoading && controller.optOutBundledSkills;
  const feedback = controller.feedback;

  if (!showRestoreBanner && !feedback) return null;

  return (
    <div
      className={s.rail}
      data-after-scope={hasScopeBanner ? "true" : undefined}
    >
      {showRestoreBanner ? (
        <Alert
          tone="neutral"
          size="sm"
          layout="inline"
          className={s.restoreAlert}
          data-testid="skills-opt-out-banner"
          actions={(
            <Button
              type="button"
              variant="solid"
              tone="accent"
              size="sm"
              loading={controller.restoring}
              disabled={controller.busy}
              onClick={() => void controller.restore()}
              data-testid="skills-restore-bundled-btn"
            >
              一键恢复内置与精选技能
            </Button>
          )}
        >
          <span className={s.restoreText}>
            当前档案创建时未开启内置与精选技能。你可以随时一键恢复全部内置与精选技能，不影响已有自建技能。
          </span>
        </Alert>
      ) : null}

      {feedback ? (
        <Alert
          tone={feedback.tone}
          size="sm"
          layout="inline"
          data-testid="skills-sync-feedback"
          actions={(
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={controller.clearFeedback}
            >
              关闭
            </Button>
          )}
        >
          {feedback.text}
        </Alert>
      ) : null}
    </div>
  );
}
