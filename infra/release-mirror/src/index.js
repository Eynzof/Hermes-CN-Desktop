const DESKTOP_REPOSITORY = "Eynzof/Hermes-CN-Desktop";
const CORE_REPOSITORY = "Eynzof/Hermes-CN-Core";
export const MAX_ASSET_BYTES = 480 * 1024 * 1024;
const VERSION_TTL = 30 * 24 * 60 * 60;
const LATEST_TTL = 5 * 60;
const REDIRECT_TTL = 5 * 60;
const CNB_PROBE_TIMEOUT_MS = 5000;
const CNB_NEGATIVE_TTL = 60;
const ASSET_NAME = /^[0-9A-Za-z][0-9A-Za-z._-]{0,254}$/;
const VERSION_TAG = /^(?:runtime-|ui-)?v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const SAFE_CNB_REPO = /^[0-9A-Za-z][0-9A-Za-z._-]*(?:\/[0-9A-Za-z][0-9A-Za-z._-]*)+$/;
const BINARY_ASSET_RE = /\.(?:zip|dmg|exe|msi|appimage|deb|rpm|tar\.gz|tgz|pkg|7z|nupkg)$/i;
const STAGING_FAULT_STATUSES = new Set([404, 429, 503]);

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "access-control-allow-origin": "*",
    },
  });
}

export function parseMirrorRoute(pathname) {
  const match = pathname.match(/^\/([^/]+)\/([^/]+)$/);
  if (!match) return null;
  let tag;
  let asset;
  try {
    tag = decodeURIComponent(match[1]);
    asset = decodeURIComponent(match[2]);
  } catch {
    return null;
  }
  if ((tag !== "latest" && !VERSION_TAG.test(tag)) || !ASSET_NAME.test(asset)) return null;
  if (match[1].includes("%2f") || match[1].includes("%2F") || match[2].includes("%")) return null;
  return { tag, asset, immutable: tag !== "latest" };
}

export function isBinaryAsset(asset) {
  return typeof asset === "string" && BINARY_ASSET_RE.test(asset);
}

export function githubAssetUrl(route) {
  const tag = route.tag === "latest" ? "latest/download" : `download/${route.tag}`;
  const repository = route.tag.startsWith("runtime-") ? CORE_REPOSITORY : DESKTOP_REPOSITORY;
  return `https://github.com/${repository}/releases/${tag}/${encodeURIComponent(route.asset)}`;
}

export function cnbAssetUrl(route, env) {
  if (env?.CNB_MIRROR_ENABLED !== "true") return null;
  if (!route?.immutable) return null;
  const repo = (
    route.tag.startsWith("runtime-") ? env.CNB_CORE_REPO : env.CNB_DESKTOP_REPO
  )?.trim();
  if (!repo || !SAFE_CNB_REPO.test(repo)) return null;
  const rawOrigin = (env.CNB_RELEASE_ORIGIN || "https://cnb.cool").trim().replace(/\/+$/, "");
  let origin;
  try {
    const parsed = new URL(rawOrigin);
    if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.pathname !== "/") {
      return null;
    }
    origin = parsed.origin;
  } catch {
    return null;
  }
  return `${origin}/${repo}/-/releases/download/${encodeURIComponent(route.tag)}/${encodeURIComponent(route.asset)}`;
}

function upstreamHeaders() {
  return new Headers({
    accept: "application/octet-stream",
    "user-agent": "Hermes-CN-Desktop-Cloudflare-Mirror/1",
  });
}

export function responseSize(headers) {
  const range = headers.get("content-range");
  const rangeMatch = range?.match(/\/([0-9]+)$/);
  if (rangeMatch) return Number(rangeMatch[1]);
  const length = headers.get("content-length");
  return length ? Number(length) : null;
}

export function stagingFaultResponse(env, route) {
  if (env?.ENVIRONMENT !== "staging") return null;
  const tag = env.STAGING_FAULT_TAG?.trim();
  const asset = env.STAGING_FAULT_ASSET?.trim();
  const status = Number(env.STAGING_FAULT_STATUS);
  if (!tag || route.tag !== tag || (asset && route.asset !== asset)) return null;
  if (!STAGING_FAULT_STATUSES.has(status)) return null;
  const response = json({ error: "staging mirror fault injection", status }, status);
  response.headers.set("x-hermes-staging-fault", String(status));
  return response;
}

function cnbRedirectResponse(targetUrl) {
  return new Response(null, {
    status: 302,
    headers: {
      location: targetUrl,
      "cache-control": `public, max-age=${REDIRECT_TTL}, s-maxage=${REDIRECT_TTL}`,
      "access-control-allow-origin": "*",
      "access-control-expose-headers": "Location, Content-Length, X-Mirror-Upstream",
      "x-content-type-options": "nosniff",
      "x-mirror-upstream": "cnb",
    },
  });
}

function isTrustedCnbFinalUrl(finalUrl, originHost) {
  if (!finalUrl) return true;
  try {
    const parsed = new URL(finalUrl);
    if (parsed.protocol !== "https:") return false;
    return parsed.hostname === originHost || parsed.hostname.endsWith(`.${originHost}`);
  } catch {
    return false;
  }
}

export async function probeCnbRedirect(route, env, ctx) {
  if (!isBinaryAsset(route.asset)) return null;
  const targetUrl = cnbAssetUrl(route, env);
  if (!targetUrl) return null;
  const originHost = new URL(targetUrl).hostname;
  const cache = typeof caches !== "undefined" ? caches.default : null;
  const probeCacheKey = cache
    ? new Request(`https://cnb-probe.hermesagent.invalid/?u=${encodeURIComponent(targetUrl)}`, { method: "GET" })
    : null;
  if (cache && probeCacheKey) {
    try {
      const cached = await cache.match(probeCacheKey);
      if (cached) {
        return cached.status === 200 ? cnbRedirectResponse(targetUrl) : null;
      }
    } catch {
      // Fall through to live probe if edge Cache API is unavailable.
    }
  }
  try {
    // From Cloudflare Workers, HEAD subrequests to cnb.cool are redirected to
    // asset.cnb.cool where HEAD returns 404 even for existing objects. Probe
    // with a 1-byte Range GET (without cf.cacheEverything so CF never pulls the
    // full archive), then cancel the body immediately.
    const headers = upstreamHeaders();
    headers.set("range", "bytes=0-0");
    const probe = await fetch(targetUrl, {
      method: "GET",
      headers,
      redirect: "follow",
      signal: AbortSignal.timeout(CNB_PROBE_TIMEOUT_MS),
    });
    probe.body?.cancel?.();
    if (probe.status === 404) {
      if (cache && probeCacheKey) {
        const miss = new Response(null, {
          status: 404,
          headers: { "cache-control": `public, max-age=${CNB_NEGATIVE_TTL}` },
        });
        ctx?.waitUntil?.(cache.put(probeCacheKey, miss).catch(() => {}));
      }
      return null;
    }
    if (probe.status !== 206 && probe.status !== 200) return null;
    if (!isTrustedCnbFinalUrl(probe.url, originHost)) return null;
    const size = responseSize(probe.headers);
    if (!Number.isFinite(size) || size <= 0 || size > MAX_ASSET_BYTES) return null;
    if (cache && probeCacheKey) {
      const hit = new Response(null, {
        status: 200,
        headers: { "cache-control": `public, max-age=${REDIRECT_TTL}` },
      });
      ctx?.waitUntil?.(cache.put(probeCacheKey, hit).catch(() => {}));
    }
    return cnbRedirectResponse(targetUrl);
  } catch {
    return null;
  }
}

function mirroredResponse(upstream, route, { cnbFallback = false } = {}) {
  const headers = new Headers(upstream.headers);
  const ttl = route.immutable ? VERSION_TTL : LATEST_TTL;
  if (upstream.ok) {
    if (cnbFallback && route.immutable) {
      // When CNB is enabled for a binary asset but misses (e.g. sync pending),
      // avoid locking Cloudflare edge cache onto GitHub for 30 days so the PoP
      // switches to CNB 302 within REDIRECT_TTL once backfill completes.
      headers.set("cache-control", `public, max-age=60, s-maxage=${REDIRECT_TTL}`);
    } else {
      headers.set(
        "cache-control",
        route.immutable
          ? `public, max-age=${ttl}, s-maxage=${ttl}, immutable`
          : `public, max-age=60, s-maxage=${ttl}`,
      );
    }
  } else if (upstream.status === 404) {
    headers.set("cache-control", "public, max-age=0, s-maxage=60");
  } else {
    headers.set("cache-control", "no-store");
  }
  headers.set("access-control-allow-origin", "*");
  headers.set("access-control-expose-headers", "Content-Length, Content-Range, ETag, Accept-Ranges, CF-Cache-Status, X-Mirror-Upstream");
  headers.set("accept-ranges", "bytes");
  headers.set("x-content-type-options", "nosniff");
  headers.set("x-mirror-upstream", "github");
  headers.delete("set-cookie");
  return new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers,
  });
}

function originFetch(route, method) {
  const ttl = route.immutable ? VERSION_TTL : LATEST_TTL;
  return fetch(githubAssetUrl(route), {
    method,
    // Workers Caching strips an inbound Range header, asks this Worker for a
    // complete 200 response, then serves the requested slice as a cacheable
    // 206. Never ask GitHub for a partial object here.
    headers: upstreamHeaders(),
    redirect: "follow",
    cf: {
      cacheEverything: true,
      cacheTtl: ttl,
      cacheTtlByStatus: {
        "200-299": ttl,
        "404": 60,
        "500-599": 0,
      },
    },
  });
}

function enforceSize(upstream) {
  const size = responseSize(upstream.headers);
  if (!Number.isFinite(size)) {
    return json({ error: "GitHub asset has no trustworthy content length" }, 502);
  }
  if (Number.isFinite(size) && size > MAX_ASSET_BYTES) {
    upstream.body?.cancel();
    return json({ error: "asset exceeds 480 MiB updater gate" }, 413);
  }
  return null;
}

async function proxyAsset(request, route, options = {}) {
  if (request.method === "HEAD") {
    const upstream = await originFetch(route, "HEAD");
    if (upstream.ok) {
      const rejected = enforceSize(upstream);
      if (rejected) return rejected;
    }
    return mirroredResponse(upstream, route, options);
  }

  // Gate the final GitHub object before streaming it. Workers Caching invokes
  // this path only on a miss; cached objects bypass the Worker entirely.
  const head = await originFetch(route, "HEAD");
  if (!head.ok) return mirroredResponse(head, route, options);
  const rejected = enforceSize(head);
  if (rejected) return rejected;

  const upstream = await originFetch(route, "GET");
  if (upstream.ok) {
    const downloadRejected = enforceSize(upstream);
    if (downloadRejected) return downloadRejected;
  }
  return mirroredResponse(upstream, route, options);
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/health") {
      return json({
        ok: true,
        environment: env.ENVIRONMENT,
        service: "hermes-desktop-release-mirror",
        upstream: "github-release",
        cnbMirrorEnabled: env?.CNB_MIRROR_ENABLED === "true",
        storage: "none",
      });
    }
    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: {
          "access-control-allow-origin": "*",
          "access-control-allow-methods": "GET, HEAD, OPTIONS",
          "access-control-allow-headers": "Range, If-None-Match, If-Modified-Since",
          "access-control-max-age": "86400",
        },
      });
    }
    if (!new Set(["GET", "HEAD"]).has(request.method)) return json({ error: "not found" }, 404);
    const route = parseMirrorRoute(url.pathname);
    if (!route) return json({ error: "not found" }, 404);
    if (request.headers.has("authorization") || request.headers.has("cookie")) {
      return json({ error: "download mirror does not accept credentials" }, 400);
    }
    const fault = stagingFaultResponse(env, route);
    if (fault) return fault;
    const cnbEligible =
      url.searchParams.get("upstream") !== "github" &&
      isBinaryAsset(route.asset) &&
      cnbAssetUrl(route, env) !== null;
    if (cnbEligible) {
      const cnbRedirect = await probeCnbRedirect(route, env, ctx);
      if (cnbRedirect) return cnbRedirect;
    }
    return proxyAsset(request, route, { cnbFallback: cnbEligible });
  },
};
