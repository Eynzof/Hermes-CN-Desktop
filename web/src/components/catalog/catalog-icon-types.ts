import type { ImPlatformBrandId, KnownModelBrandId } from "@hermes/icons";

export type CatalogIconSize = 36 | 40;

export type CatalogIconInput = {
  name?: string | null;
  title?: string | null;
  description?: string | null;
  category?: string | null;
  tags?: readonly string[] | null;
  imageUrl?: string | null;
};

/**
 * Bundled colorful vector brand icons rendered inline (zero network, 2x crisp).
 */
export type CatalogBrandSvgId =
  | "gmail"
  | "google-workspace"
  | "google-calendar"
  | "google-drive"
  | "notion"
  | "obsidian"
  | "siyuan"
  | "whatsapp"
  | "teams"
  | "imessage"
  | "apple-notes"
  | "apple-reminders"
  | "apple"
  | "linear"
  | "jira"
  | "airtable"
  | "figma"
  | "sketch"
  | "excalidraw"
  | "tldraw"
  | "excel"
  | "powerpoint"
  | "office"
  | "pdf"
  | "github"
  | "git"
  | "docker"
  | "kubernetes"
  | "jupyter"
  | "vscode"
  | "cursor"
  | "antigravity"
  | "comfyui"
  | "huggingface"
  | "pytorch"
  | "python"
  | "nodejs"
  | "react"
  | "vercel"
  | "playwright"
  | "postgres"
  | "supabase"
  | "mysql"
  | "redis"
  | "cloudflare"
  | "aws"
  | "stripe"
  | "1password"
  | "twilio"
  | "box"
  | "solana"
  | "ethereum"
  | "polymarket"
  | "youtube"
  | "bilibili"
  | "x-social"
  | "reddit"
  | "spotify"
  | "arxiv"
  | "maps"
  | "minecraft";

/**
 * Bundled colorful topic / curated-skill / category illustration icons.
 */
export type CatalogTopicSvgId =
  // 26 CN curated skills & prominent topic icons
  | "merge-arbiter"
  | "comic"
  | "blogwatcher"
  | "code-wiki"
  | "ideation"
  | "questionnaire"
  | "design-md"
  | "typography"
  | "workflow"
  | "grill-me"
  | "hermes-skill"
  | "dashboard"
  | "mcp"
  | "flashcards"
  | "one-three-one"
  | "page-agent"
  | "pr-lens"
  | "rss-feeds"
  | "wizard"
  | "simple-english"
  | "content-calendar"
  | "audio-spectrum"
  | "subagents"
  | "kanban"
  | "wander-memory"
  | "webhook"
  | "email"
  | "smart-home"
  | "pixel-art"
  // Category illustration fallbacks
  | "cat-agents"
  | "cat-creative"
  | "cat-code"
  | "cat-productivity"
  | "cat-data"
  | "cat-research"
  | "cat-communication"
  | "cat-devops"
  | "cat-finance"
  | "cat-media"
  | "cat-notes"
  | "cat-security"
  | "cat-blockchain"
  | "cat-web"
  | "cat-health"
  | "cat-gaming"
  | "cat-social"
  | "cat-memory"
  | "cat-platforms"
  | "cat-desktop"
  | "cat-automation"
  | "cat-models"
  | "cat-database"
  | "cat-testing"
  | "cat-tools"
  | "cat-general";

/**
 * Existing bundled asset icons from `web/src/assets/capability-icons/` & `provider-icons/`.
 */
export type CatalogAssetBrandId =
  | "brave"
  | "browserbase"
  | "browseruse"
  | "chromium"
  | "deepinfra"
  | "duckduckgo"
  | "edge"
  | "elevenlabs"
  | "exa"
  | "fal"
  | "firecrawl"
  | "groq"
  | "keenable"
  | "krea"
  | "lightpanda"
  | "nous"
  | "nvidia"
  | "opencode"
  | "openrouter"
  | "parallel"
  | "perplexity"
  | "searxng"
  | "tavily"
  | "baidu"
  | "bailian"
  | "hunyuan"
  | "siliconflow"
  | "stepfun"
  | "volcengine"
  | "xiaomi-mimo";

export type CatalogResolvedIcon =
  | {
      kind: "im";
      id: ImPlatformBrandId;
      accent: string;
      tier: "brand";
      neutral?: boolean;
    }
  | {
      kind: "model";
      id: KnownModelBrandId;
      accent: string;
      tier: "brand";
      neutral?: boolean;
    }
  | {
      kind: "asset";
      id: CatalogAssetBrandId;
      accent: string;
      tier: "brand";
      neutral?: boolean;
    }
  | {
      kind: "brand-svg";
      id: CatalogBrandSvgId;
      accent: string;
      tier: "brand";
      neutral?: boolean;
    }
  | {
      kind: "topic-svg";
      id: CatalogTopicSvgId;
      accent: string;
      tier: "topic" | "category";
      neutral?: boolean;
    };
