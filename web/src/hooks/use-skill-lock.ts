import { useEffect, useRef, useState } from "react";
import type { SkillInfo } from "@hermes/protocol";
import { fetchSkillContentFresh, useLockSkill } from "@/hooks/use-skills";
import { detectSkillPathConflict, isSkillLockable } from "@/lib/skill-origin";
import { currentCoreCapabilityKey } from "@/lib/skill-save-guard";
import {
  formatSkillLockError,
  isUnsupportedLockEndpointError,
  parseSkillHttpError,
} from "@/components/skills/skill-errors";

export interface UseSkillLockControllerOptions {
  scope: string | null;
  managedProfileName: string;
  selectedSkillName: string | null;
  refetch: () => Promise<unknown> | void;
}

export interface SkillLockErrorEntry {
  key: string;
  owner: string;
  skillName: string;
  connectionKey: string;
  scope: "skill" | "connection";
  message: string;
}

export function useSkillLockController({
  scope,
  managedProfileName,
  selectedSkillName,
  refetch,
}: UseSkillLockControllerOptions) {
  const lockSkill = useLockSkill(scope);
  const connectionKey = currentCoreCapabilityKey();

  const mountedRef = useRef(true);
  const verifyControllersRef = useRef<Set<AbortController>>(new Set());
  useEffect(() => {
    mountedRef.current = true;
    const controllers = verifyControllersRef.current;
    return () => {
      mountedRef.current = false;
      for (const controller of controllers) controller.abort();
      controllers.clear();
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
  const [unsupportedConnections, setUnsupportedConnections] = useState<ReadonlySet<string>>(
    () => new Set(),
  );

  const lockUnsupported = unsupportedConnections.has(connectionKey);
  const lockKeyOf = (conn: string, owner: string, skillName: string) =>
    `${conn}::${owner}::${skillName}`;
  const isSkillLockPending = (skillName: string): boolean =>
    pendingLockKeys.has(lockKeyOf(connectionKey, managedProfileName, skillName));

  const visibleLockErrors = lockErrors.filter((entry) => {
    if (entry.connectionKey !== connectionKey || entry.owner !== managedProfileName) return false;
    if (entry.scope === "connection") return true;
    return selectedSkillName !== null && entry.skillName === selectedSkillName;
  });

  const dismissLockErrors = () => {
    setLockErrors((prev) =>
      prev.filter((entry) => {
        if (entry.connectionKey !== connectionKey || entry.owner !== managedProfileName) {
          return true;
        }
        if (entry.scope === "connection") return false;
        return selectedSkillName === null || entry.skillName !== selectedSkillName;
      }),
    );
    lockSkill.reset?.();
  };

  const handleToggleLock = async (
    sk: SkillInfo,
    loadedContentPath?: string | null,
    capturedEditPath?: string | null,
  ) => {
    const owner = managedProfileName;
    const startConn = connectionKey;
    const key = lockKeyOf(startConn, owner, sk.name);
    if (
      unsupportedConnections.has(startConn) ||
      !isSkillLockable(sk) ||
      pendingLockKeysRef.current.has(key)
    ) {
      return;
    }

    const nextLocked = !Boolean(sk.locked);
    const startGen = scopeGenerationRef.current;

    const recordError = (entryScope: "skill" | "connection", message: string) => {
      setLockErrors((prev) => [
        ...prev.filter((entry) => entry.key !== key),
        {
          key,
          owner,
          skillName: sk.name,
          connectionKey: startConn,
          scope: entryScope,
          message,
        },
      ]);
    };

    // P0 fast path check across list path, loaded content path, and captured editing/parked path.
    const staticConflict = detectSkillPathConflict(sk, loadedContentPath, capturedEditPath);
    if (staticConflict) {
      recordError("skill", staticConflict);
      void refetch();
      return;
    }

    pendingLockKeysRef.current.add(key);
    setPendingLockKeys(new Set(pendingLockKeysRef.current));
    setLockErrors((prev) => prev.filter((entry) => entry.key !== key));

    const controller = new AbortController();
    verifyControllersRef.current.add(controller);

    try {
      // P0 live pre-lock verification: whenever any canonical path exists (list, loaded, or captured),
      // verify live GET /api/skills/content and FAIL CLOSED on any mismatch or verification error
      // (including 405 / network errors — never fall through to PUT /api/skills/lock).
      if (sk.skill_file || sk.source_path || capturedEditPath || loadedContentPath) {
        try {
          const fresh = await fetchSkillContentFresh(sk.name, owner, controller.signal);
          if (!mountedRef.current || controller.signal.aborted) return;
          const liveConflict =
            detectSkillPathConflict(sk, fresh.path, capturedEditPath) ??
            (loadedContentPath
              ? detectSkillPathConflict({ skill_file: loadedContentPath }, fresh.path, capturedEditPath)
              : null);
          if (liveConflict) {
            recordError("skill", liveConflict);
            if (managedProfileRef.current === owner && scopeGenerationRef.current === startGen) {
              void refetch();
            }
            return;
          }
        } catch (verifyErr) {
          if (!mountedRef.current || controller.signal.aborted) return;
          if (isUnsupportedLockEndpointError(verifyErr)) {
            recordError(
              "skill",
              "无法通过内核校验目标技能路径（当前内核不支持内容路径核验），为避免误锁其他目录已拦截本次操作。",
            );
            return;
          }
          const { status } = parseSkillHttpError(verifyErr);
          const formatted = formatSkillLockError(sk.name, nextLocked, verifyErr);
          recordError("skill", formatted.message);
          if (
            (formatted.shouldRefetch || status === 404) &&
            managedProfileRef.current === owner &&
            scopeGenerationRef.current === startGen
          ) {
            void refetch();
          }
          return;
        }
      }

      await lockSkill.mutateAsync({
        name: sk.name,
        locked: nextLocked,
        profile: owner,
      });
    } catch (err) {
      if (!mountedRef.current) return;
      const { message, unsupported, shouldRefetch } = formatSkillLockError(sk.name, nextLocked, err);
      if (unsupported) {
        setUnsupportedConnections((prev) => {
          const next = new Set(prev);
          next.add(startConn);
          return next;
        });
      }
      if (shouldRefetch && managedProfileRef.current === owner && scopeGenerationRef.current === startGen) {
        void refetch();
      }
      recordError(unsupported ? "connection" : "skill", message);
    } finally {
      verifyControllersRef.current.delete(controller);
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
