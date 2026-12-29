import { useEffect, useRef, useState } from "react";
import type { SkillInfo } from "@hermes/protocol";
import { useLockSkill } from "@/hooks/use-skills";
import { isSkillLockable } from "@/lib/skill-origin";
import { formatSkillLockError } from "@/components/skills/skill-errors";

export interface UseSkillLockControllerOptions {
  scope: string | null;
  managedProfileName: string;
  refetch: () => Promise<unknown> | void;
}

export interface SkillLockErrorEntry {
  key: string;
  owner: string;
  message: string;
}

export function useSkillLockController({
  scope,
  managedProfileName,
  refetch,
}: UseSkillLockControllerOptions) {
  const lockSkill = useLockSkill(scope);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const managedProfileRef = useRef(managedProfileName);
  const scopeGenerationRef = useRef(0);
  if (managedProfileRef.current !== managedProfileName) {
    managedProfileRef.current = managedProfileName;
    scopeGenerationRef.current += 1;
  }

  const [pendingLockKeys, setPendingLockKeys] = useState<ReadonlySet<string>>(() => new Set());
  const pendingLockKeysRef = useRef<Set<string>>(new Set());
  const [lockErrors, setLockErrors] = useState<SkillLockErrorEntry[]>([]);
  const [lockUnsupported, setLockUnsupported] = useState(false);

  const lockKeyOf = (owner: string, skillName: string) => `${owner}::${skillName}`;
  const isSkillLockPending = (skillName: string): boolean =>
    pendingLockKeys.has(lockKeyOf(managedProfileName, skillName));

  const visibleLockErrors = lockErrors.filter((entry) => entry.owner === managedProfileName);

  const dismissLockErrors = () => {
    setLockErrors((prev) => prev.filter((entry) => entry.owner !== managedProfileName));
    lockSkill.reset?.();
  };

  const handleToggleLock = async (sk: SkillInfo) => {
    const owner = managedProfileName;
    const key = lockKeyOf(owner, sk.name);
    if (lockUnsupported || !isSkillLockable(sk) || pendingLockKeysRef.current.has(key)) {
      return;
    }

    const nextLocked = !Boolean(sk.locked);
    const startGen = scopeGenerationRef.current;

    pendingLockKeysRef.current.add(key);
    setPendingLockKeys(new Set(pendingLockKeysRef.current));
    setLockErrors((prev) => prev.filter((entry) => entry.key !== key));

    try {
      await lockSkill.mutateAsync({
        name: sk.name,
        locked: nextLocked,
        profile: owner,
      });
    } catch (err) {
      if (!mountedRef.current) return;
      const { message, unsupported, shouldRefetch } = formatSkillLockError(sk.name, nextLocked, err);
      if (unsupported) {
        setLockUnsupported(true);
      }
      if (shouldRefetch && managedProfileRef.current === owner && scopeGenerationRef.current === startGen) {
        void refetch();
      }
      setLockErrors((prev) => [
        ...prev.filter((entry) => entry.key !== key),
        { key, owner, message },
      ]);
    } finally {
      pendingLockKeysRef.current.delete(key);
      if (mountedRef.current) {
        setPendingLockKeys(new Set(pendingLockKeysRef.current));
      }
    }
  };

  return {
    handleToggleLock,
    isSkillLockPending,
    visibleLockErrors,
    dismissLockErrors,
    lockUnsupported,
  };
}
