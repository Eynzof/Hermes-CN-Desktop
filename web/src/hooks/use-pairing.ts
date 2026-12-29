import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { MutationOkResponse, PairingListResponse } from "@hermes/protocol";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { GatewayRpcError, getGatewayClient } from "@/lib/gateway-client";
import { isExplicitProfileRouting, wireProfile, withProfileQuery } from "@/lib/session-profile";
import { fetchJSON, postJSON } from "@/lib/transport";
import {
  assertWriteFence,
  isFenceAbortError,
  makeStaleAbortError,
  pinNativeWritePath,
  resolveWriteFence,
  verifyFenceBeforeWrite,
  type HomeChannelWriteFence,
  type WriteFenceInput,
} from "@/lib/write-fence";

const PAIRING_POLL_MS = 5_000;
const REMOTE_PAIRING_BLOCKED_MSG =
  "远程模式下不支持从桌面端批准配对申请。请直接在远程主机或已鉴权的网页端操作。";

/** 内核明确拒绝重读配置（不是断线）。连着别处启动的 Hermes 时会这样，重试没有用。 */
export class ReloadRefusedError extends Error {}

/** 桌面端远程模式下禁止修改远程主机上的配对名单。 */
export class RemotePairingBlockedError extends Error {}

const makeRemotePairingError = () => new RemotePairingBlockedError(REMOTE_PAIRING_BLOCKED_MSG);

export interface ApprovePairingVariables extends WriteFenceInput {
  requestId: string;
}

export type ApprovePairingInput = string | ApprovePairingVariables;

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
  return useMutation<unknown, Error, ApprovePairingInput>({
    mutationFn: async (input) => {
      const requestId = typeof input === "string" ? input : input.requestId;
      const fence: HomeChannelWriteFence = resolveWriteFence(
        typeof input === "string" ? {} : input,
      );
      // Verify connection, Remote mode, version compatibility, native destination,
      // profile generation, and mount state before any RPC or POST dispatch.
      await verifyFenceBeforeWrite(fence, makeRemotePairingError);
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
        // Re-verify fence after async reload.env RPC before sending POST /api/pairing/approve.
        await verifyFenceBeforeWrite(fence, makeRemotePairingError);
      }
      let response: unknown;
      try {
        response = await postJSON(
          pinNativeWritePath(fence, withProfileQuery("/api/pairing/approve", profile)),
          {
            platform,
            request_id: requestId,
            ...(wired ? { profile: wired } : {}),
          },
          MutationOkResponse,
        );
      } catch (error) {
        if (isFenceAbortError(error)) throw makeStaleAbortError();
        throw error;
      }
      assertWriteFence(fence, makeRemotePairingError);
      return response;
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ["pairing", profile] }),
  });
}
