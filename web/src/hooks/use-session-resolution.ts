import { useMemo } from "react";
import { atom, useAtomValue } from "jotai";
import {
  chatRuntimeBySessionAtom,
  EMPTY_CHAT_RUNTIME,
  gwSessionIdAtom,
  type ChatRuntimeBySession,
  type ChatSessionRuntime,
} from "@/stores/chat";
import { isRuntimeRunning } from "@/lib/session-activity";
import { resolveGatewaySessionId, resolvePersistentSessionId } from "@/lib/session-map";
import { gatewaySessionMatchesProfile, useSessionProfilesVersion } from "@/lib/session-profile";

export interface SessionResolution {
  restSessionId: string | undefined;
  activeMappedGatewaySessionId: string | undefined;
  runtimeSessionId: string | undefined;
  usageGatewaySessionId: string | undefined;
  runtime: ChatSessionRuntime;
  runtimeIsBusy: boolean;
  isGatewayLinked: boolean;
  isLiveSession: boolean;
}

// Pure so it can be unit-tested without React. Decides which runtime bucket the
// detail view should render for `taskId`.
//
// `ownerProfile` is the profile this route shows. One persistent id can exist in
// several profiles (a restored backup copies state.db into a new profile); each
// copy is resumed into its own gateway session, recorded with its profile. A
// gateway session of another profile's copy is never this route's runtime.
export function resolveSessionRuntime(
  taskId: string | undefined,
  gwSessionId: string | null,
  runtimeBySession: ChatRuntimeBySession,
  ownerProfile?: string,
): SessionResolution {
  const restSessionId = resolvePersistentSessionId(taskId);
  const ownGateway = (gatewayId: string) => {
    const owner = runtimeBySession[gatewayId]?.ownerProfile;
    return owner && ownerProfile ? owner === ownerProfile : gatewaySessionMatchesProfile(gatewayId, ownerProfile);
  };

  // The live gateway session is the ground truth for what is streaming *right
  // now*. When it belongs to the same persistent session this route is showing,
  // prefer it directly. One persistent id can map to several gateway ids, so the
  // reverse lookup (resolveGatewaySessionId) is ambiguous, but the forward
  // lookup off the live id is not. Trusting the live id keeps the optimistic
  // user message + streaming assistant reading from the bucket the send wrote
  // into, instead of an orphaned empty runtime — even if the map is still dirty.
  const liveGatewaySessionId =
    gwSessionId && resolvePersistentSessionId(gwSessionId) === restSessionId && ownGateway(gwSessionId)
      ? gwSessionId
      : undefined;
  const mappedGatewaySessionId = liveGatewaySessionId ?? resolveGatewaySessionId(restSessionId, ownGateway);
  const activeMappedGatewaySessionId =
    mappedGatewaySessionId &&
    (gwSessionId === mappedGatewaySessionId || runtimeBySession[mappedGatewaySessionId])
      ? mappedGatewaySessionId
      : undefined;
  // The route can still contain the gateway ID from before a Core restart.
  // Once resumed, both rendering and sending must follow the new binding.
  const runtimeSessionId =
    activeMappedGatewaySessionId ?? (taskId && ownGateway(taskId) && runtimeBySession[taskId] ? taskId : undefined);
  const runtime = runtimeSessionId
    ? runtimeBySession[runtimeSessionId] ?? EMPTY_CHAT_RUNTIME
    : EMPTY_CHAT_RUNTIME;
  const runtimeIsBusy = isRuntimeRunning(runtime);
  const isGatewayLinked = Boolean(
    taskId &&
      ((gwSessionId === taskId && ownGateway(taskId)) ||
        gwSessionId === activeMappedGatewaySessionId ||
        (resolvePersistentSessionId(gwSessionId ?? undefined) === restSessionId && ownGateway(gwSessionId ?? ""))),
  );

  // Stay in live mode whenever runtime messages have unsynced content, regardless
  // of streamStatus. Live messages carry richer metadata (TTFT, duration, cost)
  // than REST stored messages, so detail can deduplicate them against stored data.
  const isLiveSession =
    isGatewayLinked ||
    runtimeIsBusy ||
    runtime.pendingApprovals.length > 0 ||
    runtime.messages.length > 0;

  return {
    restSessionId,
    activeMappedGatewaySessionId,
    runtimeSessionId,
    usageGatewaySessionId: runtimeSessionId ?? activeMappedGatewaySessionId,
    runtime,
    runtimeIsBusy,
    isGatewayLinked,
    isLiveSession,
  };
}

function sameResolution(a: SessionResolution | null, b: SessionResolution): boolean {
  return Boolean(
    a &&
      a.restSessionId === b.restSessionId &&
      a.activeMappedGatewaySessionId === b.activeMappedGatewaySessionId &&
      a.runtimeSessionId === b.runtimeSessionId &&
      a.usageGatewaySessionId === b.usageGatewaySessionId &&
      a.runtime === b.runtime &&
      a.runtimeIsBusy === b.runtimeIsBusy &&
      a.isGatewayLinked === b.isGatewayLinked &&
      a.isLiveSession === b.isLiveSession,
  );
}

export function useSessionResolution(taskId: string | undefined, ownerProfile?: string) {
  const profilesVersion = useSessionProfilesVersion();

  // Derive a per-session referentially-stable selector atom so streaming
  // updates to an *unrelated* session return the exact previous SessionResolution
  // reference and trigger zero re-renders in an idle DetailRoute.
  const resolutionAtom = useMemo(() => {
    let previous: SessionResolution | null = null;
    return atom((get) => {
      void profilesVersion;
      const gwSessionId = get(gwSessionIdAtom);
      const runtimeBySession = get(chatRuntimeBySessionAtom);
      const next = resolveSessionRuntime(taskId, gwSessionId, runtimeBySession, ownerProfile);
      if (sameResolution(previous, next)) return previous!;
      previous = next;
      return next;
    });
  }, [taskId, ownerProfile, profilesVersion]);

  return useAtomValue(resolutionAtom);
}
