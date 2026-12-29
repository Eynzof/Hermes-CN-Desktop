import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useActiveProfileName, useProfiles } from "@/hooks/use-profiles";
import { CHIEF_OF_STAFF_PROFILE } from "@/lib/bots/default-chief-of-staff";
import { runtime } from "@/lib/runtime";
import type { BridgeStatus, ExternalMemoryBridge } from "@/lib/tauri-bridge-parts/external-memory";

const COOLDOWN_MS = 30_000;
const statusKey = (profile: string) => ["external-memory-status", profile] as const;

export function localMemoryBridge() {
  const bridge = window.hermesDesktop?.externalMemory;
  return bridge && runtime.platform === "tauri" && runtime.isManaged() ? bridge : null;
}

export function useBridgeProfiles() {
  const active = useActiveProfileName();
  const profiles = useProfiles();
  const names = [...new Set([active, ...(profiles.data ?? []).map((p) => p.name)])];
  const preferred = names.includes(CHIEF_OF_STAFF_PROFILE) ? CHIEF_OF_STAFF_PROFILE : active;
  return { active, names, preferred, loading: profiles.isLoading };
}

export function useBridgeStatus(api: ExternalMemoryBridge, profile: string, checkOnMount = false) {
  return useQuery({
    queryKey: statusKey(profile),
    queryFn: () => api.refresh(profile),
    staleTime: COOLDOWN_MS,
    refetchOnMount: checkOnMount ? "always" : true,
    refetchOnWindowFocus: false,
    retry: false,
  });
}

export function useBridgeDiscovery(api: ExternalMemoryBridge, profile: string, enabled = true) {
  return useQuery({
    queryKey: ["external-memory-discovery", profile],
    queryFn: () => api.discover(profile),
    enabled,
    refetchOnWindowFocus: false,
    retry: false,
    staleTime: COOLDOWN_MS,
  });
}

// Only profiles currently in use have active observers. Never walk the roster
// or list new files on focus. File contents and previews stay out of Query.
export function useBridgeFocus() {
  const client = useQueryClient();
  const active = useActiveProfileName();
  useEffect(() => {
    let last = Date.now();
    const onFocus = () => {
      const now = Date.now();
      if (now - last < COOLDOWN_MS || !localMemoryBridge()) return;
      last = now;
      void client.refetchQueries(
        {
          queryKey: ["external-memory-status"],
          type: "active",
          predicate: (query) => now - query.state.dataUpdatedAt >= COOLDOWN_MS,
        },
        { cancelRefetch: false },
      );
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [active, client]);
}

export function useBridgeActions(api: ExternalMemoryBridge, profile: string) {
  const client = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function perform<T>(action: () => Promise<T>, done: (value: T) => void) {
    setBusy(true);
    setError("");
    try {
      const result = await action();
      if (localMemoryBridge() === api) done(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }
  async function update(action: () => Promise<BridgeStatus>, done: () => void) {
    const queryKey = statusKey(profile);
    await perform(
      async () => {
        await client.cancelQueries({ queryKey });
        return action();
      },
      (status) => {
        client.setQueryData(queryKey, status);
        done();
      },
    );
  }
  return { busy, error, perform, update };
}
