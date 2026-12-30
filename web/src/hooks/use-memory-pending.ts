import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useAtomValue } from "jotai";
import {
  MemoryPendingActionResponse,
  MemoryPendingResponse,
  MemoryProvidersResponse,
  type MemoryPendingItem,
} from "@hermes/protocol";
import { fetchJSON, postJSON } from "@/lib/transport";
import { recordFeatureUsed } from "@/lib/telemetry-features";
import { launchProfile, withProfileQuery } from "@/lib/session-profile";
import { activeProfileAtom } from "@/stores/ui";

export interface MemoryPendingQueryData {
  /** False when connected to an older Core kernel (e.g. cn.13) that returns 404/405/501. */
  supported: boolean;
  write_approval: boolean;
  items: MemoryPendingItem[];
}

export interface MemoryPendingSummaryData {
  supported: boolean;
  pendingCount: number;
}

/** Older kernels (cn.13) do not serve /api/memory/pending; treat 404/405/501 as unsupported. */
export function isMemoryPendingUnsupportedError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return /^HTTP (404|405|501)\b/.test(error.message);
}

export function memoryPendingQueryKey(profile: string) {
  return ["memory-pending", profile] as const;
}

export function memoryPendingSummaryQueryKey(profile: string) {
  return ["memory-pending-summary", profile] as const;
}

export async function fetchMemoryPending(
  profile?: string | null,
  signal?: AbortSignal,
): Promise<MemoryPendingQueryData> {
  try {
    const data = await fetchJSON(
      withProfileQuery("/api/memory/pending", profile),
      { signal },
      MemoryPendingResponse,
    );
    return {
      supported: true,
      write_approval: data.write_approval,
      items: data.items,
    };
  } catch (error) {
    if (isMemoryPendingUnsupportedError(error)) {
      return {
        supported: false,
        write_approval: false,
        items: [],
      };
    }
    throw error;
  }
}

export async function fetchMemoryPendingSummary(
  profile?: string | null,
  signal?: AbortSignal,
): Promise<MemoryPendingSummaryData> {
  try {
    const data = await fetchJSON(
      withProfileQuery("/api/memory", profile),
      { signal },
      MemoryProvidersResponse,
    );
    return {
      supported: true,
      pendingCount: data.pending_count ?? 0,
    };
  } catch (error) {
    if (isMemoryPendingUnsupportedError(error)) {
      return {
        supported: false,
        pendingCount: 0,
      };
    }
    throw error;
  }
}

export interface PendingMemoryActionInput {
  /** 8-hex pending item id, or "all" for batch action. */
  pendingId: string;
  /** When pendingId === "all", scope action strictly to the snapshot ids currently shown. */
  ids?: string[];
  profile?: string | null;
}

function pendingMemoryActionBody(input: PendingMemoryActionInput): Record<string, unknown> {
  if (input.pendingId === "all" && Array.isArray(input.ids)) {
    return { ids: input.ids };
  }
  return {};
}

/**
 * Core's destructive pending-memory endpoints (`/approve`, `/discard`) reject
 * requests without an explicit `?profile=` query parameter (HTTP 400) when 2+
 * profiles exist on the machine. Always attach the effective profile name here
 * instead of going through `withProfileQuery` (which omits the launch profile).
 */
function withExplicitProfileQuery(path: string, profile?: string | null): string {
  const resolved = profile?.trim() || launchProfile().trim() || "default";
  return `${path}${path.includes("?") ? "&" : "?"}profile=${encodeURIComponent(resolved)}`;
}

export async function approvePendingMemoryWrite(
  input: PendingMemoryActionInput,
): Promise<MemoryPendingActionResponse> {
  const path = withExplicitProfileQuery(
    `/api/memory/pending/${encodeURIComponent(input.pendingId)}/approve`,
    input.profile,
  );
  return postJSON(path, pendingMemoryActionBody(input), MemoryPendingActionResponse);
}

export async function discardPendingMemoryWrite(
  input: PendingMemoryActionInput,
): Promise<MemoryPendingActionResponse> {
  const path = withExplicitProfileQuery(
    `/api/memory/pending/${encodeURIComponent(input.pendingId)}/discard`,
    input.profile,
  );
  return postJSON(path, pendingMemoryActionBody(input), MemoryPendingActionResponse);
}

function invalidateMemoryPendingQueries(qc: QueryClient): void {
  void qc.invalidateQueries({ queryKey: ["memory-pending"] });
  void qc.invalidateQueries({ queryKey: ["memory-pending-summary"] });
  void qc.invalidateQueries({ queryKey: ["memory-providers"] });
  void qc.invalidateQueries({ queryKey: ["memory"] });
  void qc.invalidateQueries({
    predicate: (query) =>
      typeof query.queryKey[0] === "string" &&
      query.queryKey[0].includes("remote-memory-summary"),
  });
}

export function useMemoryPendingSummary(options: {
  profile?: string | null;
  enabled?: boolean;
} = {}) {
  const activeProfile = useAtomValue(activeProfileAtom);
  const profile = options.profile?.trim() || activeProfile;
  return useQuery<MemoryPendingSummaryData>({
    queryKey: memoryPendingSummaryQueryKey(profile),
    queryFn: ({ signal }) => fetchMemoryPendingSummary(profile, signal),
    enabled: options.enabled ?? true,
    staleTime: 15_000,
    refetchOnWindowFocus: true,
    retry: false,
  });
}

export function useMemoryPending(options: {
  profile?: string | null;
  enabled?: boolean;
} = {}) {
  const activeProfile = useAtomValue(activeProfileAtom);
  const profile = options.profile?.trim() || activeProfile;
  return useQuery<MemoryPendingQueryData>({
    queryKey: memoryPendingQueryKey(profile),
    queryFn: ({ signal }) => fetchMemoryPending(profile, signal),
    enabled: options.enabled ?? true,
    staleTime: 0,
    retry: false,
  });
}

export function useApprovePendingMemory(profileOverride?: string | null) {
  const qc = useQueryClient();
  const activeProfile = useAtomValue(activeProfileAtom);
  const defaultProfile = profileOverride?.trim() || activeProfile.trim() || "default";
  return useMutation<MemoryPendingActionResponse, Error, PendingMemoryActionInput>({
    mutationFn: (input) =>
      approvePendingMemoryWrite({
        ...input,
        profile: input.profile?.trim() || defaultProfile,
      }),
    onSuccess: () => {
      recordFeatureUsed("memory_builtin");
      invalidateMemoryPendingQueries(qc);
    },
  });
}

export function useDiscardPendingMemory(profileOverride?: string | null) {
  const qc = useQueryClient();
  const activeProfile = useAtomValue(activeProfileAtom);
  const defaultProfile = profileOverride?.trim() || activeProfile.trim() || "default";
  return useMutation<MemoryPendingActionResponse, Error, PendingMemoryActionInput>({
    mutationFn: (input) =>
      discardPendingMemoryWrite({
        ...input,
        profile: input.profile?.trim() || defaultProfile,
      }),
    onSuccess: () => {
      recordFeatureUsed("memory_builtin");
      invalidateMemoryPendingQueries(qc);
    },
  });
}
