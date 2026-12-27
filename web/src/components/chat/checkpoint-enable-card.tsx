import { AiBackupIcon, SysInfoIcon, SysShieldOkIcon } from "@hermes/icons";
import { Button, LoadingIndicator } from "@hermes/shared-ui";
import s from "./checkpoint-drawer.module.css";

export interface CheckpointEnableCardProps {
  enabling: boolean;
  error?: string | null;
  notice?: string | null;
  onEnable: () => void;
}

export function CheckpointEnableCard({
  enabling,
  error,
  notice,
  onEnable,
}: CheckpointEnableCardProps) {
  return (
    <div className={s.enableCard} data-testid="checkpoint-enable-card">
      <div className={s.enableIconWrap} aria-hidden="true">
        <AiBackupIcon size={24} />
      </div>
      <h3 className={s.enableTitle}>尚未开启本地文件快照</h3>
      <p className={s.enableDesc}>
        开启后，Hermes 在修改宿主机本地工作区文件前会自动记录轻量级文件检查点，方便随时查看 Diff 或一键回滚。
      </p>

      <ul className={s.enableList}>
        <li className={s.enableListItem}>
          <SysShieldOkIcon className={s.enableBulletIcon} size={16} aria-hidden="true" />
          <span>独立 Shadow 存储，不污染你的 Git 提交记录与暂存区</span>
        </li>
        <li className={s.enableListItem}>
          <SysInfoIcon className={s.enableBulletIcon} size={16} aria-hidden="true" />
          <span>默认上限 <strong>20 份快照 / 500 MB</strong>，超出自动清理旧快照</span>
        </li>
        <li className={s.enableListItem}>
          <SysInfoIcon className={s.enableBulletIcon} size={16} aria-hidden="true" />
          <span>仅作用于宿主机本地工作区（容器会话不适用），随时可在设置中关闭</span>
        </li>
      </ul>

      {notice ? (
        <div className={s.inlineNotice} role="status" data-testid="checkpoint-enable-notice">
          {notice}
        </div>
      ) : null}

      {error ? (
        <div className={s.inlineError} role="alert">
          {error}
        </div>
      ) : null}

      <div className={s.enableActions}>
        <Button
          variant="solid"
          tone="accent"
          disabled={enabling}
          onClick={onEnable}
          data-testid="checkpoint-enable-btn"
        >
          {enabling ? <LoadingIndicator size="xs" /> : null}
          <span>{enabling ? "正在开启…" : "一键开启本地文件快照"}</span>
        </Button>
      </div>
    </div>
  );
}
