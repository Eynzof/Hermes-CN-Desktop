import { atom } from "jotai";
import type { OutboxNotice } from "@hermes/gateway-client";
import { gatewayAuthority } from "@/lib/connection-scope";

export const pausedDeliveriesAtom = atom<OutboxNotice[]>([]);

export function sessionPauses(notices: OutboxNotice[], profile: string, ids: (string | undefined)[]) {
  const { backend_id, principal } = gatewayAuthority();
  return notices.filter(({ owner }) => owner.backend_id === backend_id && owner.principal === principal &&
    owner.profile_id === profile && ids.includes(owner.session_id));
}
