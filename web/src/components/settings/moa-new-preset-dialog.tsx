import { useEffect, useState } from "react";
import { CtrlCloseIcon } from "@hermes/icons";
import { Button, Dialog, Field, Input } from "@hermes/shared-ui";
import {
  MOA_STARTER_TEMPLATES,
  nextUniquePresetName,
  validateMoaPresetName,
  type MoaTemplateKind,
} from "@/lib/moa-config-utils";
import s from "./moa-overlays.module.css";

export type NewPresetSource = MoaTemplateKind | "clone-current";

export interface MoaNewPresetDialogProps {
  open: boolean;
  initialSource: NewPresetSource;
  currentPresetName: string;
  existingNames: readonly string[];
  busy?: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: (name: string, source: NewPresetSource) => void;
}

export function MoaNewPresetDialog({
  open,
  initialSource,
  currentPresetName,
  existingNames,
  busy = false,
  onOpenChange,
  onConfirm,
}: MoaNewPresetDialogProps) {
  const [source, setSource] = useState<NewPresetSource>(initialSource);
  const [name, setName] = useState("");
  const [touched, setTouched] = useState(false);

  useEffect(() => {
    if (!open) return;
    setSource(initialSource);
    setTouched(false);
    const base =
      initialSource === "clone-current"
        ? `${currentPresetName} 副本`
        : MOA_STARTER_TEMPLATES.find((t) => t.id === initialSource)?.defaultBaseName ?? "新预设";
    setName(nextUniquePresetName(base, existingNames));
  }, [currentPresetName, existingNames, initialSource, open]);

  const validation = validateMoaPresetName(name, existingNames);

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    setTouched(true);
    if (!validation.valid || busy) return;
    onConfirm(validation.normalized, source);
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className={s.dialogOverlay} />
        <Dialog.Content className={s.dialogContent} aria-describedby={undefined}>
          <div className={s.dialogHeader}>
            <Dialog.Title className={s.dialogTitle}>新建 MoA 预设</Dialog.Title>
            <button
              type="button"
              className={s.closeIconBtn}
              aria-label="关闭"
              onClick={() => onOpenChange(false)}
            >
              <CtrlCloseIcon size={16} aria-hidden="true" />
            </button>
          </div>

          <form onSubmit={handleSubmit} className={s.dialogBody}>
            <Field label="预设名称">
              <Input
                value={name}
                placeholder="例如 Neon × Astra 联合评审"
                onChange={(event) => {
                  setName(event.target.value);
                  setTouched(true);
                }}
                autoFocus
                data-testid="moa-new-preset-name-input"
              />
            </Field>
            {touched && !validation.valid && validation.error ? (
              <div className={s.dialogError} role="alert">
                {validation.error}
              </div>
            ) : (
              <div className={s.dialogHelp}>
                支持中文、字母、数字与单空格；不支持连续空格、保留词 reset 或 -- 参数片段。
              </div>
            )}

            <div className={s.templateRadioList} role="radiogroup" aria-label="起步模板">
              {MOA_STARTER_TEMPLATES.map((tpl) => {
                const selected = source === tpl.id;
                return (
                  <button
                    key={tpl.id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    className={s.templateRadioOption}
                    data-selected={selected ? "true" : undefined}
                    onClick={() => setSource(tpl.id)}
                  >
                    <strong>{`${tpl.title}（${tpl.badge}）`}</strong>
                    <span className={s.templateRadioDesc}>{tpl.description}</span>
                  </button>
                );
              })}
              <button
                type="button"
                role="radio"
                aria-checked={source === "clone-current"}
                className={s.templateRadioOption}
                data-selected={source === "clone-current" ? "true" : undefined}
                onClick={() => setSource("clone-current")}
              >
                <strong>{`复制当前预设（${currentPresetName}）`}</strong>
                <span className={s.templateRadioDesc}>
                  基于已保存的当前预设槽位与高级参数创建副本，不带入未保存草稿。
                </span>
              </button>
            </div>

            <div className={s.dialogFooter}>
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => onOpenChange(false)}
              >
                取消
              </Button>
              <Button
                type="submit"
                variant="solid"
                tone="accent"
                loading={busy}
                disabled={!validation.valid}
                data-testid="moa-new-preset-confirm-btn"
              >
                创建预设
              </Button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export interface MoaDirtyGuardDialogProps {
  open: boolean;
  presetName: string;
  busy?: boolean;
  onSaveAndContinue: () => void;
  onDiscardAndContinue: () => void;
  onCancel: () => void;
}

export function MoaDirtyGuardDialog({
  open,
  presetName,
  busy = false,
  onSaveAndContinue,
  onDiscardAndContinue,
  onCancel,
}: MoaDirtyGuardDialogProps) {
  return (
    <Dialog.Root open={open} onOpenChange={(next) => { if (!next) onCancel(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className={s.dialogOverlay} />
        <Dialog.Content className={s.dialogContent} aria-describedby={undefined}>
          <div className={s.dialogHeader}>
            <Dialog.Title className={s.dialogTitle}>未保存的预设修改</Dialog.Title>
            <button
              type="button"
              className={s.closeIconBtn}
              aria-label="关闭"
              onClick={onCancel}
            >
              <CtrlCloseIcon size={16} aria-hidden="true" />
            </button>
          </div>
          <div className={s.dialogBody}>
            <p>
              预设「<strong>{presetName}</strong>」存在尚未保存的修改。是否先保存再继续？
            </p>
          </div>
          <div className={s.dialogFooter}>
            <Button type="button" variant="outline" disabled={busy} onClick={onCancel}>
              取消
            </Button>
            <Button
              type="button"
              variant="outline"
              tone="danger"
              disabled={busy}
              onClick={onDiscardAndContinue}
              data-testid="moa-dirty-discard-btn"
            >
              放弃修改
            </Button>
            <Button
              type="button"
              variant="solid"
              tone="accent"
              loading={busy}
              onClick={onSaveAndContinue}
              data-testid="moa-dirty-save-btn"
            >
              保存并继续
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
