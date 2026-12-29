import { useEffect, useRef, useState } from "react";
import type { SkillInfo } from "@hermes/protocol";
import { useToggleSkill } from "@/hooks/use-skills";
import { isRequiredCoreSkill } from "@/lib/required-skills";
import { translateSkill } from "@/lib/skill-translations";

export interface UseSkillToggleControllerOptions {
  scope: string | null;
  managedProfileName: string;
  essential: ReadonlySet<string>;
}

export function useSkillToggleController({
  scope,
  managedProfileName,
  essential,
}: UseSkillToggleControllerOptions) {
  const toggleSkill = useToggleSkill(scope);
  const [toggleErrors, setToggleErrors] = useState<Array<{ key: string; owner: string; message: string }>>([]);
  const [pendingToggleKeys, setPendingToggleKeys] = useState<ReadonlySet<string>>(() => new Set());
  const pendingToggleKeysRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    toggleSkill.reset?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope, managedProfileName]);

  const toggleKeyOf = (owner: string, skillName: string) => `${owner}:${skillName}`;
  const isSkillTogglePending = (skillName: string): boolean =>
    pendingToggleKeys.has(toggleKeyOf(managedProfileName, skillName));

  const visibleToggleErrors = toggleErrors.filter((entry) => entry.owner === managedProfileName);

  const dismissToggleErrors = () => {
    setToggleErrors((prev) => prev.filter((entry) => entry.owner !== managedProfileName));
    toggleSkill.reset?.();
  };

  const handleToggleSkill = async (sk: SkillInfo) => {
    const owner = managedProfileName;
    const key = toggleKeyOf(owner, sk.name);
    if (isRequiredCoreSkill(sk, essential) || pendingToggleKeysRef.current.has(key)) return;
    pendingToggleKeysRef.current.add(key);
    setToggleErrors((prev) => prev.filter((entry) => entry.key !== key));
    setPendingToggleKeys(new Set(pendingToggleKeysRef.current));
    try {
      await toggleSkill.mutateAsync({ name: sk.name, enabled: !sk.enabled });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err || "未知错误");
      const message = `切换技能「${translateSkill(sk.name, sk.description).displayName}」失败：${msg}`;
      setToggleErrors((prev) => [...prev.filter((entry) => entry.key !== key), { key, owner, message }]);
    } finally {
      pendingToggleKeysRef.current.delete(key);
      setPendingToggleKeys(new Set(pendingToggleKeysRef.current));
    }
  };

  return {
    handleToggleSkill,
    isSkillTogglePending,
    visibleToggleErrors,
    dismissToggleErrors,
  };
}
