import type { ImPlatformBrandId, KnownModelBrandId } from "@hermes/icons";
import { CATALOG_ASSET_ICONS } from "./catalog-asset-icons";
import type {
  CatalogAssetBrandId,
  CatalogBrandSvgId,
  CatalogIconInput,
  CatalogResolvedIcon,
  CatalogTopicSvgId,
} from "./catalog-icon-types";

const brandSvg = (
  id: CatalogBrandSvgId,
  accent: string,
  neutral?: boolean,
): CatalogResolvedIcon => ({
  kind: "brand-svg",
  id,
  accent,
  tier: "brand",
  neutral,
});

const topicSvg = (
  id: CatalogTopicSvgId,
  accent: string,
  tier: "topic" | "category" = "topic",
): CatalogResolvedIcon => ({
  kind: "topic-svg",
  id,
  accent,
  tier,
});

const imIcon = (id: ImPlatformBrandId, accent: string): CatalogResolvedIcon => ({
  kind: "im",
  id,
  accent,
  tier: "brand",
});

const modelIcon = (
  id: KnownModelBrandId,
  accent: string,
  neutral?: boolean,
): CatalogResolvedIcon => ({
  kind: "model",
  id,
  accent,
  tier: "brand",
  neutral,
});

const assetIcon = (id: CatalogAssetBrandId): CatalogResolvedIcon => {
  const spec = CATALOG_ASSET_ICONS[id];
  return {
    kind: "asset",
    id,
    accent: spec.accent,
    tier: "brand",
    neutral: spec.neutral,
  };
};

// Reusable brand definitions
const ICONS = {
  // IM platforms (@hermes/icons)
  feishu: imIcon("feishu", "#3370FF"),
  weixin: imIcon("weixin", "#07C160"),
  wecom: imIcon("wecom", "#267EF0"),
  dingtalk: imIcon("dingtalk", "#0089FF"),
  qq: imIcon("qq", "#EB1923"),
  telegram: imIcon("telegram", "#229ED9"),
  discord: imIcon("discord", "#5865F2"),
  slack: imIcon("slack", "#E01E5A"),
  // AI model brands (@hermes/icons)
  claude: modelIcon("claude", "#D97757"),
  gemini: modelIcon("gemini", "#4285F4"),
  openai: modelIcon("openai", "#10A37F", true),
  deepseek: modelIcon("deepseek", "#4D6BFE"),
  qwen: modelIcon("qwen", "#615CED"),
  grok: modelIcon("grok", "#52525B", true),
  glm: modelIcon("glm", "#4E6BFF"),
  kimi: modelIcon("kimi", "#1783FF"),
  minimax: modelIcon("minimax", "#E2167E"),
  doubao: modelIcon("doubao", "#2D5BFF"),
  meta: modelIcon("meta", "#0081FB"),
  mistral: modelIcon("mistral", "#FA500F"),
  // Bundled crisp colorful vector brands
  gmail: brandSvg("gmail", "#EA4335"),
  googleWorkspace: brandSvg("google-workspace", "#4285F4"),
  googleCalendar: brandSvg("google-calendar", "#4285F4"),
  googleDrive: brandSvg("google-drive", "#34A853"),
  notion: brandSvg("notion", "#52525B", true),
  obsidian: brandSvg("obsidian", "#8B5CF6"),
  siyuan: brandSvg("siyuan", "#D23F31"),
  whatsapp: brandSvg("whatsapp", "#25D366"),
  teams: brandSvg("teams", "#505AC9"),
  imessage: brandSvg("imessage", "#34C759"),
  appleNotes: brandSvg("apple-notes", "#EAB308"),
  appleReminders: brandSvg("apple-reminders", "#3B82F6"),
  apple: brandSvg("apple", "#52525B", true),
  linear: brandSvg("linear", "#5E6AD2"),
  jira: brandSvg("jira", "#2684FF"),
  airtable: brandSvg("airtable", "#FCB400"),
  figma: brandSvg("figma", "#A259FF"),
  sketch: brandSvg("sketch", "#F59E0B"),
  excalidraw: brandSvg("excalidraw", "#6965DB"),
  tldraw: brandSvg("tldraw", "#2F80ED"),
  excel: brandSvg("excel", "#21A366"),
  powerpoint: brandSvg("powerpoint", "#D24726"),
  office: brandSvg("office", "#F25022"),
  pdf: brandSvg("pdf", "#EF4444"),
  github: brandSvg("github", "#52525B", true),
  git: brandSvg("git", "#F05032"),
  docker: brandSvg("docker", "#2496ED"),
  kubernetes: brandSvg("kubernetes", "#326CE5"),
  jupyter: brandSvg("jupyter", "#F37626"),
  vscode: brandSvg("vscode", "#007ACC"),
  cursor: brandSvg("cursor", "#6366F1"),
  antigravity: brandSvg("antigravity", "#7C3AED"),
  comfyui: brandSvg("comfyui", "#2563EB"),
  huggingface: brandSvg("huggingface", "#F59E0B"),
  pytorch: brandSvg("pytorch", "#EE4C2C"),
  python: brandSvg("python", "#3776AB"),
  nodejs: brandSvg("nodejs", "#5FA04E"),
  react: brandSvg("react", "#06B6D4"),
  vercel: brandSvg("vercel", "#52525B", true),
  playwright: brandSvg("playwright", "#2EAD33"),
  postgres: brandSvg("postgres", "#336791"),
  supabase: brandSvg("supabase", "#3ECF8E"),
  mysql: brandSvg("mysql", "#00758F"),
  redis: brandSvg("redis", "#DC382D"),
  cloudflare: brandSvg("cloudflare", "#F38020"),
  aws: brandSvg("aws", "#FF9900"),
  stripe: brandSvg("stripe", "#635BFF"),
  onePassword: brandSvg("1password", "#0094F5"),
  twilio: brandSvg("twilio", "#F22F46"),
  box: brandSvg("box", "#0061D5"),
  solana: brandSvg("solana", "#8B5CF6"),
  ethereum: brandSvg("ethereum", "#627EEA"),
  polymarket: brandSvg("polymarket", "#2E5CFF"),
  youtube: brandSvg("youtube", "#FF0000"),
  bilibili: brandSvg("bilibili", "#00A1D6"),
  xSocial: brandSvg("x-social", "#52525B", true),
  reddit: brandSvg("reddit", "#FF4500"),
  spotify: brandSvg("spotify", "#1DB954"),
  arxiv: brandSvg("arxiv", "#B31B1B"),
  maps: brandSvg("maps", "#34A853"),
  minecraft: brandSvg("minecraft", "#52A535"),
  // Existing bundled capability & provider assets
  brave: assetIcon("brave"),
  browserbase: assetIcon("browserbase"),
  browseruse: assetIcon("browseruse"),
  chromium: assetIcon("chromium"),
  deepinfra: assetIcon("deepinfra"),
  duckduckgo: assetIcon("duckduckgo"),
  edge: assetIcon("edge"),
  elevenlabs: assetIcon("elevenlabs"),
  exa: assetIcon("exa"),
  fal: assetIcon("fal"),
  firecrawl: assetIcon("firecrawl"),
  groq: assetIcon("groq"),
  keenable: assetIcon("keenable"),
  krea: assetIcon("krea"),
  lightpanda: assetIcon("lightpanda"),
  nous: assetIcon("nous"),
  nvidia: assetIcon("nvidia"),
  opencode: assetIcon("opencode"),
  openrouter: assetIcon("openrouter"),
  parallel: assetIcon("parallel"),
  perplexity: assetIcon("perplexity"),
  searxng: assetIcon("searxng"),
  tavily: assetIcon("tavily"),
  baidu: assetIcon("baidu"),
  bailian: assetIcon("bailian"),
  hunyuan: assetIcon("hunyuan"),
  siliconflow: assetIcon("siliconflow"),
  stepfun: assetIcon("stepfun"),
  volcengine: assetIcon("volcengine"),
  xiaomiMimo: assetIcon("xiaomi-mimo"),
  // 26 CN curated skill & dedicated colorful topics
  mergeArbiter: topicSvg("merge-arbiter", "#7C3AED"),
  comic: topicSvg("comic", "#FB7185"),
  blogwatcher: topicSvg("blogwatcher", "#F97316"),
  codeWiki: topicSvg("code-wiki", "#4F46E5"),
  ideation: topicSvg("ideation", "#F59E0B"),
  questionnaire: topicSvg("questionnaire", "#0EA5E9"),
  designMd: topicSvg("design-md", "#EC4899"),
  typography: topicSvg("typography", "#7C3AED"),
  workflow: topicSvg("workflow", "#2563EB"),
  grillMe: topicSvg("grill-me", "#F97316"),
  hermesSkill: topicSvg("hermes-skill", "#FF7A3D"),
  dashboard: topicSvg("dashboard", "#0F766E"),
  mcp: topicSvg("mcp", "#0EA5E9"),
  flashcards: topicSvg("flashcards", "#0EA5E9"),
  oneThreeOne: topicSvg("one-three-one", "#2563EB"),
  pageAgent: topicSvg("page-agent", "#2563EB"),
  prLens: topicSvg("pr-lens", "#7C3AED"),
  rssFeeds: topicSvg("rss-feeds", "#F97316"),
  wizard: topicSvg("wizard", "#6366F1"),
  simpleEnglish: topicSvg("simple-english", "#0284C7"),
  contentCalendar: topicSvg("content-calendar", "#F43F5E"),
  audioSpectrum: topicSvg("audio-spectrum", "#8B5CF6"),
  subagents: topicSvg("subagents", "#4F46E5"),
  kanban: topicSvg("kanban", "#3B82F6"),
  wanderMemory: topicSvg("wander-memory", "#6366F1"),
  webhook: topicSvg("webhook", "#F97316"),
  email: topicSvg("email", "#3B82F6"),
  smartHome: topicSvg("smart-home", "#F97316"),
  pixelArt: topicSvg("pixel-art", "#EC4899"),
} as const;

/**
 * Explicit 1-to-1 slug mappings:
 * - Covers ALL 26 currently live CN Curated Skills with unique distinct icons
 * - Covers prominent official skills & bundled plugins
 */
const EXACT_SLUG_MAP: Readonly<Record<string, CatalogResolvedIcon>> = {
  // ── All 26 live CN Curated Skills (1-to-1 distinct!) ──
  "agent-merge-conflict-arbiter": ICONS.mergeArbiter,
  "baoyu-comic": ICONS.comic,
  blogwatcher: ICONS.blogwatcher,
  "code-wiki": ICONS.codeWiki,
  "creative-ideation": ICONS.ideation,
  "decision-questionnaire": ICONS.questionnaire,
  "design-md": ICONS.designMd,
  "draw-your-font": ICONS.typography,
  "dynamic-workflow": ICONS.workflow,
  "grill-me": ICONS.grillMe,
  "hermes-agent-skill-authoring": ICONS.hermesSkill,
  "jupyter-notebook": ICONS.jupyter,
  "live-dashboard": ICONS.dashboard,
  mcporter: ICONS.mcp,
  "memento-flashcards": ICONS.flashcards,
  "one-three-one-rule": ICONS.oneThreeOne,
  "page-agent": ICONS.pageAgent,
  "pr-lens": ICONS.prLens,
  "rss-feeds": ICONS.rssFeeds,
  "setup-wizard-generator": ICONS.wizard,
  "simple-english": ICONS.simpleEnglish,
  siyuan: ICONS.siyuan,
  sketch: ICONS.sketch,
  "social-media-content-calendar": ICONS.contentCalendar,
  songsee: ICONS.audioSpectrum,
  "subagent-driven-development": ICONS.subagents,

  // ── Prominent official skills & demo/bundled plugins ──
  gmail: ICONS.gmail,
  "google-mail": ICONS.gmail,
  "google-workspace": ICONS.googleWorkspace,
  "google-calendar": ICONS.googleCalendar,
  "google-drive": ICONS.googleDrive,
  "apple-notes": ICONS.appleNotes,
  "apple-reminders": ICONS.appleReminders,
  imessage: ICONS.imessage,
  findmy: ICONS.maps,
  "claude-code": ICONS.claude,
  "claude-design": ICONS.claude,
  codex: ICONS.openai,
  "openai-codex": ICONS.openai,
  dsh: ICONS.deepseek,
  "antigravity-cli": ICONS.antigravity,
  "gemini-cli": ICONS.gemini,
  opencode: ICONS.opencode,
  "hermes-agent": ICONS.hermesSkill,
  "swarm-it": ICONS.subagents,
  ideation: ICONS.ideation,
  "baoyu-infographic": ICONS.comic,
  "baoyu-article-illustrator": ICONS.comic,
  comfyui: ICONS.comfyui,
  excalidraw: ICONS.excalidraw,
  "tldraw-offline": ICONS.tldraw,
  "pixel-art": ICONS.pixelArt,
  "jupyter-live-kernel": ICONS.jupyter,
  "kanban-orchestrator": ICONS.kanban,
  "kanban-worker": ICONS.kanban,
  kanban: ICONS.kanban,
  "meeting-to-kanban": ICONS.kanban,
  "webhook-subscriptions": ICONS.webhook,
  "cn-webhook-notifier": ICONS.webhook,
  "cn-release-checklist": ICONS.questionnaire,
  "release-notes-writer": topicSvg("cat-notes", "#D97706", "topic"),
  "pr-diff-auditor": ICONS.prLens,
  "diagram-mermaid-helper": ICONS.workflow,
  "sql-query-reviewer": ICONS.postgres,
  "daily-standup-brief": ICONS.contentCalendar,
  "weekly-digest": ICONS.contentCalendar,
  "email-inbox-triage": ICONS.email,
  himalaya: ICONS.email,
  agentmail: ICONS.email,
  "email-platform": ICONS.email,
  "minecraft-modpack-server": ICONS.minecraft,
  "native-mcp": ICONS.mcp,
  fastmcp: ICONS.mcp,
  "mcp-oauth-remote-gateway": ICONS.mcp,
  spotify: ICONS.spotify,
  "youtube-content": ICONS.youtube,
  "huggingface-hub": ICONS.huggingface,
  "pytorch-fsdp": ICONS.pytorch,
  "pytorch-lightning": ICONS.pytorch,
  torchtitan: ICONS.pytorch,
  whisper: ICONS.openai,
  clip: ICONS.openai,
  obsidian: ICONS.obsidian,
  airtable: ICONS.airtable,
  linear: ICONS.linear,
  maps: ICONS.maps,
  "find-nearby": ICONS.maps,
  "microsoft-office": ICONS.office,
  "excel-author": ICONS.excel,
  "3-statement-model": ICONS.excel,
  "comps-analysis": ICONS.excel,
  "dcf-model": ICONS.excel,
  "lbo-model": ICONS.excel,
  "merger-model": ICONS.excel,
  powerpoint: ICONS.powerpoint,
  "pptx-author": ICONS.powerpoint,
  pdf: ICONS.pdf,
  "nano-pdf": ICONS.pdf,
  notion: ICONS.notion,
  "teams-meeting-pipeline": ICONS.teams,
  "teams-platform": ICONS.teams,
  arxiv: ICONS.arxiv,
  polymarket: ICONS.polymarket,
  openhue: ICONS.smartHome,
  xitter: ICONS.xSocial,
  xurl: ICONS.xSocial,
  "reddit-reading": ICONS.reddit,
  "docker-management": ICONS.docker,
  "hermes-s6-container-supervision": ICONS.docker,
  "1password": ICONS.onePassword,
  "stripe-link-cli": ICONS.stripe,
  "stripe-projects": ICONS.stripe,
  box: ICONS.box,
  telephony: ICONS.twilio,
  "sms-platform": ICONS.twilio,
  "cloudflare-temporary-deploy": ICONS.cloudflare,
  "supabase-postgres-best-practices": ICONS.postgres,
  mysql: ICONS.mysql,
  "redis-core": ICONS.redis,
  "vercel-react-best-practices": ICONS.react,
  "playwright-best-practices": ICONS.playwright,
  "webapp-testing": ICONS.playwright,
  "python-debugpy": ICONS.python,
  "node-inspect-debugger": ICONS.nodejs,
  "git-commit": ICONS.git,
  "resolving-merge-conflicts": ICONS.mergeArbiter,
  "gh-fix-ci": ICONS.github,
  solana: ICONS.solana,
  evm: ICONS.ethereum,
  grok: ICONS.grok,
  "parallel-cli": ICONS.parallel,
  "web-parallel": ICONS.parallel,
  "vertex-provider": ICONS.googleWorkspace,
  "meta-ai-image-gen": ICONS.meta,
  "meta-ai-provider": ICONS.meta,
  wander_wiki: ICONS.wanderMemory,
  "wander-wiki": ICONS.wanderMemory,
  "feishu-bridge": ICONS.feishu,
  "weixin-bridge": ICONS.weixin,
  "bluebubbles-platform": ICONS.imessage,
  "photon-platform": ICONS.imessage,
  "whatsapp-platform": ICONS.whatsapp,
  "whatsapp_cloud-platform": ICONS.whatsapp,
  "google_chat-platform": ICONS.googleWorkspace,
  "discord-platform": ICONS.discord,
  "slack-platform": ICONS.slack,
  "telegram-platform": ICONS.telegram,
  wizard: ICONS.wizard,
  "tensorrt-llm": ICONS.nvidia,
};

interface KeywordRule {
  pattern: RegExp;
  icon: CatalogResolvedIcon;
  /**
   * When true, only matches primary identity fields (`name`, `slug`, `title`,
   * and explicit `tags`), never prose `description`. Prevents generic English
   * or runtime/tooling terms from hijacking unrelated skills and plugins.
   */
  primaryOnly?: boolean;
}

/**
 * Ordered brand & tool keyword matchers.
 * Pass 1 tests all rules against `name + slug + title + tags`.
 * Pass 2 tests only unambiguous proper-noun rules (`!primaryOnly`) against
 * the disclosure-stripped description.
 */
const KEYWORD_RULES: readonly KeywordRule[] = [
  // Google & Email (Gmail first!)
  { pattern: /\bgmail\b|google[\s_-]?mail/i, icon: ICONS.gmail },
  { pattern: /google[\s_-]?calendar|gcal\b/i, icon: ICONS.googleCalendar },
  { pattern: /google[\s_-]?drive|gdrive\b/i, icon: ICONS.googleDrive },
  { pattern: /google[\s_-]?(?:workspace|chat|docs|sheets|cloud)|\bvertex[\s_-]?ai\b/i, icon: ICONS.googleWorkspace },
  { pattern: /\bagentmail\b|\bhimalaya\b|\bimap\b|\bsmtp\b|电子邮箱|收件箱/i, icon: ICONS.email },

  // Productivity & Notes & Docs
  { pattern: /\bsiyuan\b|思源笔记/i, icon: ICONS.siyuan },
  { pattern: /\bobsidian\b/i, icon: ICONS.obsidian },
  { pattern: /\bnotion\b/i, icon: ICONS.notion },
  {
    pattern: /(?<!non[\s_-]?)(?<!multi[\s_-]?)\blinear(?![\s_-]?(?:regression|algebra|model|programming|search|equation|time|scale|gradient|interpolat))\b/i,
    icon: ICONS.linear,
    primaryOnly: true,
  },
  { pattern: /\bjira\b/i, icon: ICONS.jira },
  { pattern: /\bairtable\b/i, icon: ICONS.airtable },
  { pattern: /\bfigma\b/i, icon: ICONS.figma },
  { pattern: /\bsketch\b/i, icon: ICONS.sketch, primaryOnly: true },
  { pattern: /\bexcalidraw\b/i, icon: ICONS.excalidraw },
  { pattern: /\btldraw\b/i, icon: ICONS.tldraw },
  { pattern: /\bxlsx\b|\bopenpyxl\b|\bspreadsheet|microsoft[\s_-]?excel|\bms[\s_-]?excel\b/i, icon: ICONS.excel },
  { pattern: /\bexcel(?![\s_-]+(?:at|in|with)\b)\b/i, icon: ICONS.excel, primaryOnly: true },
  { pattern: /\bpowerpoint\b|\bpptx?\b|演示文稿|幻灯片/i, icon: ICONS.powerpoint },
  { pattern: /\bmicrosoft[\s_-]?office\b|\bdocx\b/i, icon: ICONS.office },
  { pattern: /\bpdf\b/i, icon: ICONS.pdf },
  { pattern: /\b1password\b/i, icon: ICONS.onePassword },
  { pattern: /\bstripe\b/i, icon: ICONS.stripe },
  { pattern: /\btwilio\b/i, icon: ICONS.twilio },
  { pattern: /release[\s_-]?notes|\bchangelog\b|更新日志/i, icon: topicSvg("cat-notes", "#D97706") },
  { pattern: /\bkanban\b|看板/i, icon: ICONS.kanban, primaryOnly: true },
  { pattern: /wander[\s_-]?memory|wander[\s_-]?wiki|记忆星图/i, icon: ICONS.wanderMemory },

  // IM & Social & Communication
  { pattern: /\bfeishu\b|\blark\b|飞书/i, icon: ICONS.feishu },
  { pattern: /\bwecom\b|\bwxwork\b|企业微信|企微/i, icon: ICONS.wecom },
  { pattern: /\bwechat\b|\bweixin\b|微信/i, icon: ICONS.weixin },
  { pattern: /\bdingtalk\b|钉钉/i, icon: ICONS.dingtalk },
  { pattern: /\bqq\b|\bqqbot\b|腾讯\s*qq/i, icon: ICONS.qq },
  { pattern: /\btelegram\b/i, icon: ICONS.telegram },
  { pattern: /\bslack\b/i, icon: ICONS.slack },
  { pattern: /\bdiscord\b/i, icon: ICONS.discord },
  { pattern: /\bwhatsapp\b/i, icon: ICONS.whatsapp },
  { pattern: /microsoft[\s_-]?teams|\bms[\s_-]?teams\b/i, icon: ICONS.teams },
  { pattern: /\bimessage\b|\bbluebubbles\b/i, icon: ICONS.imessage },
  { pattern: /apple[\s_-]?notes/i, icon: ICONS.appleNotes },
  { pattern: /apple[\s_-]?reminders/i, icon: ICONS.appleReminders },
  { pattern: /\bapple\b|\bfindmy\b/i, icon: ICONS.apple, primaryOnly: true },

  // Media & Content & Social
  { pattern: /\byoutube\b/i, icon: ICONS.youtube },
  { pattern: /\bbilibili\b|哔哩哔哩|b站/i, icon: ICONS.bilibili },
  { pattern: /\bspotify\b/i, icon: ICONS.spotify },
  { pattern: /\breddit\b/i, icon: ICONS.reddit },
  { pattern: /\bxitter\b|\bxurl\b|\btwitter\b|\bx\s*\/\s*twitter\b/i, icon: ICONS.xSocial },
  { pattern: /\bblogwatcher\b/i, icon: ICONS.blogwatcher },
  { pattern: /\brss\b|\batom[\s_-]?feed\b|rss\s*\/\s*atom|订阅源/i, icon: ICONS.rssFeeds },
  { pattern: /\bsongsee\b|频谱/i, icon: ICONS.audioSpectrum },
  { pattern: /\barxiv\b/i, icon: ICONS.arxiv },
  { pattern: /\bminecraft\b/i, icon: ICONS.minecraft },
  { pattern: /\bopenhue\b|philips[\s_-]?hue|智能家居/i, icon: ICONS.smartHome },
  { pattern: /google[\s_-]?maps|\bopenstreetmap\b|\bmapbox\b|地图查询|路径规划|谷歌地图|高德地图/i, icon: ICONS.maps },
  { pattern: /\bcomic\b|漫画/i, icon: ICONS.comic },
  { pattern: /pixel[\s_-]?art|像素画/i, icon: ICONS.pixelArt },

  // Dev & Cloud & Data & Databases & Crypto
  { pattern: /\bgithub\b|\bgh[\s_-]?cli\b/i, icon: ICONS.github, primaryOnly: true },
  { pattern: /\bpr[\s_-]?lens\b|\bpr[\s_-]?diff\b/i, icon: ICONS.prLens },
  { pattern: /\bgit\b/i, icon: ICONS.git, primaryOnly: true },
  { pattern: /\bdocker\b|\bdockerfile\b|\bdocker[\s_-]?compose\b/i, icon: ICONS.docker },
  { pattern: /\bkubernetes\b|\bk8s\b/i, icon: ICONS.kubernetes },
  { pattern: /\bjupyter\b|\bipynb\b/i, icon: ICONS.jupyter },
  { pattern: /\bvs[\s_-]?code\b|\bvscode\b/i, icon: ICONS.vscode },
  {
    pattern: /\bcursor(?![\s_-]?(?:based|paginat|position|blink|move|style|pointer|hover))\b/i,
    icon: ICONS.cursor,
    primaryOnly: true,
  },
  { pattern: /\bantigravity\b|\bagy\b/i, icon: ICONS.antigravity },
  { pattern: /\bopencode\b/i, icon: ICONS.opencode },
  { pattern: /\bcomfyui\b/i, icon: ICONS.comfyui },
  { pattern: /hugging[\s_-]?face|\bhf[\s_-]?hub\b/i, icon: ICONS.huggingface },
  { pattern: /\bpytorch\b|\btorch/i, icon: ICONS.pytorch },
  { pattern: /\bplaywright\b/i, icon: ICONS.playwright },
  { pattern: /\bsupabase\b/i, icon: ICONS.supabase },
  { pattern: /\bpostgres(?:ql)?\b/i, icon: ICONS.postgres },
  { pattern: /\bmysql\b|\binnodb\b/i, icon: ICONS.mysql },
  { pattern: /\bredis\b/i, icon: ICONS.redis },
  { pattern: /\bcloudflare\b|\bwrangler\b/i, icon: ICONS.cloudflare },
  { pattern: /\baws\b|\bbedrock\b/i, icon: ICONS.aws },
  { pattern: /\bvercel\b|\bnext\.?js\b/i, icon: ICONS.vercel },
  {
    pattern: /\breact(?![\s_-]+(?:to|on|with|when)\b)\b/i,
    icon: ICONS.react,
    primaryOnly: true,
  },
  { pattern: /\bnode\.?js\b|\bnode[\s_-]?inspect\b/i, icon: ICONS.nodejs, primaryOnly: true },
  { pattern: /\bpython\b|\bfastapi\b|\bdebugpy\b/i, icon: ICONS.python, primaryOnly: true },
  { pattern: /\bsolana\b/i, icon: ICONS.solana },
  { pattern: /\bethereum\b|\bevm\b|\bsolidity\b/i, icon: ICONS.ethereum },
  { pattern: /\bpolymarket\b/i, icon: ICONS.polymarket },
  { pattern: /\bwebhook/i, icon: ICONS.webhook },
  { pattern: /\bmcp\b|\bmcporter\b|\bfastmcp\b/i, icon: ICONS.mcp },
  { pattern: /\bbox\b.*(?:云盘|drive|file|storage)|^box$/i, icon: ICONS.box, primaryOnly: true },

  // Search / Browser / Web capability brands (existing bundled colorful assets)
  { pattern: /\bfirecrawl\b/i, icon: ICONS.firecrawl },
  { pattern: /\btavily\b/i, icon: ICONS.tavily },
  { pattern: /\bbrave[\s_-]?(?:search|browser|api)\b/i, icon: ICONS.brave },
  { pattern: /\bbrave\b/i, icon: ICONS.brave, primaryOnly: true },
  { pattern: /\bexa\b/i, icon: ICONS.exa },
  { pattern: /\bperplexity\b/i, icon: ICONS.perplexity },
  { pattern: /\bduckduckgo\b|\bddgs\b/i, icon: ICONS.duckduckgo },
  { pattern: /\bsearxng\b/i, icon: ICONS.searxng },
  { pattern: /\bbrowserbase\b/i, icon: ICONS.browserbase },
  { pattern: /browser[\s_-]?use\b/i, icon: ICONS.browseruse },
  { pattern: /\blightpanda\b/i, icon: ICONS.lightpanda },
  { pattern: /\bchrome\b|\bchromium\b|\bbrowser[\s_-]?(?:agent|automation|control|mcp|plugin|tool)\b/i, icon: ICONS.chromium },
  { pattern: /\bedge\b.*(?:browser|tts|语音)|^edge$/i, icon: ICONS.edge, primaryOnly: true },
  { pattern: /\belevenlabs\b/i, icon: ICONS.elevenlabs },
  { pattern: /\bfal(?:\.ai)?\b/i, icon: ICONS.fal },
  { pattern: /\bdeepinfra\b/i, icon: ICONS.deepinfra },
  { pattern: /\bkrea\b/i, icon: ICONS.krea },
  { pattern: /\bkeenable\b/i, icon: ICONS.keenable },
  { pattern: /parallel\.ai|\bparallel[\s_-]?(?:cli|search|web|api)\b|\bweb[\s_-]?parallel\b/i, icon: ICONS.parallel },
  { pattern: /\bgroq\b/i, icon: ICONS.groq },
  { pattern: /\bnvidia\b|\btensorrt\b/i, icon: ICONS.nvidia },
  { pattern: /\bopenrouter\b/i, icon: ICONS.openrouter },
  { pattern: /\bnous\b/i, icon: ICONS.nous, primaryOnly: true },
  { pattern: /\bsiliconflow\b|硅基流动/i, icon: ICONS.siliconflow },
  { pattern: /\bstepfun\b|阶跃星辰/i, icon: ICONS.stepfun },
  { pattern: /\bvolcengine\b|\bdoubao\b|火山方舟|豆包/i, icon: ICONS.doubao },
  { pattern: /\bxiaomi\b|\bmimo\b|小米/i, icon: ICONS.xiaomiMimo },
  { pattern: /\bbailian\b|\bdashscope\b|\balibaba\b|阿里云|百炼/i, icon: ICONS.bailian, primaryOnly: true },
  { pattern: /\bhunyuan\b|\btencent\b|混元|腾讯/i, icon: ICONS.hunyuan, primaryOnly: true },
  { pattern: /\bbaidu\b|百度/i, icon: ICONS.baidu, primaryOnly: true },

  // AI Model families (@hermes/icons)
  { pattern: /\bgemini\b/i, icon: ICONS.gemini },
  { pattern: /\bclaude\b|\banthropic\b/i, icon: ICONS.claude },
  { pattern: /\bopenai\b|\bchatgpt\b|\bcodex\b|\bwhisper\b/i, icon: ICONS.openai },
  { pattern: /\bdeepseek\b/i, icon: ICONS.deepseek },
  { pattern: /\bqwen\b|通义千问/i, icon: ICONS.qwen },
  { pattern: /\bgrok\b|\bxai\b/i, icon: ICONS.grok },
  { pattern: /\bzhipu\b|\bz\.ai\b|\bglm\b|智谱/i, icon: ICONS.glm },
  { pattern: /\bkimi\b|\bmoonshot\b|月之暗面/i, icon: ICONS.kimi },
  { pattern: /\bminimax\b/i, icon: ICONS.minimax },
  { pattern: /\bmeta[\s_-]?(?:ai|llama|model|cloud|ads|graph|business)\b|\bllama\b/i, icon: ICONS.meta, primaryOnly: true },
  { pattern: /\bmistral\b/i, icon: ICONS.mistral },
];

const CATEGORY_ICON_MAP: Readonly<Record<string, CatalogResolvedIcon>> = {
  "autonomous-ai-agents": topicSvg("cat-agents", "#7C3AED", "category"),
  creative: topicSvg("cat-creative", "#EC4899", "category"),
  design: topicSvg("cat-creative", "#D946EF", "category"),
  "software-development": topicSvg("cat-code", "#2563EB", "category"),
  coding: topicSvg("cat-code", "#2563EB", "category"),
  productivity: topicSvg("cat-productivity", "#0D9488", "category"),
  "data-science": topicSvg("cat-data", "#4F46E5", "category"),
  data: topicSvg("cat-data", "#4F46E5", "category"),
  research: topicSvg("cat-research", "#0284C7", "category"),
  communication: topicSvg("cat-communication", "#10B981", "category"),
  devops: topicSvg("cat-devops", "#0891B2", "category"),
  finance: topicSvg("cat-finance", "#059669", "category"),
  payments: topicSvg("cat-finance", "#635BFF", "category"),
  media: topicSvg("cat-media", "#E11D48", "category"),
  voice: topicSvg("audio-spectrum", "#E11D48", "category"),
  mcp: topicSvg("mcp", "#0EA5E9", "category"),
  "note-taking": topicSvg("cat-notes", "#D97706", "category"),
  writing: topicSvg("cat-notes", "#D97706", "category"),
  security: topicSvg("cat-security", "#DC2626", "category"),
  "red-teaming": topicSvg("cat-security", "#DC2626", "category"),
  email: topicSvg("email", "#3B82F6", "category"),
  blockchain: topicSvg("cat-blockchain", "#8B5CF6", "category"),
  "web-development": topicSvg("cat-web", "#2563EB", "category"),
  web: topicSvg("cat-web", "#2563EB", "category"),
  browser: topicSvg("cat-web", "#2563EB", "category"),
  health: topicSvg("cat-health", "#F43F5E", "category"),
  gaming: topicSvg("cat-gaming", "#9333EA", "category"),
  "smart-home": topicSvg("smart-home", "#F97316", "category"),
  "social-media": topicSvg("cat-social", "#F43F5E", "category"),
  memory: topicSvg("cat-memory", "#4F46E5", "category"),
  platforms: topicSvg("cat-platforms", "#3B82F6", "category"),
  platform: topicSvg("cat-platforms", "#3B82F6", "category"),
  desktop: topicSvg("cat-desktop", "#2563EB", "category"),
  automation: topicSvg("cat-automation", "#F59E0B", "category"),
  models: topicSvg("cat-models", "#7C3AED", "category"),
  mlops: topicSvg("cat-models", "#7C3AED", "category"),
  databases: topicSvg("cat-database", "#0284C7", "category"),
  testing: topicSvg("cat-testing", "#16A34A", "category"),
  dogfood: topicSvg("cat-testing", "#16A34A", "category"),
  github: ICONS.github,
  apple: ICONS.apple,
  tools: topicSvg("cat-tools", "#EA580C", "category"),
  image_gen: topicSvg("cat-creative", "#EC4899", "category"),
  video_gen: topicSvg("cat-media", "#E11D48", "category"),
  computer_use: topicSvg("cat-desktop", "#2563EB", "category"),
  cron_providers: topicSvg("cat-automation", "#F59E0B", "category"),
  dashboard_auth: topicSvg("cat-security", "#DC2626", "category"),
  "model-providers": topicSvg("cat-models", "#7C3AED", "category"),
  "security-guidance": topicSvg("cat-security", "#DC2626", "category"),
  "disk-cleanup": topicSvg("cat-tools", "#EA580C", "category"),
  config_backends: topicSvg("cat-devops", "#0891B2", "category"),
  delegation: topicSvg("subagents", "#4F46E5", "category"),
  leisure: ICONS.maps,
  curated: topicSvg("hermes-skill", "#FF7A3D", "category"),
  general: topicSvg("cat-general", "#4F46E5", "category"),
  other: topicSvg("cat-general", "#4F46E5", "category"),
};

const DEFAULT_FALLBACK_ICON: CatalogResolvedIcon = topicSvg(
  "cat-general",
  "#4F46E5",
  "category",
);

const SAFE_DATA_IMAGE_RE =
  /^data:image\/(?:png|jpeg|jpg|webp|gif|avif);base64,[A-Za-z0-9+/=\s]+$/i;

export function isSafeCatalogImageUrl(raw: string | null | undefined): boolean {
  const value = (raw ?? "").trim();
  if (!value) return false;
  if (value.toLowerCase().startsWith("data:")) {
    return SAFE_DATA_IMAGE_RE.test(value);
  }
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "https:") return false;
    if (parsed.username || parsed.password) return false;
    const host = parsed.hostname.toLowerCase();
    if (!host || !host.includes(".")) return false;
    if (host.startsWith("[") || host.includes(":")) return false;
    if (/^(?:169\.254\.|127\.)/.test(host) || host === "0.0.0.0") return false;
    return true;
  } catch {
    return false;
  }
}

/**
 * Strip plugin-catalog disclosure / runtime disclaimer boilerplate (e.g.
 * `"Disclosure — Requires Node.js 18+, git, gh CLI from GitHub release archive"`)
 * before running secondary prose brand matching.
 */
export function stripDisclosureBoilerplate(description: string): string {
  const trimmed = description.trim();
  if (!trimmed) return "";
  return trimmed
    .replace(/(?:^|[\s.(（])disclosure\s*(?:[—–:\-：]|--)\s*[\s\S]*$/i, "")
    .trim();
}

function matchKeywordRules(
  text: string,
  includePrimaryOnly: boolean,
): CatalogResolvedIcon | null {
  if (!text) return null;
  for (const rule of KEYWORD_RULES) {
    if (!includePrimaryOnly && rule.primaryOnly) continue;
    if (rule.pattern.test(text)) {
      return rule.icon;
    }
  }
  return null;
}

/**
 * Deterministic Tier 2 (brand / curated skill / keyword) + Tier 3 (category) resolver.
 * Tier 1 (`imageUrl`) is handled at render time with `onError` fallback to this result.
 */
export function resolveCatalogIcon(input: CatalogIconInput): CatalogResolvedIcon {
  const rawName = (input.name ?? "").trim().toLowerCase();
  const leafSlug = rawName.includes("/")
    ? rawName.slice(rawName.lastIndexOf("/") + 1)
    : rawName;

  if (rawName && EXACT_SLUG_MAP[rawName]) {
    return EXACT_SLUG_MAP[rawName];
  }
  if (leafSlug && EXACT_SLUG_MAP[leafSlug]) {
    return EXACT_SLUG_MAP[leafSlug];
  }

  const primaryText = [
    rawName,
    leafSlug,
    (input.title ?? "").trim(),
    ...(input.tags ?? []),
  ]
    .filter(Boolean)
    .join(" ");
  const primaryHit = matchKeywordRules(primaryText, true);
  if (primaryHit) return primaryHit;

  const secondaryText = stripDisclosureBoilerplate(input.description ?? "");
  const secondaryHit = matchKeywordRules(secondaryText, false);
  if (secondaryHit) return secondaryHit;

  const cat = (input.category ?? "").trim().toLowerCase();
  if (cat && CATEGORY_ICON_MAP[cat]) {
    return CATEGORY_ICON_MAP[cat];
  }

  return DEFAULT_FALLBACK_ICON;
}
