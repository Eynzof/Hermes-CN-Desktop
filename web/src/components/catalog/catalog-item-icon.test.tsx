// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PluginCatalogEntry } from "@hermes/protocol";
import { CatalogPanel } from "@/components/plugins/catalog-panel";
import { PluginCard } from "@/components/plugins/plugin-card";
import type { InstalledPluginView } from "@/components/plugins/plugin-model";
import { CATALOG_ASSET_ICONS } from "./catalog-asset-icons";
import {
  CatalogItemIcon,
  isSafeCatalogImageUrl,
  resolveCatalogIcon,
  stripDisclosureBoilerplate,
} from "./index";

afterEach(() => {
  cleanup();
});

const LIVE_26_CN_CURATED_SKILLS = [
  "agent-merge-conflict-arbiter",
  "baoyu-comic",
  "blogwatcher",
  "code-wiki",
  "creative-ideation",
  "decision-questionnaire",
  "design-md",
  "draw-your-font",
  "dynamic-workflow",
  "grill-me",
  "hermes-agent-skill-authoring",
  "jupyter-notebook",
  "live-dashboard",
  "mcporter",
  "memento-flashcards",
  "one-three-one-rule",
  "page-agent",
  "pr-lens",
  "rss-feeds",
  "setup-wizard-generator",
  "simple-english",
  "siyuan",
  "sketch",
  "social-media-content-calendar",
  "songsee",
  "subagent-driven-development",
] as const;

describe("resolveCatalogIcon", () => {
  it("resolves Gmail via slug, google-mail alias, title, or description to the colorful Gmail icon", () => {
    const variants = [
      { name: "gmail" },
      { name: "google-mail" },
      { name: "inbox-agent", title: "Gmail 收件箱助手" },
      { name: "mail-helper", description: "Reads and drafts messages in Gmail via OAuth" },
    ];
    for (const input of variants) {
      const resolved = resolveCatalogIcon(input);
      expect(resolved.kind).toBe("brand-svg");
      expect(resolved.id).toBe("gmail");
      expect(resolved.tier).toBe("brand");
    }
  });

  it("maps ALL 26 live CN curated skills 1-to-1 to distinct non-generic colorful icons", () => {
    const seenIds = new Set<string>();
    for (const slug of LIVE_26_CN_CURATED_SKILLS) {
      const resolved = resolveCatalogIcon({ name: slug, category: "general" });
      expect(resolved.tier, `${slug} should not fall back to generic category`).not.toBe("category");
      expect(resolved.id, `${slug} should not fall back to cat-general`).not.toBe("cat-general");
      expect(seenIds.has(resolved.id), `duplicate icon id "${resolved.id}" for "${slug}"`).toBe(false);
      seenIds.add(resolved.id);
    }
    expect(seenIds.size).toBe(26);
  });

  it("matches real-world brand & tool keywords across name, title, description, and tags", () => {
    const cases: Array<{ input: Parameters<typeof resolveCatalogIcon>[0]; expectedId: string }> = [
      { input: { name: "github-pr-helper" }, expectedId: "github" },
      { input: { name: "notion-sync", title: "Notion 知识库同步" }, expectedId: "notion" },
      { input: { name: "feishu-bot", title: "飞书消息机器人" }, expectedId: "feishu" },
      { input: { name: "docker-ops", description: "Manage Docker compose stacks" }, expectedId: "docker" },
      { input: { name: "jupyter-live-kernel" }, expectedId: "jupyter" },
      { input: { name: "siyuan-notes", title: "思源笔记助手" }, expectedId: "siyuan" },
      { input: { name: "sketch-export" }, expectedId: "sketch" },
      { input: { name: "telegram-notify" }, expectedId: "telegram" },
      { input: { name: "daily-rss-reader", tags: ["rss"] }, expectedId: "rss-feeds" },
      { input: { name: "finance-model", description: "Generate Excel xlsx models" }, expectedId: "excel" },
      { input: { name: "deck-maker", description: "Build pptx presentations" }, expectedId: "powerpoint" },
      { input: { name: "comfyui-runner" }, expectedId: "comfyui" },
      { input: { name: "obsidian-vault" }, expectedId: "obsidian" },
      { input: { name: "linear-triage" }, expectedId: "linear" },
      { input: { name: "figma-tokens" }, expectedId: "figma" },
      { input: { name: "pdf-extractor" }, expectedId: "pdf" },
      { input: { name: "youtube-summarizer" }, expectedId: "youtube" },
      { input: { name: "spotify-dj" }, expectedId: "spotify" },
      { input: { name: "solana-balance" }, expectedId: "solana" },
      { input: { name: "evm-gas-check" }, expectedId: "ethereum" },
      { input: { name: "stripe-billing" }, expectedId: "stripe" },
      { input: { name: "postgres-tuning" }, expectedId: "postgres" },
      { input: { name: "supabase-auth" }, expectedId: "supabase" },
      { input: { name: "cloudflare-workers" }, expectedId: "cloudflare" },
      { input: { name: "web-firecrawl" }, expectedId: "firecrawl" },
      { input: { name: "web-tavily" }, expectedId: "tavily" },
      { input: { name: "slack-alerts" }, expectedId: "slack" },
      { input: { name: "discord-mod" }, expectedId: "discord" },
      { input: { name: "wecom-robot", title: "企业微信审批" }, expectedId: "wecom" },
      { input: { name: "weixin-bridge", title: "微信接入" }, expectedId: "weixin" },
      { input: { name: "qq-bot" }, expectedId: "qq" },
      { input: { name: "dingtalk-push" }, expectedId: "dingtalk" },
      { input: { name: "browser-automation-agent" }, expectedId: "chromium" },
    ];

    for (const { input, expectedId } of cases) {
      expect(resolveCatalogIcon(input).id, JSON.stringify(input)).toBe(expectedId);
    }
  });

  it("produces distinct colorful category fallback icons for unmapped skills & plugins", () => {
    const categories = [
      "autonomous-ai-agents",
      "creative",
      "software-development",
      "productivity",
      "data-science",
      "research",
      "communication",
      "devops",
      "finance",
      "media",
      "mcp",
      "note-taking",
      "security",
      "email",
      "blockchain",
      "web-development",
      "health",
      "gaming",
      "smart-home",
      "social-media",
      "memory",
      "platforms",
      "general",
    ];
    const resolvedIds = categories.map((category, index) => {
      const icon = resolveCatalogIcon({
        name: `custom-unmapped-item-${index}`,
        description: "自定义扩展项",
        category,
      });
      expect(icon.tier, `category ${category}`).toBe("category");
      expect(icon.accent).toMatch(/^#[0-9A-Fa-f]{6}$/);
      return icon.id;
    });
    expect(new Set(resolvedIds).size).toBe(categories.length);
  });

  it("prevents false-positive brand hijacking on generic English words and plugin Disclosure boilerplate", () => {
    // 1. Tightened generic words (parallel, maps, teams, vertex, container, hue, atom)
    expect(
      resolveCatalogIcon({
        name: "simplify-code",
        title: "代码精简重构",
        description: "Parallel 4-agent cleanup to simplify recent diffs",
        category: "software-development",
      }).id,
    ).toBe("cat-code");

    expect(
      resolveCatalogIcon({
        name: "mind-map-generator",
        title: "思维导图生成",
        description: "Generate structured mind maps from notes",
        category: "productivity",
      }).id,
    ).toBe("cat-productivity");

    expect(
      resolveCatalogIcon({
        name: "aegis-gate",
        title: "Aegis Gate",
        description: "Policy engine that maps spending rules to approval gates",
        category: "security",
      }).id,
    ).toBe("cat-security");

    expect(
      resolveCatalogIcon({
        name: "code-map",
        title: "防漏改代码地图",
        description: "按代码路径维护一起改、踩过的雷与验证命令",
        category: "software-development",
      }).id,
    ).toBe("cat-code");

    expect(
      resolveCatalogIcon({
        name: "agent-teams",
        title: "Agent Teams",
        description: "Coordinate multi-agent teams on complex projects",
        category: "autonomous-ai-agents",
      }).id,
    ).toBe("cat-agents");

    expect(
      resolveCatalogIcon({
        name: "linear-regression",
        title: "Linear Regression",
        description: "Fit ordinary least squares linear regression models",
        category: "data-science",
      }).id,
    ).toBe("cat-data");

    expect(
      resolveCatalogIcon({
        name: "excel-at-interviews",
        title: "Excel at Interviews",
        description: "Practice behavioral questions so you excel at technical interviews",
        category: "communication",
      }).id,
    ).toBe("cat-communication");

    expect(
      resolveCatalogIcon({
        name: "pagination-helper",
        title: "Pagination Helper",
        description: "Implement cursor-based pagination for REST endpoints",
        category: "web-development",
      }).id,
    ).toBe("cat-web");

    expect(
      resolveCatalogIcon({
        name: "css-container-helper",
        title: "CSS Container Queries",
        description: "Author responsive layout rules with CSS container queries",
        category: "web-development",
      }).id,
    ).toBe("cat-web");

    expect(
      resolveCatalogIcon({
        name: "color-palette",
        title: "Color Palette",
        description: "Generate accessible color ramps by adjusting hue and luminance",
        category: "creative",
      }).id,
    ).toBe("cat-creative");

    expect(
      resolveCatalogIcon({
        name: "vertex-shader",
        title: "Vertex Shader Helper",
        description: "Write GLSL vertex and fragment shaders",
        category: "creative",
      }).id,
    ).toBe("cat-creative");

    expect(
      resolveCatalogIcon({
        name: "jotai-atom-helper",
        title: "State Atom Helper",
        description: "Organize reactive state atoms and meta-programming hooks",
        category: "software-development",
      }).id,
    ).toBe("cat-code");

    // 2. Disclosure boilerplate & runtime mentions must NEVER mis-brand unrelated plugins
    const disclosuredDescription =
      "Automated weekly summary helper. Disclosure — Requires Node.js 18+, git, gh CLI from GitHub release archive built by Nous Research.";
    expect(stripDisclosureBoilerplate(disclosuredDescription)).toBe(
      "Automated weekly summary helper.",
    );
    const pluginIcon = resolveCatalogIcon({
      name: "team-pulse-digest",
      title: "Team Pulse Digest",
      description: disclosuredDescription,
      category: "automation",
      tags: ["pulse_digest"],
    });
    expect(pluginIcon.id).toBe("cat-automation");
    expect(["nodejs", "git", "github", "nous", "python", "teams"]).not.toContain(
      pluginIcon.id,
    );

    // Also strips "Disclosure:" colon variant even with proper-noun brands inside the disclaimer
    const colonDisclosureIcon = resolveCatalogIcon({
      name: "custom-audit-helper",
      description:
        "Audits local workspace policies. Disclosure: Distributed via GitHub, optionally interoperates with Docker or Stripe webhooks.",
      category: "security",
    });
    expect(colonDisclosureIcon.id).toBe("cat-security");
  });

  it("marks dark-ink / currentColor bundled SVG assets as mono so dark mode inverts cleanly", () => {
    expect(CATALOG_ASSET_ICONS.bailian.mono).toBe(true);
    expect(CATALOG_ASSET_ICONS["xiaomi-mimo"].mono).toBe(true);
    expect(CATALOG_ASSET_ICONS.opencode.mono).toBe(true);
  });

  it("validates safe catalog image URLs strictly", () => {
    expect(isSafeCatalogImageUrl("https://raw.githubusercontent.com/org/repo/main/icon.png")).toBe(true);
    expect(isSafeCatalogImageUrl("data:image/png;base64,iVBORw0KGgo=")).toBe(true);
    expect(isSafeCatalogImageUrl("data:image/webp;base64,UklGRh4AAABXRUJQ")).toBe(true);
    expect(isSafeCatalogImageUrl("")).toBe(false);
    expect(isSafeCatalogImageUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeCatalogImageUrl("http://insecure.example.com/icon.png")).toBe(false);
    // Reject SVG data URLs & malformed data URLs
    expect(isSafeCatalogImageUrl("data:image/svg+xml,<svg onload=alert(1)/>")).toBe(false);
    expect(isSafeCatalogImageUrl("data:image/svg+xml;base64,PHN2Zy8+")).toBe(false);
    expect(isSafeCatalogImageUrl("data:image/png,not-base64")).toBe(false);
    expect(isSafeCatalogImageUrl("data:image/png;base64,")).toBe(false);
    // Reject embedded credentials, dotless hosts, loopback, and link-local literals
    expect(isSafeCatalogImageUrl("https://user:pass@example.com/icon.png")).toBe(false);
    expect(isSafeCatalogImageUrl("https://user@example.com/icon.png")).toBe(false);
    expect(isSafeCatalogImageUrl("https://localhost/icon.png")).toBe(false);
    expect(isSafeCatalogImageUrl("https://intranet/icon.png")).toBe(false);
    expect(isSafeCatalogImageUrl("https://169.254.169.254/latest/meta-data")).toBe(false);
    expect(isSafeCatalogImageUrl("https://[fe80::1]/icon.png")).toBe(false);
    expect(isSafeCatalogImageUrl("https://127.0.0.1/icon.png")).toBe(false);
  });
});

describe("CatalogItemIcon component", () => {
  it("renders inline colorful SVG for Gmail and every live CN curated skill without broken images", () => {
    const { container, rerender } = render(
      <CatalogItemIcon name="gmail" title="Gmail" category="email" />,
    );
    const tile = container.querySelector('[data-catalog-icon="gmail"]');
    expect(tile).toBeTruthy();
    expect(tile?.querySelector("svg")).toBeTruthy();

    for (const slug of LIVE_26_CN_CURATED_SKILLS) {
      rerender(<CatalogItemIcon name={slug} category="general" />);
      const rendered = container.querySelector("[data-catalog-icon]");
      expect(rendered?.getAttribute("data-catalog-icon")).not.toBe("cat-general");
      expect(rendered?.querySelector("svg, img")).toBeTruthy();
    }
  });

  it("renders Tier 1 imageUrl as lazy <img> and cleanly falls back to Tier 2 brand icon on error", () => {
    const { container } = render(
      <CatalogItemIcon
        name="gmail-sync-plugin"
        title="Gmail Sync"
        category="email"
        imageUrl="https://raw.githubusercontent.com/acme/gmail-sync/main/logo.png"
      />,
    );

    const tile = container.querySelector("[data-catalog-icon]")!;
    expect(tile.getAttribute("data-catalog-icon-tier")).toBe("image");
    const img = tile.querySelector("img")!;
    expect(img).toBeTruthy();
    expect(img.getAttribute("src")).toBe(
      "https://raw.githubusercontent.com/acme/gmail-sync/main/logo.png",
    );
    expect(img.getAttribute("loading")).toBe("lazy");
    expect(img.getAttribute("referrerpolicy")).toBe("no-referrer");

    // Simulate broken remote image -> cleanly falls back to colorful Gmail SVG with zero broken <img>
    fireEvent.error(img);
    expect(tile.getAttribute("data-catalog-icon")).toBe("gmail");
    expect(tile.getAttribute("data-catalog-icon-tier")).toBe("brand");
    expect(tile.querySelector("img")).toBeNull();
    expect(tile.querySelector("svg")).toBeTruthy();
  });

  it("renders colorful icons inside Plugin Catalog cards (with image fallback) and Installed Plugin cards", () => {
    const catalogEntries: PluginCatalogEntry[] = [
      {
        name: "gmail-assistant",
        title: "Gmail Assistant",
        description: "Manage Gmail threads and drafts.",
        repo: "https://github.com/acme/gmail-assistant",
        sha: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        sha_short: "aaaaaaa",
        tier: "official",
        category: "tools",
        maintainer: "acme",
        requires_hermes: ">=1.0.0",
        subdir: "",
        docs_url: "",
        version: "1.0.0",
        image: "https://raw.githubusercontent.com/acme/gmail-assistant/main/icon.png",
        screenshots: [],
        platforms: ["macos"],
        capabilities: {
          provides_tools: ["gmail_search"],
          provides_hooks: [],
          provides_middleware: [],
          provides_commands: [],
          requires_env: [],
        },
        known_issues: [],
        capability_summary: "",
        installed: false,
        installed_sha: null,
        update_available: false,
        runtime_status: null,
      },
      {
        name: "docker-helper",
        title: "Docker Helper",
        description: "Inspect Docker containers.",
        repo: "https://github.com/acme/docker-helper",
        sha: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        sha_short: "bbbbbbb",
        tier: "verified",
        category: "tools",
        maintainer: "acme",
        requires_hermes: ">=1.0.0",
        subdir: "",
        docs_url: "",
        version: "1.2.0",
        image: "",
        screenshots: [],
        platforms: ["macos"],
        capabilities: {
          provides_tools: ["docker_ps"],
          provides_hooks: [],
          provides_middleware: [],
          provides_commands: [],
          requires_env: [],
        },
        known_issues: [],
        capability_summary: "",
        installed: false,
        installed_sha: null,
        update_available: false,
        runtime_status: null,
      },
    ];

    render(
      <CatalogPanel
        entries={catalogEntries}
        isLoading={false}
        isError={false}
        unsupported={false}
        errorText=""
        busyCatalogName={null}
        onRetry={vi.fn()}
        onSelect={vi.fn()}
        onInstall={vi.fn()}
        onUpdate={vi.fn()}
      />,
    );

    const gmailCard = screen.getByTestId("catalog-card-gmail-assistant");
    const gmailImg = gmailCard.querySelector("img")!;
    expect(gmailImg).toBeTruthy();
    fireEvent.error(gmailImg);
    expect(gmailCard.querySelector('[data-catalog-icon="gmail"]')).toBeTruthy();

    const dockerCard = screen.getByTestId("catalog-card-docker-helper");
    expect(dockerCard.querySelector('[data-catalog-icon="docker"]')).toBeTruthy();

    cleanup();

    const installedPlugin: InstalledPluginView = {
      id: "feishu-bridge",
      apiName: "feishu-bridge",
      name: "feishu-bridge",
      displayName: "飞书消息通道",
      bundledGroupLabel: "消息平台",
      isAmbiguousName: false,
      description: "通过飞书机器人收发消息",
      version: "1.1.1",
      provenance: "bundled",
      runtimeStatus: "enabled",
      isEnabled: true,
      canRemove: false,
      canUpdateGit: false,
      updateAvailable: false,
      authRequired: false,
      authCommand: "",
      removedReason: null,
      loadError: null,
      hasDashboardManifest: true,
      dashboardManifest: null,
      catalogName: null,
      catalogTier: "official",
      catalogCategory: "platform",
      installedSha: null,
      latestSha: null,
      capabilities: {
        provides_tools: ["feishu_send_message"],
        provides_hooks: [],
        provides_middleware: [],
        provides_commands: [],
        requires_env: [],
      },
      knownIssues: [],
      docsUrl: "",
      maintainer: "",
      platforms: [],
      requiresHermes: "",
    };

    render(
      <PluginCard
        plugin={installedPlugin}
        toggling={false}
        updating={false}
        deleting={false}
        onSelect={vi.fn()}
        onToggle={vi.fn()}
        onUpdate={vi.fn()}
        onRequestDelete={vi.fn()}
      />,
    );

    const installedCard = screen.getByTestId("installed-plugin-feishu-bridge");
    expect(installedCard.querySelector('[data-catalog-icon="feishu"]')).toBeTruthy();
  });
});
