import { useCallback } from "react";
import { useAtomValue } from "jotai";
import {
  BUILTIN_PROVIDER_CATALOG,
  fetchRemoteProviderCatalog,
  mergeProviderCatalog,
  type ProviderCatalog,
  type ProviderModelNotice,
} from "@/lib/provider-catalog";
import {
  getRemoteConfigIdentity,
  refreshRemoteConfig,
  remoteConfigStateAtom,
  setRemoteConfigState,
} from "@/lib/remote-config";

export interface UseProviderCatalogResult {
  catalog: ProviderCatalog;
  /** True while a remote refresh is in flight. */
  refreshing: boolean;
  /** Last refresh status message (success or failure). Empty when idle. */
  message: string;
  /** Dynamic featured provider order from unified remote config (falls back to built-in order). */
  featuredOrder: string[];
  /** Provider IDs hidden for unconfigured users (configured providers remain visible). */
  hiddenProviderIds: string[];
  /** Dynamic per-provider, per-model lifecycle notices. */
  modelNotices: Record<string, Record<string, ProviderModelNotice>>;
  /** Whether the currently loaded remote catalog was cryptographically verified via Ed25519. */
  manifestVerified: boolean;
  /** Trigger a remote pull; failures preserve LKG / built-in catalog. */
  refresh: () => Promise<void>;
}

function resolveExplicitCatalogOverrideUrl(): string {
  const override = import.meta.env.VITE_HERMES_PROVIDER_CATALOG_URL;
  return typeof override === "string" && override.trim() ? override.trim() : "";
}

/**
 * Shared provider catalog backed by the unified `remote-config` Jotai store.
 * Eliminates redundant per-component fetches while preserving offline LKG cache
 * and enforcing Enterprise/Pure brand isolation (`communityFeaturesEnabled`).
 */
export function useProviderCatalog(): UseProviderCatalogResult {
  const state = useAtomValue(remoteConfigStateAtom);

  const refresh = useCallback(async () => {
    const identity = getRemoteConfigIdentity();
    if (!identity.communityFeaturesEnabled) return;

    const explicitOverride = resolveExplicitCatalogOverrideUrl();
    if (explicitOverride) {
      setRemoteConfigState((prev) => ({ ...prev, refreshing: true }));
      try {
        const remote = await fetchRemoteProviderCatalog(explicitOverride);
        // Explicit dev/test override URL is unsigned: keep Tier 1 fail-closed unless built-in.
        const merged = mergeProviderCatalog(BUILTIN_PROVIDER_CATALOG, remote, {
          allowNewRemoteProviders: false,
        });
        setRemoteConfigState((prev) => ({
          ...prev,
          refreshing: false,
          providers: merged,
          featuredOrder: merged.featuredOrder ?? prev.featuredOrder,
          hiddenProviderIds: merged.hiddenProviderIds ?? prev.hiddenProviderIds,
          modelNotices: merged.modelNotices ?? prev.modelNotices,
          providerStatusMessage: `服务商预设已更新到 ${merged.version}`,
        }));
      } catch (error) {
        setRemoteConfigState((prev) => ({
          ...prev,
          refreshing: false,
          providerStatusMessage:
            error instanceof Error ? error.message : "刷新失败，已保留当前可用预设",
        }));
      }
      return;
    }

    await refreshRemoteConfig({ force: true });
  }, []);

  return {
    catalog: state.providers,
    refreshing: state.refreshing,
    message: state.providerStatusMessage,
    featuredOrder: state.featuredOrder,
    hiddenProviderIds: state.hiddenProviderIds,
    modelNotices: state.modelNotices,
    manifestVerified: state.manifestVerified,
    refresh,
  };
}
