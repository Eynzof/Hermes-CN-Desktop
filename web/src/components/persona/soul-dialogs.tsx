import { useEffect, useState, type ReactNode } from "react";
import { CtrlCloseIcon, SysWarnIcon } from "@hermes/icons";
import { Button, Dialog, Input } from "@hermes/shared-ui";
import { SOUL_PRESET_NAME_MAX } from "@/lib/soul-store";
import { formatOperationError } from "@/lib/error-normalizer";
import { SoulDiffView } from "./soul-diff-view";
import s from "./soul-workbench.module.css";

// ── 确认对话框 ───────────────────────────────────────────────

export interface ConfirmRequest {
  title: string;
  description: ReactNode;
  confirmLabel: string;
  tone?: "accent" | "danger";
  onConfirm(): Promise<unknown> | void;
}

export function SoulConfirmDialog({
  request,
  onClose,
}: {
  request: ConfirmRequest | null;
  onClose(): void;
}) {
  const [pending, setPending] = useState(false);
  useEffect(() => {
    if (!request) setPending(false);
  }, [request]);

  const confirm = async () => {
    if (!request) return;
    setPending(true);
    try {
      await request.onConfirm();
      onClose();
    } catch {
      // 错误由调用方显示在页面提示里。
      onClose();
    } finally {
      setPending(false);
    }
  };

  return (
    <Dialog.Root open={request !== null} onOpenChange={(open) => !open && !pending && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay />
        <Dialog.Content className={s.confirmDialog} aria-describedby="soul-confirm-description">
          <div className={s.confirmIcon} data-tone={request?.tone ?? "accent"}>
            <SysWarnIcon size={20} />
          </div>
          <Dialog.Title>{request?.title}</Dialog.Title>
          <Dialog.Description id="soul-confirm-description" asChild>
            <div className={s.confirmText}>{request?.description}</div>
          </Dialog.Description>
          <div className={s.dialogActions}>
            <Button type="button" variant="outline" onClick={onClose} disabled={pending}>
              取消
            </Button>
            <Button
              type="button"
              variant="solid"
              tone={request?.tone === "danger" ? "danger" : "accent"}
              loading={pending}
              onClick={() => void confirm()}
            >
              {request?.confirmLabel}
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

// ── 预设命名 ─────────────────────────────────────────────────

export interface PresetNameRequest {
  title: string;
  hint?: ReactNode;
  initialName: string;
  confirmLabel: string;
  onSubmit(name: string): Promise<unknown>;
}

export function SoulPresetNameDialog({
  request,
  onClose,
}: {
  request: PresetNameRequest | null;
  onClose(): void;
}) {
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  useEffect(() => {
    if (request) {
      setName(request.initialName);
      setError(null);
      setPending(false);
    }
  }, [request]);

  const submit = async () => {
    if (!request) return;
    if (!name.trim()) {
      setError("给预设起个名字吧");
      return;
    }
    setPending(true);
    try {
      await request.onSubmit(name);
      onClose();
    } catch (err) {
      setError(formatOperationError(err, "保存预设"));
    } finally {
      setPending(false);
    }
  };

  return (
    <Dialog.Root open={request !== null} onOpenChange={(open) => !open && !pending && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay />
        <Dialog.Content className={s.nameDialog} aria-describedby="soul-preset-name-hint">
          <Dialog.Title>{request?.title}</Dialog.Title>
          <form
            className={s.nameForm}
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            <label className={s.nameLabel}>
              <span>预设名称</span>
              <Input
                autoFocus
                value={name}
                maxLength={SOUL_PRESET_NAME_MAX}
                placeholder="例如：工作模式、写作搭档"
                invalid={Boolean(error)}
                onChange={(event) => {
                  setName(event.target.value);
                  setError(null);
                }}
              />
            </label>
            <Dialog.Description id="soul-preset-name-hint" asChild>
              <div className={s.nameHint}>{error ? <span className={s.nameError}>{error}</span> : request?.hint}</div>
            </Dialog.Description>
            <div className={s.dialogActions}>
              <Button type="button" variant="outline" onClick={onClose} disabled={pending}>
                取消
              </Button>
              <Button type="submit" variant="solid" tone="accent" loading={pending}>
                {request?.confirmLabel}
              </Button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

// ── 内容 / 差异查看 ──────────────────────────────────────────

export interface ContentDialogProps {
  open: boolean;
  onClose(): void;
  eyebrow: string;
  title: string;
  meta?: ReactNode;
  loading?: boolean;
  error?: string | null;
  /** 要查看的内容。 */
  content: string | null;
  /** 对比基准（通常是当前 SOUL.md）。为 null 时只显示全文。 */
  compareTo: string | null;
  compareLabel: string;
  contentLabel: string;
  defaultView?: "diff" | "full";
  actions?: ReactNode;
}

export function SoulContentDialog({
  open,
  onClose,
  eyebrow,
  title,
  meta,
  loading,
  error,
  content,
  compareTo,
  compareLabel,
  contentLabel,
  defaultView = "diff",
  actions,
}: ContentDialogProps) {
  const [view, setView] = useState<"diff" | "full">(defaultView);
  useEffect(() => {
    if (open) setView(compareTo === null ? "full" : defaultView);
  }, [open, compareTo, defaultView]);

  return (
    <Dialog.Root open={open} onOpenChange={(next) => !next && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay />
        <Dialog.Content className={s.contentDialog} aria-describedby="soul-content-meta">
          <header className={s.contentHead}>
            <div>
              <span className={s.eyebrow}>{eyebrow}</span>
              <Dialog.Title>{title}</Dialog.Title>
              <Dialog.Description id="soul-content-meta" asChild>
                <div className={s.contentMeta}>{meta}</div>
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <button type="button" className={s.iconButton} aria-label="关闭">
                <CtrlCloseIcon size={16} />
              </button>
            </Dialog.Close>
          </header>

          {compareTo !== null && (
            <div className={s.viewSwitch} role="tablist" aria-label="查看方式">
              <button
                type="button"
                role="tab"
                aria-selected={view === "diff"}
                data-active={view === "diff" ? "true" : undefined}
                onClick={() => setView("diff")}
              >
                对比差异
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={view === "full"}
                data-active={view === "full" ? "true" : undefined}
                onClick={() => setView("full")}
              >
                完整内容
              </button>
            </div>
          )}

          <div className={s.contentBody}>
            {loading ? (
              <div className={s.contentState}>正在读取…</div>
            ) : error ? (
              <div className={s.contentState} data-tone="error">{error}</div>
            ) : content === null ? (
              <div className={s.contentState}>找不到这份内容，可能已被清理。</div>
            ) : view === "diff" && compareTo !== null ? (
              <SoulDiffView before={compareTo} after={content} beforeLabel={compareLabel} afterLabel={contentLabel} />
            ) : (
              <pre className={s.fullText}>{content || "（空）"}</pre>
            )}
          </div>

          {actions && <footer className={s.contentFooter}>{actions}</footer>}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
