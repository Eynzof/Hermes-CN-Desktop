import { useCallback, useMemo, useSyncExternalStore } from "react";
import {
  EXPERIMENTAL_FEATURES_UI_KEY,
  FEATURES,
  experimentalItemsOf,
  featureEnabled,
  isTestChannel,
  readExperimentalFeatureOverrides,
  resetExperimentalFeatureOverrides,
  resolveReleaseChannel,
  setExperimentalFeatureOverride,
  type ExperimentalFeatureItem,
  type FeatureId,
  type FeatureSpec,
  type ReleaseChannel,
} from "@/lib/features";
import { subscribeSoftwareUpdate } from "@/lib/software-update";
import { subscribeUiKey } from "@/lib/ui-store";

function subscribeFeatureStore(listener: () => void): () => void {
  const unsubUi = subscribeUiKey(EXPERIMENTAL_FEATURES_UI_KEY, listener);
  const unsubUpdate = subscribeSoftwareUpdate(listener);
  return () => {
    unsubUi();
    unsubUpdate();
  };
}

/**
 * Subscribe to a single registered feature flag from `web/src/lib/features.ts`.
 * Updates synchronously whenever the user toggles it in 设置 › 常规 › 实验性功能
 * or when the persisted `ui-store` reloads.
 */
export function useFeatureEnabled(id: FeatureId): boolean {
  const getSnapshot = useCallback(() => featureEnabled(id), [id]);
  return useSyncExternalStore(subscribeFeatureStore, getSnapshot, getSnapshot);
}

export interface UseExperimentalFeaturesOptions {
  registry?: Record<string, FeatureSpec>;
  testChannel?: boolean;
  channel?: ReleaseChannel;
}

export interface UseExperimentalFeaturesResult {
  items: ExperimentalFeatureItem[];
  channel: ReleaseChannel;
  testChannel: boolean;
  hasOverrides: boolean;
  setEnabled: (id: string, enabled: boolean) => boolean;
  resetAll: () => boolean;
}

/**
 * Reactive view of all visible experimental switches for the Settings UI.
 */
export function useExperimentalFeatures(
  options?: UseExperimentalFeaturesOptions,
): UseExperimentalFeaturesResult {
  const registry = options?.registry ?? FEATURES;
  const serializedSnapshot = useSyncExternalStore(
    subscribeFeatureStore,
    () => {
      const channel = options?.channel ?? resolveReleaseChannel();
      const testChannel = options?.testChannel ?? isTestChannel(channel);
      const overrides = readExperimentalFeatureOverrides(registry);
      return JSON.stringify({ channel, testChannel, overrides });
    },
    () => {
      const channel = options?.channel ?? resolveReleaseChannel();
      const testChannel = options?.testChannel ?? isTestChannel(channel);
      const overrides = readExperimentalFeatureOverrides(registry);
      return JSON.stringify({ channel, testChannel, overrides });
    },
  );

  const parsed = useMemo(() => {
    const snap = JSON.parse(serializedSnapshot) as {
      channel: ReleaseChannel;
      testChannel: boolean;
      overrides: Record<string, boolean>;
    };
    const items = experimentalItemsOf({
      overrides: snap.overrides,
      testChannel: snap.testChannel,
      registry,
    });
    return {
      channel: snap.channel,
      testChannel: snap.testChannel,
      items,
      hasOverrides: items.some((item) => item.isOverridden),
    };
  }, [registry, serializedSnapshot]);

  const setEnabled = useCallback(
    (id: string, enabled: boolean) => setExperimentalFeatureOverride(id, enabled, registry),
    [registry],
  );

  const resetAll = useCallback(() => resetExperimentalFeatureOverrides(), []);

  return {
    items: parsed.items,
    channel: parsed.channel,
    testChannel: parsed.testChannel,
    hasOverrides: parsed.hasOverrides,
    setEnabled,
    resetAll,
  };
}
