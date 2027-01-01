// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from "vitest";

const transport = vi.hoisted(() => ({ fetchExternalJSON: vi.fn(), downloadExternalImageFile: vi.fn() }));
vi.mock("./transport", () => transport);

import {
  BUNDLED_COMMUNITY_FEED,
  fetchCommunityFeed,
  parseCommunityFeed,
  readCachedCommunityFeed,
  resolveCommunityImageUrl,
  selectPrimaryQqCommunityChannel,
  writeCachedCommunityFeed,
} from "./community-feed";

const siteFeed = {
  schemaVersion: 1,
  updatedAt: "2026-12-03",
  siteUrl: "https://hermesagent.org.cn",
  groupsPageUrl: "https://hermesagent.org.cn/groups",
  channels: [
    { id: "qq-5", platform: "qq", status: "open", groupNumber: "123", label: "QQ 五群", meta: "开放加入",
      image: "/img/community/qq-group-5.png", note: "扫码加入 QQ 五群，群号 123。" },
    { id: "wechat", platform: "wechat", status: "open", recommended: true, label: "微信社区",
      image: "/img/community/wechat-contact-qr.png?v=2", note: "添加社区联系人。" },
    { id: "qq-4", platform: "qq", status: "full", label: "QQ 四群", image: "/img/x.png", note: "已满。" },
    { id: "evil", platform: "qq", status: "open", label: "外站", image: "https://evil.example/qr.png", note: "外链图片" },
  ],
};

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
});

it("只保留开放入口，推荐入口排在最前，图片只接受官网域名", () => {
  const feed = parseCommunityFeed(siteFeed);
  expect(feed?.channels.map((channel) => channel.id)).toEqual(["wechat", "qq-5", "evil"]);
  expect(feed?.channels[0].imageUrl).toBe("https://hermesagent.org.cn/img/community/wechat-contact-qr.png?v=2");
  expect(feed?.channels.find((channel) => channel.id === "evil")?.imageUrl).toBeUndefined();
  expect(resolveCommunityImageUrl("http://hermesagent.org.cn/a.png")).toBeUndefined();
  expect(resolveCommunityImageUrl("https://cdn.hermesagent.org.cn/a.png")).toBe("https://cdn.hermesagent.org.cn/a.png");
});

it.each([null, {}, { schemaVersion: 2, channels: [] }, { schemaVersion: 1, channels: [{ id: "a", status: "full", label: "x", note: "y" }] }])(
  "无效或没有开放入口时返回 null（%#）",
  (raw) => expect(parseCommunityFeed(raw)).toBeNull(),
);

it("下载二维码为 data URL；下载失败时用同一入口的内置图片", async () => {
  transport.fetchExternalJSON.mockResolvedValue(siteFeed);
  transport.downloadExternalImageFile.mockImplementation(async (url: string) => {
    if (url.includes("wechat")) throw new Error("offline");
    return new File([new Uint8Array([137, 80, 78, 71])], "qr.png", { type: "image/png" });
  });
  const feed = await fetchCommunityFeed();
  const wechat = feed.channels.find((channel) => channel.id === "wechat");
  const qq5 = feed.channels.find((channel) => channel.id === "qq-5");
  expect(wechat?.image).toBe(BUNDLED_COMMUNITY_FEED.channels.find((channel) => channel.id === "wechat")?.image);
  expect(qq5?.image?.startsWith("data:image/png;base64,")).toBe(true);
  expect(feed.channels.find((channel) => channel.id === "evil")?.image).toBeUndefined();
  expect(transport.downloadExternalImageFile).not.toHaveBeenCalledWith("https://evil.example/qr.png");
});

it("缓存只保存内联图片，损坏的缓存被忽略", () => {
  writeCachedCommunityFeed({
    groupsPageUrl: "https://hermesagent.org.cn/groups",
    channels: [
      { id: "a", platform: "qq", label: "A", note: "n", image: "data:image/png;base64,AAAA" },
      { id: "wechat", platform: "wechat", label: "W", note: "n", image: "/assets/wechat.png" },
    ],
  });
  const cached = readCachedCommunityFeed();
  expect(cached?.channels[0].image).toBe("data:image/png;base64,AAAA");
  expect(cached?.channels[1].image).toBeUndefined();
  localStorage.setItem("hermes.community-feed.v1", "{broken");
  expect(readCachedCommunityFeed()).toBeNull();
});

it("空 feed 地址时直接回退内置快照且不发任何网络请求", async () => {
  const feed = await fetchCommunityFeed("");
  expect(feed).toEqual(BUNDLED_COMMUNITY_FEED);
  expect(transport.fetchExternalJSON).not.toHaveBeenCalled();
  expect(transport.downloadExternalImageFile).not.toHaveBeenCalled();
});

it("selectPrimaryQqCommunityChannel 按推荐 QQ 群 -> 首个 QQ 群 -> 内置四群顺序选择", () => {
  const recommended = selectPrimaryQqCommunityChannel({
    groupsPageUrl: "https://hermesagent.org.cn/groups",
    channels: [
      { id: "wechat", platform: "wechat", recommended: true, label: "微信社区", note: "w" },
      { id: "qq-4", platform: "qq", label: "QQ 四群", groupNumber: "1126919837", note: "q4" },
      { id: "qq-5", platform: "qq", recommended: true, label: "QQ 五群", groupNumber: "555555", note: "q5" },
    ],
  });
  expect(recommended.id).toBe("qq-5");
  expect(recommended.groupNumber).toBe("555555");

  const firstQq = selectPrimaryQqCommunityChannel({
    groupsPageUrl: "https://hermesagent.org.cn/groups",
    channels: [
      { id: "wechat", platform: "wechat", recommended: true, label: "微信社区", note: "w" },
      { id: "qq-6", platform: "qq", label: "QQ 六群", groupNumber: "666666", note: "q6" },
      { id: "qq-7", platform: "qq", label: "QQ 七群", groupNumber: "777777", note: "q7" },
    ],
  });
  expect(firstQq.id).toBe("qq-6");

  const fallback = selectPrimaryQqCommunityChannel({
    groupsPageUrl: "",
    channels: [{ id: "wechat", platform: "wechat", label: "微信社区", note: "w" }],
  });
  expect(fallback.id).toBe("qq-4");
  expect(fallback.label).toBe("QQ 四群");
  expect(fallback.groupNumber).toBe("1126919837");
  expect(fallback.image).toBeTruthy();

  expect(selectPrimaryQqCommunityChannel(null).id).toBe("qq-4");
});
