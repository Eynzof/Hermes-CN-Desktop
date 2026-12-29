import { useContext, useEffect, useRef, useState } from "react";
import { QueryClientContext } from "@tanstack/react-query";
import type { SkillInfo } from "@hermes/protocol";
import { fetchSkillsFresh, useDeleteSkill } from "@/hooks/use-skills";
import { getProfileSwitchGeneration } from "@/lib/session-profile";
import {
  createSkillDeleteSnapshot,
  hasBoundaryWhitespace,
  isSkillDeletable,
  matchesSkillDeleteSnapshot,
} from "@/lib/skill-origin";
import { translateSkill } from "@/lib/skill-translations";
import { useConfirm } from "@/lib/use-confirm";
import { formatSkillDeleteError } from "@/components/skills/skill-errors";

export interface UseSafeSkillDeleteOptions {
  scope: string | null;
  managedProfileName: string;
  essential: ReadonlySet<string>;
  skillsDataUpdatedAt: number;
  refetch: () => Promise<unknown> | void;
  onDeleted: (skillName: string, ownerProfile: string) => void;
  onFeedback: (notice: { tone: "ok" | "error"; text: string } | null) => void;
}

function isSkillsQueryKeyForProfile(queryKey: readonly unknown[], profile: string): boolean {
  return queryKey.length === 2 && queryKey[0] === "skills" && queryKey[1] === profile;
}

export function useSafeSkillDelete({
  scope,
  managedProfileName,
  essential,
  skillsDataUpdatedAt,
  refetch,
  onDeleted,
  onFeedback,
}: UseSafeSkillDeleteOptions) {
  const queryClient = useContext(QueryClientContext);
  const { confirm } = useConfirm();
  const deleteSkill = useDeleteSkill(scope);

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

  const skillsDataUpdatedAtRef = useRef(skillsDataUpdatedAt);
  skillsDataUpdatedAtRef.current = skillsDataUpdatedAt;

  const [pendingDeleteKeys, setPendingDeleteKeys] = useState<ReadonlySet<string>>(() => new Set());
  const pendingDeleteKeysRef = useRef<Set<string>>(new Set());

  const deleteKeyOf = (owner: string, skillName: string) => `${owner}::${skillName}`;
  const isSkillDeletePending = (skillName: string): boolean =>
    pendingDeleteKeys.has(deleteKeyOf(managedProfileName, skillName));

  const handleDeleteSkill = async (sk: SkillInfo) => {
    const owner = managedProfileName;
    const key = deleteKeyOf(owner, sk.name);
    if (
      hasBoundaryWhitespace(sk.name) ||
      !isSkillDeletable(sk, essential) ||
      pendingDeleteKeysRef.current.has(key)
    ) {
      return;
    }

    const startScopeGen = scopeGenerationRef.current;
    const startSoftGen = getProfileSwitchGeneration();
    const startDataUpdatedAt = skillsDataUpdatedAtRef.current;
    const snapshot = createSkillDeleteSnapshot(sk);
    const displayName = translateSkill(sk.name, sk.description).displayName;

    const skillsQueryKey = ["skills", owner] as const;
    const startCacheState = queryClient?.getQueryState<SkillInfo[]>(skillsQueryKey);
    const startCacheUpdatedAt = startCacheState?.dataUpdatedAt ?? 0;
    const startCacheErrorAt = startCacheState?.errorUpdatedAt ?? 0;
    let cacheMutated = false;
    let unsubscribeCache: (() => void) | undefined = queryClient?.getQueryCache().subscribe((event) => {
      if (!isSkillsQueryKeyForProfile(event.query.queryKey, owner)) return;
      if (event.type === "removed" || event.type === "added") {
        cacheMutated = true;
        return;
      }
      if (event.type === "updated") {
        const actionType = event.action.type;
        if (
          actionType === "fetch" ||
          actionType === "success" ||
          actionType === "error" ||
          actionType === "invalidate" ||
          actionType === "setState"
        ) {
          cacheMutated = true;
        }
      }
    });
    const stopCacheWatch = () => {
      unsubscribeCache?.();
      unsubscribeCache = undefined;
    };

    const hasSkillsCacheConflict = (): boolean => {
      const latestCacheState = queryClient?.getQueryState<SkillInfo[]>(skillsQueryKey);
      const cacheEvicted = startCacheState !== undefined && latestCacheState === undefined;
      const cacheTimestampMoved =
        (latestCacheState?.dataUpdatedAt ?? 0) !== startCacheUpdatedAt ||
        (latestCacheState?.errorUpdatedAt ?? 0) !== startCacheErrorAt;
      const cacheFetching = latestCacheState?.fetchStatus === "fetching";
      const latestCacheMismatch =
        latestCacheState?.data !== undefined &&
        !matchesSkillDeleteSnapshot(snapshot, latestCacheState.data, essential);
      return (
        skillsDataUpdatedAtRef.current !== startDataUpdatedAt ||
        cacheMutated ||
        cacheEvicted ||
        cacheTimestampMoved ||
        cacheFetching ||
        latestCacheMismatch
      );
    };

    let confirmed = false;
    try {
      confirmed = await confirm({
        title: `删除技能「${displayName}」？`,
        body: (
          <>
            将从档案 <code>{owner}</code> 永久删除技能 <code>{sk.name}</code>，此操作无法撤销。
          </>
        ),
        confirmLabel: "确认删除",
        cancelLabel: "取消",
        danger: true,
        focusMessage: true,
      });
    } catch (confirmErr) {
      stopCacheWatch();
      throw confirmErr;
    }
    if (!confirmed) {
      stopCacheWatch();
      return;
    }

    // P0-2 Guard #1: unmount, scope switch (including A -> B -> A round-trip), soft switch, or list refresh.
    if (!mountedRef.current) {
      stopCacheWatch();
      return;
    }
    if (
      managedProfileRef.current !== owner ||
      scopeGenerationRef.current !== startScopeGen ||
      getProfileSwitchGeneration() !== startSoftGen
    ) {
      stopCacheWatch();
      onFeedback({
        tone: "error",
        text: `确认期间目标档案已切换，已取消删除档案「${owner}」中的技能「${sk.name}」。`,
      });
      return;
    }
    if (hasSkillsCacheConflict()) {
      stopCacheWatch();
      onFeedback({
        tone: "error",
        text: `确认期间技能列表已刷新，已取消删除「${sk.name}」，请确认最新列表后重试。`,
      });
      return;
    }

    pendingDeleteKeysRef.current.add(key);
    setPendingDeleteKeys(new Set(pendingDeleteKeysRef.current));
    onFeedback(null);

    const controller = new AbortController();
    verifyControllersRef.current.add(controller);
    try {
      // P0-2 Guard #2: fresh non-cached GET /api/skills?profile=<owner> identity verification.
      let freshList: SkillInfo[];
      try {
        freshList = await fetchSkillsFresh(owner, controller.signal);
      } catch (verifyErr) {
        if (!mountedRef.current || controller.signal.aborted) return;
        const msg = verifyErr instanceof Error ? verifyErr.message : String(verifyErr || "未知错误");
        if (managedProfileRef.current === owner && scopeGenerationRef.current === startScopeGen) {
          onFeedback({
            tone: "error",
            text: `删除前复核技能「${sk.name}」失败，已取消删除：${msg}`,
          });
        }
        return;
      }

      if (!mountedRef.current) return;
      if (
        managedProfileRef.current !== owner ||
        scopeGenerationRef.current !== startScopeGen ||
        getProfileSwitchGeneration() !== startSoftGen
      ) {
        onFeedback({
          tone: "error",
          text: `确认期间目标档案已切换，已取消删除档案「${owner}」中的技能「${sk.name}」。`,
        });
        return;
      }

      // P0-2 Guard #3 (R3): if a newer refresh/fetch/eviction/error landed on ["skills", owner]
      // while fetchSkillsFresh was in flight, abort immediately without overwriting the newer cache.
      if (hasSkillsCacheConflict()) {
        onFeedback({
          tone: "error",
          text: `复核期间技能列表已更新，已取消删除「${sk.name}」，请确认最新列表后重试。`,
        });
        return;
      }

      if (!matchesSkillDeleteSnapshot(snapshot, freshList, essential)) {
        void refetch();
        onFeedback({
          tone: "error",
          text: `确认期间技能「${sk.name}」的来源目录、内容或保护状态已变化，已取消删除，请重新确认。`,
        });
        return;
      }

      stopCacheWatch();
      await deleteSkill.mutateAsync({ name: sk.name, profile: owner });
      if (
        mountedRef.current &&
        managedProfileRef.current === owner &&
        scopeGenerationRef.current === startScopeGen
      ) {
        onDeleted(sk.name, owner);
        onFeedback({
          tone: "ok",
          text: `已从档案「${owner}」删除技能「${sk.name}」。`,
        });
      }
    } catch (err) {
      const { message, shouldRefetch } = formatSkillDeleteError(sk.name, err);
      if (shouldRefetch) void refetch();
      if (
        mountedRef.current &&
        managedProfileRef.current === owner &&
        scopeGenerationRef.current === startScopeGen
      ) {
        onFeedback({ tone: "error", text: message });
      }
    } finally {
      stopCacheWatch();
      verifyControllersRef.current.delete(controller);
      pendingDeleteKeysRef.current.delete(key);
      if (mountedRef.current) {
        setPendingDeleteKeys(new Set(pendingDeleteKeysRef.current));
      }
    }
  };

  return {
    handleDeleteSkill,
    isSkillDeletePending,
  };
}
