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
  fallback?: SubagentProgress;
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

  const hydration = useSubagentHydration({
    sessionId: gatewaySessionId,
    ownerProfile,
    enabled: Boolean(gatewaySessionId),
  });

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

  // Close any open drill-down overlay cleanly whenever the viewed session or profile switches.
  const scopeRef = useRef({ ownerProfile, taskId, gatewaySessionId });
  useEffect(() => {
    const prev = scopeRef.current;
    const profileChanged = prev.ownerProfile !== ownerProfile;
    const taskChanged = prev.taskId !== taskId;
    const fallbackSessionChanged =
      !taskId && Boolean(prev.gatewaySessionId && prev.gatewaySessionId !== gatewaySessionId);
    scopeRef.current = { ownerProfile, taskId, gatewaySessionId };
    if (profileChanged || taskChanged || fallbackSessionChanged) {
      setDrilldownTarget(null);
    }
  }, [gatewaySessionId, ownerProfile, taskId]);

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
      setDrilldownTarget((prev) => ({
        id,
        fallback: fallback ?? (prev?.id === id ? prev.fallback : undefined),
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
      activeDetailId: drilldownTarget?.id ?? null,
      onOpenSubagentDetail: openSubagentDetail,
      onSubagentContinued,
    }),
    [
      drilldownTarget?.id,
      gatewaySessionId,
      onSubagentContinued,
      openSubagentDetail,
      ownerProfile,
      subagents,
    ],
  );

  const subagentChatContextValue = useMemo<SubagentChatContextValue>(
    () => ({
      openSubagentPanel: onOpenSubagentPanel,
      openSubagentDetail,
      subagents,
      sessionId: gatewaySessionId,
      ownerProfile,
    }),
    [gatewaySessionId, onOpenSubagentPanel, openSubagentDetail, ownerProfile, subagents],
  );

  const drilldownProps = useMemo<Omit<SubagentDrilldownProps, "onQuoteToMain"> | null>(() => {
    if (!drilldownTarget) return null;
    return {
      activeId: drilldownTarget.id,
      subagents,
      fallbackSubagent: drilldownTarget.fallback ?? null,
      sessionId: gatewaySessionId,
      ownerProfile,
      onSelectSubagent: openSubagentDetail,
      onClose: closeSubagentDetail,
      onSubagentContinued,
    };
  }, [
    closeSubagentDetail,
    drilldownTarget,
    gatewaySessionId,
    onSubagentContinued,
    openSubagentDetail,
    ownerProfile,
    subagents,
  ]);

  return {
    gatewaySessionId,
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
