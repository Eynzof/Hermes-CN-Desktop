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
import {
  BUILTIN_PROVIDER_CATALOG_VERSION,
  normalizeRemoteProviderCatalogPayload,
} from "@/lib/provider-catalog";
import { downloadExternalImageFile, fetchExternalConditionalJSON } from "@/lib/transport";
import { readUiValue } from "@/lib/ui-store";
import {
  compareVersionStamps,
  isRemoteNotOlderThanBundled,
  readRemoteConfigLkgCache,
  writeRemoteConfigLkgCache,
  type CachedRemoteModuleEntry,
  type RemoteConfigLkgCache,
} from "./cache";
import { getRemoteConfigIdentity } from "./identity";
import {
  buildBundledRemoteConfigState,
  buildStateFromLkgCache,
  isStoredCommunityFeed,
  setRemoteConfigState,
  UNVERIFIED_LKG_TRUST,
  type VerifiedLkgTrust,
} from "./store";
import {
  base64ToBytes,
  decodeStrictUtf8,
  verifyManifestWithRust,
  verifyModuleRawBytes,
} from "./verify";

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

function mergeVerifiedCommunityWithCachedImages(
  rawJson: unknown,
  cachedData: unknown,
): CommunityFeed | null {
  const parsed = parseCommunityFeed(rawJson);
  if (!parsed) return null;
  const cachedImages = new Map<string, string>();
  if (isStoredCommunityFeed(cachedData)) {
    for (const ch of cachedData.channels) {
      if (ch.image?.startsWith("data:image/")) {
        cachedImages.set(ch.id, ch.image);
      }
    }
  }
  const bundled = new Map(BUNDLED_COMMUNITY_FEED.channels.map((ch) => [ch.id, ch.image]));
  return {
    updatedAt: parsed.updatedAt,
    groupsPageUrl: parsed.groupsPageUrl,
    channels: parsed.channels.map(({ imageUrl: _imageUrl, ...channel }) => ({
      ...channel,
      image:
        cachedImages.get(channel.id) ??
        (bundled.get(channel.id)?.startsWith("data:image/") ? bundled.get(channel.id) : undefined),
    })),
  };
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

function validateParsedModuleSync(
  name: RemoteConfigModuleName,
  raw: unknown,
  verified: boolean,
  cachedData?: unknown,
): unknown | null {
  switch (name) {
    case "providers": {
      // Strictly require schemaVersion === 2; reject unsupported future/legacy schemas.
      const v2 = RemoteProvidersV2Schema.safeParse(raw);
      if (!v2.success) return null;
      return normalizeRemoteProviderCatalogPayload(v2.data, {
        allowNewRemoteProviders: verified,
      })
        ? v2.data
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
      return mergeVerifiedCommunityWithCachedImages(raw, cachedData);
    }
  }
}

async function parseAndValidateModulePayload(
  name: RemoteConfigModuleName,
  raw: unknown,
  verified: boolean,
): Promise<unknown | null> {
  if (name === "community") {
    return await resolveCommunityPayloadForCache(raw);
  }
  return validateParsedModuleSync(name, raw, verified);
}

/**
 * Re-verifies a single cached module entry's raw wire bytes against a manifest module digest
 * and strictly re-parses it from those verified bytes (never trusting `cached.data` directly).
 */
async function reverifyCachedModuleBytes(
  name: RemoteConfigModuleName,
  cachedMod: CachedRemoteModuleEntry | undefined,
  modMeta: RemoteConfigManifest["modules"][RemoteConfigModuleName],
  manifestVerified: boolean,
): Promise<{ data: unknown; rawBase64: string } | null> {
  if (
    !cachedMod ||
    cachedMod.sha256 !== modMeta.sha256 ||
    cachedMod.bytes !== modMeta.bytes ||
    typeof cachedMod.rawBase64 !== "string" ||
    cachedMod.rawBase64.length === 0
  ) {
    return null;
  }
  try {
    const rawBytes = base64ToBytes(cachedMod.rawBase64);
    const check = await verifyModuleRawBytes(rawBytes, modMeta);
    if (!check.ok) return null;
    const rawJson = JSON.parse(decodeStrictUtf8(rawBytes));
    const validated = validateParsedModuleSync(name, rawJson, manifestVerified, cachedMod.data);
    if (validated === null) return null;
    return { data: validated, rawBase64: cachedMod.rawBase64 };
  } catch {
    return null;
  }
}

/**
 * Cryptographically re-verifies a cached LKG snapshot against:
 * 1. Expected `(channel, manifestUrl)`
 * 2. Rust Ed25519 signature verification over `lkg.manifest`
 * 3. Exact wire byte length + SHA-256 + strict schema parse for EVERY module's `rawBase64`
 *
 * Returns Tier 1 trust ONLY if all checks succeed; otherwise returns `UNVERIFIED_LKG_TRUST`
 * so Tier 1 cleanly fails closed (stripping new remote providers, revoking telemetry IDs,
 * and suppressing critical banners & `apply_preset`).
 */
export async function verifyLkgCacheTrust(
  lkg: RemoteConfigLkgCache | null,
  expectedChannel: RemoteConfigChannel,
  expectedManifestUrl: string,
): Promise<VerifiedLkgTrust> {
  if (!lkg || !expectedManifestUrl) return UNVERIFIED_LKG_TRUST;
  if (lkg.channel !== expectedChannel || lkg.manifestUrl !== expectedManifestUrl || !lkg.manifest) {
    return UNVERIFIED_LKG_TRUST;
  }

  const parsedManifest = RemoteConfigManifestSchema.safeParse(lkg.manifest);
  if (!parsedManifest.success) return UNVERIFIED_LKG_TRUST;
  const manifest = parsedManifest.data;
  if (manifest.channel !== expectedChannel || manifest.minClientSchemaVersion > 1) {
    return UNVERIFIED_LKG_TRUST;
  }

  const verification = await verifyManifestWithRust(manifest);
  if (verification.action !== "accept" || !verification.verified) {
    return UNVERIFIED_LKG_TRUST;
  }

  const verifiedModules = new Set<RemoteConfigModuleName>();
  const verifiedData: Partial<Record<RemoteConfigModuleName, unknown>> = {};

  for (const name of REMOTE_CONFIG_MODULE_NAMES) {
    const reverified = await reverifyCachedModuleBytes(
      name,
      lkg.modules[name],
      manifest.modules[name],
      true,
    );
    if (!reverified) {
      return UNVERIFIED_LKG_TRUST;
    }
    verifiedModules.add(name);
    verifiedData[name] = reverified.data;
  }

  return {
    manifestVerified: true,
    verifiedModules,
    verifiedData,
  };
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
        // Re-verify manifest signature AND rehash every cached module's raw wire bytes
        // before granting Tier 1 trust on 304 (prevents localStorage tampering escalation).
        const trust = await verifyLkgCacheTrust(sameChannelLkg, channel, manifestUrl);
        const refreshedModules: Partial<Record<RemoteConfigModuleName, CachedRemoteModuleEntry>> = {};
        for (const name of REMOTE_CONFIG_MODULE_NAMES) {
          const mod = sameChannelLkg.modules[name];
          if (!mod) continue;
          const modVerified = trust.manifestVerified && trust.verifiedModules.has(name);
          refreshedModules[name] = {
            ...mod,
            verified: modVerified,
            ...(modVerified && trust.verifiedData && Object.hasOwn(trust.verifiedData, name)
              ? { data: trust.verifiedData[name] }
              : {}),
          };
        }
        const updatedLkg: RemoteConfigLkgCache = {
          ...sameChannelLkg,
          // If cached LKG claimed verification but failed re-verification, drop ETag so next poll recovers cleanly.
          etag:
            sameChannelLkg.manifestVerified && !trust.manifestVerified
              ? undefined
              : (manifestResponse.etag ?? sameChannelLkg.etag),
          fetchedAt: now,
          manifestVerified: trust.manifestVerified,
          modules: refreshedModules,
        };
        writeRemoteConfigLkgCache(updatedLkg);
        const hydrated = buildStateFromLkgCache(updatedLkg, trust);
        setRemoteConfigState({
          ...hydrated,
          refreshing: false,
          providerStatusMessage: options.force
            ? `服务商预设已是最新（${hydrated.providers.version}）`
            : hydrated.providerStatusMessage,
        });
        return {
          status: "not-modified",
          revision: updatedLkg.revision ?? null,
          verified: trust.manifestVerified,
        };
      }
      setRemoteConfigState((prev) => ({
        ...prev,
        refreshing: false,
        lastFetchedAt: now,
      }));
      return {
        status: "not-modified",
        revision: null,
        verified: false,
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

    // Fail-closed Ed25519 signature verification via Rust.
    // Rejects entire manifest (0 child fetches!) if bridge is unavailable, IPC fails,
    // signature is invalid/missing with configured key, or signature is present without a key.
    const verification = await verifyManifestWithRust(manifest);
    if (verification.action === "reject") {
      throw new Error(`manifest_signature_rejected:${verification.reason}`);
    }
    const manifestVerified = verification.verified;

    const nextModules: Partial<Record<RemoteConfigModuleName, CachedRemoteModuleEntry>> = {
      ...(sameChannelLkg?.modules ?? {}),
    };
    const fetchedModules: RemoteConfigModuleName[] = [];
    const verifiedModules = new Set<RemoteConfigModuleName>();
    const verifiedData: Partial<Record<RemoteConfigModuleName, unknown>> = {};
    let anyModuleFailed = false;
    let providersFailed = false;
    let providersUpdated = false;
    let providersRolledBack = false;

    for (const name of REMOTE_CONFIG_MODULE_NAMES) {
      const modMeta = manifest.modules[name];
      const cachedMod = sameChannelLkg?.modules[name];

      // Reuse unchanged module bytes ONLY after re-hashing cached wire bytes against manifest digest.
      const reverifiedCache = await reverifyCachedModuleBytes(
        name,
        cachedMod,
        modMeta,
        manifestVerified,
      );
      if (reverifiedCache) {
        nextModules[name] = {
          sha256: modMeta.sha256,
          version: modMeta.version,
          bytes: modMeta.bytes,
          rawBase64: reverifiedCache.rawBase64,
          verified: manifestVerified,
          data: reverifiedCache.data,
        };
        if (manifestVerified) {
          verifiedModules.add(name);
          verifiedData[name] = reverifiedCache.data;
        }
        continue;
      }

      const modUrl = buildModuleFetchUrl(manifestUrl, modMeta.path, modMeta.sha256);
      try {
        const modRes = await fetchExternalConditionalJSON<unknown>(modUrl, {
          maxBytes: REMOTE_CONFIG_SIZE_LIMITS[name],
          signal: options.signal,
          verifyRaw: async (rawBytes, rawSha256Hint) => {
            const check = await verifyModuleRawBytes(rawBytes, modMeta, rawSha256Hint);
            if (!check.ok) {
              throw new Error(`module_${name}_integrity_failed:${check.reason}`);
            }
          },
        });
        if (modRes.status !== 200) {
          anyModuleFailed = true;
          if (name === "providers") providersFailed = true;
          continue;
        }
        const validated = await parseAndValidateModulePayload(name, modRes.data, manifestVerified);
        if (validated === null) {
          anyModuleFailed = true;
          if (name === "providers") providersFailed = true;
          continue;
        }
        nextModules[name] = {
          sha256: modMeta.sha256,
          version: modMeta.version,
          bytes: modMeta.bytes,
          rawBase64: modRes.rawBase64,
          verified: manifestVerified,
          data: validated,
        };
        if (manifestVerified) {
          verifiedModules.add(name);
          verifiedData[name] = validated;
        }
        fetchedModules.push(name);
        if (name === "providers") {
          providersUpdated = true;
          const v2 = RemoteProvidersV2Schema.safeParse(validated);
          if (
            v2.success &&
            !isRemoteNotOlderThanBundled(v2.data.version, BUILTIN_PROVIDER_CATALOG_VERSION)
          ) {
            providersRolledBack = true;
          }
        }
      } catch {
        // Keep previous LKG or bundled baseline for the failed module (always downgraded to Tier 2).
        anyModuleFailed = true;
        if (name === "providers") providersFailed = true;
      }
    }

    // Strict P0-1 invariant: Tier 1 is ONLY activated when manifest signature passed AND
    // EVERY module in the manifest passed wire-byte verification + strict schema validation.
    const effectiveManifestVerified =
      manifestVerified &&
      !anyModuleFailed &&
      verifiedModules.size === REMOTE_CONFIG_MODULE_NAMES.length;

    for (const name of REMOTE_CONFIG_MODULE_NAMES) {
      if (nextModules[name]) {
        nextModules[name] = {
          ...nextModules[name]!,
          verified: effectiveManifestVerified,
        };
      }
    }

    const effectiveTrust: VerifiedLkgTrust = effectiveManifestVerified
      ? { manifestVerified: true, verifiedModules, verifiedData }
      : UNVERIFIED_LKG_TRUST;

    const nextLkg: RemoteConfigLkgCache = {
      schemaVersion: 1,
      channel,
      manifestUrl,
      // Only persist ETag when every module succeeded so a partial failure retries cleanly.
      etag: anyModuleFailed ? undefined : manifestResponse.etag,
      fetchedAt: now,
      revision: manifest.revision,
      manifest,
      manifestVerified: effectiveManifestVerified,
      modules: nextModules,
    };
    writeRemoteConfigLkgCache(nextLkg);

    const nextState = buildStateFromLkgCache(nextLkg, effectiveTrust);
    lastSuccessAt = now;
    lastFailed = anyModuleFailed;

    let providerStatusMessage = nextState.providerStatusMessage;
    if (options.force) {
      if (providersFailed) {
        providerStatusMessage = "远程服务商预设刷新失败，已保留当前可用预设";
      } else if (providersUpdated && providersRolledBack) {
        providerStatusMessage = `当前内置服务商预设已是更新版本（${nextState.providers.version}）`;
      } else if (providersUpdated) {
        providerStatusMessage = `服务商预设已更新到 ${nextState.providers.version}`;
      } else if (anyModuleFailed) {
        providerStatusMessage = "部分远程配置刷新失败，服务商预设保持当前版本";
      } else {
        providerStatusMessage = `服务商预设已是最新（${nextState.providers.version}）`;
      }
    }

    setRemoteConfigState({
      ...nextState,
      refreshing: false,
      lastError: anyModuleFailed ? "部分远程配置模块拉取失败，已保留可用缓存" : null,
      providerStatusMessage,
    });

    return {
      status: "updated",
      revision: manifest.revision,
      verified: effectiveManifestVerified,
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
 * Asynchronously re-verifies any cached LKG snapshot against Rust Ed25519 + module
 * wire-byte hashes and promotes Tier 1 only when fully verified (safe offline startup).
 */
export async function hydrateVerifiedRemoteConfigFromLkg(
  options?: { channel?: RemoteConfigChannel; manifestUrl?: string },
): Promise<boolean> {
  const { channel, url: manifestUrl } = resolveRemoteConfigManifestUrl(options);
  if (!manifestUrl) {
    setRemoteConfigState(buildBundledRemoteConfigState());
    return false;
  }
  const lkg = readRemoteConfigLkgCache();
  if (!lkg || lkg.channel !== channel || lkg.manifestUrl !== manifestUrl) {
    return false;
  }
  const trust = await verifyLkgCacheTrust(lkg, channel, manifestUrl);
  const nextState = buildStateFromLkgCache(lkg, trust);
  setRemoteConfigState((prev) => ({
    ...nextState,
    refreshing: prev.refreshing,
    lastError: prev.lastError,
    providerStatusMessage: prev.providerStatusMessage,
  }));
  return trust.manifestVerified;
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
      // Asynchronously verify cached LKG signature + module wire hashes so signed offline
      // restarts can activate Tier 1 without trusting raw localStorage booleans.
      void hydrateVerifiedRemoteConfigFromLkg();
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
