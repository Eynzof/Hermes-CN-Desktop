import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSetAtom } from "jotai";
import type { ComposerSubagentsProps } from "@/components/chat/composer-types";
import type { SubagentDrilldownProps } from "@/components/chat/subagent-drilldown";
import {
  useSessionCliDelegations,
  useSessionSubagents,
  type SubagentChatContextValue,
} from "@/components/chat/subagent-panel";
import { useSubagentHydration } from "@/hooks/use-subagent-hydration";
import {
  activeCliDelegationCount,
  clearFinishedCliDelegationsAtom,
  delegationsForProfile,
} from "@/stores/cli-delegations";
import {
  activeSubagentCount,
  clearFinishedSubagentsAtom,
  subagentsForProfile,
  type SubagentProgress,
} from "@/stores/subagents";

export interface UseDetailSubagentsParams {
  taskId?: string;
  runtimeSessionId?: string;
  activeMappedGatewaySessionId?: string;
  usageGatewaySessionId?: string;
  ownerProfile: string;
  onOpenSubagentPanel: () => void;
}

interface DrilldownTarget {
  id: string;
  scopeKey: string;
  fallback?: SubagentProgress;
}

/**
 * Append a quoted subagent error/conclusion below any existing unsaved composer draft
 * without clobbering what the user has already typed.
 */
export function appendComposerQuote(existingDraft: string, quoteText: string): string {
  const quote = quoteText.trim();
  if (!quote) return existingDraft;
  const existing = existingDraft.trimEnd();
  if (!existing.trim()) return quote;
  return `${existing}\n\n${quote}`;
}

/**
 * Coordinates subagent store lookup, `subagent.list` reload/reconnect hydration,
 * CLI delegation scoping, cleanup actions, composer peer-capsule props, and
 * Layer 3 full-fidelity drill-down state for DetailRoute.
 */
export function useDetailSubagents({
  taskId,
  runtimeSessionId,
  activeMappedGatewaySessionId,
  usageGatewaySessionId,
  ownerProfile,
  onOpenSubagentPanel,
}: UseDetailSubagentsParams) {
  const gatewaySessionId =
    runtimeSessionId || activeMappedGatewaySessionId || usageGatewaySessionId || undefined;
  const currentScopeKey = `${ownerProfile}\0${taskId ?? gatewaySessionId ?? ""}`;
  const currentScopeKeyRef = useRef(currentScopeKey);
  currentScopeKeyRef.current = currentScopeKey;

  const hydration = useSubagentHydration({
    sessionId: gatewaySessionId,
    ownerProfile,
    enabled: Boolean(gatewaySessionId),
  });
  // Cold historical sessions with no attached gateway session have no in-flight
  // `subagent.list` hydration pending, so settled = true immediately.
  const isHydrated = !gatewaySessionId || hydration.hydrated;

  const subagents = useSessionSubagents(
    [runtimeSessionId, activeMappedGatewaySessionId, usageGatewaySessionId, taskId],
    ownerProfile,
  );
  const cliRows = useSessionCliDelegations([
    runtimeSessionId,
    activeMappedGatewaySessionId,
    usageGatewaySessionId,
    taskId,
  ]);
  const cliDelegations = useMemo(
    () => delegationsForProfile(cliRows, ownerProfile),
    [cliRows, ownerProfile],
  );
  const subagentActive =
    activeSubagentCount(subagents) + activeCliDelegationCount(cliDelegations);

  const [drilldownTarget, setDrilldownTarget] = useState<DrilldownTarget | null>(null);

  // Synchronously validate scope + live/fallback existence so a session/profile switch
  // or clearing finished rows NEVER leaves a 1-frame stale overlay, stray transcript RPC,
  // or orphaned activeDetailId blocking Layer 2 popover / Esc.
  const activeTarget = useMemo(() => {
    if (!drilldownTarget || drilldownTarget.scopeKey !== currentScopeKey) return null;
    if (subagents.some((item) => item.id === drilldownTarget.id)) return drilldownTarget;
    if (
      drilldownTarget.fallback &&
      subagentsForProfile([drilldownTarget.fallback], ownerProfile).length > 0
    ) {
      return drilldownTarget;
    }
    return null;
  }, [currentScopeKey, drilldownTarget, ownerProfile, subagents]);

  useEffect(() => {
    if (drilldownTarget && !activeTarget) {
      setDrilldownTarget(null);
    }
  }, [activeTarget, drilldownTarget]);

  const clearFinishedSubagents = useSetAtom(clearFinishedSubagentsAtom);
  const clearFinishedCliDelegations = useSetAtom(clearFinishedCliDelegationsAtom);
  const clearFinishedDelegationRows = useCallback(() => {
    const candidates = [
      runtimeSessionId,
      activeMappedGatewaySessionId,
      usageGatewaySessionId,
      taskId,
    ];
    clearFinishedSubagents(candidates, ownerProfile);
    clearFinishedCliDelegations(candidates, ownerProfile);
  }, [
    activeMappedGatewaySessionId,
    clearFinishedCliDelegations,
    clearFinishedSubagents,
    ownerProfile,
    runtimeSessionId,
    taskId,
    usageGatewaySessionId,
  ]);

  const openSubagentDetail = useCallback(
    (subagentId: string, fallback?: SubagentProgress) => {
      const id = subagentId.trim();
      if (!id) return;
      const scopeKey = currentScopeKeyRef.current;
      setDrilldownTarget((prev) => ({
        id,
        scopeKey,
        fallback:
          fallback ?? (prev?.id === id && prev.scopeKey === scopeKey ? prev.fallback : undefined),
      }));
    },
    [],
  );

  const closeSubagentDetail = useCallback(() => {
    setDrilldownTarget(null);
  }, []);

  const onSubagentContinued = useCallback(() => {
    void hydration.refresh();
  }, [hydration]);

  const composerSubagents = useMemo<ComposerSubagentsProps>(
    () => ({
      sessionId: gatewaySessionId,
      ownerProfile,
      subagents,
      activeDetailId: activeTarget?.id ?? null,
      onOpenSubagentDetail: openSubagentDetail,
      onSubagentContinued,
    }),
    [
      activeTarget?.id,
      gatewaySessionId,
      onSubagentContinued,
      openSubagentDetail,
      ownerProfile,
      subagents,
    ],
  );

  // Keep SubagentChatContext strictly stable (callbacks + hydration settled flag only,
  // never the frequently-updating subagents array) so Keep-Alive TimelinePool panes
  // are never woken up by live subagent stream updates.
  const subagentChatContextValue = useMemo<SubagentChatContextValue>(
    () => ({
      openSubagentPanel: onOpenSubagentPanel,
      openSubagentDetail,
      hydrated: isHydrated,
    }),
    [isHydrated, onOpenSubagentPanel, openSubagentDetail],
  );

  const drilldownProps = useMemo<Omit<SubagentDrilldownProps, "onQuoteToMain"> | null>(() => {
    if (!activeTarget) return null;
    return {
      activeId: activeTarget.id,
      subagents,
      fallbackSubagent: activeTarget.fallback ?? null,
      sessionId: gatewaySessionId,
      ownerProfile,
      onSelectSubagent: openSubagentDetail,
      onClose: closeSubagentDetail,
      onSubagentContinued,
    };
  }, [
    activeTarget,
    closeSubagentDetail,
    gatewaySessionId,
    onSubagentContinued,
    openSubagentDetail,
    ownerProfile,
    subagents,
  ]);

  return {
    gatewaySessionId,
    hydrated: isHydrated,
    subagents,
    cliDelegations,
    subagentActive,
    clearFinishedDelegationRows,
    composerSubagents,
    openSubagentDetail,
    subagentChatContextValue,
    drilldownProps,
  };
}
