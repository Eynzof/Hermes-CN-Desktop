import { Button } from "@hermes/shared-ui";
import { ProfileDialogShell } from "./profile-dialog-shell";
import s from "./profile-detail-workbench.module.css";

export interface ProfileSwitchConfirmDialogProps {
  open: boolean;
  profileLabel: string;
  platform: string;
  busy: boolean;
  onConfirm: () => void;
  onClose: () => void;
}

/**
 * 切换当前档案确认弹窗：将原先霸占整页顶部的黄色横幅收敛为切换前的简洁说明。
 */
export function ProfileSwitchConfirmDialog({
  open,
  profileLabel,
  platform,
  busy,
  onConfirm,
  onClose,
}: ProfileSwitchConfirmDialogProps) {
  const isWeb = platform === "web";

  return (
    <ProfileDialogShell
      open={open}
      title="切换为当前档案"
      titleSub={profileLabel}
      busy={busy}
      onClose={onClose}
      footer={
        <>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button
            variant="solid"
            tone="accent"
            onClick={onConfirm}
            loading={busy}
          >
            确认切换
          </Button>
        </>
      }
    >
      {isWeb ? (
        <p className={s.dialogNote}>
          将默认档案切换为 <strong>{profileLabel}</strong> 后，需要在终端按{" "}
          <code>Ctrl+C</code> 停止当前 Hermes，再重新运行{" "}
          <code>hermes dashboard --no-open</code> 才会生效。
        </p>
      ) : (
        <p className={s.dialogNote}>
          切换到 <strong>{profileLabel}</strong> 时内核会自动重启，大约需要 20–30
          秒，期间连接会短暂断开，完成后自动载入该档案的配置与对话。
        </p>
      )}
    </ProfileDialogShell>
  );
}

export interface ProfileUnsavedSwitchDialogProps {
  open: boolean;
  currentLabel: string;
  targetLabel: string;
  dirtySections: readonly string[];
  saving: boolean;
  onStay: () => void;
  onDiscardAndSwitch: () => void;
  onSaveAndSwitch: () => void;
}

/**
 * 切换左侧档案时的脏态保护弹窗：防止误切丢失未保存的显示名、描述或人格改动。
 */
export function ProfileUnsavedSwitchDialog({
  open,
  currentLabel,
  targetLabel,
  dirtySections,
  saving,
  onStay,
  onDiscardAndSwitch,
  onSaveAndSwitch,
}: ProfileUnsavedSwitchDialogProps) {
  const sectionText = dirtySections.length > 0 ? dirtySections.join("、") : "内容";

  return (
    <ProfileDialogShell
      open={open}
      title="有未保存的更改"
      titleSub={currentLabel}
      busy={saving}
      onClose={onStay}
      footer={
        <>
          <Button variant="outline" onClick={onStay} disabled={saving}>
            留在此档案
          </Button>
          <Button
            variant="outline"
            tone="danger"
            onClick={onDiscardAndSwitch}
            disabled={saving}
          >
            放弃更改并切换
          </Button>
          <Button
            variant="solid"
            tone="accent"
            onClick={onSaveAndSwitch}
            loading={saving}
          >
            保存并切换
          </Button>
        </>
      }
    >
      <p className={s.dialogNote}>
        档案 <strong>{currentLabel}</strong> 的{" "}
        <strong>{sectionText}</strong> 还有未保存的修改。是否先保存再切换到{" "}
        <strong>{targetLabel}</strong>？
      </p>
    </ProfileDialogShell>
  );
}
