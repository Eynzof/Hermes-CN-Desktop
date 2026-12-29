import { useEffect, useRef, useState } from "react";
import type { SkillInfo } from "@hermes/protocol";
import { fetchSkillContentFresh, useLockSkill } from "@/hooks/use-skills";
import { getProfileSwitchGeneration } from "@/lib/session-profile";
import { detectSkillPathConflict, isSkillLockable } from "@/lib/skill-origin";
import { currentCoreCapabilityKey } from "@/lib/skill-save-guard";
import { getParkedSkillDraft } from "@/components/skills/skill-draft-store";
import {
  formatSkillLockError,
  isUnsupportedLockEndpointError,
  parseSkillHttpError,
} from "@/components/skills/skill-errors";

export interface UseSkillLockControllerOptions {
  scope: string | null;
  managedProfileName: string;
  selectedSkillName: string | null;
  skills?: readonly SkillInfo[];
  listStaleOrFailed?: boolean;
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
  skills,
  listStaleOrFailed = false,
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

  const latestRef = useRef({
    skills,
    managedProfileName,
    connectionKey,
    listStaleOrFailed,
    scopeGeneration: scopeGenerationRef.current,
  });
  latestRef.current = {
    skills,
    managedProfileName,
    connectionKey,
    listStaleOrFailed,
    scopeGeneration: scopeGenerationRef.current,
  };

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
    const startSoftGen = getProfileSwitchGeneration();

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
      // P0 live pre-lock verification + post-await re-verification against latest list/profile state (R3 P0).
      if (sk.skill_file || sk.source_path || capturedEditPath || loadedContentPath) {
        try {
          const fresh = await fetchSkillContentFresh(sk.name, owner, controller.signal);
          const latest = latestRef.current;
          if (
            !mountedRef.current ||
            controller.signal.aborted ||
            latest.managedProfileName !== owner ||
            latest.scopeGeneration !== startGen ||
            getProfileSwitchGeneration() !== startSoftGen ||
            latest.connectionKey !== startConn
          ) {
            return;
          }
          if (latest.listStaleOrFailed) {
            recordError("skill", "校验期间技能列表刷新失败，已中止锁定操作，请刷新列表后重试。");
            return;
          }
          const liveSkill = latest.skills
            ? latest.skills.find((entry) => entry.name === sk.name) ?? null
            : sk;
          if (!liveSkill) {
            recordError("skill", `校验期间技能「${sk.name}」已不在当前档案列表中，已中止锁定操作。`);
            void refetch();
            return;
          }
          const liveCapturedPath =
            capturedEditPath ?? getParkedSkillDraft(owner, sk.name)?.capturedPath ?? null;
          const liveConflict =
            detectSkillPathConflict(liveSkill, fresh.path, liveCapturedPath) ??
            detectSkillPathConflict(sk, fresh.path, liveCapturedPath) ??
            detectSkillPathConflict(
              liveSkill,
              sk.skill_file || sk.source_path,
              liveCapturedPath,
            ) ??
            (loadedContentPath
              ? detectSkillPathConflict(liveSkill, loadedContentPath, liveCapturedPath) ??
                detectSkillPathConflict(
                  { skill_file: loadedContentPath },
                  fresh.path,
                  liveCapturedPath,
                )
              : null);
          if (liveConflict) {
            recordError("skill", liveConflict);
            void refetch();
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
