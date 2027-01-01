// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

const transport = vi.hoisted(() => ({ fetchExternalJSON: vi.fn() }));
vi.mock("./transport", () => transport);

import {
  BUNDLED_CHANGELOG_FEED,
  CHANGELOG_FEED_CACHE_KEY,
  CHANGELOG_RELEASES_URLS,
  fetchChangelogFeed,
  formatReleaseDateLabel,
  getChangelogReleases,
  normalizeChangelogVersion,
  parseChangelogFeed,
  readCachedChangelogFeed,
  splitInlineCodeSegments,
  writeCachedChangelogFeed,
} from "./changelog-feed";

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
});

describe("changelog-feed", () => {
  it("ships structured bundled Chinese release history for both desktop and core tracks", () => {
    expect(BUNDLED_CHANGELOG_FEED.releases.length).toBeGreaterThanOrEqual(9);
    expect(BUNDLED_CHANGELOG_FEED.releases[0].version).toBe("1.1.2");
    expect(BUNDLED_CHANGELOG_FEED.releases[0].items.length).toBe(8);
    expect(BUNDLED_CHANGELOG_FEED.releases.map((r) => r.version)).toEqual(
      expect.arrayContaining(["1.1.2", "1.1.1", "1.1.0", "1.0.8", "1.0.6"]),
    );
    expect(BUNDLED_CHANGELOG_FEED.releases.every((r) => r.items.length > 0)).toBe(true);

    expect(BUNDLED_CHANGELOG_FEED.coreReleases.length).toBeGreaterThanOrEqual(9);
    expect(BUNDLED_CHANGELOG_FEED.coreReleases[0].version).toBe("1.0.3-cn.20");
    expect(BUNDLED_CHANGELOG_FEED.coreReleases.map((r) => r.version)).toEqual(
      expect.arrayContaining(["1.0.3-cn.20", "1.0.3-cn.19", "1.0.3-cn.18", "1.0.3-cn.17", "1.0.3-cn.16", "1.0.3-cn.13", "1.0.3-cn.5", "1.0.3-cn.4"]),
    );
    expect(BUNDLED_CHANGELOG_FEED.coreReleases.every((r) => r.items.length > 0)).toBe(true);
    expect(parseChangelogFeed(BUNDLED_CHANGELOG_FEED)).toEqual(BUNDLED_CHANGELOG_FEED);

    expect(CHANGELOG_RELEASES_URLS.desktop).toContain("Hermes-CN-Desktop/releases");
    expect(CHANGELOG_RELEASES_URLS.core).toContain("Hermes-CN-Core/releases");
  });

  it("parses valid cloud changelog JSON with desktop and core releases and filters malformed items", () => {
    const feed = parseChangelogFeed({
      schemaVersion: 1,
      updatedAt: "2026-12-27",
      releases: [
        {
          version: "v1.0.7",
          date: "2026-12-27T08:00:00Z",
          kernelVersion: "1.0.3-cn.14",
          releaseUrl: "javascript:alert(1)",
          items: [
            { category: "feature", title: "现代更新日志页", description: "展示近期版本演进履历。" },
            { category: "unknown", title: "应被过滤", description: "非法分类" },
            { category: "fix", title: "NSIS 升级默认保留数据", description: "默认保留全部用户数据并加入警示。" },
          ],
        },
        {
          version: "1.0.6",
          date: "2026-12-26",
          releaseUrl: "https://github.com/Eynzof/Hermes-CN-Desktop/releases/tag/v1.0.6",
          items: [
            { category: "improvement", title: "性能优化", description: "更快冷启动。" },
          ],
        },
      ],
      coreReleases: [
        {
          version: "runtime-v1.0.3-cn.14",
          date: "2026-12-27T15:49:15Z",
          releaseUrl: "https://github.com/Eynzof/Hermes-CN-Core/releases/tag/runtime-v1.0.3-cn.14",
          items: [
            { category: "feature", title: "产物库后端能力", description: "新增产物存储与报告导出接口。" },
          ],
        },
      ],
    });

    expect(feed).not.toBeNull();
    expect(feed!.releases).toHaveLength(2);
    expect(feed!.releases[0]).toEqual({
      version: "1.0.7",
      date: "2026-12-27",
      kernelVersion: "1.0.3-cn.14",
      items: [
        { category: "feature", title: "现代更新日志页", description: "展示近期版本演进履历。" },
        { category: "fix", title: "NSIS 升级默认保留数据", description: "默认保留全部用户数据并加入警示。" },
      ],
    });
    expect(feed!.releases[1].releaseUrl).toBe("https://github.com/Eynzof/Hermes-CN-Desktop/releases/tag/v1.0.6");
    expect(feed!.coreReleases).toEqual([
      {
        version: "1.0.3-cn.14",
        date: "2026-12-27",
        releaseUrl: "https://github.com/Eynzof/Hermes-CN-Core/releases/tag/runtime-v1.0.3-cn.14",
        items: [
          { category: "feature", title: "产物库后端能力", description: "新增产物存储与报告导出接口。" },
        ],
      },
    ]);
  });

  it("stays backward-compatible with legacy v1 payloads lacking coreReleases", () => {
    const legacyFeed = parseChangelogFeed({
      schemaVersion: 1,
      releases: [
        {
          version: "1.0.7",
          date: "2026-12-27",
          items: [{ category: "fix", title: "安装修复", description: "覆盖升级保留数据。" }],
        },
      ],
    });
    expect(legacyFeed).not.toBeNull();
    expect(legacyFeed!.coreReleases).toEqual([]);
    expect(getChangelogReleases(legacyFeed!, "desktop")[0].version).toBe("1.0.7");
    expect(getChangelogReleases(legacyFeed!, "core")).toEqual(BUNDLED_CHANGELOG_FEED.coreReleases);
  });

  it.each([null, {}, { schemaVersion: 2, releases: [] }, { schemaVersion: 1, releases: [] }])(
    "returns null when remote changelog payload is invalid or empty (%#)",
    (raw) => {
      expect(parseChangelogFeed(raw)).toBeNull();
    },
  );

  it("caches valid changelog feeds including core releases and ignores broken cache entries", () => {
    writeCachedChangelogFeed(BUNDLED_CHANGELOG_FEED);
    const cached = readCachedChangelogFeed();
    expect(cached?.releases[0].version).toBe("1.1.2");
    expect(cached?.coreReleases.length).toBe(BUNDLED_CHANGELOG_FEED.coreReleases.length);

    localStorage.setItem(CHANGELOG_FEED_CACHE_KEY, "not-json");
    expect(readCachedChangelogFeed()).toBeNull();
  });

  it("fetches remote changelog via transport.fetchExternalJSON", async () => {
    transport.fetchExternalJSON.mockResolvedValue({
      schemaVersion: 1,
      releases: [
        {
          version: "1.0.7",
          date: "2026-12-27",
          items: [{ category: "fix", title: "安装安全修复", description: "覆盖升级默认保留数据。" }],
        },
      ],
    });
    const feed = await fetchChangelogFeed();
    expect(feed.releases[0].version).toBe("1.0.7");
  });

  it("normalizes desktop and core versions, formats dates, and splits inline code segments without HTML", () => {
    expect(normalizeChangelogVersion("v1.0.6")).toBe("1.0.6");
    expect(normalizeChangelogVersion("runtime-v1.0.3-cn.13")).toBe("1.0.3-cn.13");
    expect(normalizeChangelogVersion("1.0.3-cn.5")).toBe("1.0.3-cn.5");
    expect(formatReleaseDateLabel("2026-12-26")).toBe("2026 年 12 月 26 日");
    expect(splitInlineCodeSegments("升级至 `1.0.3-cn.13` 并修复 `/analytics` 统计")).toEqual([
      { text: "升级至 ", code: false },
      { text: "1.0.3-cn.13", code: true },
      { text: " 并修复 ", code: false },
      { text: "/analytics", code: true },
      { text: " 统计", code: false },
    ]);
  });
});
