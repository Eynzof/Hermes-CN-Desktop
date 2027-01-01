import wechatQr from "@/assets/wechat-community-qr.png";
import qqGroup4Qr from "@/assets/qq-group-4-qr.png";
import feishuQr from "@/assets/feishu-community-qr.png";
import qqChannelQr from "@/assets/qq-channel-qr.png";
import { downloadExternalImageFile, fetchExternalJSON } from "./transport";

// Community join entries (QQ / WeChat / Feishu groups). The official site
// serves the live list at /api/community.json — the same file its /groups page
// renders — so a new QR code, group number or "full" flag reaches the app
// without a desktop release. The bundled snapshot below is the offline floor.

export const COMMUNITY_SITE_URL = "https://hermesagent.org.cn";
export const COMMUNITY_GROUPS_URL = `${COMMUNITY_SITE_URL}/groups`;
export const COMMUNITY_FEED_URL = __DESKTOP_IDENTITY__.communityFeedUrl;

const MAX_CHANNELS = 6;

export interface CommunityChannel {
  id: string;
  platform: string;
  label: string;
  meta?: string;
  note: string;
  help?: string;
  groupNumber?: string;
  recommended?: boolean;
  /** Displayable image src: a bundled asset or a data: URL. */
  image?: string;
}

export interface CommunityFeed {
  updatedAt?: string;
  groupsPageUrl: string;
  channels: CommunityChannel[];
}

/** Snapshot of hermesagent.org.cn/groups (2026-12-03), open entries only. */
export const BUNDLED_COMMUNITY_FEED: CommunityFeed = {
  updatedAt: "2026-12-03",
  groupsPageUrl: COMMUNITY_GROUPS_URL,
  channels: [
    {
      id: "wechat", platform: "wechat", label: "微信社区", meta: "推荐入口", recommended: true,
      note: "添加社区联系人，并说明希望加入的群。", help: "适合咨询安装、配置问题，或申请加入行业群。",
      image: wechatQr,
    },
    {
      id: "qq-4", platform: "qq", label: "QQ 四群", meta: "开放加入", groupNumber: "1126919837",
      note: "扫码加入 QQ 四群，群号 1126919837。", help: "QQ 一群、二群、三群已满，请优先加入四群。",
      image: qqGroup4Qr,
    },
    {
      id: "feishu", platform: "feishu", label: "飞书社区", meta: "项目协作",
      note: "用于日报同步、文档协作和社区项目。", help: "适合需要共享文档或跟进项目进度的成员。",
      image: feishuQr,
    },
    {
      id: "channel", platform: "qq-channel", label: "社区频道", meta: "长期内容",
      note: "查看社区公告、主题内容和历史归档。", help: "适合只想定期查看社区更新的成员。",
      image: qqChannelQr,
    },
  ],
};

const BUNDLED_PRIMARY_QQ_CHANNEL: CommunityChannel =
  BUNDLED_COMMUNITY_FEED.channels.find((channel) => channel.id === "qq-4") ??
  BUNDLED_COMMUNITY_FEED.channels.find((channel) => channel.platform === "qq") ??
  BUNDLED_COMMUNITY_FEED.channels[0]!;

/**
 * Picks the primary QQ community group channel for PE mode and in-app feedback:
 * 1. First `platform === "qq"` channel with `recommended === true`
 * 2. Else first `platform === "qq"` channel
 * 3. Else bundled `qq-4` entry (`QQ 四群`, `1126919837`, bundled QR)
 */
export function selectPrimaryQqCommunityChannel(
  feed: CommunityFeed | null | undefined,
): CommunityChannel {
  const channels = Array.isArray(feed?.channels) ? feed.channels : [];
  const recommendedQq = channels.find(
    (channel) => channel.platform === "qq" && channel.recommended === true,
  );
  if (recommendedQq) return recommendedQq;
  const firstQq = channels.find((channel) => channel.platform === "qq");
  if (firstQq) return firstQq;
  return BUNDLED_PRIMARY_QQ_CHANNEL;
}

const text = (value: unknown, max = 200): string | undefined => {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, max) : undefined;
};

/** Images must come from the community site itself (https, same host or a subdomain). */
export function resolveCommunityImageUrl(raw: unknown, siteUrl = COMMUNITY_SITE_URL): string | undefined {
  const value = text(raw, 500);
  if (!value) return undefined;
  try {
    const site = new URL(siteUrl);
    const url = new URL(value, site);
    const trusted = url.hostname === site.hostname || url.hostname.endsWith(`.${site.hostname}`);
    return url.protocol === "https:" && trusted ? url.toString() : undefined;
  } catch {
    return undefined;
  }
}

export interface RemoteCommunityChannel extends Omit<CommunityChannel, "image"> {
  /** Remote image URL, downloaded separately. */
  imageUrl?: string;
}

/**
 * Validates the site feed. Only open entries are shown, recommended first;
 * returns null when nothing usable is left so callers keep the bundled list.
 */
export function parseCommunityFeed(raw: unknown): (Omit<CommunityFeed, "channels"> & { channels: RemoteCommunityChannel[] }) | null {
  if (!raw || typeof raw !== "object") return null;
  const data = raw as Record<string, unknown>;
  if (data.schemaVersion !== 1 || !Array.isArray(data.channels)) return null;
  const siteUrl = resolveCommunityImageUrl(data.siteUrl) ?? COMMUNITY_SITE_URL;
  const seen = new Set<string>();
  const channels: RemoteCommunityChannel[] = [];
  for (const item of data.channels) {
    if (!item || typeof item !== "object") continue;
    const entry = item as Record<string, unknown>;
    const id = text(entry.id, 40);
    const label = text(entry.label, 40);
    const note = text(entry.note);
    if (!id || !label || !note || seen.has(id) || entry.status !== "open") continue;
    seen.add(id);
    channels.push({
      id, label, note,
      platform: text(entry.platform, 40) ?? "other",
      meta: text(entry.meta, 40),
      help: text(entry.help),
      groupNumber: text(entry.groupNumber, 40),
      recommended: entry.recommended === true,
      imageUrl: resolveCommunityImageUrl(entry.image, siteUrl),
    });
  }
  if (!channels.length) return null;
  channels.sort((a, b) => Number(Boolean(b.recommended)) - Number(Boolean(a.recommended)));
  return {
    updatedAt: text(data.updatedAt, 40),
    groupsPageUrl: resolveCommunityImageUrl(data.groupsPageUrl, siteUrl) ?? COMMUNITY_GROUPS_URL,
    channels: channels.slice(0, MAX_CHANNELS),
  };
}

function readAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener("load", () => {
      if (typeof reader.result === "string") resolve(reader.result);
      else reject(new Error("图片读取失败"));
    }, { once: true });
    reader.addEventListener("error", () => reject(reader.error ?? new Error("图片读取失败")), { once: true });
    reader.readAsDataURL(file);
  });
}

async function loadImage(url: string): Promise<string | undefined> {
  try {
    const file = await downloadExternalImageFile(url);
    return file.type.startsWith("image/") ? await readAsDataUrl(file) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Fetches the live feed and its QR images (via the desktop proxy: the webview
 * CSP blocks remote hosts). A QR that fails to download falls back to the
 * bundled image of the same entry; a new entry without one shows its text only.
 */
export async function fetchCommunityFeed(url = COMMUNITY_FEED_URL): Promise<CommunityFeed> {
  if (!url) return BUNDLED_COMMUNITY_FEED;
  const parsed = parseCommunityFeed(await fetchExternalJSON<unknown>(url, { headers: { Accept: "application/json" } }));
  if (!parsed) throw new Error("社群入口数据无效");
  const bundled = new Map(BUNDLED_COMMUNITY_FEED.channels.map((channel) => [channel.id, channel.image]));
  const channels = await Promise.all(parsed.channels.map(async ({ imageUrl, ...channel }) => ({
    ...channel,
    image: (imageUrl ? await loadImage(imageUrl) : undefined) ?? bundled.get(channel.id),
  })));
  return { ...parsed, channels };
}

const CACHE_KEY = "hermes.community-feed.v1";

/** Last good remote feed, images inlined, so an offline start still shows current codes. */
export function readCachedCommunityFeed(storage: Pick<Storage, "getItem"> | undefined = globalThis.localStorage): CommunityFeed | null {
  try {
    const raw = storage?.getItem(CACHE_KEY);
    if (!raw) return null;
    const feed = JSON.parse(raw) as Record<string, unknown>;
    if (!feed || typeof feed !== "object" || Array.isArray(feed)) return null;
    if (typeof feed.groupsPageUrl !== "string" || !feed.groupsPageUrl.startsWith("https://")) return null;
    if (feed.updatedAt !== undefined && typeof feed.updatedAt !== "string") return null;
    if (!Array.isArray(feed.channels) || feed.channels.length === 0) return null;
    const valid = feed.channels.every((entry) => {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) return false;
      const channel = entry as Record<string, unknown>;
      return (
        typeof channel.id === "string" &&
        typeof channel.label === "string" &&
        typeof channel.note === "string" &&
        (channel.platform === undefined || typeof channel.platform === "string") &&
        (channel.meta === undefined || typeof channel.meta === "string") &&
        (channel.help === undefined || typeof channel.help === "string") &&
        (channel.groupNumber === undefined || typeof channel.groupNumber === "string") &&
        (channel.recommended === undefined || typeof channel.recommended === "boolean") &&
        (channel.image === undefined ||
          (typeof channel.image === "string" && channel.image.startsWith("data:image/")))
      );
    });
    return valid ? (feed as unknown as CommunityFeed) : null;
  } catch {
    return null;
  }
}

export function writeCachedCommunityFeed(feed: CommunityFeed, storage: Pick<Storage, "setItem"> | undefined = globalThis.localStorage) {
  // Bundled asset paths change between builds; only inlined images are cached.
  const channels = feed.channels.map((channel) => channel.image?.startsWith("data:image/") ? channel : { ...channel, image: undefined });
  try {
    storage?.setItem(CACHE_KEY, JSON.stringify({ ...feed, channels }));
  } catch {
    // Storage full or unavailable: the next start fetches again.
  }
}
