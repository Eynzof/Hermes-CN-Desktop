import { DESKTOP_UPDATE_DOWNLOAD_URL } from "./desktop-update";
import { fetchExternalJSON } from "./transport";

/**
 * Cloud-configurable read-only JSON for the `/about` page.
 *
 * Served from the official desktop distribution host (`desktop.hermesagent.org.cn`)
 * so copy, business contact details, enterprise service cards, announcements,
 * community links, legal policy links, and footer attribution can be updated
 * without shipping a new desktop release.
 *
 * `BUNDLED_ABOUT_CONFIG` is the instant offline fallback; any malformed field,
 * missing file, or network error falls back silently without surfacing errors.
 */
export const ABOUT_CONFIG_URL = __DESKTOP_IDENTITY__.aboutUrl;
export const ABOUT_CONFIG_CACHE_KEY = "hermes.about-config.v1";

const MAX_SERVICES = 6;
const MAX_COMMUNITY_LINKS = 10;
const MAX_FEEDBACK_LINKS = 6;
const MAX_LEGAL_LINKS = 8;

export interface AboutAnnouncement {
  title?: string;
  body: string;
  linkLabel?: string;
  linkHref?: string;
}

export interface AboutContactItem {
  label: string;
  value: string;
}

export interface AboutServiceItem {
  title: string;
  description: string;
}

export interface AboutLinkItem {
  label: string;
  text: string;
  href: string;
}

export interface AboutFeedbackLink {
  text: string;
  href: string;
}

export interface AboutLegalLinkItem {
  id: string;
  label: string;
  href: string;
}

export interface AboutConfig {
  schemaVersion: 1;
  updatedAt?: string;
  brand: {
    title: string;
    summary?: string;
    downloadButtonLabel: string;
    downloadUrl: string;
  };
  announcement?: AboutAnnouncement | null;
  business: {
    title: string;
    subtitle: string;
    contact: AboutContactItem;
    services: AboutServiceItem[];
    linkLabel: string;
    linkHref: string;
  };
  community: {
    title: string;
    subtitle: string;
    links: AboutLinkItem[];
    feedbackLabel: string;
    feedbackLinks: AboutFeedbackLink[];
    /** Optional external bug / issue feedback form URL (e.g. Feishu form). */
    bugFeedbackUrl?: string;
  };
  legal: {
    title: string;
    items: AboutLegalLinkItem[];
  };
  footer: {
    creditLabel: string;
    creditHref: string;
    creditTitle: string;
    copyright: string;
  };
}

export const BUNDLED_ABOUT_CONFIG: AboutConfig = {
  schemaVersion: 1,
  updatedAt: "2026-12-27",
  brand: {
    title: "Hermes Agent 中文社区桌面版",
    downloadButtonLabel: "去官网下载",
    downloadUrl: DESKTOP_UPDATE_DOWNLOAD_URL,
  },
  announcement: null,
  business: {
    title: "商务合作、企业服务",
    subtitle: "商业授权、私有化分发与企业级定制支持",
    contact: {
      label: "微信号",
      value: "GuWang_17",
    },
    services: [
      {
        title: "企业商业授权",
        description: "青岛万德缦思出具正规商业许可协议与增值税专用发票，含 12 个月全平台版本升级与安全兼容保障。",
      },
      {
        title: "内网私有化分发",
        description: "本地运行内核与数据主权保障，支持企业内网分发与自建更新源。",
      },
      {
        title: "消息平台集成与企业定制落地",
        description: "按需打通飞书 / 企业微信 / 钉钉工作流与内部业务系统，提供企业定制交付与专属技术支持。",
      },
    ],
    linkLabel: "查看企业服务与商业授权详情（hermesagent.org.cn/enterprise）",
    linkHref: "https://hermesagent.org.cn/enterprise",
  },
  community: {
    title: "联系方式与社区",
    subtitle: "社区入口、反馈渠道与开源仓库",
    links: [
      {
        label: "官网",
        text: "hermesagent.org.cn",
        href: "https://hermesagent.org.cn",
      },
      {
        label: "桌面端仓库",
        text: "github.com/Eynzof/hermes-agent-cn-desktop",
        href: "https://github.com/Eynzof/hermes-agent-cn-desktop",
      },
      {
        label: "内核仓库",
        text: "github.com/Eynzof/hermes-agent-cn",
        href: "https://github.com/Eynzof/hermes-agent-cn",
      },
    ],
    feedbackLabel: "反馈",
    feedbackLinks: [
      {
        text: "界面问题或建议，请到桌面端仓库提交 issue",
        href: "https://github.com/Eynzof/hermes-agent-cn-desktop/issues",
      },
      {
        text: "内核问题或建议，请到内核仓库提交 issue",
        href: "https://github.com/Eynzof/hermes-agent-cn/issues",
      },
    ],
    // Drop a Feishu form https:// URL here (or in cloud about.json) to route 「问题反馈」 directly to it.
    bugFeedbackUrl: undefined,
  },
  legal: {
    title: "条款与政策",
    items: [
      {
        id: "terms",
        label: "服务条款",
        href: "https://hermesagent.org.cn/terms",
      },
      {
        id: "privacy",
        label: "隐私政策",
        href: "https://hermesagent.org.cn/privacy",
      },
    ],
  },
  footer: {
    creditLabel: "Designed by",
    creditHref: "https://wanderminds.cn",
    creditTitle: "Wanderminds · wanderminds.cn",
    copyright: "© 2026 青岛万德缦思网络科技有限公司 · wanderminds.cn",
  },
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readText(value: unknown, max = 240): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, max) : undefined;
}

/**
 * Strictly allows `https://` URLs with a valid hostname and no embedded credentials.
 * Blocks `javascript:`, `data:`, `http:`, `file:`, and malformed values.
 */
export function sanitizeHttpsUrl(raw: unknown): string | undefined {
  const value = readText(raw, 512);
  if (!value) return undefined;
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "https:") return undefined;
    if (!parsed.hostname) return undefined;
    if (parsed.username || parsed.password) return undefined;
    return parsed.toString();
  } catch {
    return undefined;
  }
}

function parseAnnouncement(raw: unknown): AboutAnnouncement | null {
  if (!isRecord(raw)) return null;
  const body = readText(raw.body, 400);
  if (!body) return null;
  const title = readText(raw.title, 80);
  const linkHref = sanitizeHttpsUrl(raw.linkHref);
  const linkLabel = linkHref ? readText(raw.linkLabel, 80) : undefined;
  return {
    ...(title ? { title } : {}),
    body,
    ...(linkLabel && linkHref ? { linkLabel, linkHref } : {}),
  };
}

function parseServices(raw: unknown): AboutServiceItem[] | null {
  if (!Array.isArray(raw)) return null;
  const items: AboutServiceItem[] = [];
  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    const title = readText(entry.title, 80);
    const description = readText(entry.description, 320);
    if (!title || !description) continue;
    items.push({ title, description });
    if (items.length >= MAX_SERVICES) break;
  }
  return items.length > 0 ? items : null;
}

function parseCommunityLinks(raw: unknown): AboutLinkItem[] | null {
  if (!Array.isArray(raw)) return null;
  const items: AboutLinkItem[] = [];
  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    const label = readText(entry.label, 40);
    const text = readText(entry.text, 120);
    const href = sanitizeHttpsUrl(entry.href);
    if (!label || !text || !href) continue;
    items.push({ label, text, href });
    if (items.length >= MAX_COMMUNITY_LINKS) break;
  }
  return items.length > 0 ? items : null;
}

function parseFeedbackLinks(raw: unknown): AboutFeedbackLink[] | null {
  if (!Array.isArray(raw)) return null;
  const items: AboutFeedbackLink[] = [];
  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    const text = readText(entry.text, 160);
    const href = sanitizeHttpsUrl(entry.href);
    if (!text || !href) continue;
    items.push({ text, href });
    if (items.length >= MAX_FEEDBACK_LINKS) break;
  }
  return items.length > 0 ? items : null;
}

function parseLegalLinks(raw: unknown): AboutLegalLinkItem[] | null {
  if (!Array.isArray(raw)) return null;
  const seen = new Set<string>();
  const items: AboutLegalLinkItem[] = [];
  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    const label = readText(entry.label, 80);
    const href = sanitizeHttpsUrl(entry.href);
    if (!label || !href) continue;
    const id = readText(entry.id, 40) ?? `legal-${items.length + 1}`;
    if (seen.has(id)) continue;
    seen.add(id);
    items.push({ id, label, href });
    if (items.length >= MAX_LEGAL_LINKS) break;
  }
  return items.length > 0 ? items : null;
}

/**
 * Validates and merges a remote `/about` JSON payload onto `BUNDLED_ABOUT_CONFIG`.
 * Returns `null` when the payload is not a valid schemaVersion 1 object so callers
 * keep their current cached or bundled config untouched.
 */
export function parseAboutConfig(raw: unknown): AboutConfig | null {
  if (!isRecord(raw) || raw.schemaVersion !== 1) return null;

  const base = BUNDLED_ABOUT_CONFIG;
  const brandRaw = isRecord(raw.brand) ? raw.brand : null;
  const businessRaw = isRecord(raw.business) ? raw.business : null;
  const contactRaw = businessRaw && isRecord(businessRaw.contact) ? businessRaw.contact : null;
  const communityRaw = isRecord(raw.community) ? raw.community : null;
  const legalRaw = isRecord(raw.legal) ? raw.legal : null;
  const footerRaw = isRecord(raw.footer) ? raw.footer : null;

  const hasRecognizedSection = Boolean(
    brandRaw || businessRaw || communityRaw || legalRaw || footerRaw || "announcement" in raw,
  );
  if (!hasRecognizedSection) return null;

  const contactLabel = readText(contactRaw?.label, 40);
  const contactValue = readText(contactRaw?.value, 120);

  return {
    schemaVersion: 1,
    updatedAt: readText(raw.updatedAt, 40) ?? base.updatedAt,
    brand: {
      title: readText(brandRaw?.title, 80) ?? base.brand.title,
      summary: readText(brandRaw?.summary, 200),
      downloadButtonLabel: readText(brandRaw?.downloadButtonLabel, 40) ?? base.brand.downloadButtonLabel,
      downloadUrl: sanitizeHttpsUrl(brandRaw?.downloadUrl) ?? base.brand.downloadUrl,
    },
    announcement: raw.announcement === null ? null : parseAnnouncement(raw.announcement),
    business: {
      title: readText(businessRaw?.title, 80) ?? base.business.title,
      subtitle: readText(businessRaw?.subtitle, 160) ?? base.business.subtitle,
      contact: contactLabel && contactValue
        ? { label: contactLabel, value: contactValue }
        : base.business.contact,
      services: parseServices(businessRaw?.services) ?? base.business.services,
      linkLabel: readText(businessRaw?.linkLabel, 140) ?? base.business.linkLabel,
      linkHref: sanitizeHttpsUrl(businessRaw?.linkHref) ?? base.business.linkHref,
    },
    community: {
      title: readText(communityRaw?.title, 80) ?? base.community.title,
      subtitle: readText(communityRaw?.subtitle, 160) ?? base.community.subtitle,
      links: parseCommunityLinks(communityRaw?.links) ?? base.community.links,
      feedbackLabel: readText(communityRaw?.feedbackLabel, 40) ?? base.community.feedbackLabel,
      feedbackLinks: parseFeedbackLinks(communityRaw?.feedbackLinks) ?? base.community.feedbackLinks,
      bugFeedbackUrl:
        sanitizeHttpsUrl(communityRaw?.bugFeedbackUrl) ?? base.community.bugFeedbackUrl,
    },
    legal: {
      title: readText(legalRaw?.title, 80) ?? base.legal.title,
      items: parseLegalLinks(legalRaw?.items) ?? base.legal.items,
    },
    footer: {
      creditLabel: readText(footerRaw?.creditLabel, 60) ?? base.footer.creditLabel,
      creditHref: sanitizeHttpsUrl(footerRaw?.creditHref) ?? base.footer.creditHref,
      creditTitle: readText(footerRaw?.creditTitle, 100) ?? base.footer.creditTitle,
      copyright: readText(footerRaw?.copyright, 140) ?? base.footer.copyright,
    },
  };
}

/**
 * Resolve the target URL for the「问题反馈」menu entry: prefers explicit
 * `community.bugFeedbackUrl` (e.g. cloud-configured Feishu form) and falls back
 * cleanly to `community.feedbackLinks[0]?.href`.
 */
export function resolveBugFeedbackUrl(config: AboutConfig): string | undefined {
  return (
    sanitizeHttpsUrl(config.community.bugFeedbackUrl) ??
    sanitizeHttpsUrl(config.community.feedbackLinks[0]?.href)
  );
}

export async function fetchAboutConfig(url = ABOUT_CONFIG_URL): Promise<AboutConfig> {
  if (!url) return BUNDLED_ABOUT_CONFIG;
  const raw = await fetchExternalJSON<unknown>(url, { headers: { Accept: "application/json" } });
  const parsed = parseAboutConfig(raw);
  if (!parsed) throw new Error("关于页云端配置格式无效");
  return parsed;
}

export function readCachedAboutConfig(
  storage: Pick<Storage, "getItem"> | undefined = globalThis.localStorage,
): AboutConfig | null {
  try {
    const raw = storage?.getItem(ABOUT_CONFIG_CACHE_KEY);
    if (!raw) return null;
    return parseAboutConfig(JSON.parse(raw));
  } catch {
    return null;
  }
}

export function writeCachedAboutConfig(
  config: AboutConfig,
  storage: Pick<Storage, "setItem"> | undefined = globalThis.localStorage,
): void {
  try {
    storage?.setItem(ABOUT_CONFIG_CACHE_KEY, JSON.stringify(config));
  } catch {
    // Storage unavailable or quota exceeded; next session fetches cleanly.
  }
}
