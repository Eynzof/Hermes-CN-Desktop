import { MessagingPlatformInfo } from "@hermes/protocol";
import { describe, expect, it } from "vitest";
import {
  HOME_CHANNEL_REASON_LABELS,
  OLD_KERNEL_HOME_CHANNEL_MESSAGE,
  buildDeleteHomeChannelUrl,
  buildMessagingChannelsUrl,
  buildSetHomeChannelBody,
  buildSetHomeChannelUrl,
  buildUpdateMessagingPlatformUrl,
  formatHomeChannelLiveStatus,
  homeChannelReasonText,
  homeChannelSourceLabel,
  homeChannelTargetKey,
  isHomeChannelUnsupportedError,
  parseHomeChannelError,
  resolvePlatformClearEnvKeys,
} from "./home-channel";

describe("home-channel URL, payload, and key helpers", () => {
  it("always includes explicit ?profile= in URLs including ?profile=default", () => {
    expect(buildMessagingChannelsUrl(undefined)).toBe("/api/messaging/channels?profile=default");
    expect(buildMessagingChannelsUrl("default")).toBe("/api/messaging/channels?profile=default");
    expect(buildMessagingChannelsUrl("default", { platform: "qqbot", limit: 20 })).toBe(
      "/api/messaging/channels?profile=default&platform=qqbot&limit=20",
    );
    expect(buildMessagingChannelsUrl("research", { platform: "feishu", limit: 250 })).toBe(
      "/api/messaging/channels?profile=research&platform=feishu&limit=100",
    );
    expect(buildSetHomeChannelUrl("default")).toBe("/api/messaging/home-channel?profile=default");
    expect(buildDeleteHomeChannelUrl("default", "feishu")).toBe(
      "/api/messaging/home-channel?profile=default&platform=feishu",
    );
    expect(buildUpdateMessagingPlatformUrl("qqbot", "default")).toBe(
      "/api/messaging/platforms/qqbot?profile=default",
    );
  });

  it("builds strict PUT body with no profile key and normalizes empty thread_id/name", () => {
    const body = buildSetHomeChannelBody({
      platform: "feishu",
      chat_id: "oc_123",
      thread_id: "",
      name: "  研发团队🧑‍💻  ",
    });
    expect(body).toEqual({
      platform: "feishu",
      chat_id: "oc_123",
      thread_id: null,
      name: "研发团队🧑‍💻",
    });
    expect("profile" in body).toBe(false);

    const noName = buildSetHomeChannelBody({
      platform: "feishu",
      chat_id: "oc_123",
      thread_id: "omt_9",
      name: "   ",
    });
    expect(noName).toEqual({
      platform: "feishu",
      chat_id: "oc_123",
      thread_id: "omt_9",
    });
  });

  it("keys targets strictly by (platform, chat_id, thread_id ?? '') without collapsing topics", () => {
    const root = homeChannelTargetKey("feishu", "oc_group", null);
    const topicA = homeChannelTargetKey("feishu", "oc_group", "omt_a");
    const topicB = homeChannelTargetKey("feishu", "oc_group", "omt_b");
    const sameRoot = homeChannelTargetKey("feishu", "oc_group", undefined);
    expect(root).toBe(sameRoot);
    expect(root).not.toBe(topicA);
    expect(topicA).not.toBe(topicB);
  });

  it("maps source labels and every R2 section 4 reason code to Chinese copy", () => {
    expect(homeChannelSourceLabel("auto_first_dm")).toBe("首条私聊自动设为");
    expect(homeChannelSourceLabel("explicit")).toBe("手动设置");
    expect(homeChannelSourceLabel(null)).toBe("手动设置");

    for (const [code, label] of Object.entries(HOME_CHANNEL_REASON_LABELS)) {
      expect(homeChannelReasonText(code)).toBe(label);
    }
    expect(homeChannelReasonText("shared_bot")).toBe("共享机器人不支持此能力");
    expect(homeChannelReasonText("other_bot_owned")).toContain("不能借用默认机器人主动发送");
    expect(homeChannelReasonText("different_bot")).toBe("该对话属于其他机器人或已绑定到其他档案");
    expect(homeChannelReasonText("different_profile")).toBe("该对话属于其他机器人或已绑定到其他档案");
  });

  it("formats hot_served / live status honestly without claiming external delivery", () => {
    const hotOk = formatHomeChannelLiveStatus({
      hot_served: true,
      live: { applied: true, state: "connected" },
    });
    expect(hotOk.tone).toBe("ok");
    expect(hotOk.text).toContain("新配置已立即生效");

    const connecting = formatHomeChannelLiveStatus({
      hot_served: true,
      live: { applied: true, state: "connecting" },
    });
    expect(connecting.tone).toBe("info");
    expect(connecting.text).toContain("重连并同步配置");

    const cold = formatHomeChannelLiveStatus(
      {
        hot_served: false,
        live: { applied: false, detail: "gateway not running" },
      },
      "clear",
    );
    expect(cold.tone).toBe("warn");
    expect(cold.text).toContain("已清空");
    expect(cold.text).toContain("gateway not running");
  });
});

describe("home-channel error parsing & old-kernel detection", () => {
  it("treats 404 Not Found and 405 Method Not Allowed as old-kernel unsupported, but keeps 404 missing profile distinct", () => {
    expect(isHomeChannelUnsupportedError(new Error('HTTP 404: {"detail":"Not Found"}'))).toBe(true);
    expect(
      isHomeChannelUnsupportedError(new Error('HTTP 405: {"detail":"Method Not Allowed"}')),
    ).toBe(true);
    expect(
      isHomeChannelUnsupportedError(
        new Error('HTTP 404: {"detail":"Profile \'ghost\' does not exist."}'),
      ),
    ).toBe(false);

    const parsedUnsupported = parseHomeChannelError(new Error('HTTP 404: {"detail":"Not Found"}'));
    expect(parsedUnsupported.unsupported).toBe(true);
    expect(parsedUnsupported.message).toBe(OLD_KERNEL_HOME_CHANNEL_MESSAGE);

    const parsedMissingProfile = parseHomeChannelError(
      new Error('HTTP 404: {"detail":"Profile \'ghost\' does not exist."}'),
    );
    expect(parsedMissingProfile.unsupported).toBe(false);
    expect(parsedMissingProfile.code).toBe("profile_not_found");
  });

  it("parses 409 channel_unreachable structured detail with reachability and reasons", () => {
    const error = new Error(
      `HTTP 409: ${JSON.stringify({
        detail: {
          code: "channel_unreachable",
          reachability: { cron: false, send_message: false, notices: false },
          reasons: {
            cron: "no_matching_route",
            send_message: "no_matching_route",
            notices: "no_matching_route",
          },
        },
      })}`,
    );
    const parsed = parseHomeChannelError(error);
    expect(parsed.status).toBe(409);
    expect(parsed.code).toBe("channel_unreachable");
    expect(parsed.reachability).toEqual({ cron: false, send_message: false, notices: false });
    expect(parsed.reasons?.cron).toBe("no_matching_route");
    expect(parsed.message).toContain("该对话或话题未绑定到当前档案");
  });

  it("parses 422 validation array detail and plain string detail", () => {
    const arrayErr = new Error(
      `HTTP 422: ${JSON.stringify({
        detail: [{ loc: ["body", "chat_id"], msg: "String should have at least 1 character" }],
      })}`,
    );
    const parsedArray = parseHomeChannelError(arrayErr);
    expect(parsedArray.status).toBe(422);
    expect(parsedArray.code).toBe("validation_error");
    expect(parsedArray.message).toContain("body.chat_id");

    const strErr = new Error('HTTP 403: {"detail":"profile_scope_mismatch"}');
    const parsedStr = parseHomeChannelError(strErr);
    expect(parsedStr.code).toBe("profile_scope_mismatch");
    expect(parsedStr.message).toContain("鉴权不匹配");
  });
});

describe("resolvePlatformClearEnvKeys", () => {
  it("intersects clear_env against Core's declared env_vars to prevent HTTP 400 on cn.16 and v1.0.9", () => {
    const qqInfo = MessagingPlatformInfo.parse({
      id: "qqbot",
      name: "QQ Bot",
      env_vars: [
        { key: "QQ_APP_ID", required: true },
        { key: "QQ_CLIENT_SECRET", required: true, is_password: true },
        { key: "QQ_ALLOWED_USERS", required: false },
        { key: "QQBOT_HOME_CHANNEL", required: false },
        // Note: QQ_HOME_CHANNEL is NOT declared in qqbot/plugin.yaml
      ],
    });
    const keys = resolvePlatformClearEnvKeys("qqbot", qqInfo);
    expect(keys).toContain("QQ_APP_ID");
    expect(keys).toContain("QQ_CLIENT_SECRET");
    expect(keys).toContain("QQ_ALLOWED_USERS");
    expect(keys).toContain("QQBOT_HOME_CHANNEL");
    expect(keys).not.toContain("QQ_HOME_CHANNEL");
  });

  it("falls back to minimal universally declared required keys when platformInfo is absent", () => {
    expect(resolvePlatformClearEnvKeys("feishu", null)).toEqual([
      "FEISHU_APP_ID",
      "FEISHU_APP_SECRET",
    ]);
    expect(resolvePlatformClearEnvKeys("weixin", undefined)).toEqual([
      "WEIXIN_ACCOUNT_ID",
      "WEIXIN_TOKEN",
    ]);
    expect(resolvePlatformClearEnvKeys("telegram", null)).toEqual([
      "TELEGRAM_BOT_TOKEN",
    ]);
  });

  it("intersects telegram clear_env with Core declared env_vars so hidden keys are never sent", () => {
    const telegramInfo = MessagingPlatformInfo.parse({
      id: "telegram",
      name: "Telegram",
      env_vars: [
        { key: "TELEGRAM_BOT_TOKEN", required: true, is_password: true },
        { key: "TELEGRAM_ALLOWED_USERS", required: false },
        { key: "TELEGRAM_WEBHOOK_SECRET", required: false, is_password: true },
        { key: "TELEGRAM_CUSTOM_UNOWNED_KEY", required: false },
      ],
    });
    const keys = resolvePlatformClearEnvKeys("telegram", telegramInfo);
    expect(keys).toEqual([
      "TELEGRAM_BOT_TOKEN",
      "TELEGRAM_ALLOWED_USERS",
      "TELEGRAM_WEBHOOK_SECRET",
    ]);
    expect(keys).not.toContain("TELEGRAM_PROXY");
    expect(keys).not.toContain("TELEGRAM_CUSTOM_UNOWNED_KEY");
  });

  it("P1-2: restricts clear_env to platform-owned allowlist and never deletes wecom_callback or QQ_STT_API_KEY", () => {
    const wecomInfo = MessagingPlatformInfo.parse({
      id: "wecom",
      name: "WeCom",
      env_vars: [
        { key: "WECOM_BOT_ID", required: true },
        { key: "WECOM_SECRET", required: true, is_password: true },
        { key: "WECOM_ALLOWED_USERS", required: false },
        { key: "WECOM_ALLOW_ALL_USERS", required: false },
        { key: "WECOM_GROUP_ALLOWED_USERS", required: false },
        { key: "WECOM_HOME_CHANNEL", required: false },
        // Core prefix-discovery merges sibling wecom_callback fields into wecom's env_vars row:
        { key: "WECOM_CALLBACK_CORP_ID", required: false },
        { key: "WECOM_CALLBACK_CORP_SECRET", required: false, is_password: true },
        { key: "WECOM_CALLBACK_TOKEN", required: false, is_password: true },
        { key: "WECOM_CALLBACK_ENCODING_AES_KEY", required: false, is_password: true },
        { key: "WECOM_CALLBACK_ALLOWED_USERS", required: false },
      ],
    });
    const wecomKeys = resolvePlatformClearEnvKeys("wecom", wecomInfo);
    expect(wecomKeys).toEqual(
      expect.arrayContaining([
        "WECOM_BOT_ID",
        "WECOM_SECRET",
        "WECOM_ALLOWED_USERS",
        "WECOM_ALLOW_ALL_USERS",
        "WECOM_GROUP_ALLOWED_USERS",
        "WECOM_HOME_CHANNEL",
      ]),
    );
    expect(wecomKeys).not.toContain("WECOM_CALLBACK_CORP_ID");
    expect(wecomKeys).not.toContain("WECOM_CALLBACK_CORP_SECRET");
    expect(wecomKeys).not.toContain("WECOM_CALLBACK_TOKEN");
    expect(wecomKeys).not.toContain("WECOM_CALLBACK_ENCODING_AES_KEY");
    expect(wecomKeys).not.toContain("WECOM_CALLBACK_ALLOWED_USERS");

    const qqInfo = MessagingPlatformInfo.parse({
      id: "qqbot",
      name: "QQ Bot",
      env_vars: [
        { key: "QQ_APP_ID", required: true },
        { key: "QQ_CLIENT_SECRET", required: true, is_password: true },
        { key: "QQ_ALLOWED_USERS", required: false },
        { key: "QQ_GROUP_ALLOWED_USERS", required: false },
        { key: "QQ_ALLOW_ALL_USERS", required: false },
        { key: "QQ_HOME_CHANNEL", required: false },
        { key: "QQ_STT_API_KEY", required: false, is_password: true },
      ],
    });
    const qqKeys = resolvePlatformClearEnvKeys("qqbot", qqInfo);
    expect(qqKeys).toEqual(
      expect.arrayContaining([
        "QQ_APP_ID",
        "QQ_CLIENT_SECRET",
        "QQ_ALLOWED_USERS",
        "QQ_GROUP_ALLOWED_USERS",
        "QQ_ALLOW_ALL_USERS",
        "QQ_HOME_CHANNEL",
      ]),
    );
    expect(qqKeys).not.toContain("QQ_STT_API_KEY");
  });
});
