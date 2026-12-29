import {
  REMOTE_CONFIG_MODULE_NAMES,
  REMOTE_CONFIG_SIZE_LIMITS,
  RemoteConfigManifestSchema,
  RemoteProvidersV2Schema,
  RemoteRecommendationsFeedSchema,
  type RemoteConfigManifest,
  type RemoteConfigModuleName,
} from "@hermes/protocol";
import { parseAboutConfig } from "@/lib/about-config";
import { parseAnnouncementsFeed } from "@/lib/announcements-feed";
import { isAppVisible, subscribeAppVisibility } from "@/lib/app-visibility";
import { parseChangelogFeed } from "@/lib/changelog-feed";
import {
  BUNDLED_COMMUNITY_FEED,
  parseCommunityFeed,
  type CommunityFeed,
} from "@/lib/community-feed";
import { normalizeRemoteProviderCatalogPayload } from "@/lib/provider-catalog";
import { downloadExternalImageFile, fetchExternalConditionalJSON } from "@/lib/transport";
import { readUiValue } from "@/lib/ui-store";
import {
  compareVersionStamps,
  readRemoteConfigLkgCache,
  writeRemoteConfigLkgCache,
  type CachedRemoteModuleEntry,
  type RemoteConfigLkgCache,
} from "./cache";
import { getRemoteConfigIdentity } from "./identity";
import {
  buildBundledRemoteConfigState,
  buildStateFromLkgCache,
  setRemoteConfigState,
} from "./store";
import { verifyManifestWithRust, verifyModuleRawBytes } from "./verify";

export const DEFAULT_INITIAL_DELAY_MS = 10_000;
export const DEFAULT_POLL_INTERVAL_MS = 30 * 60_000;
export const DEFAULT_POLL_JITTER_MS = 3 * 60_000;
export const RECOVERY_COOLDOWN_MS = 5 * 60_000;

export type RemoteConfigChannel = "stable" | "canary";

export interface RefreshRemoteConfigOptions {
  force?: boolean;
  channel?: RemoteConfigChannel;
  manifestUrl?: string;
  signal?: AbortSignal;
}

export type RefreshRemoteConfigResult =
  | { status: "disabled" }
  | { status: "not-modified"; revision: string | null; verified: boolean }
  | { status: "updated"; revision: string; verified: boolean; fetchedModules: RemoteConfigModuleName[] }
  | { status: "error"; reason: string };

let inFlightRefresh: Promise<RefreshRemoteConfigResult> | null = null;
let inFlightAbort: AbortController | null = null;
let lastSuccessAt = 0;
let lastFailed = false;
let pollerRefCount = 0;
let pollerCleanup: (() => void) | null = null;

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

function readBlobAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener(
      "load",
      () => {
        if (typeof reader.result === "string") resolve(reader.result);
        else reject(new Error("图片读取失败"));
      },
      { once: true },
    );
    reader.addEventListener(
      "error",
      () => reject(reader.error ?? new Error("图片读取失败")),
      { once: true },
    );
    reader.readAsDataURL(file);
  });
}

async function resolveCommunityPayloadForCache(raw: unknown): Promise<CommunityFeed | null> {
  const parsed = parseCommunityFeed(raw);
  if (!parsed) return null;
  const bundled = new Map(BUNDLED_COMMUNITY_FEED.channels.map((ch) => [ch.id, ch.image]));
  const channels = await Promise.all(
    parsed.channels.map(async ({ imageUrl, ...channel }) => {
      let inlined: string | undefined;
      if (imageUrl) {
        try {
          const file = await downloadExternalImageFile(imageUrl);
          if (file.type.startsWith("image/")) {
            inlined = await readBlobAsDataUrl(file);
          }
        } catch {
          inlined = undefined;
        }
      }
      // Persist only data:image/ URLs in LKG cache (bundled Vite asset paths change across builds).
      return {
        ...channel,
        image: inlined?.startsWith("data:image/")
          ? inlined
          : bundled.get(channel.id)?.startsWith("data:image/")
            ? bundled.get(channel.id)
            : undefined,
      };
    }),
  );
  return {
    updatedAt: parsed.updatedAt,
    groupsPageUrl: parsed.groupsPageUrl,
    channels,
  };
}

async function parseAndValidateModulePayload(
  name: RemoteConfigModuleName,
  raw: unknown,
  verified: boolean,
): Promise<unknown | null> {
  switch (name) {
    case "providers": {
      const v2 = RemoteProvidersV2Schema.safeParse(raw);
      if (v2.success) {
        return normalizeRemoteProviderCatalogPayload(v2.data, {
          allowNewRemoteProviders: verified,
        })
          ? v2.data
          : null;
      }
      // Accept v1-compatible fallback shape if providers[] is valid.
      return normalizeRemoteProviderCatalogPayload(raw, { allowNewRemoteProviders: verified })
        ? raw
        : null;
    }
    case "recommendations": {
      const parsed = RemoteRecommendationsFeedSchema.safeParse(raw);
      return parsed.success ? parsed.data : null;
    }
    case "announcements": {
      const parsed = parseAnnouncementsFeed(raw);
      return parsed ? raw : null;
    }
    case "changelog": {
      const parsed = parseChangelogFeed(raw);
      return parsed ? raw : null;
    }
    case "about": {
      const parsed = parseAboutConfig(raw);
      return parsed ? raw : null;
    }
    case "community": {
      return await resolveCommunityPayloadForCache(raw);
    }
  }
}

function buildModuleFetchUrl(manifestUrl: string, modulePath: string, sha256: string): string {
  const origin = new URL(manifestUrl).origin;
  return `${origin}${modulePath}?v=${sha256.slice(0, 12)}`;
}

async function runRefresh(
  options: RefreshRemoteConfigOptions,
): Promise<RefreshRemoteConfigResult> {
  const { channel, url: manifestUrl } = resolveRemoteConfigManifestUrl(options);
  if (!manifestUrl) {
    setRemoteConfigState(buildBundledRemoteConfigState());
    return { status: "disabled" };
  }

  setRemoteConfigState((prev) => ({ ...prev, refreshing: true, lastError: null }));

  const existingLkg = readRemoteConfigLkgCache();
  const sameChannelLkg =
    existingLkg && existingLkg.channel === channel && existingLkg.manifestUrl === manifestUrl
      ? existingLkg
      : null;

  try {
    const manifestResponse = await fetchExternalConditionalJSON<unknown>(manifestUrl, {
      etag: options.force ? undefined : sameChannelLkg?.etag,
      maxBytes: REMOTE_CONFIG_SIZE_LIMITS.manifest,
      signal: options.signal,
    });

    const now = Date.now();
    if (manifestResponse.status === 304) {
      lastSuccessAt = now;
      lastFailed = false;
      if (sameChannelLkg) {
        const updatedLkg: RemoteConfigLkgCache = {
          ...sameChannelLkg,
          etag: manifestResponse.etag ?? sameChannelLkg.etag,
          fetchedAt: now,
        };
        writeRemoteConfigLkgCache(updatedLkg);
        const hydrated = buildStateFromLkgCache(updatedLkg);
        setRemoteConfigState({
          ...hydrated,
          refreshing: false,
          providerStatusMessage: options.force
            ? `服务商预设已是最新（${hydrated.providers.version}）`
            : hydrated.providerStatusMessage,
        });
      } else {
        setRemoteConfigState((prev) => ({
          ...prev,
          refreshing: false,
          lastFetchedAt: now,
        }));
      }
      return {
        status: "not-modified",
        revision: sameChannelLkg?.revision ?? null,
        verified: sameChannelLkg?.manifestVerified ?? false,
      };
    }

    const parsedManifest = RemoteConfigManifestSchema.safeParse(manifestResponse.data);
    if (!parsedManifest.success) {
      throw new Error("invalid_manifest_schema");
    }
    const manifest: RemoteConfigManifest = parsedManifest.data;
    if (manifest.minClientSchemaVersion > 1) {
      throw new Error("unsupported_client_schema_version");
    }
    if (manifest.channel !== channel) {
      throw new Error(`manifest_channel_mismatch:${manifest.channel}`);
    }

    // Anti-rollback on manifest revision within the same channel.
    if (
      sameChannelLkg?.revision &&
      compareVersionStamps(manifest.revision, sameChannelLkg.revision) < 0
    ) {
      throw new Error("manifest_revision_rollback");
    }

    // Ed25519 signature verification via Rust.
    // If key is configured and signature is missing or invalid -> REJECT ENTIRE MANIFEST!
    const verification = await verifyManifestWithRust(manifest);
    if (verification.action === "reject") {
      throw new Error(`manifest_signature_rejected:${verification.reason}`);
    }
    const manifestVerified = verification.verified;

    const nextModules: Partial<Record<RemoteConfigModuleName, CachedRemoteModuleEntry>> = {
      ...(sameChannelLkg?.modules ?? {}),
    };
    const fetchedModules: RemoteConfigModuleName[] = [];
    let anyModuleFailed = false;

    for (const name of REMOTE_CONFIG_MODULE_NAMES) {
      const modMeta = manifest.modules[name];
      const cachedMod = sameChannelLkg?.modules[name];

      // Reuse unchanged module bytes from LKG cache without issuing a network request.
      if (
        cachedMod &&
        cachedMod.sha256 === modMeta.sha256 &&
        cachedMod.bytes === modMeta.bytes
      ) {
        nextModules[name] = {
          ...cachedMod,
          version: modMeta.version,
          verified: manifestVerified,
        };
        continue;
      }

      const modUrl = buildModuleFetchUrl(manifestUrl, modMeta.path, modMeta.sha256);
      try {
        const modRes = await fetchExternalConditionalJSON<unknown>(modUrl, {
          maxBytes: REMOTE_CONFIG_SIZE_LIMITS[name],
          signal: options.signal,
          verifyRaw: async (rawBytes) => {
            const check = await verifyModuleRawBytes(rawBytes, modMeta);
            if (!check.ok) {
              throw new Error(`module_${name}_integrity_failed:${check.reason}`);
            }
          },
        });
        if (modRes.status !== 200) {
          anyModuleFailed = true;
          continue;
        }
        const validated = await parseAndValidateModulePayload(name, modRes.data, manifestVerified);
        if (validated === null) {
          anyModuleFailed = true;
          continue;
        }
        nextModules[name] = {
          sha256: modMeta.sha256,
          version: modMeta.version,
          bytes: modMeta.bytes,
          verified: manifestVerified,
          data: validated,
        };
        fetchedModules.push(name);
      } catch {
        // Keep previous LKG or bundled baseline for the failed module.
        anyModuleFailed = true;
      }
    }

    const nextLkg: RemoteConfigLkgCache = {
      schemaVersion: 1,
      channel,
      manifestUrl,
      // Only persist ETag when every module succeeded so a partial failure retries cleanly.
      etag: anyModuleFailed ? undefined : manifestResponse.etag,
      fetchedAt: now,
      revision: manifest.revision,
      manifest,
      manifestVerified,
      modules: nextModules,
    };
    writeRemoteConfigLkgCache(nextLkg);

    const nextState = buildStateFromLkgCache(nextLkg);
    lastSuccessAt = now;
    lastFailed = anyModuleFailed;
    setRemoteConfigState({
      ...nextState,
      refreshing: false,
      lastError: anyModuleFailed ? "部分远程配置模块拉取失败，已保留可用缓存" : null,
      providerStatusMessage: options.force
        ? `服务商预设已更新到 ${nextState.providers.version}`
        : nextState.providerStatusMessage,
    });

    return {
      status: "updated",
      revision: manifest.revision,
      verified: manifestVerified,
      fetchedModules,
    };
  } catch (error) {
    lastFailed = true;
    const reason = error instanceof Error ? error.message : String(error);
    setRemoteConfigState((prev) => ({
      ...prev,
      refreshing: false,
      lastError: reason,
      providerStatusMessage: options.force ? reason : prev.providerStatusMessage,
    }));
    return { status: "error", reason };
  }
}

/**
 * Triggers a deduplicated unified remote config sync. Failures never lock out
 * subsequent retries (fixing the old `pending ??=` permanent-lockout bug).
 */
export function refreshRemoteConfig(
  options: RefreshRemoteConfigOptions = {},
): Promise<RefreshRemoteConfigResult> {
  if (inFlightRefresh) return inFlightRefresh;
  const controller = new AbortController();
  const externalSignal = options.signal;
  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) controller.abort();
    else externalSignal.addEventListener("abort", onExternalAbort, { once: true });
  }
  inFlightAbort = controller;
  const run = runRefresh({ ...options, signal: controller.signal }).finally(() => {
    externalSignal?.removeEventListener("abort", onExternalAbort);
    if (inFlightRefresh === run) {
      inFlightRefresh = null;
      inFlightAbort = null;
    }
  });
  inFlightRefresh = run;
  return run;
}

export interface RemoteConfigPollerOptions {
  initialDelayMs?: number;
  pollIntervalMs?: number;
  pollJitterMs?: number;
  recoveryCooldownMs?: number;
  random?: () => number;
}

/**
 * Starts the singleton background poller (ref-counted so multiple mounts share
 * exactly one timer + visibility/online listener).
 */
export function startRemoteConfigPoller(options: RemoteConfigPollerOptions = {}): () => void {
  pollerRefCount += 1;
  if (!pollerCleanup) {
    const initialDelayMs = options.initialDelayMs ?? DEFAULT_INITIAL_DELAY_MS;
    const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    const pollJitterMs = options.pollJitterMs ?? DEFAULT_POLL_JITTER_MS;
    const recoveryCooldownMs = options.recoveryCooldownMs ?? RECOVERY_COOLDOWN_MS;
    const random = options.random ?? Math.random;

    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const nextPollDelay = (): number => {
      const jitter = (random() * 2 - 1) * pollJitterMs;
      return Math.max(60_000, Math.round(pollIntervalMs + jitter));
    };

    const scheduleNext = (delayMs: number) => {
      if (disposed) return;
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        if (disposed) return;
        const runAndReschedule = () => {
          scheduleNext(nextPollDelay());
        };
        if (isAppVisible()) {
          void refreshRemoteConfig().finally(runAndReschedule);
        } else {
          runAndReschedule();
        }
      }, Math.max(0, delayMs));
    };

    const maybeRecover = (reason: "visibility" | "online") => {
      if (disposed) return;
      if (reason === "visibility" && !isAppVisible()) return;
      const now = Date.now();
      // If the previous attempt failed (e.g. cold boot while offline), recover immediately
      // on `online` or foreground visibility; otherwise obey the 5-minute cooldown.
      if (!lastFailed && lastSuccessAt > 0 && now - lastSuccessAt < recoveryCooldownMs) {
        return;
      }
      void refreshRemoteConfig();
    };

    const { url } = resolveRemoteConfigManifestUrl();
    let unsubVisibility = () => {};
    const onOnline = () => maybeRecover("online");

    if (url) {
      scheduleNext(initialDelayMs);
      unsubVisibility = subscribeAppVisibility((visible) => {
        if (visible) maybeRecover("visibility");
      });
      if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
        window.addEventListener("online", onOnline);
      }
    }

    pollerCleanup = () => {
      disposed = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      unsubVisibility();
      if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
        window.removeEventListener("online", onOnline);
      }
      pollerCleanup = null;
    };
  }

  let released = false;
  return () => {
    if (released) return;
    released = true;
    pollerRefCount = Math.max(0, pollerRefCount - 1);
    if (pollerRefCount === 0) {
      pollerCleanup?.();
    }
  };
}

export function __resetRemoteConfigClientForTests(): void {
  pollerCleanup?.();
  pollerRefCount = 0;
  inFlightAbort?.abort();
  inFlightAbort = null;
  inFlightRefresh = null;
  lastSuccessAt = 0;
  lastFailed = false;
  setRemoteConfigState(buildBundledRemoteConfigState());
}
