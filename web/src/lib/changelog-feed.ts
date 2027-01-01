import { sanitizeHttpsUrl } from "./about-config";
import bundledChangelogFeed from "./changelog-bundled-feed.json";
import { fetchExternalJSON } from "./transport";

/**
 * Cloud-configurable release history for `/updates`.
 *
 * Served from `https://desktop.hermesagent.org.cn/config/changelog.json` with a
 * bundled Chinese release history snapshot for instant offline rendering.
 */
export const CHANGELOG_FEED_URL = __DESKTOP_IDENTITY__.changelogUrl;
export const CHANGELOG_FEED_CACHE_KEY = "hermes.changelog-feed.v2";

const MAX_RELEASES = 20;
const MAX_ITEMS_PER_RELEASE = 12;

export type ChangelogTrack = "desktop" | "core";

export const CHANGELOG_TRACK_LABELS: Record<ChangelogTrack, string> = {
  desktop: "桌面端",
  core: "内核",
};

export const CHANGELOG_RELEASES_URLS: Record<ChangelogTrack, string> = {
  desktop: "https://github.com/Eynzof/Hermes-CN-Desktop/releases",
  core: "https://github.com/Eynzof/Hermes-CN-Core/releases",
};

export type ChangelogCategory = "feature" | "improvement" | "fix";

export interface ChangelogItem {
  category: ChangelogCategory;
  title: string;
  description: string;
}

export interface ChangelogRelease {
  version: string;
  date: string;
  summary?: string;
  kernelVersion?: string;
  releaseUrl?: string;
  items: ChangelogItem[];
}

export interface ChangelogFeed {
  schemaVersion: 1;
  updatedAt?: string;
  /** Desktop shell & UI release history (`桌面端`). */
  releases: ChangelogRelease[];
  /** Community core runtime release history (`内核`). */
  coreReleases: ChangelogRelease[];
}

export const CHANGELOG_CATEGORY_LABELS: Record<ChangelogCategory, string> = {
  feature: "新功能",
  improvement: "改进",
  fix: "修复",
};

export const BUNDLED_CHANGELOG_FEED: ChangelogFeed = bundledChangelogFeed as ChangelogFeed;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readText(value: unknown, max = 360): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, max) : undefined;
}

export function normalizeChangelogVersion(raw: unknown): string | undefined {
  const value = readText(raw, 48);
  if (!value) return undefined;
  const stripped = value.replace(/^(?:runtime-)?[vV]/, "");
  return /^[0-9A-Za-z._-]+$/.test(stripped) ? stripped : undefined;
}

function normalizeCategory(raw: unknown): ChangelogCategory | null {
  if (raw === "feature" || raw === "improvement" || raw === "fix") return raw;
  return null;
}

function normalizeDate(raw: unknown): string | undefined {
  const value = readText(raw, 32);
  if (!value) return undefined;
  // Accept YYYY-MM-DD or full ISO timestamps and normalize to YYYY-MM-DD.
  const isoPrefix = value.match(/^(\d{4}-\d{2}-\d{2})/);
  if (isoPrefix) return isoPrefix[1];
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) return undefined;
  return new Date(parsed).toISOString().slice(0, 10);
}

function parseReleaseList(rawEntries: unknown): ChangelogRelease[] {
  if (!Array.isArray(rawEntries)) return [];
  const seenVersions = new Set<string>();
  const releases: ChangelogRelease[] = [];

  for (const entry of rawEntries) {
    if (!isRecord(entry)) continue;
    const version = normalizeChangelogVersion(entry.version);
    const date = normalizeDate(entry.date);
    if (!version || !date || seenVersions.has(version) || !Array.isArray(entry.items)) continue;

    const items: ChangelogItem[] = [];
    for (const rawItem of entry.items) {
      if (!isRecord(rawItem)) continue;
      const category = normalizeCategory(rawItem.category);
      const title = readText(rawItem.title, 120);
      const description = readText(rawItem.description, 420);
      if (!category || !title || !description) continue;
      items.push({ category, title, description });
      if (items.length >= MAX_ITEMS_PER_RELEASE) break;
    }

    if (items.length === 0) continue;
    seenVersions.add(version);

    const summary = readText(entry.summary, 200);
    const kernelVersion = readText(entry.kernelVersion, 48);
    const releaseUrl = sanitizeHttpsUrl(entry.releaseUrl);
    releases.push({
      version,
      date,
      ...(summary ? { summary } : {}),
      ...(kernelVersion ? { kernelVersion } : {}),
      ...(releaseUrl ? { releaseUrl } : {}),
      items,
    });
    if (releases.length >= MAX_RELEASES) break;
  }

  return releases;
}

/**
 * Validates a remote `changelog.json` payload. Returns `null` when invalid or
 * empty so callers gracefully stay on the bundled/cached release history.
 *
 * Backward-compatible with schema v1 payloads that only carry `releases`
 * (desktop): `coreReleases` defaults to an empty array and UI callers fall back
 * to the bundled core release history via `getChangelogReleases`.
 */
export function parseChangelogFeed(raw: unknown): ChangelogFeed | null {
  if (!isRecord(raw) || raw.schemaVersion !== 1 || !Array.isArray(raw.releases)) return null;
  const releases = parseReleaseList(raw.releases);
  if (releases.length === 0) return null;
  const coreReleases = parseReleaseList(raw.coreReleases);

  return {
    schemaVersion: 1,
    updatedAt: readText(raw.updatedAt, 40),
    releases,
    coreReleases,
  };
}

/**
 * Returns release entries for the requested track, falling back to the bundled
 * snapshot when a remote v1 feed does not yet provide `coreReleases`.
 */
export function getChangelogReleases(
  feed: ChangelogFeed,
  track: ChangelogTrack,
): ChangelogRelease[] {
  if (track === "core") {
    return feed.coreReleases.length > 0 ? feed.coreReleases : BUNDLED_CHANGELOG_FEED.coreReleases;
  }
  return feed.releases.length > 0 ? feed.releases : BUNDLED_CHANGELOG_FEED.releases;
}

export async function fetchChangelogFeed(url = CHANGELOG_FEED_URL): Promise<ChangelogFeed> {
  if (!url) return BUNDLED_CHANGELOG_FEED;
  const raw = await fetchExternalJSON<unknown>(url, { headers: { Accept: "application/json" } });
  const parsed = parseChangelogFeed(raw);
  if (!parsed) throw new Error("更新日志数据格式无效");
  return parsed;
}

export function readCachedChangelogFeed(
  storage: Pick<Storage, "getItem"> | undefined = globalThis.localStorage,
): ChangelogFeed | null {
  try {
    const raw = storage?.getItem(CHANGELOG_FEED_CACHE_KEY);
    if (!raw) return null;
    return parseChangelogFeed(JSON.parse(raw));
  } catch {
    return null;
  }
}

export function writeCachedChangelogFeed(
  feed: ChangelogFeed,
  storage: Pick<Storage, "setItem"> | undefined = globalThis.localStorage,
): void {
  try {
    storage?.setItem(CHANGELOG_FEED_CACHE_KEY, JSON.stringify(feed));
  } catch {
    // Storage unavailable or quota exceeded; next session fetches cleanly.
  }
}

export function formatReleaseDateLabel(isoDate: string): string {
  const match = isoDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return isoDate;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  return `${year} 年 ${month} 月 ${day} 日`;
}

export interface InlineCodeSegment {
  text: string;
  code: boolean;
}

/**
 * Splits a plain-text changelog line into text and inline-code segments using
 * single-backtick spans. Never emits HTML; rendered strictly via React nodes.
 */
export function splitInlineCodeSegments(input: string): InlineCodeSegment[] {
  const segments: InlineCodeSegment[] = [];
  const regex = /`([^`\n]+)`/g;
  let lastIndex = 0;
  for (const match of input.matchAll(regex)) {
    const start = match.index ?? 0;
    if (start > lastIndex) {
      segments.push({ text: input.slice(lastIndex, start), code: false });
    }
    segments.push({ text: match[1], code: true });
    lastIndex = start + match[0].length;
  }
  if (lastIndex < input.length) {
    segments.push({ text: input.slice(lastIndex), code: false });
  }
  return segments.length > 0 ? segments : [{ text: input, code: false }];
}
