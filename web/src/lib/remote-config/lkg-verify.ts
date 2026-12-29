import {
  REMOTE_CONFIG_MODULE_NAMES,
  RemoteConfigManifestSchema,
  RemoteProvidersV2Schema,
  RemoteRecommendationsFeedSchema,
  type RemoteConfigManifest,
  type RemoteConfigModuleName,
} from "@hermes/protocol";
import { parseAboutConfig } from "@/lib/about-config";
import { parseAnnouncementsFeed } from "@/lib/announcements-feed";
import { parseChangelogFeed } from "@/lib/changelog-feed";
import {
  BUNDLED_COMMUNITY_FEED,
  parseCommunityFeed,
  type CommunityFeed,
} from "@/lib/community-feed";
import { normalizeRemoteProviderCatalogPayload } from "@/lib/provider-catalog";
import { downloadExternalImageFile } from "@/lib/transport";
import type { CachedRemoteModuleEntry, RemoteConfigLkgCache } from "./cache";
import type { RemoteConfigChannel } from "./identity";
import {
  isCachedModuleDataStructurallyValid,
  parseStoredCommunityFeed,
  UNVERIFIED_LKG_TRUST,
  type VerifiedLkgTrust,
} from "./store";
import {
  base64ToBytes,
  decodeStrictUtf8,
  verifyManifestWithRust,
  verifyModuleRawBytes,
} from "./verify";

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
  const validCached = parseStoredCommunityFeed(cachedData);
  if (validCached) {
    for (const ch of validCached.channels) {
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

export function validateParsedModuleSync(
  name: RemoteConfigModuleName,
  raw: unknown,
  verified: boolean,
  cachedData?: unknown,
): unknown | null {
  switch (name) {
    case "providers": {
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
    case "announcements":
      return parseAnnouncementsFeed(raw) ? raw : null;
    case "changelog":
      return parseChangelogFeed(raw) ? raw : null;
    case "about":
      return parseAboutConfig(raw) ? raw : null;
    case "community":
      return mergeVerifiedCommunityWithCachedImages(raw, cachedData);
  }
}

export async function parseAndValidateModulePayload(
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
export async function reverifyCachedModuleBytes(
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
 * Re-verifies a carried-over module from a previous manifest revision (e.g. preserved
 * after a newer manifest hit 503 on this module) against its OWN recorded wire digest
 * `(verifiedSha256 ?? sha256, verifiedBytes ?? bytes)` for Tier 2 read-only fallback ONLY.
 * NEVER grants Tier 1 and NEVER trusts `cached.data` without matching `rawBase64`!
 */
export async function reverifyCarriedOverModuleBytes(
  name: RemoteConfigModuleName,
  cachedMod: CachedRemoteModuleEntry | undefined,
): Promise<{
  data: unknown;
  rawBase64: string;
  verifiedSha256: string;
  verifiedBytes: number;
} | null> {
  if (!cachedMod || typeof cachedMod.rawBase64 !== "string" || cachedMod.rawBase64.length === 0) {
    return null;
  }
  const ownSha = cachedMod.verifiedSha256 ?? cachedMod.sha256;
  const ownBytes = cachedMod.verifiedBytes ?? cachedMod.bytes;
  if (!ownSha || !Number.isFinite(ownBytes) || ownBytes <= 0) {
    return null;
  }
  try {
    const rawBytes = base64ToBytes(cachedMod.rawBase64);
    const check = await verifyModuleRawBytes(rawBytes, { sha256: ownSha, bytes: ownBytes });
    if (!check.ok) return null;
    const rawJson = JSON.parse(decodeStrictUtf8(rawBytes));
    // Carried-over modules are ALWAYS parsed as Tier 2 (`verified = false`).
    const validated = validateParsedModuleSync(name, rawJson, false, cachedMod.data);
    if (validated === null) return null;
    return {
      data: validated,
      rawBase64: cachedMod.rawBase64,
      verifiedSha256: ownSha,
      verifiedBytes: ownBytes,
    };
  } catch {
    return null;
  }
}

export interface EvaluatedLkgCache {
  trust: VerifiedLkgTrust;
  sanitizedLkg: RemoteConfigLkgCache;
  dropEtag: boolean;
  mutatedCache: boolean;
}

/**
 * Re-verifies and sanitizes a cached LKG snapshot across BOTH signed (Tier 1) and
 * unsigned (Tier 2) manifests:
 * - If manifest signature verification is REJECTED (or manifest schema/channel/URL is
 *   invalid), drops ALL unverified module entries (`modules: {}`) and clears ETag so
 *   tampered `localStorage` data can NEVER be displayed or persisted (R3 P1-3).
 * - Otherwise, re-parses EVERY module strictly from its digest-verified `rawBase64`:
 *   - Modules matching the current manifest's `(sha256, bytes)` contribute toward Tier 1
 *     (Tier 1 activates ONLY when `manifestVerified === true` AND all 6 modules match).
 *   - Modules carried over from an earlier revision after a partial 503 failure are
 *     verified against their own recorded `(verifiedSha256, verifiedBytes)` and preserved
 *     as Tier 2 read-only offline fallback (overall trust still downgrades to Tier 2 and
 *     ETag stays cleared for clean retry) (R3 P1-2).
 *   - Any module with missing/mismatched `rawBase64` or invalid schema is dropped.
 */
export async function evaluateLkgCacheForSync(
  lkg: RemoteConfigLkgCache,
  expectedChannel: RemoteConfigChannel,
  expectedManifestUrl: string,
): Promise<EvaluatedLkgCache> {
  const invalidResult = (): EvaluatedLkgCache => ({
    trust: UNVERIFIED_LKG_TRUST,
    sanitizedLkg: {
      ...lkg,
      etag: undefined,
      manifestVerified: false,
      modules: {},
    },
    dropEtag: true,
    mutatedCache: true,
  });

  if (lkg.channel !== expectedChannel || lkg.manifestUrl !== expectedManifestUrl || !lkg.manifest) {
    return invalidResult();
  }
  const parsedManifest = RemoteConfigManifestSchema.safeParse(lkg.manifest);
  if (!parsedManifest.success) return invalidResult();
  const manifest = parsedManifest.data;
  if (manifest.channel !== expectedChannel || manifest.minClientSchemaVersion > 1) {
    return invalidResult();
  }

  const verification = await verifyManifestWithRust(manifest);
  if (verification.action === "reject") {
    return invalidResult();
  }

  const manifestVerified = verification.verified;
  const refreshedModules: Partial<Record<RemoteConfigModuleName, CachedRemoteModuleEntry>> = {};
  const verifiedModules = new Set<RemoteConfigModuleName>();
  const verifiedData: Partial<Record<RemoteConfigModuleName, unknown>> = {};
  let anyModuleFailedCurrentManifest = false;
  let anyModuleDroppedOrHealed = false;
  let anyCorruptDataDetected = false;

  for (const name of REMOTE_CONFIG_MODULE_NAMES) {
    const modMeta = manifest.modules[name];
    const cachedMod = lkg.modules[name];
    const dataWasValid = cachedMod ? isCachedModuleDataStructurallyValid(name, cachedMod.data) : false;
    if (cachedMod && !dataWasValid) {
      anyCorruptDataDetected = true;
    }

    const reverified = await reverifyCachedModuleBytes(name, cachedMod, modMeta, manifestVerified);
    if (reverified) {
      refreshedModules[name] = {
        sha256: modMeta.sha256,
        version: modMeta.version,
        bytes: modMeta.bytes,
        rawBase64: reverified.rawBase64,
        verifiedSha256: modMeta.sha256,
        verifiedBytes: modMeta.bytes,
        sourceManifestRevision: manifest.revision,
        verified: false,
        data: reverified.data,
      };
      verifiedModules.add(name);
      verifiedData[name] = reverified.data;
      continue;
    }

    anyModuleFailedCurrentManifest = true;

    // R3 P1-2: Check if this entry is a valid carried-over offline fallback module from a
    // prior revision (different digest from current manifest after a partial 503 failure).
    const ownSha = cachedMod?.verifiedSha256 ?? cachedMod?.sha256;
    const ownBytes = cachedMod?.verifiedBytes ?? cachedMod?.bytes;
    const isCarriedOverFromPriorDigest = Boolean(
      cachedMod &&
        ownSha &&
        typeof ownBytes === "number" &&
        (ownSha !== modMeta.sha256 || ownBytes !== modMeta.bytes),
    );
    if (isCarriedOverFromPriorDigest) {
      const carriedOver = await reverifyCarriedOverModuleBytes(name, cachedMod);
      if (carriedOver) {
        refreshedModules[name] = {
          sha256: carriedOver.verifiedSha256,
          version: cachedMod!.version,
          bytes: carriedOver.verifiedBytes,
          rawBase64: carriedOver.rawBase64,
          verifiedSha256: carriedOver.verifiedSha256,
          verifiedBytes: carriedOver.verifiedBytes,
          ...(cachedMod!.sourceManifestRevision
            ? { sourceManifestRevision: cachedMod!.sourceManifestRevision }
            : {}),
          verified: false,
          data: carriedOver.data,
        };
        if (!dataWasValid) anyModuleDroppedOrHealed = true;
        continue;
      }
    }

    // Missing/tampered rawBase64 or invalid schema -> drop module entry completely.
    anyModuleDroppedOrHealed = true;
  }

  const effectiveVerified =
    manifestVerified &&
    !anyModuleFailedCurrentManifest &&
    verifiedModules.size === REMOTE_CONFIG_MODULE_NAMES.length;

  for (const name of REMOTE_CONFIG_MODULE_NAMES) {
    if (refreshedModules[name]) {
      refreshedModules[name] = { ...refreshedModules[name]!, verified: effectiveVerified };
    }
  }

  const dropEtag =
    anyModuleFailedCurrentManifest ||
    anyCorruptDataDetected ||
    anyModuleDroppedOrHealed ||
    (lkg.manifestVerified && !effectiveVerified);

  const trust: VerifiedLkgTrust = effectiveVerified
    ? { manifestVerified: true, verifiedModules, verifiedData }
    : UNVERIFIED_LKG_TRUST;

  return {
    trust,
    sanitizedLkg: {
      ...lkg,
      etag: dropEtag ? undefined : lkg.etag,
      manifestVerified: effectiveVerified,
      modules: refreshedModules,
    },
    dropEtag,
    mutatedCache:
      dropEtag ||
      anyCorruptDataDetected ||
      anyModuleDroppedOrHealed ||
      (lkg.manifestVerified && !effectiveVerified),
  };
}
