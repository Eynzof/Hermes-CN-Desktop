import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSetAtom } from "jotai";
import type {
  RuntimeInfo,
  RuntimeInstallUpdateResult,
  RuntimeUpdateCheckResult,
} from "@hermes/protocol";
import { runtime } from "@/lib/runtime";
import { raceAbort } from "@/lib/transport";
import { forceExistingGatewayReconnect } from "@/lib/gateway-client";
import { recordRuntimeKernelVersion } from "@/lib/version-check";
import { runtimeUpdatingAtom } from "@/stores/ui";

const RUNTIME_INFO_KEY = ["desktop-runtime-info"] as const;

function hasRuntimeBridge(): boolean {
  return typeof window !== "undefined" &&
    runtime.platform !== "web" &&
    Boolean(window.hermesDesktop?.getRuntimeInfo);
}

async function refreshDesktopGateway(): Promise<void> {
  if (window.hermesDesktop?.refreshGatewayUrl) {
    await runtime.refreshGatewayUrl();
    forceExistingGatewayReconnect("runtime-update");
  }
}

export function useRuntimeInfo() {
  return useQuery<RuntimeInfo>({
    queryKey: RUNTIME_INFO_KEY,
    queryFn: ({ signal }) => raceAbort(window.hermesDesktop!.getRuntimeInfo!(), signal),
    enabled: hasRuntimeBridge(),
    // Changes only when a runtime is installed or switched, and those paths
    // invalidate this query. Each read re-hashes the runtime executable, so
    // the background check stays slow (P0-6).
    refetchInterval: 5 * 60_000,
    staleTime: 10_000,
    // Prefer the installed kernel version (unified self-update keeps it equal
    // to the desktop version); the baked constant is only the fallback.
    select: (info) => {
      recordRuntimeKernelVersion(info.current?.kernelVersion);
      return info;
    },
  });
}

/** @deprecated Standalone runtime updates are disabled in Rust (H318 lockstep bundled delivery). */
export function useCheckRuntimeUpdate() {
  return useMutation<RuntimeUpdateCheckResult>({
    mutationFn: () => window.hermesDesktop!.checkRuntimeUpdate!(),
  });
}

/** @deprecated Standalone runtime updates are disabled in Rust (H318 lockstep bundled delivery). */
export function useInstallRuntimeUpdate() {
  const qc = useQueryClient();
  const setUpdating = useSetAtom(runtimeUpdatingAtom);
  return useMutation<RuntimeInstallUpdateResult>({
    mutationFn: () => window.hermesDesktop!.installRuntimeUpdate!(),
    // Raise the blocking overlay before the IPC call so the dashboard restart
    // window (stale token → 401) never surfaces to the user. Keep it up through
    // onSettled until the token has been refreshed.
    onMutate: () => {
      setUpdating({ active: true, mode: "install" });
    },
    onSettled: async () => {
      // Runs on success AND failure — a partial install can still have
      // restarted the dashboard, so always resync the rotated session token.
      await refreshDesktopGateway();
      await qc.invalidateQueries({ queryKey: RUNTIME_INFO_KEY });
      setUpdating({ active: false });
    },
  });
}

export function useRollbackRuntime() {
  const qc = useQueryClient();
  const setUpdating = useSetAtom(runtimeUpdatingAtom);
  return useMutation<RuntimeInstallUpdateResult>({
    mutationFn: () => window.hermesDesktop!.rollbackRuntime!(),
    onMutate: () => {
      setUpdating({ active: true, mode: "rollback" });
    },
    onSettled: async () => {
      await refreshDesktopGateway();
      await qc.invalidateQueries({ queryKey: RUNTIME_INFO_KEY });
      setUpdating({ active: false });
    },
  });
}
