import { SysShieldAlertIcon } from "@hermes/icons";
import { Button } from "@hermes/shared-ui";
import type { SkillScanLoadState, SkillScanReport } from "@/lib/skill-review";
import type { SkillReviewTarget } from "./skill-review-modal";
import s from "./skill-review-modal.module.css";

export interface SkillReviewFooterProps {
  target: SkillReviewTarget;
  profile: string;
  scan: SkillScanReport | null;
  scanState: SkillScanLoadState;
  hardBlocked: boolean;
  needsRiskCheck: boolean;
  canInstall: boolean;
  canUpdate: boolean;
  riskChecked: boolean;
  confirmUninstall: boolean;
  installing: boolean;
  checkingUpdates: boolean;
  updating: boolean;
  uninstalling: boolean;
  busy: boolean;
  onRiskCheckedChange: (checked: boolean) => void;
  onConfirmUninstallChange: (confirming: boolean) => void;
  onClose: () => void;
  onInstall?: () => void;
  onCheckUpdates?: () => void;
  onApplyUpdate?: () => void;
  onUninstall?: () => void;
}

export function SkillReviewFooter({
  target,
  profile,
  scan,
  scanState,
  hardBlocked,
  needsRiskCheck,
  canInstall,
  canUpdate,
  riskChecked,
  confirmUninstall,
  installing,
  checkingUpdates,
  updating,
  uninstalling,
  busy,
  onRiskCheckedChange,
  onConfirmUninstallChange,
  onClose,
  onInstall,
  onCheckUpdates,
  onApplyUpdate,
  onUninstall,
}: SkillReviewFooterProps) {
  const isDangerousVerdict = scan?.verdict === "dangerous";
  const updateButtonLabel = target.latestVersion
    ? `一键更新至 v${target.latestVersion}`
    : "一键更新";

  const uninstallButton = onUninstall ? (
    <Button
      type="button"
      variant="outline"
      tone="danger"
      size="sm"
      disabled={busy}
      onClick={() => onConfirmUninstallChange(true)}
    >
      卸载技能
    </Button>
  ) : null;

  const checkUpdatesButton = onCheckUpdates ? (
    <Button
      type="button"
      variant="outline"
      size="sm"
      loading={checkingUpdates}
      disabled={busy || checkingUpdates}
      onClick={onCheckUpdates}
    >
      检查更新
    </Button>
  ) : null;

  if (target.bundled) {
    return (
      <footer className={s.foot}>
        <div className={s.footLeft}>
          <span>该技能已随应用内置，可在「内置技能」中随时启停。</span>
        </div>
        <div className={s.footActions}>
          <Button type="button" variant="outline" size="sm" onClick={onClose}>
            关闭
          </Button>
        </div>
      </footer>
    );
  }

  if (target.installed) {
    if (confirmUninstall) {
      return (
        <footer className={s.foot}>
          <div className={s.footLeft}>
            <span className={s.footDangerText}>
              确认从档案「{profile}」卸载「{target.title}」？本地技能文件将被移除。
            </span>
          </div>
          <div className={s.footActions}>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={uninstalling}
              onClick={() => onConfirmUninstallChange(false)}
            >
              取消
            </Button>
            <Button
              type="button"
              variant="solid"
              tone="danger"
              size="sm"
              loading={uninstalling}
              disabled={uninstalling}
              onClick={onUninstall}
            >
              确认卸载
            </Button>
          </div>
        </footer>
      );
    }

    if (target.hasUpdate && onApplyUpdate) {
      if (hardBlocked) {
        return (
          <footer className={s.foot}>
            <div className={s.footLeft}>
              {uninstallButton}
              <span className={s.footDangerText} data-testid="skill-hard-block-notice">
                <SysShieldAlertIcon size={16} aria-hidden="true" />
                {isDangerousVerdict
                  ? "新版本安全扫描判定为高风险，已被社区安全策略拦阻，无法更新。"
                  : "新版本已被安全策略拦阻，无法更新。"}
              </span>
            </div>
            <div className={s.footActions}>
              <Button
                type="button"
                variant="solid"
                tone="accent"
                size="sm"
                disabled={busy}
                onClick={onClose}
              >
                放弃更新
              </Button>
            </div>
          </footer>
        );
      }

      if (needsRiskCheck) {
        return (
          <footer className={s.foot}>
            <div className={s.footLeft}>
              {uninstallButton}
              <label className={s.riskConfirmLabel}>
                <input
                  type="checkbox"
                  className={s.riskConfirmInput}
                  checked={riskChecked}
                  disabled={busy}
                  onChange={(event) => onRiskCheckedChange(event.target.checked)}
                />
                <span>我已查看源码与上述提醒，确认来源可信后再更新</span>
              </label>
            </div>
            <div className={s.footActions}>
              {checkUpdatesButton}
              <Button
                type="button"
                variant="solid"
                tone="accent"
                size="sm"
                loading={updating}
                disabled={!canUpdate || busy}
                onClick={onApplyUpdate}
              >
                {updateButtonLabel}
              </Button>
            </div>
          </footer>
        );
      }

      return (
        <footer className={s.foot}>
          <div className={s.footLeft}>
            {uninstallButton}
            {scanState === "loading" ? (
              <span>正在等待新版本安全扫描完成，扫描通过后才可更新。</span>
            ) : scanState === "error" ? (
              <span className={s.footDangerText}>
                新版本静态安全扫描失败，请先点击「重新扫描」通过后再更新。
              </span>
            ) : (
              <span>
                当前已安装
                {target.installedVersion ? ` v${target.installedVersion}` : ""} · 目标档案：
                <strong>{profile}</strong>
              </span>
            )}
          </div>
          <div className={s.footActions}>
            {checkUpdatesButton}
            <Button
              type="button"
              variant="solid"
              tone="accent"
              size="sm"
              loading={updating}
              disabled={!canUpdate || busy}
              onClick={onApplyUpdate}
            >
              {updateButtonLabel}
            </Button>
          </div>
        </footer>
      );
    }

    return (
      <footer className={s.foot}>
        <div className={s.footLeft}>
          {uninstallButton}
          <span>
            当前已安装
            {target.installedVersion ? ` v${target.installedVersion}` : ""} · 目标档案：
            <strong>{profile}</strong>
          </span>
        </div>
        <div className={s.footActions}>
          {checkUpdatesButton}
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={onClose}
          >
            关闭
          </Button>
        </div>
      </footer>
    );
  }

  if (target.hasNameConflict) {
    return (
      <footer className={s.foot}>
        <div className={s.footLeft}>
          <span className={s.footWarnText}>
            当前档案已从其他来源安装同名技能，请先在「我的技能」中处理后再安装。
          </span>
        </div>
        <div className={s.footActions}>
          <Button type="button" variant="outline" size="sm" onClick={onClose}>
            关闭
          </Button>
        </div>
      </footer>
    );
  }

  if (target.staleExpired) {
    return (
      <footer className={s.foot}>
        <div className={s.footLeft}>
          <span className={s.footWarnText}>
            本地目录缓存已过期，暂不可安装新技能，请联网刷新目录后再试。
          </span>
        </div>
        <div className={s.footActions}>
          <Button type="button" variant="outline" size="sm" onClick={onClose}>
            关闭
          </Button>
        </div>
      </footer>
    );
  }

  if (hardBlocked) {
    return (
      <footer className={s.foot}>
        <div className={s.footLeft}>
          <span className={s.footDangerText} data-testid="skill-hard-block-notice">
            <SysShieldAlertIcon size={16} aria-hidden="true" />
            {isDangerousVerdict
              ? "安全扫描判定为高风险，已被社区安全策略拦阻，无法安装此技能。"
              : "该技能已被安全策略拦阻，无法安装。"}
          </span>
        </div>
        <div className={s.footActions}>
          <Button
            type="button"
            variant="solid"
            tone="accent"
            size="sm"
            onClick={onClose}
          >
            放弃安装
          </Button>
        </div>
      </footer>
    );
  }

  if (needsRiskCheck) {
    return (
      <footer className={s.foot}>
        <div className={s.footLeft}>
          <label className={s.riskConfirmLabel}>
            <input
              type="checkbox"
              className={s.riskConfirmInput}
              checked={riskChecked}
              disabled={installing}
              onChange={(event) => onRiskCheckedChange(event.target.checked)}
            />
            <span>我已查看源码与上述提醒，确认来源可信后再安装</span>
          </label>
        </div>
        <div className={s.footActions}>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={installing}
            onClick={onClose}
          >
            取消
          </Button>
          <Button
            type="button"
            variant="solid"
            tone="accent"
            size="sm"
            loading={installing}
            disabled={!canInstall || installing}
            onClick={onInstall}
          >
            确认安装
          </Button>
        </div>
      </footer>
    );
  }

  return (
    <footer className={s.foot}>
      <div className={s.footLeft}>
        {scanState === "loading" ? (
          <span>正在等待静态安全扫描完成，扫描通过后才可安装。</span>
        ) : scanState === "error" ? (
          <span className={s.footDangerText}>
            静态安全扫描失败，请先点击「重新扫描」通过后再安装。
          </span>
        ) : (
          <span>
            目标档案：<strong>{profile}</strong> · 安装后可在「我的技能」随时停用或卸载
          </span>
        )}
      </div>
      <div className={s.footActions}>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={installing}
          onClick={onClose}
        >
          取消
        </Button>
        <Button
          type="button"
          variant="solid"
          tone="accent"
          size="sm"
          loading={installing}
          disabled={!canInstall || installing}
          onClick={onInstall}
        >
          确认安装
        </Button>
      </div>
    </footer>
  );
}
