// Runtime-readable view of build-time `__DESKTOP_IDENTITY__` for remote config
// and community feature isolation, with a test-only override hook.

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

export function __setRemoteConfigIdentityOverrideForTests(
  override: Partial<RemoteConfigIdentity> | null,
): void {
  testOverride = override;
}
