import { describe, expect, it } from "vitest";
import {
  HomeChannelMutationResponse,
  HomeChannelTarget,
  MessagingChannelsResponse,
  MessagingPlatformUpdateResponse,
} from "./home-channel";

describe("home-channel protocol schemas (Core 8807c94c866 R2 contract)", () => {
  it("parses GET /api/messaging/channels satellite shared-bot response", () => {
    const parsed = MessagingChannelsResponse.parse({
      profile: "research",
      platforms: [
        {
          platform: "telegram",
          name: "Telegram",
          home_channel: null,
          reachability: { cron: false, send_message: false, notices: false },
          reasons: {
            cron: "home_unset",
            send_message: "home_unset",
            notices: "home_unset",
          },
          candidates: [
            {
              chat_id: "500",
              thread_id: null,
              name: "500",
              chat_type: "route",
              session_id: null,
              reachability: { cron: true, send_message: false, notices: false },
              reasons: { send_message: "shared_bot", notices: "shared_bot" },
            },
          ],
        },
      ],
    });

    expect(parsed.profile).toBe("research");
    expect(parsed.platforms[0]?.home_channel).toBeNull();
    expect(parsed.platforms[0]?.candidates[0]).toMatchObject({
      chat_id: "500",
      thread_id: null,
      chat_type: "route",
      session_id: null,
      reachability: { cron: true, send_message: false, notices: false },
      reasons: { send_message: "shared_bot", notices: "shared_bot" },
    });
  });

  it("normalizes missing or legacy home_channel source to explicit and preserves auto_first_dm", () => {
    const autoHome = HomeChannelTarget.parse({
      chat_id: "oc_1",
      name: "私聊",
      thread_id: "omt_42",
      source: "auto_first_dm",
    });
    expect(autoHome.source).toBe("auto_first_dm");
    expect(autoHome.thread_id).toBe("omt_42");

    const legacyHome = HomeChannelTarget.parse({
      chat_id: "oc_2",
      name: "旧数据",
    });
    expect(legacyHome.source).toBe("explicit");
    expect(legacyHome.thread_id).toBeNull();
  });

  it("parses PUT and DELETE /api/messaging/home-channel responses including live status", () => {
    const setRes = HomeChannelMutationResponse.parse({
      ok: true,
      profile: "research",
      platform: "qqbot",
      home_channel: {
        chat_id: "500",
        name: "研发团队🧑‍💻",
        thread_id: null,
        source: "explicit",
      },
      reachability: { cron: true, send_message: false, notices: false },
      reasons: { send_message: "shared_bot", notices: "shared_bot" },
      hot_served: false,
      live: { applied: false, state: null, detail: "gateway offline" },
    });
    expect(setRes.hot_served).toBe(false);
    expect(setRes.live.applied).toBe(false);
    expect(setRes.home_channel?.name).toBe("研发团队🧑‍💻");

    const clearRes = HomeChannelMutationResponse.parse({
      ok: true,
      profile: "default",
      platform: "feishu",
      home_channel: null,
      reachability: { cron: false, send_message: false, notices: false },
      reasons: {
        cron: "home_unset",
        send_message: "home_unset",
        notices: "home_unset",
      },
      hot_served: true,
      live: { applied: true, state: "connecting" },
    });
    expect(clearRes.home_channel).toBeNull();
    expect(clearRes.live.state).toBe("connecting");
  });

  it("parses PUT /api/messaging/platforms/{platform} update response", () => {
    const parsed = MessagingPlatformUpdateResponse.parse({
      ok: true,
      platform: "feishu",
      hot_served: true,
      live: { applied: true, state: "disabled" },
    });
    expect(parsed.ok).toBe(true);
    expect(parsed.live?.state).toBe("disabled");
  });
});
