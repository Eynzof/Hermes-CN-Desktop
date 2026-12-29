import type { SkillInfo } from "@hermes/protocol";
import { Button, Dialog, Input as UiInput, Select as UiSelect } from "@hermes/shared-ui";
import { translateSkill } from "@/lib/skill-translations";
import s from "@/routes/skills.module.css";

export interface CopySkillDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  builtinSkills: readonly SkillInfo[];
  sourceName: string;
  onSelectSource: (name: string) => void;
  copyName: string;
  onCopyNameChange: (name: string) => void;
  validationError: string;
  submitError: string;
  submitting: boolean;
  onSubmit: () => void;
}

export function CopySkillDialog({
  open,
  onOpenChange,
  builtinSkills,
  sourceName,
  onSelectSource,
  copyName,
  onCopyNameChange,
  validationError,
  submitError,
  submitting,
  onSubmit,
}: CopySkillDialogProps) {
  const errorText = validationError || submitError;
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay />
        <Dialog.Content className={s.copyDialog} aria-describedby="copy-skill-description">
          <div className={s.copyDialogHeader}>
            <Dialog.Title className={s.copyDialogTitle}>复制内置技能</Dialog.Title>
            <Dialog.Description id="copy-skill-description" className={s.copyDialogDescription}>
              选一个内置技能作为模板，并给副本起一个不重复的 ID。副本保存在当前档案，可以随意修改。
            </Dialog.Description>
          </div>
          <div className={s.copyDialogBody}>
            <label className={s.copyField} htmlFor="copy-skill-source">
              <span>内置技能</span>
              <UiSelect
                id="copy-skill-source"
                value={sourceName}
                onChange={(event) => onSelectSource(event.target.value)}
              >
                {builtinSkills.map((skill) => (
                  <option key={skill.name} value={skill.name}>
                    {translateSkill(skill.name, skill.description).displayName} · {skill.name}
                  </option>
                ))}
              </UiSelect>
            </label>
            <label className={s.copyField} htmlFor="copy-skill-name">
              <span>副本 ID</span>
              <UiInput
                id="copy-skill-name"
                value={copyName}
                onChange={(event) => onCopyNameChange(event.target.value)}
                autoComplete="off"
                spellCheck={false}
                mono
              />
            </label>
            {errorText ? (
              <div className={s.copyDialogError} role="alert">
                {errorText}
              </div>
            ) : null}
          </div>
          <div className={s.copyDialogActions}>
            <Dialog.Close asChild>
              <Button variant="ghost">取消</Button>
            </Dialog.Close>
            <Button
              variant="solid"
              tone="accent"
              loading={submitting}
              onClick={onSubmit}
            >
              创建副本
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
