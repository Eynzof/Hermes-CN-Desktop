/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_HERMES_WEB_DEMO?: string;
  readonly VITE_HERMES_BUILD_COMMIT?: string;
  readonly VITE_HERMES_DESKTOP_VERSION?: string;
  readonly VITE_HERMES_DASHBOARD_ORIGIN?: string;
  readonly VITE_HERMES_REMOTE_CONFIG_CHANNEL?: string;
}

declare const __DESKTOP_IDENTITY__: {
  readonly releaseManifestUrl: string;
  readonly runtimeBaseUrl: string;
  readonly downloadUrl: string;
  readonly controlHosts: readonly string[];
  readonly windowsOrigin: string;
  readonly aboutUrl: string;
  readonly changelogUrl: string;
  readonly providerCatalogUrl: string;
  readonly communityFeedUrl: string;
  readonly telemetryUrl: string;
  readonly remoteConfigManifestUrl: string;
  readonly remoteConfigManifestFallbackUrls: readonly string[];
  readonly remoteConfigCanaryManifestUrl: string;
  readonly remoteConfigCanaryManifestFallbackUrls: readonly string[];
  readonly communityFeaturesEnabled: boolean;
};
