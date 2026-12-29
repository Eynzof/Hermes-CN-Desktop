// Runtime-readable view of build-time `__DESKTOP_IDENTITY__` for remote config
// and community feature isolation, with a test-only override hook.

import { readUiValue } from "@/lib/ui-store";

export type RemoteConfigChannel = "stable" | "canary";

export interface RemoteConfigIdentity {
  readonly communityFeaturesEnabled: boolean;
  readonly remoteConfigManifestUrl: string;
  readonly remoteConfigCanaryManifestUrl: string;
  readonly providerCatalogUrl: string;
  readonly aboutUrl: string;
  readonly changelogUrl: string;
  readonly communityFeedUrl: string;
}

let testOverride: Partial<RemoteConfigIdentity> | null = null;

export function getRemoteConfigIdentity(): RemoteConfigIdentity {
  const baked =
    typeof __DESKTOP_IDENTITY__ !== "undefined"
      ? __DESKTOP_IDENTITY__
      : {
          communityFeaturesEnabled: false,
          remoteConfigManifestUrl: "",
          remoteConfigCanaryManifestUrl: "",
          providerCatalogUrl: "",
          aboutUrl: "",
          changelogUrl: "",
          communityFeedUrl: "",
        };

  return {
    communityFeaturesEnabled:
      testOverride?.communityFeaturesEnabled ?? baked.communityFeaturesEnabled ?? false,
    remoteConfigManifestUrl:
      testOverride?.remoteConfigManifestUrl ?? baked.remoteConfigManifestUrl ?? "",
    remoteConfigCanaryManifestUrl:
      testOverride?.remoteConfigCanaryManifestUrl ?? baked.remoteConfigCanaryManifestUrl ?? "",
    providerCatalogUrl: testOverride?.providerCatalogUrl ?? baked.providerCatalogUrl ?? "",
    aboutUrl: testOverride?.aboutUrl ?? baked.aboutUrl ?? "",
    changelogUrl: testOverride?.changelogUrl ?? baked.changelogUrl ?? "",
    communityFeedUrl: testOverride?.communityFeedUrl ?? baked.communityFeedUrl ?? "",
  };
}

export function isCommunityFeaturesEnabled(): boolean {
  return getRemoteConfigIdentity().communityFeaturesEnabled;
}

export function resolveRemoteConfigChannel(explicit?: RemoteConfigChannel): RemoteConfigChannel {
  if (explicit === "canary" || explicit === "stable") return explicit;
  const globalOverride = (globalThis as Record<string, unknown>).__HERMES_REMOTE_CONFIG_CHANNEL__;
  if (globalOverride === "canary" || globalOverride === "stable") return globalOverride;
  const envChannel = import.meta.env.VITE_HERMES_REMOTE_CONFIG_CHANNEL?.trim().toLowerCase();
  if (envChannel === "canary") return "canary";
  const stored = readUiValue<unknown>("hermes.remote-config-channel", "");
  if (stored === "canary") return "canary";
  return "stable";
}

export function resolveRemoteConfigManifestUrl(options?: {
  channel?: RemoteConfigChannel;
  manifestUrl?: string;
}): { channel: RemoteConfigChannel; url: string } {
  const identity = getRemoteConfigIdentity();
  const channel = resolveRemoteConfigChannel(options?.channel);
  if (!identity.communityFeaturesEnabled) {
    return { channel, url: "" };
  }
  if (options?.manifestUrl !== undefined) {
    return { channel, url: options.manifestUrl.trim() };
  }
  const url =
    channel === "canary" && identity.remoteConfigCanaryManifestUrl
      ? identity.remoteConfigCanaryManifestUrl
      : identity.remoteConfigManifestUrl;
  return { channel, url: url.trim() };
}

export function __setRemoteConfigIdentityOverrideForTests(
  override: Partial<RemoteConfigIdentity> | null,
): void {
  testOverride = override;
}
