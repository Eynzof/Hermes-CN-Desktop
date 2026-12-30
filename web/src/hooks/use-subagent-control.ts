import { useCallback } from "react";
import type { SubagentContinueResult, SubagentInterruptAllResult } from "@hermes/protocol";
import { GatewayRpcError } from "@/lib/gateway-client";
import {
  requestSubagentContinue,
  requestSubagentInterrupt,
  requestSubagentInterruptAll,
  requestSubagentSteer,
} from "@/lib/gateway-rpc";
import { isMethodUnsupportedError } from "@/lib/message-actions";
import { isSyntheticSubagentId } from "@/stores/subagents";

function isSubagentInterruptAllUnsupportedError(error: unknown): boolean {
  if (isMethodUnsupportedError(error)) return true;
  if (error instanceof GatewayRpcError && error.code === 4002) return true;
  const raw = error instanceof Error ? error.message : String(error ?? "");
  return /unsupported|not supported/i.test(raw);
}

/** Uses the existing session transport so Core can verify child ownership. */
export function useSubagentControl(sessionId?: string, ownerProfile?: string | null) {
  const steer = useCallback(
    async (subagentId: string, text: string) => {
      if (!sessionId) throw new Error("请先打开一个对话。");
      return requestSubagentSteer(sessionId, subagentId, text, ownerProfile);
    },
    [ownerProfile, sessionId],
  );
  const stop = useCallback(
    async (subagentId: string) => {
      if (!sessionId) throw new Error("请先打开一个对话。");
      return requestSubagentInterrupt(sessionId, subagentId, ownerProfile);
    },
    [ownerProfile, sessionId],
  );
  const continueSubagent = useCallback(
    async (subagentId: string, text: string): Promise<SubagentContinueResult> => {
      if (!sessionId) throw new Error("请先打开一个对话。");
      return requestSubagentContinue(sessionId, subagentId, text, ownerProfile);
    },
    [ownerProfile, sessionId],
  );
  const stopAll = useCallback(
    async (runningIds: string[] = []): Promise<SubagentInterruptAllResult> => {
      if (!sessionId) throw new Error("请先打开一个对话。");
      try {
        return await requestSubagentInterruptAll(sessionId, ownerProfile);
      } catch (error) {
        if (!isSubagentInterruptAllUnsupportedError(error)) throw error;
        const targets = Array.from(
          new Set(runningIds.filter((id) => id && !isSyntheticSubagentId(id))),
        );
        const settled = await Promise.allSettled(
          targets.map(async (id) => {
            const result = await requestSubagentInterrupt(sessionId, id, ownerProfile);
            return result.found ? id : null;
          }),
        );
        let firstError: unknown;
        let hasFulfilled = false;
        const interruptedIds: string[] = [];
        for (const entry of settled) {
          if (entry.status === "fulfilled") {
            hasFulfilled = true;
            if (entry.value) interruptedIds.push(entry.value);
          } else if (firstError === undefined) {
            firstError = entry.reason;
          }
        }
        if (!hasFulfilled && firstError !== undefined) throw firstError;
        return {
          interrupted: interruptedIds.length,
          total: targets.length,
          subagent_ids: interruptedIds,
        };
      }
    },
    [ownerProfile, sessionId],
  );
  return { steer, stop, stopAll, continueSubagent };
}
