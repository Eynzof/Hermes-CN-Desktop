import { useCallback, useMemo } from "react";
import { useSetAtom } from "jotai";
import type { ComposerSubagentsProps } from "@/components/chat/composer-types";
import {
  useSessionCliDelegations,
  useSessionSubagents,
} from "@/components/chat/subagent-panel";
import { useSubagentHydration } from "@/hooks/use-subagent-hydration";
import {
  activeCliDelegationCount,
  clearFinishedCliDelegationsAtom,
  delegationsForProfile,
} from "@/stores/cli-delegations";
import { activeSubagentCount, clearFinishedSubagentsAtom } from "@/stores/subagents";

export interface UseDetailSubagentsParams {
  taskId?: string;
  runtimeSessionId?: string;
  activeMappedGatewaySessionId?: string;
  usageGatewaySessionId?: string;
  ownerProfile: string;
  onOpenSubagentPanel: () => void;
}

/**
 * Coordinates subagent store lookup, `subagent.list` reload/reconnect hydration,
 * CLI delegation scoping, cleanup actions, and composer peer-capsule props for DetailRoute.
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

  const onOpenSubagentDetail = useCallback(
    (_subagentId: string) => {
      onOpenSubagentPanel();
    },
    [onOpenSubagentPanel],
  );

  const onSubagentContinued = useCallback(() => {
    void hydration.refresh();
  }, [hydration]);

  const composerSubagents = useMemo<ComposerSubagentsProps>(
    () => ({
      sessionId: gatewaySessionId,
      ownerProfile,
      subagents,
      onOpenSubagentDetail,
      onSubagentContinued,
    }),
    [gatewaySessionId, onOpenSubagentDetail, onSubagentContinued, ownerProfile, subagents],
  );

  return {
    gatewaySessionId,
    subagents,
    cliDelegations,
    subagentActive,
    clearFinishedDelegationRows,
    composerSubagents,
  };
}
