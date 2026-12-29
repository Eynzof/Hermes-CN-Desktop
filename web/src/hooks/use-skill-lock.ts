import { useContext, useEffect, useRef, useState } from "react";
import { QueryClientContext } from "@tanstack/react-query";
import type { SkillInfo } from "@hermes/protocol";
import { fetchSkillContentFresh, useLockSkill } from "@/hooks/use-skills";
import { getProfileSwitchGeneration } from "@/lib/session-profile";
import { isSkillLockable } from "@/lib/skill-origin";
import {
  currentCoreCapabilityKey,
  currentCoreConnectionKey,
  currentCoreDispatchIdentity,
} from "@/lib/skill-save-guard";
import {
  attachSkillVerifyContext,
  hasSkillPathHints,
  isSkillEditableFromCache,
  SkillTargetConflictError,
  verifySkillMutationTargetSync,
  type SkillMutationVerifyContext,
} from "@/lib/skill-target-verify";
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
  const queryClient = useContext(QueryClientContext);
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
    return selectedSkillName === null || entry.skillName === selectedSkillName;
  });

  const dismissLockErrors = () => {
    setLockErrors((prev) =>
      prev.filter((entry) => {
        if (entry.connectionKey !== connectionKey || entry.owner !== managedProfileName) {
          return true;
        }
        if (entry.scope === "connection") return false;
        return selectedSkillName !== null && entry.skillName !== selectedSkillName;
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
    const startCapKey = currentCoreCapabilityKey();
    const startConnKey = currentCoreConnectionKey();
    const startDispatchIdentity = currentCoreDispatchIdentity();
    const key = lockKeyOf(startCapKey, owner, sk.name);
    if (
      unsupportedConnections.has(startCapKey) ||
      !isSkillLockable(sk) ||
      pendingLockKeysRef.current.has(key)
    ) {
      return;
    }

    const nextLocked = !Boolean(sk.locked);
    const startGen = scopeGenerationRef.current;
    const startSoftGen = getProfileSwitchGeneration();
    const wasInitiallyEditable = isSkillEditableFromCache(queryClient, owner, sk);

    const recordError = (
      entryScope: "skill" | "connection",
      message: string,
      errorConnKey = startCapKey,
    ) => {
      setLockErrors((prev) => [
        ...prev.filter((entry) => entry.key !== key),
        {
          key,
          owner,
          skillName: sk.name,
          connectionKey: errorConnKey,
          scope: entryScope,
          message,
        },
      ]);
    };

    // P0 fast synchronous pre-check across QueryClient cache, loaded path, and captured path.
    const preCheck = verifySkillMutationTargetSync({
      mode: "lock",
      queryClient,
      targetProfile: owner,
      skillName: sk.name,
      initialSkill: sk,
      fallbackLiveSkill: sk,
      fallbackListError: listStaleOrFailed,
      capturedPath: capturedEditPath,
      loadedContentPath,
      freshPath: null,
      startConnectionKey: startConnKey,
      startCapabilityKey: startCapKey,
      startDispatchIdentity,
      wasInitiallyEditable,
    });
    if (!preCheck.ok) {
      recordError(
        "skill",
        preCheck.message,
        preCheck.reason === "connection_changed" ? currentCoreCapabilityKey() : startCapKey,
      );
      if (preCheck.shouldRefetch) {
        void refetch();
      }
      return;
    }

    pendingLockKeysRef.current.add(key);
    setPendingLockKeys(new Set(pendingLockKeysRef.current));
    setLockErrors((prev) => prev.filter((entry) => entry.key !== key));

    const controller = new AbortController();
    verifyControllersRef.current.add(controller);

    try {
      // P0 live pre-lock verification + synchronous QueryClient/runtime check right before PUT (R4 P0).
      let freshPath: string | null = null;
      if (hasSkillPathHints(queryClient, owner, sk, loadedContentPath, capturedEditPath)) {
        try {
          const fresh = await fetchSkillContentFresh(sk.name, owner, controller.signal);
          freshPath = fresh.path ?? null;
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

      const latest = latestRef.current;
      if (
        !mountedRef.current ||
        controller.signal.aborted ||
        latest.managedProfileName !== owner ||
        latest.scopeGeneration !== startGen ||
        getProfileSwitchGeneration() !== startSoftGen
      ) {
        return;
      }

      const fallbackLiveSkill = latest.skills
        ? latest.skills.find((entry) => entry.name === sk.name) ?? null
        : sk;
      const verifyContext: SkillMutationVerifyContext = {
        mode: "lock",
        targetProfile: owner,
        skillName: sk.name,
        initialSkill: sk,
        fallbackLiveSkill,
        fallbackListError: latest.listStaleOrFailed,
        fallbackTargetMissing: Boolean(latest.skills && !fallbackLiveSkill),
        capturedPath: capturedEditPath,
        loadedContentPath,
        freshPath,
        startConnectionKey: startConnKey,
        startCapabilityKey: startCapKey,
        startDispatchIdentity,
        wasInitiallyEditable,
      };
      const verification = verifySkillMutationTargetSync({
        ...verifyContext,
        queryClient,
      });
      if (!verification.ok) {
        recordError(
          "skill",
          verification.message,
          verification.reason === "connection_changed" ? currentCoreCapabilityKey() : startCapKey,
        );
        if (verification.shouldRefetch) {
          void refetch();
        }
        return;
      }

      await lockSkill.mutateAsync(
        attachSkillVerifyContext(
          {
            name: sk.name,
            locked: nextLocked,
            profile: owner,
          },
          verifyContext,
        ),
      );
    } catch (err) {
      if (!mountedRef.current) return;
      if (err instanceof SkillTargetConflictError) {
        recordError(
          "skill",
          err.message,
          err.reason === "connection_changed" ? currentCoreCapabilityKey() : startCapKey,
        );
        if (
          err.shouldRefetch &&
          managedProfileRef.current === owner &&
          scopeGenerationRef.current === startGen
        ) {
          void refetch();
        }
        return;
      }
      const { message, unsupported, shouldRefetch } = formatSkillLockError(sk.name, nextLocked, err);
      if (unsupported) {
        setUnsupportedConnections((prev) => {
          const next = new Set(prev);
          next.add(startCapKey);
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
