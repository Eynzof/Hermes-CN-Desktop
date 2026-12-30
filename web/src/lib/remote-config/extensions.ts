import {
  REMOTE_CONFIG_EXTENSION_LIMITS,
  REMOTE_CONFIG_EXTENSION_NAMES,
  RemoteConfigExtensionsManifestSchema,
  RemoteErrorHintsSchema,
  RemoteMcpDirectorySchema,
  type RemoteConfigExtensionName,
  type RemoteConfigExtensionsManifest,
} from "@hermes/protocol";
import { fetchExternalConditionalJSON } from "@/lib/transport";
import {
  clearMatchingExtensionsEtag,
  compareVersionStamps,
  matchesStoredExtensions,
  readExtensionsLkg,
  writeExtensionsLkg,
  type ExtensionsLkg,
} from "./cache";
import { isCommunityFeaturesEnabled, type RemoteConfigManifestScope } from "./identity";
import {
  fetchModuleWithMirrorFallback,
  resolveAttemptTimeoutMs,
  withMirrorAttemptSignal,
} from "./mirror-fetch";
import {
  getRemoteConfigGeneration,
  getRemoteConfigState,
  getVerifiedRevisionFloor,
  recordVerifiedRevisionFloor,
  scopeFloorKey,
  setRemoteConfigState,
  type VerifiedRemoteConfigExtensions,
} from "./store";
import {
  base64ToBytes,
  decodeStrictUtf8,
  verifyExtensionsManifestWithRust,
  verifyModuleRawBytes,
} from "./verify";

interface ExtensionSyncOptions {
  cacheOnly?: boolean;
  force?: boolean;
  mirrorTimeoutMs?: number;
  signal?: AbortSignal;
  isReset: () => boolean;
}

function extensionUrls({ urls, channel }: RemoteConfigManifestScope): string[] {
  const path = channel === "canary" ? "/config/v1/extensions.canary.json" : "/config/v1/extensions.json";
  return [...new Set(urls.map((url) => new URL(path, url).href))];
}

// Only these two local decoders can cause a module fetch. Unknown names are
// still included in the signed payload and never interpreted as URLs here.
async function prepareExtensions(
  snapshot: ExtensionsLkg,
  mirrors: readonly string[],
  options: ExtensionSyncOptions,
  stale: () => boolean,
): Promise<VerifiedRemoteConfigExtensions | null> {
  const { manifest, modules, scopeKey } = snapshot;
  async function load<T>(
    name: RemoteConfigExtensionName,
    schema: { safeParse(raw: unknown): { success: false } | { success: true; data: T } },
  ): Promise<T | null> {
    const meta = manifest.modules[name];
    if (!meta) return null;
    const parse = (raw: unknown) => {
      const result = schema.safeParse(raw);
      return result.success ? result.data : null;
    };
    const raw = modules[name];
    if (typeof raw === "string" && raw.length === 4 * Math.ceil(meta.bytes / 3)) {
      try {
        const bytes = base64ToBytes(raw);
        const check = await verifyModuleRawBytes(bytes, meta);
        if (stale()) return null;
        if (check.ok) return parse(JSON.parse(decodeStrictUtf8(bytes)));
      } catch {
        // Only a fresh, hash-checked copy may repair corrupt cache bytes.
      }
    }
    if (stale() || options.cacheOnly) return null;
    const fetched = await fetchModuleWithMirrorFallback({
      name,
      modMeta: meta,
      maxBytes: REMOTE_CONFIG_EXTENSION_LIMITS[name],
      parse,
      manifestMirrorOrder: mirrors,
      signal: options.signal,
      isReset: stale,
      mirrorTimeoutMs: options.mirrorTimeoutMs,
    });
    if (stale() || fetched.status !== "ok") return null;
    modules[name] = fetched.rawBase64;
    return fetched.data;
  }

  const mcpDirectory = await load("mcp-directory", RemoteMcpDirectorySchema);
  if (stale() || (manifest.modules["mcp-directory"] && !mcpDirectory)) return null;
  const errorHints = await load("error-hints", RemoteErrorHintsSchema);
  if (stale() || (manifest.modules["error-hints"] && !errorHints)) return null;
  return { verified: true, scopeKey, revision: manifest.revision, mcpDirectory, errorHints };
}

/** Optional signed stream. It never writes the core LKG, floor, or refresh status. */
export async function syncExtensions(
  scope: RemoteConfigManifestScope,
  options: ExtensionSyncOptions,
): Promise<void> {
  if (!scope.urls.length || typeof window === "undefined" ||
      typeof window.hermesDesktop?.verifyRemoteConfigExtensionsManifest !== "function") return;
  const { channel } = scope;
  const urls = extensionUrls(scope);
  const scopeKey = scopeFloorKey(channel, scope.urls);
  // A distinct namespace prevents even explicit core URL overrides from sharing a floor.
  const floorKey = `extensions:${scopeKey}`;
  // With no core LKG, extensions can still have a previous channel of their own.
  const current = getRemoteConfigState();
  if (!current.scopeKey && current.extensions && current.extensions.scopeKey !== scopeKey &&
      !options.isReset() && !options.signal?.aborted) {
    setRemoteConfigState({ ...current, extensions: null });
  }
  const generation = getRemoteConfigGeneration();
  const stale = () => {
    const state = getRemoteConfigState();
    return options.isReset() || !!options.signal?.aborted || !isCommunityFeaturesEnabled() ||
      (!!options.cacheOnly && generation !== getRemoteConfigGeneration()) ||
      (!!state.scopeKey && state.scopeKey !== scopeKey);
  };
  const belowFloor = (revision: string) =>
    compareVersionStamps(revision, getVerifiedRevisionFloor(channel, floorKey)) < 0;
  const verify = async (raw: unknown): Promise<RemoteConfigExtensionsManifest | null> => {
    const parsed = RemoteConfigExtensionsManifestSchema.safeParse(raw);
    if (!parsed.success || parsed.data.channel !== channel) return null;
    const valid = await verifyExtensionsManifestWithRust(parsed.data);
    if (stale() || !valid || belowFloor(parsed.data.revision)) return null;
    recordVerifiedRevisionFloor(channel, floorKey, parsed.data.revision);
    return parsed.data;
  };
  if (stale()) return;

  const disk = readExtensionsLkg(channel);
  const cached = disk?.scopeKey === scopeKey && urls.includes(disk.manifestUrl) ? disk : null;
  const stillOnDisk = () => cached && matchesStoredExtensions(channel, cached);
  let restored: VerifiedRemoteConfigExtensions | null = null;
  if (cached) {
    const manifest = await verify(cached.manifest);
    if (stale()) return;
    if (manifest) {
      restored = await prepareExtensions(
        { ...cached, manifest }, [], { ...options, cacheOnly: true }, stale,
      );
      if (stale()) return;
    }
    if (!restored || belowFloor(restored.revision)) {
      clearMatchingExtensionsEtag(channel, cached);
      restored = null;
    }
  }
  if (options.cacheOnly) {
    if (restored && stillOnDisk() && !stale()) {
      setRemoteConfigState({ ...getRemoteConfigState(), extensions: restored });
    }
    return;
  }

  for (const [index, url] of urls.entries()) {
    if (stale()) return;
    const timeout = resolveAttemptTimeoutMs(options.mirrorTimeoutMs, index < urls.length - 1);
    const request = (etag?: string) => withMirrorAttemptSignal(options.signal, timeout, url,
      (signal) => fetchExternalConditionalJSON<unknown>(url, {
        etag, signal, maxBytes: REMOTE_CONFIG_EXTENSION_LIMITS.manifest,
      }),
    );
    const etag = !options.force && cached?.manifestUrl === url && restored &&
      !belowFloor(restored.revision) && stillOnDisk() ? cached.etag : undefined;
    try {
      let response = await request(etag);
      if (stale()) return;
      if (response.status === 304) {
        if (etag && restored && cached && stillOnDisk() && !belowFloor(restored.revision)) {
          writeExtensionsLkg(channel, { ...cached, etag: response.etag ?? etag });
          setRemoteConfigState({ ...getRemoteConfigState(), extensions: restored });
          return;
        }
        if (cached?.manifestUrl !== url) continue;
        clearMatchingExtensionsEtag(channel, cached);
        response = await request();
        if (stale()) return;
        if (response.status === 304) continue;
      }
      const manifest = await verify(response.data);
      if (stale()) return;
      if (!manifest) continue;
      const next: ExtensionsLkg = {
        schemaVersion: 1, scopeKey, manifestUrl: url, manifest,
        etag: response.etag === etag && manifest.revision !== restored?.revision
          ? undefined : response.etag,
        modules: {},
      };
      for (const name of REMOTE_CONFIG_EXTENSION_NAMES) {
        if (manifest.modules[name] && cached?.modules[name]) next.modules[name] = cached.modules[name];
      }
      const ordered = [url, ...urls.filter((other) => other !== url)];
      const snapshot = await prepareExtensions(next, ordered, options, stale);
      if (stale()) return;
      if (!snapshot || belowFloor(manifest.revision)) {
        if (cached && restored && belowFloor(restored.revision)) clearMatchingExtensionsEtag(channel, cached);
        continue;
      }
      writeExtensionsLkg(channel, next);
      setRemoteConfigState({ ...getRemoteConfigState(), extensions: snapshot });
      return;
    } catch {
      // A missing pre-deploy manifest, a timeout or an invalid mirror cannot break core delivery.
    }
  }
}
