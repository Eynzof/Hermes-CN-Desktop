import { describe, expect, it } from "vitest";
import {
  BUNDLED_PLUGIN_TRANSLATIONS,
  BUNDLED_PLUGIN_TRANSLATIONS_BY_COMPOSITE,
  translateBundledPlugin,
  translateCapabilityDescription,
  translateCapabilitySummary,
  translateConsentDeltaLine,
  translateScanFindingDescription,
  translateScanSeverity,
} from "./plugin-translations";
import { buildInstalledPlugins, capabilityLabel } from "@/components/plugins/plugin-model";

const CJK_RE = /[\u4e00-\u9fff]/;

const ALL_BUNDLED_PLUGIN_KEYS: ReadonlyArray<readonly [topDir: string, name: string, dir?: string]> = [
  ["browser", "browser-browser-use", "browser_use"],
  ["browser", "browser-browserbase", "browserbase"],
  ["browser", "browser-firecrawl", "firecrawl"],
  ["computer_use", "cua", "cua"],
  ["config_backends", "remote", "remote"],
  ["cron_providers", "chronos", "chronos"],
  ["dashboard_auth", "basic", "basic"],
  ["dashboard_auth", "drain", "drain"],
  ["dashboard_auth", "nous", "nous"],
  ["dashboard_auth", "self-hosted", "self_hosted"],
  ["dashboard_auth", "session-token", "session_token"],
  ["delegation", "default", "default"],
  ["disk-cleanup", "disk-cleanup", "disk-cleanup"],
  ["image_gen", "deepinfra", "deepinfra"],
  ["image_gen", "fal", "fal"],
  ["image_gen", "krea", "krea"],
  ["image_gen", "meta-ai-image-gen", "meta-ai"],
  ["image_gen", "openai-codex", "openai-codex"],
  ["image_gen", "openai", "openai"],
  ["image_gen", "openrouter", "openrouter"],
  ["image_gen", "xai", "xai"],
  ["model-providers", "actual-provider", "actual"],
  ["model-providers", "ai-gateway-provider", "ai-gateway"],
  ["model-providers", "alibaba-coding-plan-provider", "alibaba-coding-plan"],
  ["model-providers", "alibaba-provider", "alibaba"],
  ["model-providers", "anthropic-provider", "anthropic"],
  ["model-providers", "arcee-provider", "arcee"],
  ["model-providers", "azure-foundry-provider", "azure-foundry"],
  ["model-providers", "bedrock-provider", "bedrock"],
  ["model-providers", "commandcode-provider", "commandcode"],
  ["model-providers", "custom-provider", "custom"],
  ["model-providers", "deepinfra-provider", "deepinfra"],
  ["model-providers", "deepseek-provider", "deepseek"],
  ["model-providers", "fireworks-provider", "fireworks"],
  ["model-providers", "gmi-provider", "gmi"],
  ["model-providers", "huggingface-provider", "huggingface"],
  ["model-providers", "kilocode-provider", "kilocode"],
  ["model-providers", "kimi-coding-provider", "kimi-coding"],
  ["model-providers", "lmstudio-provider", "lmstudio"],
  ["model-providers", "meta-ai-provider", "meta-ai"],
  ["model-providers", "minimax-provider", "minimax"],
  ["model-providers", "nebius-token-factory-provider", "nebius-token-factory"],
  ["model-providers", "nous-provider", "nous"],
  ["model-providers", "novita-provider", "novita"],
  ["model-providers", "nvidia-provider", "nvidia"],
  ["model-providers", "ollama-cloud-provider", "ollama-cloud"],
  ["model-providers", "openai-codex-provider", "openai-codex"],
  ["model-providers", "opencode-zen-provider", "opencode-zen"],
  ["model-providers", "openrouter-provider", "openrouter"],
  ["model-providers", "qwen-oauth-provider", "qwen-oauth"],
  ["model-providers", "router-provider", "router"],
  ["model-providers", "stepfun-provider", "stepfun"],
  ["model-providers", "tencent-tokenhub-provider", "tencent-tokenhub"],
  ["model-providers", "upstage-provider", "upstage"],
  ["model-providers", "vertex-provider", "vertex"],
  ["model-providers", "volcengine-provider", "volcengine"],
  ["model-providers", "xai-provider", "xai"],
  ["model-providers", "xiaomi-provider", "xiaomi"],
  ["model-providers", "zai-provider", "zai"],
  ["platforms", "a2a-platform", "a2a"],
  ["platforms", "bluebubbles-platform", "bluebubbles"],
  ["platforms", "buzz-platform", "buzz"],
  ["platforms", "discord-platform", "discord"],
  ["platforms", "email-platform", "email"],
  ["platforms", "google_chat-platform", "google_chat"],
  ["platforms", "irc-platform", "irc"],
  ["platforms", "line-platform", "line"],
  ["platforms", "matrix-platform", "matrix"],
  ["platforms", "mattermost-platform", "mattermost"],
  ["platforms", "ntfy-platform", "ntfy"],
  ["platforms", "photon-platform", "photon"],
  ["platforms", "raft-platform", "raft"],
  ["platforms", "signal-platform", "signal"],
  ["platforms", "simplex-platform", "simplex"],
  ["platforms", "slack-platform", "slack"],
  ["platforms", "sms-platform", "sms"],
  ["platforms", "teams-platform", "teams"],
  ["platforms", "telegram-platform", "telegram"],
  ["platforms", "whatsapp-platform", "whatsapp"],
  ["platforms", "whatsapp_cloud-platform", "whatsapp_cloud"],
  ["security-guidance", "security-guidance", "security-guidance"],
  ["video_gen", "deepinfra", "deepinfra"],
  ["video_gen", "fal", "fal"],
  ["video_gen", "openrouter", "openrouter"],
  ["video_gen", "xai", "xai"],
  ["web", "web-brave-free", "brave_free"],
  ["web", "web-ddgs", "ddgs"],
  ["web", "web-exa", "exa"],
  ["web", "web-firecrawl", "firecrawl"],
  ["web", "web-keenable", "keenable"],
  ["web", "web-openai-native", "openai_native"],
  ["web", "web-parallel", "parallel"],
  ["web", "web-perplexity", "perplexity"],
  ["web", "web-searxng", "searxng"],
  ["web", "web-tavily", "tavily"],
  ["web", "web-xai", "xai"],
];

describe("plugin-translations", () => {
  it("covers all 96 Core v1.0-stable bundled plugins with Chinese displayName and description", () => {
    expect(ALL_BUNDLED_PLUGIN_KEYS).toHaveLength(96);
    expect(Object.keys(BUNDLED_PLUGIN_TRANSLATIONS)).toHaveLength(92);
    expect(Object.keys(BUNDLED_PLUGIN_TRANSLATIONS_BY_COMPOSITE)).toHaveLength(8);

    for (const [topDir, name, dir] of ALL_BUNDLED_PLUGIN_KEYS) {
      const tr = translateBundledPlugin(name, dir ? { category: topDir, dir } : undefined);
      expect(tr, `missing bundled plugin translation for ${topDir}/${name}`).not.toBeNull();
      expect(tr!.displayName.trim().length, `empty displayName for ${topDir}/${name}`).toBeGreaterThan(0);
      expect(tr!.displayName, `untranslated displayName for ${topDir}/${name}`).not.toBe(name);
      expect(CJK_RE.test(tr!.description), `description not Chinese for ${topDir}/${name}`).toBe(true);
    }
  });

  it("disambiguates duplicate image_gen vs video_gen plugins using composite keys", () => {
    for (const name of ["deepinfra", "fal", "openrouter", "xai"]) {
      const img = translateBundledPlugin(name, { category: "image_gen", dir: name });
      const vid = translateBundledPlugin(name, { category: "video_gen", dir: name });
      expect(img?.displayName).toContain("图片生成");
      expect(vid?.displayName).toContain("视频生成");
      expect(img?.description).not.toBe(vid?.description);
    }
  });

  it("translates bundled English rows in buildInstalledPlugins while keeping Chinese overrides intact", () => {
    const summary = buildInstalledPlugins(
      {
        plugins: [
          {
            name: "deepinfra",
            version: "1.0.0",
            description: "DeepInfra video generation backend",
            source: "bundled",
            runtime_status: "enabled",
            has_dashboard_manifest: false,
            dashboard_manifest: null,
            path: "/app/plugins/video_gen/deepinfra",
            can_remove: false,
            can_update_git: false,
            auth_required: false,
            auth_command: "",
            user_hidden: false,
            removed_reason: null,
          },
          {
            name: "chronos",
            version: "1.0.0",
            description: "自定义中文调度说明",
            source: "bundled",
            runtime_status: "enabled",
            has_dashboard_manifest: false,
            dashboard_manifest: null,
            path: "/app/plugins/cron_providers/chronos",
            can_remove: false,
            can_update_git: false,
            auth_required: false,
            auth_command: "",
            user_hidden: false,
            removed_reason: null,
          },
        ],
        orphan_dashboard_plugins: [],
      },
      undefined,
    );

    const video = summary.items.find((item) => item.id === "deepinfra");
    expect(video?.displayName).toBe("DeepInfra 视频生成");
    expect(video?.description).toContain("视频生成后端");

    const chronos = summary.items.find((item) => item.id === "chronos");
    expect(chronos?.displayName).toBe("Chronos 托管定时调度");
    expect(chronos?.description).toBe("自定义中文调度说明");
  });

  it("localizes security-review severities, capabilities, delta lines, summaries, and preserves unknown details", () => {
    expect(translateScanSeverity("dangerous")).toBe("高危拦截");
    expect(translateScanSeverity("caution")).toBe("需确认");
    expect(translateScanSeverity("unknown_level")).toBe("安全提示");

    expect(translateCapabilityDescription("llm.side_question", "Ask a short follow-up question.")).toBe(
      "允许在每轮回复结束后发起额外追问。",
    );
    expect(translateCapabilityDescription("custom.cap", "Calls internal widget API")).toBe(
      "权限说明（原文）：Calls internal widget API",
    );

    expect(translateScanFindingDescription("Dynamic eval call")).toContain("动态代码求值");
    expect(translateScanFindingDescription("Attempts to exfiltrate secrets")).toContain("密钥、令牌或环境变量");
    expect(translateScanFindingDescription("Unusual custom AST pattern XYZ")).toBe(
      "检测到安全风险提示（原文：Unusual custom AST pattern XYZ）",
    );

    expect(translateConsentDeltaLine("tools: firecrawl_crawl", capabilityLabel)).toBe(
      "新增工具：firecrawl_crawl",
    );
    expect(translateConsentDeltaLine("capabilities: llm.side_question", capabilityLabel)).toBe(
      "新增系统权限：回合后发起附加追问",
    );
    expect(translateCapabilitySummary("2 tools, 1 hook")).toBe("2 个工具、1 个钩子");
  });
});
