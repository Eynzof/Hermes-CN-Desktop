import { useContext, useMemo } from "react";
import { QueryClientContext, useMutation, useQueryClient } from "@tanstack/react-query";
import { atom, getDefaultStore, useStore } from "jotai";
import {
  MemoryProvidersResponse,
  MutationOkResponse,
  PluginsHubResponse,
} from "@hermes/protocol";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { useConfig } from "@/hooks/use-config";
import { useMemoryProviders } from "@/hooks/use-memory";
import { usePluginsHub } from "@/hooks/use-plugins";
import { fetchProfileConfigDirect } from "@/lib/auxiliary-config";
import {
  getProfileSwitchGeneration,
  isCurrentProfileGeneration,
  withProfileQuery,
} from "@/lib/session-profile";
import { fetchJSON, isHttpStatus, putJSON } from "@/lib/transport";
import { isProfileAuthorityLocked } from "@/lib/ui-store";
import { createWikiHttpAdapter } from "@/lib/wiki-http-adapter";
import { GRAPH_MEMORY_PROTOCOL } from "@/lib/wiki-protocol-ids";
import { clearWikiRecallForProfileAtom } from "@/stores/wiki-recall";

export const WIKI_MEMORY_PROVIDER_ID = GRAPH_MEMORY_PROTOCOL.providerId;
export const WIKI_MEMORY_PLUGIN_ID = GRAPH_MEMORY_PROTOCOL.wikiPluginId;

export const UNPERSISTED_OPT_OUT_WARNING =
  "配置已切回内置记忆，但未能持久化退出标记，重启后图谱记忆可能重新激活，请重试或在插件页停用该插件。";

function normalizeRollbackWarningProfile(profile: string | null | undefined): string {
  const clean = typeof profile === "string" ? profile.trim() : "";
  return clean || "default";
}

/**
 * Profile-scoped warning state that survives `ExternalMemoryTakeoverBanner` unmounting
 * when React Query refetches `/api/config` after a fallback-only built-in restore.
 */
export const memoryRollbackWarningByProfileAtom = atom<Readonly<Record<string, string>>>({});

export const setMemoryRollbackWarningAtom = atom(
  null,
  (get, set, input: { readonly profile?: string | null; readonly warning: string | null }) => {
    const key = normalizeRollbackWarningProfile(input.profile);
    const prev = get(memoryRollbackWarningByProfileAtom);
    if (!input.warning) {
      if (!(key in prev)) return;
      const next = { ...prev };
      delete next[key];
      set(memoryRollbackWarningByProfileAtom, next);
      return;
    }
    if (prev[key] === input.warning) return;
    set(memoryRollbackWarningByProfileAtom, { ...prev, [key]: input.warning });
  },
);

export interface BuildWikiActivationPatchOptions {
  readonly currentPluginsEnabled?: readonly string[];
  readonly includeWikiPlugin?: boolean;
}

/**
 * Atomic 3-key config switch activating the local graph-memory provider while
 * disabling built-in MEMORY.md / USER.md auto-injection (original files stay intact).
 */
export function buildWikiActivationConfigPatch(
  options: BuildWikiActivationPatchOptions = {},
): Record<string, unknown> {
  const patch: Record<string, unknown> = {
    memory: {
      provider: WIKI_MEMORY_PROVIDER_ID,
      memory_enabled: false,
      user_profile_enabled: false,
    },
  };
  if (options.includeWikiPlugin) {
    const existing = Array.isArray(options.currentPluginsEnabled)
      ? options.currentPluginsEnabled.filter(
          (item): item is string => typeof item === "string" && item.trim().length > 0,
        )
      : [];
    const merged = existing.includes(WIKI_MEMORY_PLUGIN_ID)
      ? existing
      : [...existing, WIKI_MEMORY_PLUGIN_ID];
    patch.plugins = { enabled: merged };
  }
  return patch;
}

/** Atomic 1-click rollback patch restoring built-in memory without deleting wiki data or `.md` files. */
export function buildBuiltinMemoryRestoreConfigPatch(): Record<string, unknown> {
  return {
    memory: {
      provider: "",
      memory_enabled: true,
      user_profile_enabled: true,
    },
  };
}

function assertWriteAllowed(startGen?: number): void {
  if (isProfileAuthorityLocked()) {
    throw new Error("档案状态尚未同步完成或本地界面存储未就绪，已拒绝修改记忆配置，请刷新后重试。");
  }
  if (startGen !== undefined && !isCurrentProfileGeneration(startGen)) {
    throw new Error("操作期间档案已切换，已取消写入以防止跨档覆盖。");
  }
}

async function fetchProfilePluginsHubDirect(profile: string): Promise<PluginsHubResponse> {
  return fetchJSON(
    withProfileQuery("/api/dashboard/plugins/hub", profile),
    {},
    PluginsHubResponse,
  );
}

async function fetchProfileMemoryProvidersDirect(profile: string): Promise<MemoryProvidersResponse> {
  // Real Core collection endpoint is GET /api/memory (ops.py:get_memory_status), matching use-memory.ts.
  return fetchJSON(
    withProfileQuery("/api/memory", profile),
    {},
    MemoryProvidersResponse,
  );
}

export async function saveWikiActivationConfig(
  options: BuildWikiActivationPatchOptions = {},
  profile?: string,
) {
  const startGen = getProfileSwitchGeneration();
  assertWriteAllowed(startGen);
  const targetProfile = profile ?? "";
  // Fetch authoritative live config, plugins hub, and memory providers right at submit
  // time (fail-closed) so missing providers never disable built-in MEMORY.md / USER.md.
  const [liveConfig, liveHub, liveProviders] = await Promise.all([
    fetchProfileConfigDirect(targetProfile).catch(() => {
      throw new Error("无法读取当前档案的最新插件配置，已取消切换以避免覆盖已启用插件列表。");
    }),
    fetchProfilePluginsHubDirect(targetProfile).catch(() => {
      throw new Error("无法读取当前档案的插件清单，已取消切换以避免遗漏启用个人记忆星图插件。");
    }),
    fetchProfileMemoryProvidersDirect(targetProfile).catch(() => {
      throw new Error("无法核验记忆后端可用状态，已取消切换，内置记忆保持不变。");
    }),
  ]);
  if (!liveConfig || typeof liveConfig !== "object" || Array.isArray(liveConfig)) {
    throw new Error("无法读取当前档案的最新插件配置，已取消切换以避免覆盖已启用插件列表。");
  }
  if (!liveHub || typeof liveHub !== "object" || !Array.isArray(liveHub.plugins)) {
    throw new Error("无法读取当前档案的插件清单，已取消切换以避免遗漏启用个人记忆星图插件。");
  }
  const providerEntry = (liveProviders?.providers ?? []).find(
    (entry) => entry && entry.name === WIKI_MEMORY_PROVIDER_ID,
  );
  if (!providerEntry || providerEntry.available === false) {
    throw new Error("当前档案未检测到可用的个人记忆星图后端，已取消切换，原有内置记忆未受影响。");
  }
  const wikiInstalledInHub = liveHub.plugins.some(
    (plugin) => plugin && typeof plugin === "object" && plugin.name === WIKI_MEMORY_PLUGIN_ID,
  );
  const resolvedOptions: BuildWikiActivationPatchOptions = {
    ...options,
    includeWikiPlugin: wikiInstalledInHub,
    currentPluginsEnabled: readEnabledPluginsList(liveConfig as Record<string, unknown>),
  };
  // Re-check authority lock & profile generation after async reads right before mutation.
  assertWriteAllowed(startGen);
  const res = await putJSON(
    withProfileQuery("/api/config", profile),
    { config: buildWikiActivationConfigPatch(resolvedOptions) },
    MutationOkResponse,
  );
  getDefaultStore().set(clearWikiRecallForProfileAtom, targetProfile || "default");
  return res;
}

export interface BuiltinMemoryRestoreOptions {
  readonly activeProvider?: string | null;
}

export interface BuiltinMemoryRestoreResult {
  readonly ok: true;
  readonly optOutPersisted: boolean;
}

/**
 * Restore built-in MEMORY.md / USER.md.
 * - For non-graph providers (e.g. OpenViking / Hindsight), writes pure `/api/config`
 *   patch ONLY and NEVER touches graph-memory `/v1/rollback` or `opt_out.json` (P1-2).
 * - For graph-memory (`WIKI_MEMORY_PROVIDER_ID`), invokes `POST /v1/rollback` first to
 *   persist `opt_out.json`; if rollback fails and falls back to `/api/config`, reports
 *   `optOutPersisted: false` so the UI surfaces a clear warning (P1-1).
 */
export async function saveBuiltinMemoryRestoreConfig(
  profile?: string,
  options: BuiltinMemoryRestoreOptions = {},
): Promise<BuiltinMemoryRestoreResult> {
  const startGen = getProfileSwitchGeneration();
  assertWriteAllowed(startGen);
  const targetProfile = profile ?? "";
  const activeProvider = options.activeProvider?.trim();
  const isOtherExternalProvider =
    Boolean(activeProvider) && activeProvider !== WIKI_MEMORY_PROVIDER_ID;

  if (isOtherExternalProvider) {
    await putJSON(
      withProfileQuery("/api/config", profile),
      { config: buildBuiltinMemoryRestoreConfigPatch() },
      MutationOkResponse,
    );
    getDefaultStore().set(clearWikiRecallForProfileAtom, targetProfile || "default");
    return { ok: true, optOutPersisted: true };
  }

  let durableRollbackDone = false;
  let restoredToBuiltin = false;

  try {
    const adapter = createWikiHttpAdapter({ profile: targetProfile || undefined });
    const rb = await adapter.rollback({ writeBackSummary: false });
    if (rb?.ok) {
      durableRollbackDone = true;
      restoredToBuiltin = !rb.provider;
    }
  } catch (err) {
    if (isProfileAuthorityLocked()) throw err;
    if (!isHttpStatus(err, 404) && !isHttpStatus(err, 502) && !isHttpStatus(err, 503)) {
      durableRollbackDone = false;
    }
  }

  assertWriteAllowed(startGen);
  if (!durableRollbackDone || !restoredToBuiltin) {
    await putJSON(
      withProfileQuery("/api/config", profile),
      { config: buildBuiltinMemoryRestoreConfigPatch() },
      MutationOkResponse,
    );
  }
  getDefaultStore().set(clearWikiRecallForProfileAtom, targetProfile || "default");
  return { ok: true, optOutPersisted: durableRollbackDone };
}

function readEnabledPluginsList(config: Record<string, unknown> | undefined): string[] {
  const plugins = config?.plugins;
  if (!plugins || typeof plugins !== "object" || Array.isArray(plugins)) return [];
  const enabled = (plugins as Record<string, unknown>).enabled;
  if (!Array.isArray(enabled)) return [];
  return enabled.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
}

export interface WikiMemoryAvailabilityState {
  readonly enabled: boolean;
  readonly providerActive: boolean;
  readonly wikiPluginEnabled: boolean;
  readonly wikiPluginInstalled: boolean;
  readonly enabledPlugins: readonly string[];
}

const DEFAULT_AVAILABILITY: WikiMemoryAvailabilityState = {
  enabled: false,
  providerActive: false,
  wikiPluginEnabled: false,
  wikiPluginInstalled: false,
  enabledPlugins: [],
};

export function computeWikiMemoryAvailability(
  config: Record<string, unknown> | undefined,
  activeProvider?: string | null,
  installedPluginNames?: readonly string[],
): WikiMemoryAvailabilityState {
  const memory =
    config?.memory && typeof config.memory === "object" && !Array.isArray(config.memory)
      ? (config.memory as Record<string, unknown>)
      : {};
  const configuredProvider = typeof memory.provider === "string" ? memory.provider.trim() : "";
  const resolvedProvider = activeProvider?.trim() || configuredProvider;
  const providerActive = resolvedProvider === WIKI_MEMORY_PROVIDER_ID;
  const enabledPlugins = readEnabledPluginsList(config);
  const wikiPluginEnabled = enabledPlugins.includes(WIKI_MEMORY_PLUGIN_ID);
  const wikiPluginInstalled =
    wikiPluginEnabled || (installedPluginNames?.includes(WIKI_MEMORY_PLUGIN_ID) ?? false);
  return {
    enabled: providerActive || wikiPluginEnabled,
    providerActive,
    wikiPluginEnabled,
    wikiPluginInstalled,
    enabledPlugins,
  };
}

export interface UseWikiMemoryAvailabilityOptions {
  readonly checkInstalled?: boolean;
}

function useWikiMemoryAvailabilityInner(checkInstalled: boolean): WikiMemoryAvailabilityState {
  const profile = useActiveProfileName();
  const configQuery = useConfig(true, profile);
  const providersQuery = useMemoryProviders({ enabled: true });
  const hubQuery = usePluginsHub(checkInstalled);

  return useMemo(() => {
    const installedNames = (hubQuery.data?.plugins ?? [])
      .map((p) => p.name)
      .filter((name): name is string => Boolean(name));
    return computeWikiMemoryAvailability(
      configQuery.data,
      providersQuery.data?.active,
      installedNames,
    );
  }, [configQuery.data, hubQuery.data?.plugins, providersQuery.data?.active]);
}

/**
 * Safe outside `QueryClientProvider` so unit tests that mount navigation chrome
 * without TanStack Query fall back cleanly to disabled state.
 */
export function useWikiMemoryAvailability(
  options: UseWikiMemoryAvailabilityOptions = {},
): WikiMemoryAvailabilityState {
  const queryClient = useContext(QueryClientContext);
  if (!queryClient) return DEFAULT_AVAILABILITY;
  // eslint-disable-next-line react-hooks/rules-of-hooks
  return useWikiMemoryAvailabilityInner(options.checkInstalled === true);
}

function invalidateMemoryAndWikiQueries(
  qc: ReturnType<typeof useQueryClient>,
  profile: string,
) {
  void qc.invalidateQueries({ queryKey: ["memory-providers", profile] });
  void qc.invalidateQueries({ queryKey: ["memory-provider-status", profile] });
  void qc.invalidateQueries({ queryKey: ["memory-provider-config", profile] });
  void qc.invalidateQueries({ queryKey: ["memory", profile] });
  void qc.invalidateQueries({ queryKey: ["config", profile] });
  void qc.invalidateQueries({ queryKey: ["plugins-hub", profile] });
  void qc.invalidateQueries({ queryKey: ["auxiliary-models", profile] });
  void qc.invalidateQueries({ queryKey: ["wiki-memory", profile] });
}

export function useActivateWikiMemory(profileOverride?: string | null) {
  const qc = useQueryClient();
  const store = useStore();
  const active = useActiveProfileName();
  const defaultProfile = profileOverride?.trim() || active;
  return useMutation({
    mutationFn: (input: BuildWikiActivationPatchOptions & { profile?: string } = {}) => {
      assertWriteAllowed();
      const targetProfile = input.profile?.trim() || defaultProfile;
      return saveWikiActivationConfig(input, targetProfile);
    },
    onSuccess: (_res, input) => {
      const targetProfile = input.profile?.trim() || defaultProfile;
      store.set(setMemoryRollbackWarningAtom, { profile: targetProfile, warning: null });
      invalidateMemoryAndWikiQueries(qc, targetProfile);
    },
  });
}

export type RestoreBuiltinMemoryInput =
  | string
  | { readonly profile?: string; readonly activeProvider?: string | null };

export function useRestoreBuiltinMemory(profileOverride?: string | null) {
  const qc = useQueryClient();
  const store = useStore();
  const active = useActiveProfileName();
  const defaultProfile = profileOverride?.trim() || active;
  return useMutation({
    mutationFn: (input?: RestoreBuiltinMemoryInput) => {
      assertWriteAllowed();
      const targetProfile =
        typeof input === "string"
          ? input.trim() || defaultProfile
          : input?.profile?.trim() || defaultProfile;
      const activeProvider = typeof input === "string" ? undefined : input?.activeProvider;
      return saveBuiltinMemoryRestoreConfig(targetProfile, { activeProvider });
    },
    onSuccess: (res, input) => {
      const targetProfile =
        typeof input === "string"
          ? input.trim() || defaultProfile
          : input?.profile?.trim() || defaultProfile;
      const activeProvider = typeof input === "string" ? undefined : input?.activeProvider;
      const isGraphMemory = !activeProvider || activeProvider === WIKI_MEMORY_PROVIDER_ID;
      if (isGraphMemory && res && res.optOutPersisted === false) {
        store.set(setMemoryRollbackWarningAtom, {
          profile: targetProfile,
          warning: UNPERSISTED_OPT_OUT_WARNING,
        });
      } else {
        store.set(setMemoryRollbackWarningAtom, { profile: targetProfile, warning: null });
      }
      invalidateMemoryAndWikiQueries(qc, targetProfile);
    },
  });
}
