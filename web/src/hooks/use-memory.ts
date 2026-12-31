import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { isRouteUnsupportedError } from "@/lib/http-error";
import { fetchJSON, postJSON, putJSON, raceAbort } from "@/lib/transport";
import { recordFeatureUsed } from "@/lib/telemetry-features";
import { sessionStorageKey } from "@/lib/connection-scope";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { withProfileQuery } from "@/lib/session-profile";
import { isProfileAuthorityLocked } from "@/lib/ui-store";
import type { MemoryInfo, MemoryMutationResult } from "@/lib/runtime";
import {
  MemoryProviderConfigMutationResponse,
  MemoryProviderConfigResponse,
  MemoryProviderRuntimeStatusResponse,
  MemoryProvidersResponse,
  MemoryProviderSetupResponse,
  MutationOkResponse,
  type MemoryProviderListItem,
} from "@hermes/protocol";

export const VISIBLE_MEMORY_PROVIDERS = ["openviking", "hindsight"] as const;
export type BuiltinMemoryProvider = (typeof VISIBLE_MEMORY_PROVIDERS)[number];
export type VisibleMemoryProvider = string;
export const DEFAULT_MEMORY_CHAR_LIMIT = 2200;
export const DEFAULT_USER_CHAR_LIMIT = 1375;
export const MIN_MEMORY_CHAR_LIMIT = 1;
export const MAX_MEMORY_CHAR_LIMIT = 8000;
export const MIN_USER_CHAR_LIMIT = 1;
export const MAX_USER_CHAR_LIMIT = 100_000;

export interface MemoryCharLimitsPatch {
  memoryCharLimit?: number;
  userCharLimit?: number;
}

export type SetMemoryProviderInput =
  | string
  | {
      provider: string;
      profile?: string;
    };

export interface MemoryProviderOption extends MemoryProviderListItem {
  name: string;
  label?: string;
}

export interface MemoryProvidersState {
  active: string;
  options: MemoryProviderOption[];
}

export function toMemoryProvidersState(data: MemoryProvidersResponse): MemoryProvidersState {
  const reported = data.providers ?? [];
  const seen = new Set<string>();
  const options: MemoryProviderOption[] = [];

  for (const item of reported) {
    if (!item?.name || seen.has(item.name)) continue;
    seen.add(item.name);
    const label =
      typeof (item as Record<string, unknown>).label === "string"
        ? String((item as Record<string, unknown>).label)
        : undefined;
    options.push({
      ...item,
      name: item.name,
      description: item.description ?? "",
      available: item.available ?? false,
      configured: item.configured ?? false,
      status: item.status ?? "",
      missing: item.missing ?? false,
      setup: item.setup,
      ...(label ? { label } : {}),
    });
  }

  // Keep built-in cards visible against an older partial Core response that omits them.
  for (const name of VISIBLE_MEMORY_PROVIDERS) {
    if (seen.has(name)) continue;
    seen.add(name);
    options.push({
      name,
      description: "",
      available: false,
      configured: false,
      status: "",
      missing: false,
      setup: undefined,
    });
  }

  return {
    active: data.active ?? "",
    options,
  };
}

export function memoryProviderConfigPayload(values: Record<string, unknown>) {
  return { values, activate: false as const };
}

export function memoryProviderConfigQueryKey(profile: string, provider: VisibleMemoryProvider) {
  return ["memory-provider-config", profile, provider] as const;
}

export function memoryProviderStatusQueryKey(profile: string, provider: VisibleMemoryProvider) {
  return ["memory-provider-status", profile, provider] as const;
}

export async function saveMemoryProviderConfig(
  provider: VisibleMemoryProvider,
  values: Record<string, unknown>,
  profile?: string,
) {
  return putJSON(
    withProfileQuery(`/api/memory/providers/${encodeURIComponent(provider)}/config`, profile),
    memoryProviderConfigPayload(values),
    MemoryProviderConfigMutationResponse,
  );
}

export function memoryCharLimitConfigPayload(limit: number) {
  if (!Number.isInteger(limit) || limit < MIN_MEMORY_CHAR_LIMIT || limit > MAX_MEMORY_CHAR_LIMIT) {
    throw new Error(`MEMORY.md 上限必须是 ${MIN_MEMORY_CHAR_LIMIT}–${MAX_MEMORY_CHAR_LIMIT} 之间的整数`);
  }
  return { config: { memory: { memory_char_limit: limit } } };
}

export function memoryCharLimitsConfigPayload(input: MemoryCharLimitsPatch) {
  const memory: Record<string, number> = {};
  if (input.memoryCharLimit !== undefined) {
    if (
      !Number.isInteger(input.memoryCharLimit) ||
      input.memoryCharLimit < MIN_MEMORY_CHAR_LIMIT ||
      input.memoryCharLimit > MAX_MEMORY_CHAR_LIMIT
    ) {
      throw new Error(`MEMORY.md 上限必须是 ${MIN_MEMORY_CHAR_LIMIT}–${MAX_MEMORY_CHAR_LIMIT} 之间的整数`);
    }
    memory.memory_char_limit = input.memoryCharLimit;
  }
  if (input.userCharLimit !== undefined) {
    if (
      !Number.isInteger(input.userCharLimit) ||
      input.userCharLimit < MIN_USER_CHAR_LIMIT ||
      input.userCharLimit > MAX_USER_CHAR_LIMIT
    ) {
      throw new Error(`USER.md 上限必须是 ${MIN_USER_CHAR_LIMIT}–${MAX_USER_CHAR_LIMIT} 之间的整数`);
    }
    memory.user_char_limit = input.userCharLimit;
  }
  if (Object.keys(memory).length === 0) {
    throw new Error("没有需要保存的容量上限变更");
  }
  return { config: { memory } };
}

export async function saveMemoryCharLimit(limit: number, profile?: string) {
  return putJSON(
    withProfileQuery("/api/config", profile),
    memoryCharLimitConfigPayload(limit),
    MutationOkResponse,
  );
}

export async function saveMemoryCharLimits(
  input: MemoryCharLimitsPatch,
  profile?: string,
) {
  return putJSON(
    withProfileQuery("/api/config", profile),
    memoryCharLimitsConfigPayload(input),
    MutationOkResponse,
  );
}

function ensureMemoryBridge() {
  const api = window.hermesDesktop;
  if (!api?.readMemory) {
    throw new Error("记忆页需要在 Hermes 桌面端中打开，浏览器预览无法读写本地记忆文件。");
  }
  return api;
}

function assertMemoryProfileWriteAllowed() {
  if (isProfileAuthorityLocked()) {
    throw new Error("档案状态尚未同步完成或本地界面存储未就绪，已拒绝写入记忆，请刷新后重试。");
  }
}

function buildMemoryMutationGuard(profile: string): {
  expectedProfile?: string;
  expectedProfileGeneration?: number;
} {
  const gen = typeof window !== "undefined" ? window.__HERMES_RUNTIME__?.profileGeneration : undefined;
  return {
    expectedProfile: profile,
    ...(typeof gen === "number" ? { expectedProfileGeneration: gen } : {}),
  };
}

const RemoteMemorySummary = MemoryProvidersResponse.pick({
  active: true,
  builtin_files: true,
  pending_count: true,
}).partial();

export function useRemoteMemorySummary() {
  const profile = useActiveProfileName();
  return useQuery({
    queryKey: [sessionStorageKey("remote-memory-summary"), profile],
    queryFn: async ({ signal }) => {
      try {
        return await fetchJSON(withProfileQuery("/api/memory", profile), { signal }, RemoteMemorySummary);
      } catch (error) {
        if (isRouteUnsupportedError(error)) return null;
        throw error;
      }
    },
    retry: false,
  });
}

export function useMemory() {
  const profile = useActiveProfileName();
  return useQuery<MemoryInfo>({
    queryKey: ["memory", profile],
    queryFn: ({ signal }) => raceAbort(ensureMemoryBridge().readMemory!(), signal),
  });
}

export function useAddMemoryEntry() {
  const qc = useQueryClient();
  const profile = useActiveProfileName();
  return useMutation({
    mutationFn: async (content: string): Promise<MemoryMutationResult> => {
      assertMemoryProfileWriteAllowed();
      const result = await ensureMemoryBridge().addMemoryEntry!(content, buildMemoryMutationGuard(profile));
      if (!result.success) throw new Error(result.error || "添加记忆失败");
      return result;
    },
    onSuccess: () => {
      recordFeatureUsed("memory_builtin");
      return qc.invalidateQueries({ queryKey: ["memory"] });
    },
  });
}

export function useUpdateMemoryEntry() {
  const qc = useQueryClient();
  const profile = useActiveProfileName();
  return useMutation({
    mutationFn: async ({ index, content }: { index: number; content: string }): Promise<MemoryMutationResult> => {
      assertMemoryProfileWriteAllowed();
      if (!content.trim()) throw new Error("记忆内容不能为空");
      const result = await ensureMemoryBridge().updateMemoryEntry!(index, content, buildMemoryMutationGuard(profile));
      if (!result.success) throw new Error(result.error || "更新记忆失败");
      return result;
    },
    onSuccess: () => {
      recordFeatureUsed("memory_builtin");
      return qc.invalidateQueries({ queryKey: ["memory"] });
    },
  });
}

export function useRemoveMemoryEntry() {
  const qc = useQueryClient();
  const profile = useActiveProfileName();
  return useMutation({
    mutationFn: async (index: number): Promise<boolean> => {
      assertMemoryProfileWriteAllowed();
      const removed = await ensureMemoryBridge().removeMemoryEntry!(index, buildMemoryMutationGuard(profile));
      if (!removed) throw new Error("没有找到这条记忆，可能已被删除，请刷新重试。");
      return removed;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["memory"] }),
  });
}

export function useSaveUserProfile() {
  const qc = useQueryClient();
  const profile = useActiveProfileName();
  return useMutation({
    mutationFn: async (content: string): Promise<MemoryMutationResult> => {
      assertMemoryProfileWriteAllowed();
      const result = await ensureMemoryBridge().writeUserProfile!(content, buildMemoryMutationGuard(profile));
      if (!result.success) throw new Error(result.error || "保存用户画像失败");
      return result;
    },
    onSuccess: () => {
      recordFeatureUsed("memory_builtin");
      return qc.invalidateQueries({ queryKey: ["memory"] });
    },
  });
}

export function useSaveMemoryCharLimit(profileOverride?: string | null) {
  const qc = useQueryClient();
  const active = useActiveProfileName();
  const profile = profileOverride?.trim() || active;
  return useMutation({
    mutationFn: (limit: number) => {
      assertMemoryProfileWriteAllowed();
      return saveMemoryCharLimit(limit, profile);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["config", profile] });
      qc.invalidateQueries({ queryKey: ["memory", profile] });
    },
  });
}

export function useSaveMemoryCharLimits(profileOverride?: string | null) {
  const qc = useQueryClient();
  const active = useActiveProfileName();
  const profile = profileOverride?.trim() || active;
  return useMutation({
    mutationFn: (input: MemoryCharLimitsPatch) => {
      assertMemoryProfileWriteAllowed();
      return saveMemoryCharLimits(input, profile);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["config", profile] });
      qc.invalidateQueries({ queryKey: ["memory", profile] });
    },
  });
}

export function useMemoryProviders(options: { enabled?: boolean } = {}) {
  const profile = useActiveProfileName();
  return useQuery<MemoryProvidersState>({
    queryKey: ["memory-providers", profile],
    queryFn: async ({ signal }) => {
      const data = await fetchJSON(
        withProfileQuery("/api/memory", profile),
        { signal },
        MemoryProvidersResponse,
      );
      return toMemoryProvidersState(data);
    },
    staleTime: 30_000,
    enabled: options.enabled,
  });
}

export function useMemoryProviderConfig(provider: VisibleMemoryProvider, enabled: boolean) {
  const profile = useActiveProfileName();
  return useQuery({
    queryKey: memoryProviderConfigQueryKey(profile, provider),
    queryFn: ({ signal }) => fetchJSON(
      withProfileQuery(`/api/memory/providers/${encodeURIComponent(provider)}/config`, profile),
      { signal },
      MemoryProviderConfigResponse,
    ),
    enabled,
    staleTime: 15_000,
    retry: (failureCount, error) => !isRouteUnsupportedError(error) && failureCount < 2,
  });
}

export function useMemoryProviderStatus(provider: VisibleMemoryProvider, enabled: boolean) {
  const profile = useActiveProfileName();
  return useQuery({
    queryKey: memoryProviderStatusQueryKey(profile, provider),
    queryFn: ({ signal }) => fetchJSON(
      withProfileQuery(`/api/memory/providers/${encodeURIComponent(provider)}/status`, profile),
      { signal },
      MemoryProviderRuntimeStatusResponse,
    ),
    enabled,
    staleTime: 10_000,
    retry: (failureCount, error) => !isRouteUnsupportedError(error) && failureCount < 2,
    refetchInterval: enabled ? 30_000 : false,
    refetchOnWindowFocus: true,
  });
}

export function useSaveMemoryProviderConfig() {
  const qc = useQueryClient();
  const profile = useActiveProfileName();
  return useMutation({
    mutationFn: ({ provider, values }: { provider: VisibleMemoryProvider; values: Record<string, unknown> }) => {
      assertMemoryProfileWriteAllowed();
      return saveMemoryProviderConfig(provider, values, profile);
    },
    onSuccess: (_result, input) => {
      recordFeatureUsed("memory_external");
      qc.invalidateQueries({ queryKey: ["memory-provider-config", profile, input.provider] });
      qc.invalidateQueries({ queryKey: ["memory-provider-status", profile, input.provider] });
      qc.invalidateQueries({ queryKey: ["memory-providers", profile] });
    },
  });
}

export function useSetupMemoryProvider() {
  const qc = useQueryClient();
  const profile = useActiveProfileName();
  return useMutation({
    mutationFn: (provider: VisibleMemoryProvider) => {
      assertMemoryProfileWriteAllowed();
      return postJSON(
        withProfileQuery(`/api/memory/providers/${encodeURIComponent(provider)}/setup`, profile),
        { values: {} },
        MemoryProviderSetupResponse,
      );
    },
    onSuccess: (_result, provider) => {
      recordFeatureUsed("memory_external");
      qc.invalidateQueries({ queryKey: ["memory-provider-config", profile, provider] });
      qc.invalidateQueries({ queryKey: ["memory-provider-status", profile, provider] });
      qc.invalidateQueries({ queryKey: ["memory-providers", profile] });
    },
  });
}

export async function setMemoryProvider(provider: string, profile?: string) {
  return putJSON(
    withProfileQuery("/api/memory/provider", profile),
    { provider },
    MutationOkResponse,
  );
}

export function useSetMemoryProvider(profileOverride?: string | null) {
  const qc = useQueryClient();
  const active = useActiveProfileName();
  const defaultProfile = profileOverride?.trim() || active;
  return useMutation({
    mutationFn: (input: SetMemoryProviderInput) => {
      assertMemoryProfileWriteAllowed();
      const provider = typeof input === "string" ? input : input.provider;
      const targetProfile =
        typeof input === "string"
          ? defaultProfile
          : (input.profile?.trim() || defaultProfile);
      return setMemoryProvider(provider, targetProfile);
    },
    onSuccess: (_result, input) => {
      const provider = typeof input === "string" ? input : input.provider;
      if (provider && provider.trim()) recordFeatureUsed("memory_external");
      const targetProfile =
        typeof input === "string"
          ? defaultProfile
          : (input.profile?.trim() || defaultProfile);
      qc.invalidateQueries({ queryKey: ["memory-providers", targetProfile] });
      qc.invalidateQueries({ queryKey: ["memory-provider-status", targetProfile] });
      qc.invalidateQueries({ queryKey: ["memory-provider-config", targetProfile] });
      qc.invalidateQueries({ queryKey: ["memory", targetProfile] });
      qc.invalidateQueries({ queryKey: ["config", targetProfile] });
    },
  });
}
