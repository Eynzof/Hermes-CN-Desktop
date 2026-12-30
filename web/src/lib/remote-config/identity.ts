// Runtime-readable view of build-time `__DESKTOP_IDENTITY__` for remote config
// and community feature isolation, with a test-only override hook.

import { readUiValue } from "@/lib/ui-store";

export type RemoteConfigChannel = "stable" | "canary";

export interface RemoteConfigIdentity {
  readonly communityFeaturesEnabled: boolean;
  readonly remoteConfigManifestUrl: string;
  readonly remoteConfigManifestFallbackUrls: readonly string[];
  readonly remoteConfigCanaryManifestUrl: string;
  readonly remoteConfigCanaryManifestFallbackUrls: readonly string[];
  readonly providerCatalogUrl: string;
  readonly aboutUrl: string;
  readonly changelogUrl: string;
  readonly communityFeedUrl: string;
}

export interface RemoteConfigManifestScope {
  readonly channel: RemoteConfigChannel;
  /** Primary manifest URL (empty string when disabled or no valid candidate URL exists). */
  readonly url: string;
  /** Ordered, deduplicated list of candidate manifest URLs (`[primary, ...fallbacks]`). */
  readonly urls: readonly string[];
  /**
   * True when the caller supplied an explicit `options.manifestUrl` override.
   * Explicit overrides restrict LKG/anti-rollback scope to the explicit candidate list
   * instead of implicitly sharing the official mirror set.
   */
  readonly isExplicitOverride: boolean;
}

let testOverride: Partial<RemoteConfigIdentity> | null = null;

function normalizeAllowedManifestUrl(raw: string, allowLoopbackHttp: boolean): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.username || parsed.password) return null;
  if (parsed.protocol === "https:") {
    return parsed.toString();
  }
  if (allowLoopbackHttp && parsed.protocol === "http:" && parsed.hostname === "127.0.0.1") {
    return parsed.toString();
  }
  return null;
}

export function getRemoteConfigIdentity(): RemoteConfigIdentity {
  const baked =
    typeof __DESKTOP_IDENTITY__ !== "undefined"
      ? __DESKTOP_IDENTITY__
      : {
          communityFeaturesEnabled: false,
          remoteConfigManifestUrl: "",
          remoteConfigManifestFallbackUrls: [] as readonly string[],
          remoteConfigCanaryManifestUrl: "",
          remoteConfigCanaryManifestFallbackUrls: [] as readonly string[],
          providerCatalogUrl: "",
          aboutUrl: "",
          changelogUrl: "",
          communityFeedUrl: "",
        };

  const communityFeaturesEnabled =
    testOverride?.communityFeaturesEnabled ?? baked.communityFeaturesEnabled ?? false;

  const remoteConfigManifestUrl =
    testOverride?.remoteConfigManifestUrl !== undefined
      ? testOverride.remoteConfigManifestUrl
      : communityFeaturesEnabled
        ? (baked.remoteConfigManifestUrl ?? "")
        : "";

  const remoteConfigManifestFallbackUrls =
    testOverride?.remoteConfigManifestFallbackUrls !== undefined
      ? [...testOverride.remoteConfigManifestFallbackUrls]
      : testOverride?.remoteConfigManifestUrl !== undefined || !communityFeaturesEnabled
        ? []
        : [...(baked.remoteConfigManifestFallbackUrls ?? [])];

  const remoteConfigCanaryManifestUrl =
    testOverride?.remoteConfigCanaryManifestUrl !== undefined
      ? testOverride.remoteConfigCanaryManifestUrl
      : communityFeaturesEnabled
        ? (baked.remoteConfigCanaryManifestUrl ?? "")
        : "";

  const remoteConfigCanaryManifestFallbackUrls =
    testOverride?.remoteConfigCanaryManifestFallbackUrls !== undefined
      ? [...testOverride.remoteConfigCanaryManifestFallbackUrls]
      : testOverride?.remoteConfigCanaryManifestUrl !== undefined || !communityFeaturesEnabled
        ? []
        : [...(baked.remoteConfigCanaryManifestFallbackUrls ?? [])];

  return {
    communityFeaturesEnabled,
    remoteConfigManifestUrl,
    remoteConfigManifestFallbackUrls,
    remoteConfigCanaryManifestUrl,
    remoteConfigCanaryManifestFallbackUrls,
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

export function resolveRemoteConfigManifestUrls(options?: {
  channel?: RemoteConfigChannel;
  manifestUrl?: string;
  fallbackManifestUrls?: readonly string[];
}): RemoteConfigManifestScope {
  const identity = getRemoteConfigIdentity();
  const channel = resolveRemoteConfigChannel(options?.channel);
  const isExplicitOverride = options?.manifestUrl !== undefined;

  if (!identity.communityFeaturesEnabled) {
    return { channel, url: "", urls: [], isExplicitOverride };
  }

  let rawCandidates: readonly string[];
  if (isExplicitOverride) {
    rawCandidates = [
      options.manifestUrl ?? "",
      ...(options.fallbackManifestUrls ?? []),
    ];
  } else {
    const useCanaryUrls =
      channel === "canary" &&
      (Boolean(identity.remoteConfigCanaryManifestUrl.trim()) ||
        identity.remoteConfigCanaryManifestFallbackUrls.length > 0);
    rawCandidates = useCanaryUrls
      ? [
          identity.remoteConfigCanaryManifestUrl,
          ...identity.remoteConfigCanaryManifestFallbackUrls,
        ]
      : [
          identity.remoteConfigManifestUrl,
          ...identity.remoteConfigManifestFallbackUrls,
        ];
  }

  const urls: string[] = [];
  const seen = new Set<string>();
  for (const raw of rawCandidates) {
    const normalized = normalizeAllowedManifestUrl(raw, isExplicitOverride);
    if (normalized && !seen.has(normalized)) {
      seen.add(normalized);
      urls.push(normalized);
    }
  }

  return {
    channel,
    url: urls[0] ?? "",
    urls,
    isExplicitOverride,
  };
}

export function resolveRemoteConfigManifestUrl(options?: {
  channel?: RemoteConfigChannel;
  manifestUrl?: string;
  fallbackManifestUrls?: readonly string[];
}): { channel: RemoteConfigChannel; url: string } {
  const { channel, url } = resolveRemoteConfigManifestUrls(options);
  return { channel, url };
}

export function __setRemoteConfigIdentityOverrideForTests(
  override: Partial<RemoteConfigIdentity> | null,
): void {
  testOverride = override;
}
