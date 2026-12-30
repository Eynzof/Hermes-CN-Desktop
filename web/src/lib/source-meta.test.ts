import { describe, expect, it } from "vitest";
import type { SessionSummary } from "@hermes/protocol";
import {
  MOBILE_ORIGIN_LABEL,
  canonicalChannelKey,
  getSourceMeta,
  hasMobilePendingClient,
  isImSession,
  isMobileClientKind,
  isMobileSession,
  sessionChannelKey,
  sessionMatchesChannelFilter,
  sessionOriginCategory,
  sessionSourceFilterKeys,
} from "./source-meta";

function makeSession(overrides: Partial<SessionSummary> = {}): SessionSummary {
  return {
    id: "s1",
    model: "gemini-4-neon",
    title: "Test",
    started_at: 1700000000,
    ended_at: null,
    message_count: 1,
    input_tokens: 0,
    output_tokens: 0,
    estimated_cost_usd: null,
    ...overrides,
  };
}

describe("source-meta H220 mobile & IM channel classification", () => {
  it("recognizes mobile client_kind on session, message, and pending admissions", () => {
    expect(MOBILE_ORIGIN_LABEL).toBe("手机端");
    expect(getSourceMeta("mobile")).toMatchObject({ key: "mobile", label: "手机端", tone: "mobile" });
    expect(isMobileClientKind("mobile")).toBe(true);
    expect(isMobileClientKind("desktop")).toBe(false);
    expect(isMobileClientKind(undefined)).toBe(false);

    expect(isMobileSession(makeSession({ initiated_client_kind: "mobile" }))).toBe(true);
    expect(isMobileSession(makeSession({ last_client_kind: "mobile" }))).toBe(true);
    expect(isMobileSession(makeSession({ source: "web", initiated_client_kind: "desktop" }))).toBe(false);
    // Old Core omitting client_kind degrades cleanly
    expect(isMobileSession(makeSession({ source: "web" }))).toBe(false);

    expect(hasMobilePendingClient([{ client: { name: "hermes-ios", kind: "mobile" } }])).toBe(true);
    expect(hasMobilePendingClient([{ client: { name: "hermes-desktop", kind: "desktop" } }])).toBe(false);
    expect(hasMobilePendingClient(undefined)).toBe(false);
  });

  it("canonicalizes IM channel aliases and categorizes local vs IM sessions", () => {
    expect(canonicalChannelKey("weixin")).toBe("wechat");
    expect(canonicalChannelKey("wechat")).toBe("wechat");
    expect(canonicalChannelKey("qqbot")).toBe("qq");
    expect(canonicalChannelKey("lark")).toBe("feishu");
    expect(canonicalChannelKey("feishu")).toBe("feishu");
    expect(canonicalChannelKey("mobile")).toBe("mobile");

    const feishu = makeSession({ source: "feishu" });
    const weixin = makeSession({ source: "weixin" });
    const mobileWeb = makeSession({ source: "web", initiated_client_kind: "mobile" });
    const desktop = makeSession({ source: "gui" });

    expect(isImSession(feishu)).toBe(true);
    expect(isImSession(weixin)).toBe(true);
    expect(isImSession(mobileWeb)).toBe(false);
    expect(isImSession(desktop)).toBe(false);

    expect(sessionOriginCategory(feishu)).toBe("im");
    expect(sessionOriginCategory(mobileWeb)).toBe("local");
    expect(sessionOriginCategory(desktop)).toBe("local");

    expect(sessionChannelKey(feishu)).toBe("feishu");
    expect(sessionChannelKey(weixin)).toBe("wechat");
    expect(sessionChannelKey(mobileWeb)).toBe("mobile");

    expect(sessionMatchesChannelFilter(mobileWeb, "mobile")).toBe(true);
    expect(sessionMatchesChannelFilter(desktop, "mobile")).toBe(false);
    expect(sessionMatchesChannelFilter(weixin, "wechat")).toBe(true);
    expect(sessionMatchesChannelFilter(feishu, "feishu")).toBe(true);
  });

  it("H269: merges gui/desktop/gateway into canonical desktop channel without duplicate 桌面端 labels", () => {
    expect(canonicalChannelKey("gui")).toBe("desktop");
    expect(canonicalChannelKey("desktop")).toBe("desktop");
    expect(canonicalChannelKey("gateway")).toBe("desktop");

    const guiSess = makeSession({ source: "gui" });
    const desktopSess = makeSession({ source: "desktop" });
    const gatewaySess = makeSession({ source: "gateway" });

    expect(sessionSourceFilterKeys(guiSess)).toEqual(["desktop"]);
    expect(sessionSourceFilterKeys(desktopSess)).toEqual(["desktop"]);
    expect(sessionSourceFilterKeys(gatewaySess)).toEqual(["desktop"]);

    expect(sessionMatchesChannelFilter(guiSess, "desktop")).toBe(true);
    expect(sessionMatchesChannelFilter(desktopSess, "desktop")).toBe(true);
    expect(sessionMatchesChannelFilter(gatewaySess, "desktop")).toBe(true);
    expect(sessionMatchesChannelFilter(guiSess, "gateway")).toBe(true);
    expect(getSourceMeta("desktop").label).toBe("桌面端");
  });
});
