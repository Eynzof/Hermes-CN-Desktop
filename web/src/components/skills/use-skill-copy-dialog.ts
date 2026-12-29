import { useState } from "react";
import type { SkillInfo } from "@hermes/protocol";
import { useCopyBuiltinSkill } from "@/hooks/use-skills";

export function suggestedSkillCopyName(source: string, existing: readonly string[]): string {
  const occupied = new Set(existing);
  const base = `${source}-custom`.slice(0, 64).replace(/[._-]+$/, "") || "custom-skill";
  if (!occupied.has(base)) return base;
  for (let suffix = 2; suffix < 10_000; suffix += 1) {
    const marker = `-${suffix}`;
    const candidate = `${base.slice(0, 64 - marker.length).replace(/[._-]+$/, "")}${marker}`;
    if (!occupied.has(candidate)) return candidate;
  }
  return "custom-skill";
}

export interface UseSkillCopyDialogOptions {
  scope: string | null;
  skills: readonly SkillInfo[] | undefined;
  builtin: readonly SkillInfo[];
  refetch: () => Promise<unknown> | void;
  onCopied: (name: string) => void;
}

export function useSkillCopyDialog({
  scope,
  skills,
  builtin,
  refetch,
  onCopied,
}: UseSkillCopyDialogOptions) {
  const copyBuiltinSkill = useCopyBuiltinSkill(scope);
  const [open, setOpen] = useState(false);
  const [sourceName, setSourceName] = useState("");
  const [copyName, setCopyName] = useState("");
  const [validationError, setValidationError] = useState("");

  const selectSource = (nextSource: string) => {
    setSourceName(nextSource);
    setCopyName(suggestedSkillCopyName(nextSource, (skills ?? []).map((skill) => skill.name)));
    setValidationError("");
    copyBuiltinSkill.reset();
  };

  const openCopyDialog = (preferredSource?: string) => {
    const target =
      (preferredSource ? builtin.find((sk) => sk.name === preferredSource) : null) ?? builtin[0];
    if (!target) return;
    selectSource(target.name);
    setOpen(true);
  };

  const handleOpenChange = (nextOpen: boolean) => {
    setOpen(nextOpen);
    if (!nextOpen) {
      setValidationError("");
      copyBuiltinSkill.reset();
    }
  };

  const handleCopyNameChange = (nextName: string) => {
    setCopyName(nextName);
    setValidationError("");
    copyBuiltinSkill.reset();
  };

  const submit = async () => {
    const name = copyName.trim();
    if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(name)) {
      setValidationError("名称只能用小写字母、数字、点、下划线或连字符，长度 1–64 位，并以字母或数字开头。");
      return;
    }
    if ((skills ?? []).some((skill) => skill.name === name)) {
      setValidationError("已经有同名的技能了，请换一个名称。");
      return;
    }
    const source = builtin.find((skill) => skill.name === sourceName);
    if (!source) {
      setValidationError("请选择要复制的内置技能。");
      return;
    }
    setValidationError("");
    try {
      await copyBuiltinSkill.mutateAsync({
        sourceName: source.name,
        name,
        category: source.category,
      });
      await refetch();
      setOpen(false);
      onCopied(name);
    } catch {
      // Mutation state renders the backend's validated error inside CopySkillDialog.
    }
  };

  return {
    open,
    sourceName,
    copyName,
    validationError,
    submitError: copyBuiltinSkill.isError
      ? copyBuiltinSkill.error instanceof Error
        ? copyBuiltinSkill.error.message
        : "复制技能失败。"
      : "",
    submitting: copyBuiltinSkill.isPending,
    selectSource,
    openCopyDialog,
    handleOpenChange,
    handleCopyNameChange,
    submit,
  };
}
