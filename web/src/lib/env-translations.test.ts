import { describe, expect, it } from "vitest";
import type { EnvVarInfo } from "@hermes/protocol";
import { translateEnvCategory, translateEnvVar } from "./env-translations";

function envInfo(description: string, category = "tool"): EnvVarInfo {
  return {
    is_set: false,
    redacted_value: null,
    description,
    url: null,
    category,
    is_password: true,
    tools: [],
    advanced: false,
  };
}

describe("translateEnvCategory", () => {
  it("translates known env categories", () => {
    expect(translateEnvCategory("tool")).toBe("工具密钥");
    expect(translateEnvCategory("messaging")).toBe("消息平台");
    expect(translateEnvCategory("skill")).toBe("技能密钥");
    expect(translateEnvCategory("custom")).toBe("自定义");
  });

  it("falls back to the raw category for unknown values", () => {
    expect(translateEnvCategory("unknown_cat")).toBe("unknown_cat");
  });
});

describe("translateEnvVar", () => {
  it("returns Chinese labels and descriptions for tool keys", () => {
    expect(translateEnvVar("EXA_API_KEY", envInfo("Exa API key")).label).toBe("Exa 搜索 API Key");
    expect(translateEnvVar("BROWSERBASE_PROJECT_ID", envInfo("Browserbase project ID")).description).toContain("云浏览器");
  });

  it("returns Chinese labels and descriptions for Feishu and Weixin keys", () => {
    expect(translateEnvVar("FEISHU_APP_SECRET", envInfo("Feishu secret")).label).toBe("飞书 App Secret");
    expect(translateEnvVar("WEIXIN_TOKEN", envInfo("Weixin token")).description).toContain("微信接入");
  });

  it("returns Chinese labels for plugin-provided messaging keys", () => {
    expect(translateEnvVar("DISCORD_ALLOW_ALL_USERS", envInfo("Allow any Discord user")).label).toBe(
      "Discord 允许所有用户",
    );
    expect(translateEnvVar("GOOGLE_CHAT_PROJECT_ID", envInfo("GCP project ID")).description).toContain(
      "Pub/Sub",
    );
    expect(translateEnvVar("IRC_PORT", envInfo("IRC server port")).label).toBe("IRC 端口");
  });

  it("returns Chinese labels for ntfy platform env vars", () => {
    expect(translateEnvVar("NTFY_TOPIC", envInfo("Topic name to subscribe to")).label).toBe("ntfy 订阅主题");
    expect(translateEnvVar("NTFY_TOKEN", envInfo("Bearer token")).description).toContain("Basic auth");
    expect(translateEnvVar("NTFY_ALLOW_ALL_USERS", envInfo("Allow any topic")).label).toBe("ntfy 允许所有主题");
  });

  it("builds Chinese display text for advanced provider env vars", () => {
    expect(translateEnvVar("NOUS_BASE_URL", envInfo("Nous Portal base URL override", "provider"))).toEqual({
      label: "Nous Portal Base URL",
      description: "Nous Portal 自定义 API Base URL，留空使用默认地址。",
    });
    expect(translateEnvVar("OPENROUTER_API_KEY", envInfo("OpenRouter API key", "provider")).description).toBe(
      "OpenRouter API Key，用于访问该模型服务商。",
    );
    expect(translateEnvVar("HERMES_GEMINI_CLIENT_SECRET", envInfo("Google OAuth client secret", "provider")).label).toBe(
      "Gemini OAuth Client Secret",
    );
  });

  it("uses a provider fallback instead of backend English for unknown provider keys", () => {
    expect(translateEnvVar("NEWCO_API_KEY", envInfo("New provider API key", "provider"))).toEqual({
      label: "Newco API Key",
      description: "Newco API Key，用于访问该模型服务商。",
    });
    expect(translateEnvVar("SOME_PROVIDER_CUSTOM_FLAG", envInfo("Some English text", "provider")).description).toBe(
      "模型服务商的高级环境变量，变量名：SOME_PROVIDER_CUSTOM_FLAG。",
    );
  });

  it("covers all 35 newly added non-provider Core env vars with Chinese labels and descriptions", () => {
    const keys = [
      "FIRECRAWL_API_URL",
      "FIRECRAWL_GATEWAY_URL",
      "TOOL_GATEWAY_URL",
      "CONNECTOR_GATEWAY_URL",
      "TOOL_GATEWAY_DOMAIN",
      "TOOL_GATEWAY_SCHEME",
      "TOOL_GATEWAY_USER_TOKEN",
      "PERPLEXITY_API_KEY",
      "KEENABLE_API_KEY",
      "PORCUPINE_ACCESS_KEY",
      "NOTION_API_KEY",
      "LINEAR_API_KEY",
      "TENOR_API_KEY",
      "HINDSIGHT_API_KEY",
      "HINDSIGHT_API_URL",
      "SUPERMEMORY_API_KEY",
      "MEM0_API_KEY",
      "OPENVIKING_API_KEY",
      "OPENVIKING_ENDPOINT",
      "SLACK_ALLOWED_USERS",
      "MATRIX_REQUIRE_MENTION",
      "MATRIX_FREE_RESPONSE_ROOMS",
      "MATRIX_AUTO_THREAD",
      "MATRIX_DM_AUTO_THREAD",
      "MATRIX_DEVICE_ID",
      "MATRIX_RECOVERY_KEY",
      "GATEWAY_ALLOW_ALL_USERS",
      "API_SERVER_ENABLED",
      "API_SERVER_KEY",
      "API_SERVER_PORT",
      "API_SERVER_HOST",
      "API_SERVER_MODEL_NAME",
      "GATEWAY_PROXY_URL",
      "GATEWAY_PROXY_KEY",
      "HERMES_PROXY_TOKEN",
    ];
    expect(keys).toHaveLength(35);
    for (const key of keys) {
      const tr = translateEnvVar(key, envInfo("English fallback", "tool"));
      expect(tr.label, `missing label for ${key}`).not.toBe(key);
      expect(tr.label.trim().length, `empty label for ${key}`).toBeGreaterThan(0);
      expect(/[\u4e00-\u9fff]/.test(tr.description), `description not Chinese for ${key}`).toBe(true);
    }
  });

  it("falls back to backend-provided metadata for unknown keys", () => {
    const translated = translateEnvVar("SOME_NEW_ENV", envInfo("Backend English description"));
    expect(translated).toEqual({
      label: "SOME_NEW_ENV",
      description: "Backend English description",
    });
  });
});
