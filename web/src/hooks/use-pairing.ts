import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { MutationOkResponse, PairingListResponse } from "@hermes/protocol";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { GatewayRpcError, getGatewayClient } from "@/lib/gateway-client";
import { isExplicitProfileRouting, wireProfile, withProfileQuery } from "@/lib/session-profile";
import { fetchJSON, postJSON } from "@/lib/transport";

const PAIRING_POLL_MS = 5_000;

/** 内核明确拒绝重读配置（不是断线）。连着别处启动的 Hermes 时会这样，重试没有用。 */
export class ReloadRefusedError extends Error {}

/** 某个消息平台的使用申请：谁在等允许、谁已经被允许。 */
export function usePairing(platform: string) {
  const profile = useActiveProfileName();
  return useQuery<PairingListResponse, Error, PairingListResponse>({
    queryKey: ["pairing", profile],
    queryFn: ({ signal }) =>
      fetchJSON(withProfileQuery("/api/pairing", profile), { signal }, PairingListResponse),
    select: (data) => ({
      pending: data.pending.filter((item) => item.platform === platform && item.request_id),
      approved: data.approved.filter((item) => item.platform === platform),
    }),
    refetchInterval: PAIRING_POLL_MS,
  });
}

export function useApprovePairing(platform: string) {
  const qc = useQueryClient();
  const profile = useActiveProfileName();
  return useMutation<unknown, Error, string>({
    mutationFn: async (requestId) => {
      const wired = wireProfile(profile);
      // 旧版单档案 dashboard 批准前需重读 .env；规范多档案网关拒绝无 session_id 的 reload.env，
      // 且其 PairingStore 直接按档案读写磁盘（每个回合亦独立加载 .env 密钥作用域），无需此 RPC。
      const client = getGatewayClient();
      if (!isExplicitProfileRouting() && !client.isCanonicalGateway) {
        await client
          .request("reload.env", wired ? { profile: wired } : {})
          .catch((error: unknown) => {
            throw error instanceof GatewayRpcError ? new ReloadRefusedError(error.message) : error;
          });
      }
      return postJSON(
        withProfileQuery("/api/pairing/approve", profile),
        {
          platform,
          request_id: requestId,
          ...(wired ? { profile: wired } : {}),
        },
        MutationOkResponse,
      );
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ["pairing"] }),
  });
}
