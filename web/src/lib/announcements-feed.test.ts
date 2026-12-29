// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  compareSemVer,
  DEFAULT_ANNOUNCEMENTS_FEED_URL,
  dismissCriticalBanner,
  fetchAnnouncementsFeedConditional,
  filterAnnouncementsForClient,
  isAnnouncementRead,
  isCriticalBannerDismissed,
  markAnnouncementRead,
  parseAnnouncementsFeed,
  readAnnouncementReadState,
  resolveAnnouncementsFeedUrl,
  writeAnnouncementReadState,
} from "./announcements-feed";

const mockFetchExternalProbe = vi.fn();

vi.mock("./transport", () => ({
  fetchExternalProbe: (...args: unknown[]) => mockFetchExternalProbe(...args),
}));

beforeEach(() => {
  localStorage.clear();
  mockFetchExternalProbe.mockReset();
});

afterEach(() => {
  localStorage.clear();
});

describe("announcements-feed", () => {
  it("derives announcements URL from desktop identity and respects empty private-build identity", () => {
    expect(
      resolveAnnouncementsFeedUrl({
        releaseManifestUrl: "https://desktop.hermesagent.org.cn/latest.json",
      }),
    ).toBe("https://desktop.hermesagent.org.cn/announcements.json");

    expect(
      resolveAnnouncementsFeedUrl({
        releaseManifestUrl: "https://updates.corp.internal/latest.json",
      }),
    ).toBe("https://updates.corp.internal/announcements.json");

    expect(
      resolveAnnouncementsFeedUrl({
        releaseManifestUrl: "",
        changelogUrl: "",
        aboutUrl: "",
      }),
    ).toBe("");

    expect(DEFAULT_ANNOUNCEMENTS_FEED_URL).toBe("https://desktop.hermesagent.org.cn/announcements.json");
  });

  it("compares SemVer including CN prerelease/runtime suffixes accurately", () => {
    expect(compareSemVer("1.0.8", "1.0.9")).toBeLessThan(0);
    expect(compareSemVer("v1.0.9", "1.0.9")).toBe(0);
    expect(compareSemVer("1.0.10", "1.0.9")).toBeGreaterThan(0);
    expect(compareSemVer("1.0.3-cn.5", "1.0.3-cn.15")).toBeLessThan(0);
    expect(compareSemVer("runtime-v1.0.3-cn.15", "1.0.3-cn.15")).toBe(0);
    expect(compareSemVer("runtime-1.0.3-cn.15", "1.0.3-cn.15")).toBe(0);
    expect(compareSemVer("1.0.9-rc.1", "1.0.9")).toBeLessThan(0);
  });

  it("fails closed when declared version bounds, platforms, or channels are invalid or unmatchable (P1-3)", () => {
    const parsed = parseAnnouncementsFeed({
      schemaVersion: 1,
      updatedAt: "2026-12-30T00:00:00Z",
      items: [
        {
          id: "bad-semver-bound",
          severity: "critical",
          title: "版本字段写错",
          summary: "不应退化为全量广播",
          maxAppVersion: "1.0.bad",
          publishedAt: "2026-12-30T00:00:00Z",
        },
        {
          id: "bad-platform-only",
          severity: "critical",
          title: "未知平台",
          summary: "不应退化为全平台广播",
          platforms: ["freebsd-x64"],
          publishedAt: "2026-12-30T00:00:00Z",
        },
        {
          id: "empty-platforms",
          severity: "warning",
          title: "空平台数组",
          summary: "不应退化为全平台广播",
          platforms: [],
          publishedAt: "2026-12-30T00:00:00Z",
        },
        {
          id: "non-array-channels",
          severity: "warning",
          title: "非数组渠道",
          summary: "不应退化为全渠道广播",
          channels: "canary",
          publishedAt: "2026-12-30T00:00:00Z",
        },
        {
          id: "unknown-channel-only",
          severity: "warning",
          title: "未知渠道",
          summary: "不应退化为全渠道广播",
          channels: ["internal-only"],
          publishedAt: "2026-12-30T00:00:00Z",
        },
        {
          id: "valid-runtime-nov",
          severity: "info",
          title: "命中无 v 前缀内核版本",
          summary: "合法条目应保留",
          minCoreVersion: "runtime-1.0.3-cn.14",
          maxCoreVersion: "runtime-1.0.3-cn.16",
          platforms: ["darwin"],
          channels: ["stable"],
          publishedAt: "2026-12-30T00:00:00Z",
        },
      ],
    });

    expect(parsed).not.toBeNull();
    expect(parsed!.items.map((i) => i.id)).toEqual(["valid-runtime-nov"]);
    const matched = filterAnnouncementsForClient(parsed!.items, {
      appVersion: "1.0.9",
      coreVersion: "1.0.3-cn.15",
      platform: "darwin-arm64",
      channel: "stable",
    });
    expect(matched.map((i) => i.id)).toEqual(["valid-runtime-nov"]);
  });

  it("sanitizes external URLs (https only), allowlists routes, and strips HTML tags", () => {
    const parsed = parseAnnouncementsFeed({
      schemaVersion: 1,
      updatedAt: "2026-12-30T00:00:00Z",
      items: [
        {
          id: "xss-link-test",
          severity: "warning",
          title: "安全更新 <script>alert(1)</script>",
          summary: "请升级 <img src=x onerror=alert(1)> 到最新版",
          highlights: ["<b>重要</b>：执行 `pnpm build`"],
          action: { type: "external", label: "恶意外链", target: "javascript:alert(1)" },
          publishedAt: "2026-12-30T00:00:00Z",
          expiresAt: "2027-01-30T00:00:00Z",
        },
        {
          id: "http-link-test",
          severity: "info",
          title: "非 HTTPS 链接测试",
          summary: "应当过滤 http 链接",
          action: { type: "external", label: "HTTP", target: "http://example.com/a" },
          publishedAt: "2026-12-30T00:00:00Z",
        },
        {
          id: "bad-route-test",
          severity: "info",
          title: "非法路由测试",
          summary: "应当过滤白名单外路由",
          action: { type: "route", label: "非法", target: "/evil-route" },
          publishedAt: "2026-12-30T00:00:00Z",
        },
        {
          id: "valid-https-test",
          severity: "critical",
          title: "紧急安全修复",
          summary: "请立即升级",
          action: { type: "external", label: "官方公告", target: "https://hermesagent.org.cn/security" },
          publishedAt: "2026-12-30T00:00:00Z",
          expiresAt: "2027-01-30T00:00:00Z",
        },
      ],
    });

    expect(parsed).not.toBeNull();
    expect(parsed!.items).toHaveLength(4);
    const xssItem = parsed!.items.find((i) => i.id === "xss-link-test")!;
    expect(xssItem.title).not.toContain("<script>");
    expect(xssItem.summary).not.toContain("<img");
    expect(xssItem.highlights?.[0]).not.toContain("<b>");
    expect(xssItem.action).toBeUndefined();

    expect(parsed!.items.find((i) => i.id === "http-link-test")!.action).toBeUndefined();
    expect(parsed!.items.find((i) => i.id === "bad-route-test")!.action).toBeUndefined();
    expect(parsed!.items.find((i) => i.id === "valid-https-test")!.action).toEqual({
      type: "external",
      label: "官方公告",
      target: "https://hermesagent.org.cn/security",
    });
  });

  it("filters announcements by SemVer range, platform, channel, and expiry", () => {
    const feed = parseAnnouncementsFeed({
      schemaVersion: 1,
      items: [
        {
          id: "match-critical",
          severity: "critical",
          title: "命中 1.0.8 macOS",
          summary: "紧急修复",
          minAppVersion: "1.0.7",
          maxAppVersion: "1.0.8",
          platforms: ["darwin"],
          channels: ["stable"],
          publishedAt: "2026-12-30T00:00:00Z",
          expiresAt: "2027-01-15T00:00:00Z",
        },
        {
          id: "wrong-version",
          severity: "critical",
          title: "仅影响 1.0.5",
          summary: "不应命中 1.0.8",
          maxAppVersion: "1.0.5",
          publishedAt: "2026-12-30T00:00:00Z",
          expiresAt: "2027-01-15T00:00:00Z",
        },
        {
          id: "wrong-platform",
          severity: "warning",
          title: "仅 Windows",
          summary: "不应命中 darwin",
          platforms: ["win32"],
          publishedAt: "2026-12-30T00:00:00Z",
          expiresAt: "2027-01-15T00:00:00Z",
        },
        {
          id: "wrong-channel",
          severity: "info",
          title: "仅内测渠道",
          summary: "不应命中 stable",
          channels: ["canary"],
          publishedAt: "2026-12-30T00:00:00Z",
          expiresAt: "2027-01-15T00:00:00Z",
        },
        {
          id: "expired-item",
          severity: "critical",
          title: "已过期公告",
          summary: "不应显示",
          publishedAt: "2026-12-01T00:00:00Z",
          expiresAt: "2026-12-10T00:00:00Z",
        },
      ],
    })!;

    const matched = filterAnnouncementsForClient(feed.items, {
      appVersion: "1.0.8",
      coreVersion: "1.0.3-cn.15",
      platform: "darwin-arm64",
      channel: "stable",
      now: Date.parse("2026-12-30T12:00:00Z"),
    });

    expect(matched.map((item) => item.id)).toEqual(["match-critical"]);
  });

  it("supports If-None-Match / 304 conditional caching with zero telemetry headers", async () => {
    const firstBody = JSON.stringify({
      schemaVersion: 1,
      updatedAt: "2026-12-30T00:00:00Z",
      items: [
        {
          id: "release-109",
          severity: "info",
          category: "release",
          title: "v1.0.9 更新简报",
          summary: "新增统一通知中心",
          publishedAt: "2026-12-30T00:00:00Z",
          expiresAt: "2027-02-01T00:00:00Z",
        },
      ],
    });

    mockFetchExternalProbe.mockResolvedValueOnce({
      status: 200,
      headers: { ETag: '"etag-v1"' },
      body: firstBody,
    });

    const first = await fetchAnnouncementsFeedConditional({
      url: DEFAULT_ANNOUNCEMENTS_FEED_URL,
      cached: null,
    });
    expect(first.status).toBe("updated");
    expect(first.etag).toBe('"etag-v1"');
    expect(first.feed.items).toHaveLength(1);
    expect(mockFetchExternalProbe).toHaveBeenCalledWith(
      DEFAULT_ANNOUNCEMENTS_FEED_URL,
      expect.objectContaining({
        method: "GET",
        headers: { Accept: "application/json" },
      }),
    );

    mockFetchExternalProbe.mockResolvedValueOnce({
      status: 304,
      headers: { etag: '"etag-v1"' },
      body: "",
    });

    const second = await fetchAnnouncementsFeedConditional({
      url: DEFAULT_ANNOUNCEMENTS_FEED_URL,
      cached: { feed: first.feed, etag: first.etag, fetchedAt: first.fetchedAt },
    });
    expect(second.status).toBe("not-modified");
    expect(second.feed.items).toHaveLength(1);
    expect(mockFetchExternalProbe).toHaveBeenLastCalledWith(
      DEFAULT_ANNOUNCEMENTS_FEED_URL,
      expect.objectContaining({
        method: "GET",
        headers: { Accept: "application/json", "If-None-Match": '"etag-v1"' },
      }),
    );

    // Offline failure stays fail-open with cached feed
    mockFetchExternalProbe.mockRejectedValueOnce(new Error("network offline"));
    const third = await fetchAnnouncementsFeedConditional({
      url: DEFAULT_ANNOUNCEMENTS_FEED_URL,
      cached: { feed: first.feed, etag: first.etag, fetchedAt: first.fetchedAt },
    });
    expect(third.status).toBe("error");
    expect(third.feed.items).toHaveLength(1);
  });

  it("tracks read and dismissed critical banner state by revision across profiles", () => {
    const v1 = { id: "sec-advisory", revision: 1 };
    const v2 = { id: "sec-advisory", revision: 2 };

    let state = readAnnouncementReadState();
    expect(isAnnouncementRead(v1, state)).toBe(false);
    expect(isCriticalBannerDismissed(v1, state)).toBe(false);

    state = markAnnouncementRead(state, v1);
    state = dismissCriticalBanner(state, v1);
    writeAnnouncementReadState(state);

    const reloaded = readAnnouncementReadState();
    expect(isAnnouncementRead(v1, reloaded)).toBe(true);
    expect(isCriticalBannerDismissed(v1, reloaded)).toBe(true);
    // Escalated revision re-surfaces both unread and critical banner
    expect(isAnnouncementRead(v2, reloaded)).toBe(false);
    expect(isCriticalBannerDismissed(v2, reloaded)).toBe(false);
  });

  it("accepts Landing announcements array key, release severity, and honors communityFeaturesEnabled === false", () => {
    expect(
      resolveAnnouncementsFeedUrl({
        releaseManifestUrl: "https://desktop.hermesagent.org.cn/latest.json",
        communityFeaturesEnabled: false,
      }),
    ).toBe("");

    const parsed = parseAnnouncementsFeed({
      schemaVersion: 1,
      updatedAt: "2026-12-30T04:00:00Z",
      announcements: [
        {
          id: "2026-12-30-release-brief",
          revision: 1,
          severity: "release",
          category: "release",
          pinned: false,
          title: "v1.0.9 发布",
          summary: "支持统一远程配置。",
          action: { type: "route", label: "查看模型", target: "/models" },
          publishedAt: "2026-12-30T04:00:00Z",
          expiresAt: "2027-03-31T23:59:59Z",
        },
      ],
    });

    expect(parsed).not.toBeNull();
    expect(parsed!.items).toHaveLength(1);
    expect(parsed!.items[0]?.severity).toBe("info");
    expect(parsed!.items[0]?.action).toEqual({
      type: "route",
      label: "查看模型",
      target: "/models",
    });
  });
});
