import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { MutationOkResponse, PairingListResponse } from "@hermes/protocol";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { GatewayRpcError, getGatewayClient } from "@/lib/gateway-client";
import { fetchJSON, postJSON } from "@/lib/transport";

const PAIRING_POLL_MS = 5_000;

/** 内核明确拒绝重读配置（不是断线）。连着别处启动的 Hermes 时会这样，重试没有用。 */
export class ReloadRefusedError extends Error {}

/** 某个消息平台的使用申请：谁在等允许、谁已经被允许。 */
export function usePairing(platform: string) {
  const profile = useActiveProfileName();
  return useQuery<PairingListResponse, Error, PairingListResponse>({
    queryKey: ["pairing", profile],
    queryFn: ({ signal }) => fetchJSON("/api/pairing", { signal }, PairingListResponse),
    select: (data) => ({
      pending: data.pending.filter((item) => item.platform === platform && item.request_id),
      approved: data.approved.filter((item) => item.platform === platform),
    }),
    refetchInterval: PAIRING_POLL_MS,
  });
}

export function useApprovePairing(platform: string) {
  const qc = useQueryClient();
  return useMutation<unknown, Error, string>({
    mutationFn: async (requestId) => {
      // 批准时内核会把这个人补进白名单，用的是它启动时读到的名单。先让它重读 .env，
      // 否则刚换过机器人时，旧名单会把新名单覆盖掉。
      await getGatewayClient().request("reload.env", {}).catch((error: unknown) => {
        throw error instanceof GatewayRpcError ? new ReloadRefusedError(error.message) : error;
      });
      return postJSON("/api/pairing/approve", { platform, request_id: requestId }, MutationOkResponse);
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ["pairing"] }),
  });
}
