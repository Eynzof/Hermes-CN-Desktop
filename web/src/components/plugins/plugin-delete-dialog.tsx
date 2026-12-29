import { Alert, Button, Dialog } from "@hermes/shared-ui";
import { CtrlCloseIcon } from "@hermes/icons";
import type { InstalledPluginView } from "./plugin-model";
import s from "./plugins-dialogs.module.css";

export interface PluginDeleteDialogProps {
  plugin: InstalledPluginView | null;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onConfirm: (plugin: InstalledPluginView) => void;
}

export function PluginDeleteDialog({
  plugin,
  busy,
  error,
  onClose,
  onConfirm,
}: PluginDeleteDialogProps) {
  if (!plugin) return null;

  return (
    <Dialog.Root
      open
      onOpenChange={(next) => {
        if (!next && !busy) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay />
        <Dialog.Content
          className={s.dialog}
          aria-describedby={undefined}
          data-testid="plugin-delete-dialog"
          onEscapeKeyDown={(event) => {
            if (busy) event.preventDefault();
          }}
          onInteractOutside={(event) => {
            if (busy) event.preventDefault();
          }}
        >
          <div className={s.dialogHead}>
            <Dialog.Title asChild>
              <h2 className={s.dialogTitle}>卸载插件</h2>
            </Dialog.Title>
            <button
              type="button"
              className={s.dialogClose}
              onClick={onClose}
              disabled={busy}
              aria-label="关闭"
            >
              <CtrlCloseIcon size={16} />
            </button>
          </div>

          <div className={s.dialogBody}>
            <p className={s.intro}>
              将卸载插件 <strong>{plugin.displayName}</strong>（<code>{plugin.name}</code>
              ），并清理它的启用状态与授权记录。之后仍可随时重新安装。
            </p>
            {error ? <Alert tone="danger">{error}</Alert> : null}
          </div>

          <div className={s.dialogFoot}>
            <Button variant="outline" size="md" onClick={onClose} disabled={busy}>
              取消
            </Button>
            <Button
              variant="solid"
              tone="danger"
              size="md"
              loading={busy}
              onClick={() => onConfirm(plugin)}
            >
              确认卸载
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
