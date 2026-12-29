// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

const transport = vi.hoisted(() => ({ fetchExternalJSON: vi.fn() }));
vi.mock("./transport", () => transport);

import {
  ABOUT_CONFIG_CACHE_KEY,
  BUNDLED_ABOUT_CONFIG,
  fetchAboutConfig,
  parseAboutConfig,
  readCachedAboutConfig,
  resolveBugFeedbackUrl,
  sanitizeHttpsUrl,
  writeCachedAboutConfig,
} from "./about-config";

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
});

describe("about-config", () => {
  it("ships bundled defaults with WeChat GuWang_17, legal links, and wanderminds.cn copyright", () => {
    expect(BUNDLED_ABOUT_CONFIG.business.contact).toEqual({
      label: "微信号",
      value: "GuWang_17",
    });
    expect(JSON.stringify(BUNDLED_ABOUT_CONFIG)).not.toContain("hello@wanderminds.ai");
    expect(JSON.stringify(BUNDLED_ABOUT_CONFIG)).not.toContain("wanderminds.ai");
    expect(BUNDLED_ABOUT_CONFIG.legal.title).toBe("条款与政策");
    expect(BUNDLED_ABOUT_CONFIG.legal.items).toEqual([
      { id: "terms", label: "服务条款", href: "https://hermesagent.org.cn/terms" },
      { id: "privacy", label: "隐私政策", href: "https://hermesagent.org.cn/privacy" },
    ]);
    expect(BUNDLED_ABOUT_CONFIG.footer.creditHref).toBe("https://wanderminds.cn");
    expect(BUNDLED_ABOUT_CONFIG.footer.copyright).toBe("© 2026 青岛万德缦思网络科技有限公司 · wanderminds.cn");
    expect(
      BUNDLED_ABOUT_CONFIG.business.services.some(
        (svc) => svc.title === "消息平台集成与企业定制落地",
      ),
    ).toBe(true);
    expect(JSON.stringify(BUNDLED_ABOUT_CONFIG)).not.toContain("IM 集成与 FDE 定制落地");
    expect(resolveBugFeedbackUrl(BUNDLED_ABOUT_CONFIG)).toBe(
      "https://github.com/Eynzof/Hermes-CN-Desktop/issues",
    );
  });

  it("parses cloud community.bugFeedbackUrl and rejects unsafe protocols with fallback", () => {
    const withFeishuForm = parseAboutConfig({
      schemaVersion: 1,
      community: {
        bugFeedbackUrl: "https://example.feishu.cn/share/base/form/shrcnDemo123",
      },
    })!;
    expect(withFeishuForm.community.bugFeedbackUrl).toBe(
      "https://example.feishu.cn/share/base/form/shrcnDemo123",
    );
    expect(resolveBugFeedbackUrl(withFeishuForm)).toBe(
      "https://example.feishu.cn/share/base/form/shrcnDemo123",
    );

    const withUnsafeUrl = parseAboutConfig({
      schemaVersion: 1,
      community: {
        bugFeedbackUrl: "javascript:alert(1)",
      },
    })!;
    expect(withUnsafeUrl.community.bugFeedbackUrl).toBeUndefined();
    expect(resolveBugFeedbackUrl(withUnsafeUrl)).toBe(
      BUNDLED_ABOUT_CONFIG.community.feedbackLinks[0]?.href,
    );
  });

  it("strictly allows only clean https URLs and blocks javascript/http/data/credential URLs", () => {
    expect(sanitizeHttpsUrl("https://hermesagent.org.cn/terms")).toBe("https://hermesagent.org.cn/terms");
    expect(sanitizeHttpsUrl("http://hermesagent.org.cn/terms")).toBeUndefined();
    expect(sanitizeHttpsUrl("javascript:alert(1)")).toBeUndefined();
    expect(sanitizeHttpsUrl("data:text/html,<script>alert(1)</script>")).toBeUndefined();
    expect(sanitizeHttpsUrl("file:///etc/passwd")).toBeUndefined();
    expect(sanitizeHttpsUrl("https://user:pass@example.com/")).toBeUndefined();
    expect(sanitizeHttpsUrl("")).toBeUndefined();
  });

  it("merges valid cloud JSON overrides and filters out unsafe link protocols", () => {
    const parsed = parseAboutConfig({
      schemaVersion: 1,
      updatedAt: "2026-12-28",
      announcement: {
        title: "社区公告",
        body: "欢迎体验 1.0.7 全新特性。",
        linkLabel: "查看详情",
        linkHref: "https://hermesagent.org.cn/docs",
      },
      business: {
        title: "企业服务与合作",
        contact: { label: "微信号", value: "GuWang_17_VIP" },
        services: [
          { title: "专属部署", description: "支持离线内网镜像与全托管交付。" },
        ],
        linkLabel: "查看新方案",
        linkHref: "javascript:alert(1)",
      },
      legal: {
        title: "条款与政策",
        items: [
          { id: "bad", label: "恶意脚本", href: "javascript:void(0)" },
          { id: "insecure", label: "明文链接", href: "http://hermesagent.org.cn/terms" },
          { id: "terms", label: "服务条款（新版）", href: "https://hermesagent.org.cn/terms" },
        ],
      },
      footer: {
        creditHref: "http://evil.example",
        copyright: "© 2026 青岛万德缦思网络科技有限公司",
      },
    });

    expect(parsed).not.toBeNull();
    expect(parsed!.announcement).toEqual({
      title: "社区公告",
      body: "欢迎体验 1.0.7 全新特性。",
      linkLabel: "查看详情",
      linkHref: "https://hermesagent.org.cn/docs",
    });
    expect(parsed!.business.contact.value).toBe("GuWang_17_VIP");
    expect(parsed!.business.services).toEqual([
      { title: "专属部署", description: "支持离线内网镜像与全托管交付。" },
    ]);
    // Unsafe business link falls back to bundled https URL.
    expect(parsed!.business.linkHref).toBe(BUNDLED_ABOUT_CONFIG.business.linkHref);
    // Unsafe legal links are dropped; only https entries remain.
    expect(parsed!.legal.items).toEqual([
      { id: "terms", label: "服务条款（新版）", href: "https://hermesagent.org.cn/terms" },
    ]);
    // Unsafe footer creditHref falls back to https://wanderminds.cn.
    expect(parsed!.footer.creditHref).toBe("https://wanderminds.cn");
    expect(parsed!.footer.copyright).toBe("© 2026 青岛万德缦思网络科技有限公司");
  });

  it.each([null, undefined, "bad", {}, { schemaVersion: 2, legal: {} }, { schemaVersion: 1 }])(
    "returns null for malformed remote payloads (%#)",
    (payload) => {
      expect(parseAboutConfig(payload)).toBeNull();
    },
  );

  it("caches valid cloud configs and ignores corrupted localStorage values", () => {
    const custom = parseAboutConfig({
      schemaVersion: 1,
      business: { contact: { label: "微信号", value: "GuWang_17" } },
    })!;
    writeCachedAboutConfig(custom);
    expect(readCachedAboutConfig()?.business.contact.value).toBe("GuWang_17");

    localStorage.setItem(ABOUT_CONFIG_CACHE_KEY, "{broken json");
    expect(readCachedAboutConfig()).toBeNull();
  });

  it("fetches and validates remote config via transport.fetchExternalJSON", async () => {
    transport.fetchExternalJSON.mockResolvedValue({
      schemaVersion: 1,
      business: { contact: { label: "微信号", value: "GuWang_17" } },
    });
    const config = await fetchAboutConfig();
    expect(config.business.contact.value).toBe("GuWang_17");

    transport.fetchExternalJSON.mockResolvedValue({ schemaVersion: 99 });
    await expect(fetchAboutConfig()).rejects.toThrow("关于页云端配置格式无效");
  });
});

it("links the desktop and core repositories and their issue trackers", () => {
  const { links, feedbackLinks } = BUNDLED_ABOUT_CONFIG.community;
  for (const repo of ["Hermes-CN-Desktop", "Hermes-CN-Core"]) {
    const text = "github.com/Eynzof/" + repo;
    expect(links).toContainEqual(expect.objectContaining({ text, href: "https://" + text }));
    expect(feedbackLinks.map((link) => link.href)).toContain("https://" + text + "/issues");
  }
});
