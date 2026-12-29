// Official announcements static feed consumer (`announcements.json`).
//
// - Routes through `fetchExternalProbe` (`window.hermesDesktop.externalRequest`)
//   so Tauri strict CSP is respected with zero Rust changes.
// - Supports `If-None-Match` / `304 Not Modified` conditional caching with zero
//   user telemetry.
// - Performs strictly local SemVer / platform / channel / expiry filtering and
//   sanitizes all external URLs (`https://` only) and text (zero HTML injection).

import { sanitizeHttpsUrl } from "./about-config";
import { getRemoteConfigIdentity } from "./remote-config/identity";
import { detectHostOS } from "./runtime";
import { fetchExternalProbe } from "./transport";

export const DEFAULT_ANNOUNCEMENTS_FEED_URL =
  "https://desktop.hermesagent.org.cn/announcements.json";
export const ANNOUNCEMENTS_CACHE_STORAGE_KEY = "hermes.announcements-cache.v1";
export const ANNOUNCEMENTS_STATE_STORAGE_KEY = "hermes.announcements-state.v1";

const MAX_PAYLOAD_BYTES = 64 * 1024;
const MAX_ITEMS = 20;
const MAX_HIGHLIGHTS = 5;
const ID_PATTERN = /^[a-z0-9][a-z0-9._-]{2,63}$/;
const HTML_TAG_STRIP = /<[^>]*>/g;

const SAFE_ROUTE_TARGETS: ReadonlySet<string> = new Set([
  "/updates",
  "/changelog",
  "/models",
  "/settings",
  "/notifications",
  "/background",
  "/common",
  "/about",
  "/kernel",
  "/security",
  "/health",
  "/logs",
  "/debug",
  "/voice",
  "/web",
  "/mcp",
  "/skills",
]);

const VALID_PLATFORMS: ReadonlySet<string> = new Set([
  "darwin",
  "win32",
  "linux",
  "darwin-arm64",
  "darwin-x64",
  "win32-x64",
  "linux-x64",
]);

const VALID_CHANNELS: ReadonlySet<string> = new Set([
  "stable",
  "canary",
  "beta",
  "prototype",
]);

export type AnnouncementSeverity = "critical" | "warning" | "info";
export type AnnouncementCategory = "security" | "bugfix" | "release" | "notice";

export interface AnnouncementAction {
  type: "route" | "external";
  label: string;
  target: string;
}

export interface OfficialAnnouncement {
  id: string;
  revision: number;
  severity: AnnouncementSeverity;
  category: AnnouncementCategory;
  pinned: boolean;
  title: string;
  summary: string;
  highlights?: string[];
  minAppVersion?: string;
  maxAppVersion?: string;
  minCoreVersion?: string;
  maxCoreVersion?: string;
  platforms?: string[];
  channels?: string[];
  action?: AnnouncementAction;
  publishedAt: string;
  expiresAt?: string;
}

export interface AnnouncementsFeed {
  schemaVersion: 1;
  updatedAt?: string;
  items: OfficialAnnouncement[];
}

export interface CachedAnnouncementsFeed {
  feed: AnnouncementsFeed;
  etag?: string;
  fetchedAt: number;
}

export interface AnnouncementReadState {
  /** Maps announcement id -> highest read revision. */
  readIds: Record<string, number>;
  /** Maps critical announcement id -> highest dismissed banner revision. */
  dismissedBanners: Record<string, number>;
}

export interface AnnouncementClientContext {
  appVersion?: string | null;
  coreVersion?: string | null;
  platform?: string | null;
  channel?: string | null;
  now?: number;
}

export type ConditionalFetchResult =
  | { status: "updated"; feed: AnnouncementsFeed; etag?: string; fetchedAt: number }
  | { status: "not-modified"; feed: AnnouncementsFeed; etag?: string; fetchedAt: number }
  | { status: "error"; reason: string; feed: AnnouncementsFeed; etag?: string; fetchedAt: number };

export const EMPTY_ANNOUNCEMENTS_FEED: AnnouncementsFeed = {
  schemaVersion: 1,
  items: [],
};

const EMPTY_READ_STATE: AnnouncementReadState = {
  readIds: {},
  dismissedBanners: {},
};

export const ANNOUNCEMENT_SEVERITY_LABELS: Record<AnnouncementSeverity, string> = {
  critical: "紧急通知",
  warning: "重要提醒",
  info: "官方公告",
};

export const ANNOUNCEMENT_CATEGORY_LABELS: Record<AnnouncementCategory, string> = {
  security: "安全修复",
  bugfix: "紧急修复",
  release: "版本简报",
  notice: "官方公告",
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sanitizePlainText(value: unknown, max: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const cleaned = value
    .replace(HTML_TAG_STRIP, "")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return undefined;
  return cleaned.slice(0, max);
}

function parseIsoTimestamp(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed || Number.isNaN(Date.parse(trimmed))) return undefined;
  return trimmed;
}

/**
 * Derive the announcements feed URL from `__DESKTOP_IDENTITY__` without editing
 * `scripts/app-identity.mjs`. Returns `""` for white-label builds that explicitly
 * clear all official site URLs.
 */
export function resolveAnnouncementsFeedUrl(
  identity?: Partial<{
    releaseManifestUrl: string;
    changelogUrl: string;
    aboutUrl: string;
    communityFeaturesEnabled: boolean;
  }>,
): string {
  if (identity) {
    if (identity.communityFeaturesEnabled === false) return "";
  } else if (!getRemoteConfigIdentity().communityFeaturesEnabled) {
    return "";
  }

  const source =
    identity ??
    (typeof __DESKTOP_IDENTITY__ !== "undefined" ? __DESKTOP_IDENTITY__ : undefined);

  if (source) {
    const candidates = [source.releaseManifestUrl, source.changelogUrl, source.aboutUrl];
    const hasExplicitKeys = candidates.some((v) => v !== undefined);
    for (const raw of candidates) {
      const safe = sanitizeHttpsUrl(raw);
      if (!safe) continue;
      try {
        return `${new URL(safe).origin}/announcements.json`;
      } catch {
        // try next candidate
      }
    }
    if (hasExplicitKeys) return "";
  }

  return DEFAULT_ANNOUNCEMENTS_FEED_URL;
}

interface ParsedSemVer {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
}

export function parseSemVer(raw: unknown): ParsedSemVer | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim().replace(/^(?:runtime-)?[vV]?/, "");
  const withoutBuild = trimmed.split("+")[0] ?? "";
  const match = withoutBuild.match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split(".").filter(Boolean) : [],
  };
}

/**
 * SemVer comparator supporting standard releases and CN suffixes (`1.0.3-cn.15`).
 * Returns `< 0` if `a < b`, `0` if equal, `> 0` if `a > b`. Returns `null` if invalid.
 */
export function compareSemVer(a: string, b: string): number {
  const pa = parseSemVer(a);
  const pb = parseSemVer(b);
  if (!pa || !pb) return 0;

  if (pa.major !== pb.major) return pa.major - pb.major;
  if (pa.minor !== pb.minor) return pa.minor - pb.minor;
  if (pa.patch !== pb.patch) return pa.patch - pb.patch;

  if (pa.prerelease.length === 0 && pb.prerelease.length === 0) return 0;
  if (pa.prerelease.length === 0) return 1;
  if (pb.prerelease.length === 0) return -1;

  const len = Math.max(pa.prerelease.length, pb.prerelease.length);
  for (let i = 0; i < len; i += 1) {
    const segA = pa.prerelease[i];
    const segB = pb.prerelease[i];
    if (segA === undefined) return -1;
    if (segB === undefined) return 1;
    if (segA === segB) continue;
    const numA = /^\d+$/.test(segA) ? Number(segA) : null;
    const numB = /^\d+$/.test(segB) ? Number(segB) : null;
    if (numA !== null && numB !== null) return numA - numB;
    if (numA !== null) return -1;
    if (numB !== null) return 1;
    return segA < segB ? -1 : 1;
  }
  return 0;
}

function parseAction(raw: unknown): AnnouncementAction | undefined {
  if (!isRecord(raw)) return undefined;
  const label = sanitizePlainText(raw.label, 40) ?? "查看详情";
  if (raw.type === "route") {
    const target = typeof raw.target === "string" ? raw.target.trim() : "";
    if (!SAFE_ROUTE_TARGETS.has(target)) return undefined;
    return { type: "route", label, target };
  }
  if (raw.type === "external") {
    const target = sanitizeHttpsUrl(raw.target);
    if (!target) return undefined;
    return { type: "external", label, target };
  }
  return undefined;
}

function normalizeSeverity(raw: unknown): AnnouncementSeverity | null {
  if (raw === "critical" || raw === "warning" || raw === "info") return raw;
  // Landing config/v1/announcements.json allows severity "release"; map cleanly to info.
  if (raw === "release") return "info";
  return null;
}

function normalizeCategory(raw: unknown): AnnouncementCategory {
  if (raw === "security" || raw === "bugfix" || raw === "release" || raw === "notice") {
    return raw;
  }
  return "notice";
}

function parseVersionBound(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  return parseSemVer(trimmed) ? trimmed : undefined;
}

/**
 * Strictly parses and sanitizes a remote `announcements.json` v1 payload.
 * Accepts canonical `items` (and `announcements` as alias).
 */
export function parseAnnouncementsFeed(raw: unknown): AnnouncementsFeed | null {
  if (!isRecord(raw) || raw.schemaVersion !== 1) return null;
  const rawList = Array.isArray(raw.items)
    ? raw.items
    : Array.isArray(raw.announcements)
      ? raw.announcements
      : null;
  if (!rawList) return null;

  const seenIds = new Set<string>();
  const items: OfficialAnnouncement[] = [];

  for (const entry of rawList) {
    if (!isRecord(entry)) continue;
    const id = typeof entry.id === "string" ? entry.id.trim() : "";
    if (!ID_PATTERN.test(id) || seenIds.has(id)) continue;

    const severity = normalizeSeverity(entry.severity);
    const title = sanitizePlainText(entry.title, 120);
    const summary = sanitizePlainText(entry.summary, 400);
    const publishedAt = parseIsoTimestamp(entry.publishedAt);
    if (!severity || !title || !summary || !publishedAt) continue;

    let expiresAt: string | undefined;
    if (entry.expiresAt !== undefined) {
      expiresAt = parseIsoTimestamp(entry.expiresAt);
      if (!expiresAt) continue;
    }

    const revision =
      typeof entry.revision === "number" && Number.isInteger(entry.revision) && entry.revision >= 1
        ? entry.revision
        : 1;

    const highlights: string[] = [];
    if (Array.isArray(entry.highlights)) {
      for (const hl of entry.highlights) {
        const clean = sanitizePlainText(hl, 160);
        if (clean) highlights.push(clean);
        if (highlights.length >= MAX_HIGHLIGHTS) break;
      }
    }

    // Fail-closed targeting: if any targeting field is explicitly declared but
    // malformed or yields zero recognized targets, drop the entry instead of
    // widening it into an untargeted global broadcast (P1-3).
    let platforms: string[] | undefined;
    if (entry.platforms !== undefined) {
      if (!Array.isArray(entry.platforms)) continue;
      platforms = entry.platforms
        .map((p) => (typeof p === "string" ? p.trim().toLowerCase() : ""))
        .filter((p) => VALID_PLATFORMS.has(p));
      if (platforms.length === 0) continue;
    }

    let channels: string[] | undefined;
    if (entry.channels !== undefined) {
      if (!Array.isArray(entry.channels)) continue;
      channels = entry.channels
        .map((c) => (typeof c === "string" ? c.trim().toLowerCase() : ""))
        .filter((c) => VALID_CHANNELS.has(c));
      if (channels.length === 0) continue;
    }

    const minAppVersion = entry.minAppVersion !== undefined ? parseVersionBound(entry.minAppVersion) : undefined;
    if (entry.minAppVersion !== undefined && !minAppVersion) continue;
    const maxAppVersion = entry.maxAppVersion !== undefined ? parseVersionBound(entry.maxAppVersion) : undefined;
    if (entry.maxAppVersion !== undefined && !maxAppVersion) continue;
    const minCoreVersion = entry.minCoreVersion !== undefined ? parseVersionBound(entry.minCoreVersion) : undefined;
    if (entry.minCoreVersion !== undefined && !minCoreVersion) continue;
    const maxCoreVersion = entry.maxCoreVersion !== undefined ? parseVersionBound(entry.maxCoreVersion) : undefined;
    if (entry.maxCoreVersion !== undefined && !maxCoreVersion) continue;

    const action = parseAction(entry.action);

    seenIds.add(id);
    items.push({
      id,
      revision,
      severity,
      category: normalizeCategory(entry.category),
      pinned: entry.pinned === true,
      title,
      summary,
      ...(highlights.length > 0 ? { highlights } : {}),
      ...(minAppVersion ? { minAppVersion } : {}),
      ...(maxAppVersion ? { maxAppVersion } : {}),
      ...(minCoreVersion ? { minCoreVersion } : {}),
      ...(maxCoreVersion ? { maxCoreVersion } : {}),
      ...(platforms && platforms.length > 0 ? { platforms } : {}),
      ...(channels && channels.length > 0 ? { channels } : {}),
      ...(action ? { action } : {}),
      publishedAt,
      ...(expiresAt ? { expiresAt } : {}),
    });

    if (items.length >= MAX_ITEMS) break;
  }

  return {
    schemaVersion: 1,
    updatedAt: parseIsoTimestamp(raw.updatedAt),
    items,
  };
}

/** Map host OS + optional arch to targeting platform string (`darwin-arm64`, `win32-x64`, `darwin`, etc.). */
export function detectClientAnnouncementPlatform(
  runtimePlatform?: string | null,
  runtimeArch?: string | null,
): string {
  if (!runtimePlatform && !runtimeArch && typeof window !== "undefined") {
    const exact = window.__HERMES_RUNTIME__?.platformArch?.trim().toLowerCase();
    if (exact && VALID_PLATFORMS.has(exact)) {
      return exact;
    }
    const rtPlatform = window.__HERMES_RUNTIME__?.hostPlatform;
    const rtArch = window.__HERMES_RUNTIME__?.hostArch;
    if (rtPlatform || rtArch) {
      return detectClientAnnouncementPlatform(rtPlatform, rtArch);
    }
  }

  const rawOs = runtimePlatform?.trim().toLowerCase();
  if (rawOs && rawOs.includes("-") && VALID_PLATFORMS.has(rawOs) && !runtimeArch) {
    return rawOs;
  }

  const os =
    rawOs === "darwin" || rawOs === "macos"
      ? "darwin"
      : rawOs === "win32" || rawOs === "windows"
        ? "win32"
        : rawOs === "linux"
          ? "linux"
          : (() => {
              const host = detectHostOS();
              if (host === "macos") return "darwin";
              if (host === "windows") return "win32";
              return "linux";
            })();
  const arch = runtimeArch?.trim().toLowerCase();
  if (arch === "arm64" || arch === "aarch64") return `${os}-arm64`;
  if (arch === "x64" || arch === "x86_64" || arch === "amd64") return `${os}-x64`;
  return os;
}

/**
 * Matches target platform tags (e.g. `["darwin-arm64", "win32-x64"]` or `["darwin"]`)
 * against the client's platform identifier:
 * - When exact arch is known (`darwin-arm64`): matches exact `"darwin-arm64"` OR OS-wide `"darwin"`
 *   (rejects mismatched arch like `"darwin-x64"`).
 * - When only OS is known (`darwin`, e.g. browser fallback without arch): matches `"darwin"`
 *   OR any `"darwin-*"` arch target.
 */
export function matchesTargetPlatform(
  targets: readonly string[] | undefined,
  clientPlatform?: string | null,
): boolean {
  if (!targets || targets.length === 0) return true;
  const normalized = clientPlatform?.trim().toLowerCase();
  if (!normalized) return false;
  const hasArch = normalized.includes("-");
  const osOnly = normalized.split("-")[0]!;
  return targets.some((rawTarget) => {
    const target = rawTarget.trim().toLowerCase();
    if (!target) return false;
    if (target === normalized || target === osOnly) return true;
    if (!hasArch && target.startsWith(`${osOnly}-`)) return true;
    return false;
  });
}

function matchesPlatform(targets: readonly string[] | undefined, clientPlatform?: string | null): boolean {
  return matchesTargetPlatform(targets, clientPlatform);
}

function matchesVersionRange(
  current: string | null | undefined,
  min?: string,
  max?: string,
): boolean {
  if (!min && !max) return true;
  if (!current || !parseSemVer(current)) return false;
  if (min && compareSemVer(current, min) < 0) return false;
  if (max && compareSemVer(current, max) > 0) return false;
  return true;
}

const SEVERITY_RANK: Record<AnnouncementSeverity, number> = {
  critical: 3,
  warning: 2,
  info: 1,
};

/**
 * Filters announcements locally against client version, core version, platform,
 * channel, and expiry. Never sends user version or identifiers over the network.
 */
export function filterAnnouncementsForClient(
  items: readonly OfficialAnnouncement[],
  context: AnnouncementClientContext,
): OfficialAnnouncement[] {
  const now = context.now ?? Date.now();
  const channel = (context.channel?.trim().toLowerCase() || "stable");

  return items
    .filter((item) => {
      if (item.expiresAt && Date.parse(item.expiresAt) <= now) return false;
      if (!matchesVersionRange(context.appVersion, item.minAppVersion, item.maxAppVersion)) {
        return false;
      }
      if (!matchesVersionRange(context.coreVersion, item.minCoreVersion, item.maxCoreVersion)) {
        return false;
      }
      if (!matchesPlatform(item.platforms, context.platform)) return false;
      if (item.channels && item.channels.length > 0 && !item.channels.includes(channel)) {
        return false;
      }
      return true;
    })
    .sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      const sevDiff = SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity];
      if (sevDiff !== 0) return sevDiff;
      return Date.parse(b.publishedAt) - Date.parse(a.publishedAt);
    });
}

function headerIgnoreCase(
  headers: Record<string, string> | undefined,
  name: string,
): string | undefined {
  if (!headers) return undefined;
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === target && v.trim()) return v.trim();
  }
  return undefined;
}

/**
 * Fetches `announcements.json` via conditional GET (`If-None-Match` / `304`).
 * Fail-open: network/HTTP/schema errors preserve the cached feed and never throw.
 */
export async function fetchAnnouncementsFeedConditional(input: {
  url?: string;
  cached?: CachedAnnouncementsFeed | null;
  signal?: AbortSignal;
  now?: number;
}): Promise<ConditionalFetchResult> {
  const now = input.now ?? Date.now();
  const url = input.url ?? resolveAnnouncementsFeedUrl();
  const fallbackFeed = input.cached?.feed ?? EMPTY_ANNOUNCEMENTS_FEED;
  const cachedEtag = input.cached?.etag;

  if (!url) {
    return { status: "not-modified", feed: fallbackFeed, etag: cachedEtag, fetchedAt: now };
  }

  const headers: Record<string, string> = { Accept: "application/json" };
  if (cachedEtag) {
    headers["If-None-Match"] = cachedEtag;
  }

  try {
    const response = await fetchExternalProbe(url, {
      method: "GET",
      headers,
      signal: input.signal,
    });
    const nextEtag = headerIgnoreCase(response.headers, "etag") ?? cachedEtag;

    if (response.status === 304) {
      return { status: "not-modified", feed: fallbackFeed, etag: nextEtag, fetchedAt: now };
    }

    if (response.status < 200 || response.status >= 300) {
      return {
        status: "error",
        reason: `http_${response.status}`,
        feed: fallbackFeed,
        etag: cachedEtag,
        fetchedAt: now,
      };
    }

    const body = response.body ?? "";
    if (new TextEncoder().encode(body).byteLength > MAX_PAYLOAD_BYTES) {
      return {
        status: "error",
        reason: "payload_too_large",
        feed: fallbackFeed,
        etag: cachedEtag,
        fetchedAt: now,
      };
    }

    const parsed = parseAnnouncementsFeed(JSON.parse(body));
    if (!parsed) {
      return {
        status: "error",
        reason: "invalid_schema",
        feed: fallbackFeed,
        etag: cachedEtag,
        fetchedAt: now,
      };
    }

    return { status: "updated", feed: parsed, etag: nextEtag, fetchedAt: now };
  } catch {
    return {
      status: "error",
      reason: "network_error",
      feed: fallbackFeed,
      etag: cachedEtag,
      fetchedAt: now,
    };
  }
}

function safeStorage(): Storage | undefined {
  try {
    return typeof globalThis !== "undefined" ? globalThis.localStorage : undefined;
  } catch {
    return undefined;
  }
}

export function readCachedAnnouncementsFeed(
  storage: Pick<Storage, "getItem"> | undefined = safeStorage(),
): CachedAnnouncementsFeed | null {
  try {
    const raw = storage?.getItem(ANNOUNCEMENTS_CACHE_STORAGE_KEY);
    if (!raw) return null;
    const obj = JSON.parse(raw) as Record<string, unknown>;
    const feed = parseAnnouncementsFeed(obj?.feed);
    if (!feed) return null;
    const etag = typeof obj.etag === "string" && obj.etag.trim() ? obj.etag.trim() : undefined;
    const fetchedAt =
      typeof obj.fetchedAt === "number" && Number.isFinite(obj.fetchedAt) ? obj.fetchedAt : 0;
    return { feed, etag, fetchedAt };
  } catch {
    return null;
  }
}

export function writeCachedAnnouncementsFeed(
  cached: CachedAnnouncementsFeed,
  storage: Pick<Storage, "setItem"> | undefined = safeStorage(),
): void {
  try {
    storage?.setItem(ANNOUNCEMENTS_CACHE_STORAGE_KEY, JSON.stringify(cached));
  } catch {
    // Ignore storage quota errors.
  }
}

function normalizeRevisionMap(raw: unknown): Record<string, number> {
  if (!isRecord(raw)) return {};
  const out: Record<string, number> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === "number" && Number.isInteger(value) && value >= 1) {
      out[key] = value;
    }
  }
  return out;
}

export function readAnnouncementReadState(
  storage: Pick<Storage, "getItem"> | undefined = safeStorage(),
): AnnouncementReadState {
  try {
    const raw = storage?.getItem(ANNOUNCEMENTS_STATE_STORAGE_KEY);
    if (!raw) return { ...EMPTY_READ_STATE, readIds: {}, dismissedBanners: {} };
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    return {
      readIds: normalizeRevisionMap(parsed?.readIds),
      dismissedBanners: normalizeRevisionMap(parsed?.dismissedBanners),
    };
  } catch {
    return { ...EMPTY_READ_STATE, readIds: {}, dismissedBanners: {} };
  }
}

export function writeAnnouncementReadState(
  state: AnnouncementReadState,
  storage: Pick<Storage, "setItem"> | undefined = safeStorage(),
): void {
  try {
    storage?.setItem(ANNOUNCEMENTS_STATE_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota errors.
  }
}

export function isAnnouncementRead(
  item: Pick<OfficialAnnouncement, "id" | "revision">,
  state: AnnouncementReadState,
): boolean {
  return (state.readIds[item.id] ?? 0) >= item.revision;
}

export function isCriticalBannerDismissed(
  item: Pick<OfficialAnnouncement, "id" | "revision">,
  state: AnnouncementReadState,
): boolean {
  return (state.dismissedBanners[item.id] ?? 0) >= item.revision;
}

export function markAnnouncementRead(
  state: AnnouncementReadState,
  item: Pick<OfficialAnnouncement, "id" | "revision">,
): AnnouncementReadState {
  if ((state.readIds[item.id] ?? 0) >= item.revision) return state;
  return {
    ...state,
    readIds: { ...state.readIds, [item.id]: item.revision },
  };
}

export function markAnnouncementsRead(
  state: AnnouncementReadState,
  items: ReadonlyArray<Pick<OfficialAnnouncement, "id" | "revision">>,
): AnnouncementReadState {
  let next = state;
  for (const item of items) {
    next = markAnnouncementRead(next, item);
  }
  return next;
}

export function dismissCriticalBanner(
  state: AnnouncementReadState,
  item: Pick<OfficialAnnouncement, "id" | "revision">,
): AnnouncementReadState {
  if ((state.dismissedBanners[item.id] ?? 0) >= item.revision) return state;
  return {
    ...state,
    dismissedBanners: { ...state.dismissedBanners, [item.id]: item.revision },
  };
}
