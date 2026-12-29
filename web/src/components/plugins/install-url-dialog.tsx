import { useEffect, useState, type FormEvent } from "react";
import { Alert, Button, Dialog, Input, Switch } from "@hermes/shared-ui";
import { CtrlCloseIcon, SysShieldIcon } from "@hermes/icons";
import type { AgentPluginInstallRequest } from "@hermes/protocol";
import s from "./plugins-dialogs.module.css";

const COMMIT_SHA_RE = /^[0-9a-f]{40}$/i;
const FORBIDDEN_IDENTIFIER_CHARS_RE = /\s|[\u0000-\u001f\u007f]/;

export interface InstallUrlDialogProps {
  open: boolean;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onSubmit: (request: AgentPluginInstallRequest) => void;
}

export function InstallUrlDialog({
  open,
  busy,
  error,
  onClose,
  onSubmit,
}: InstallUrlDialogProps) {
  const [identifier, setIdentifier] = useState("");
  const [refSha, setRefSha] = useState("");
  const [enableAfterInstall, setEnableAfterInstall] = useState(true);
  const [validationError, setValidationError] = useState<string | null>(null);

  useEffect(() => {
    setIdentifier("");
    setRefSha("");
    setEnableAfterInstall(true);
    setValidationError(null);
  }, [open]);

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    const trimmedId = identifier.trim();
    if (!trimmedId) {
      setValidationError("请输入 Git 仓库地址或 owner/repo 简写。");
      return;
    }
    if (FORBIDDEN_IDENTIFIER_CHARS_RE.test(trimmedId)) {
      setValidationError("仓库地址不能包含空格或控制字符。");
      return;
    }
    const trimmedRef = refSha.trim();
    if (trimmedRef && !COMMIT_SHA_RE.test(trimmedRef)) {
      setValidationError("固定提交版本须为 40 位十六进制 Commit SHA。");
      return;
    }
    setValidationError(null);
    onSubmit({
      identifier: trimmedId,
      enable: enableAfterInstall,
      ...(trimmedRef ? { ref: trimmedRef.toLowerCase() } : {}),
    });
  };

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!next && !busy) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay />
        <Dialog.Content
          className={s.dialog}
          aria-describedby={undefined}
          onEscapeKeyDown={(event) => {
            if (busy) event.preventDefault();
          }}
          onInteractOutside={(event) => {
            if (busy) event.preventDefault();
          }}
        >
          <div className={s.dialogHead}>
            <Dialog.Title asChild>
              <h2 className={s.dialogTitle}>从链接安装插件</h2>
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

          <form onSubmit={handleSubmit}>
            <div className={s.dialogBody}>
              <Alert tone="info" icon={<SysShieldIcon size={16} />}>
                自定义链接不在官方目录审核范围内，安装前会自动运行安全扫描；请仅安装你信任的来源。
              </Alert>

              <div className={s.fieldGroup}>
                <label className={s.fieldLabel} htmlFor="plugin-url-identifier">
                  仓库地址或简写
                </label>
                <Input
                  id="plugin-url-identifier"
                  mono
                  placeholder="https://github.com/owner/repo 或 owner/repo#subdir"
                  value={identifier}
                  disabled={busy}
                  onChange={(event) => {
                    setIdentifier(event.target.value);
                    if (validationError) setValidationError(null);
                  }}
                />
                <p className={s.fieldHint}>
                  支持 HTTPS、SSH Git 地址或 GitHub 简写；单仓多插件可用 <code>#子目录</code> 指定路径。
                </p>
              </div>

              <div className={s.fieldGroup}>
                <label className={s.fieldLabel} htmlFor="plugin-url-ref">
                  固定提交版本（可选）
                </label>
                <Input
                  id="plugin-url-ref"
                  mono
                  placeholder="可选，填入 40 位 Commit SHA 锁定版本"
                  value={refSha}
                  disabled={busy}
                  onChange={(event) => {
                    setRefSha(event.target.value);
                    if (validationError) setValidationError(null);
                  }}
                />
              </div>

              <div className={s.switchRow}>
                <div className={s.switchText}>
                  <span className={s.switchTitle}>安装后立即启用</span>
                  <span className={s.switchDesc}>关闭后仅下载插件，你可以稍后在已安装列表中手动开启。</span>
                </div>
                <Switch
                  checked={enableAfterInstall}
                  disabled={busy}
                  aria-label="安装后立即启用"
                  onCheckedChange={setEnableAfterInstall}
                />
              </div>

              {validationError ? <Alert tone="danger">{validationError}</Alert> : null}
              {error ? <Alert tone="danger">{error}</Alert> : null}
            </div>

            <div className={s.dialogFoot}>
              <Button variant="outline" size="md" onClick={onClose} disabled={busy}>
                取消
              </Button>
              <Button type="submit" variant="solid" tone="accent" size="md" loading={busy}>
                开始安装
              </Button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
