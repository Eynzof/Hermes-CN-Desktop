import { Alert, Button, Select } from "@hermes/shared-ui";
import { CtrlCloseIcon, NavGroupsIcon } from "@hermes/icons";
import { useProfileDisplayResolver } from "@/hooks/use-profile-display";
import s from "./profiles.module.css";

export interface ProfileScopeBannerProps {
  /** 当前管理范围（保证 ≠ 活跃档案，否则调用方不应渲染本组件）。 */
  scope: string;
  /** 可切换到的其它档案名（用于 banner 内的范围切换下拉）。 */
  profileNames: string[];
  /** null = 退出管理，回到跟随活跃档案。 */
  onSelect: (name: string | null) => void;
}

/**
 * 「正在管理档案 X」提示横幅。仅当管理范围 ≠ 活跃档案时显示。对齐官方 ProfileScopeBanner：
 * 提醒用户当前查看/修改作用于哪个档案，并提供切换/退出。我们只 scope 技能页，故文案聚焦技能。
 */
export function ProfileScopeBanner({ scope, profileNames, onSelect }: ProfileScopeBannerProps) {
  const profileDisplay = useProfileDisplayResolver();
  return (
    <Alert
      tone="warning"
      size="sm"
      layout="inline"
      role="status"
      icon={<NavGroupsIcon size={16} aria-hidden="true" />}
      className={s.scopeBanner}
      data-testid="profile-scope-banner"
      actions={
        <div className={s.scopeActions}>
          <Select
            controlSize="sm"
            value={scope}
            fullWidth={false}
            onChange={(e) => onSelect(e.target.value || null)}
            className={s.scopeSelect}
            aria-label="切换管理范围"
          >
            {profileNames.map((name) => (
              <option key={name} value={name}>
                {profileDisplay.format(name)}
              </option>
            ))}
          </Select>
          <Button
            variant="outline"
            size="sm"
            leadingIcon={<CtrlCloseIcon size={12} aria-hidden="true" />}
            onClick={() => onSelect(null)}
          >
            退出管理
          </Button>
        </div>
      }
    >
      <span className={s.scopeText}>
        正在管理档案 <strong className={s.scopeName}>{profileDisplay.format(scope)}</strong>：在这里查看和启停技能只影响该档案，不影响正在运行的内核。
      </span>
    </Alert>
  );
}
