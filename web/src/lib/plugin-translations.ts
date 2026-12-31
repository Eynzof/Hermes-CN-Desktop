/**
 * 内置插件目录与安全审查弹窗的中文展示表。
 *
 * 覆盖 Core `v1.0-stable` 预装的全部 96 个内置插件。
 * 支持通过 `top_dir/name`、`top_dir/dir` 复合键精确区分同名插件（例如 image_gen 与 video_gen 下的
 * deepinfra / fal / openrouter / xai），未命中时回退至后端原文，避免丢失信息。
 */

export interface PluginTranslation {
  displayName: string;
  description: string;
}

const CJK_RE = /[\u4e00-\u9fff]/;

/**
 * 复合键（`top_dir/name` 或 `top_dir/dir`）优先匹配表，用于精确区分同名插件与目录名差异。
 */
export const BUNDLED_PLUGIN_TRANSLATIONS_BY_COMPOSITE: Record<string, PluginTranslation> = {
  // —— image_gen vs video_gen 同名插件 ——
  "image_gen/deepinfra": {
    displayName: "DeepInfra 图片生成",
    description: "DeepInfra 图像生成后端（FLUX、Qwen-Image 等），兼容 OpenAI 图片接口并实时拉取模型目录。",
  },
  "image_gen/fal": {
    displayName: "FAL.ai 图片生成",
    description: "FAL.ai 图像生成后端，支持 FLUX 2、Nano Banana 2、GPT Image 1.5、Recraft v3 等模型。",
  },
  "image_gen/openrouter": {
    displayName: "OpenRouter 图片生成",
    description: "通过 OpenRouter 与 Nous Portal 调用多厂商生图模型，支持文生图、图生图及多张参考图控制。",
  },
  "image_gen/xai": {
    displayName: "xAI 图片生成",
    description: "xAI Grok Imagine 文生图后端（grok-imagine-image）。",
  },
  "video_gen/deepinfra": {
    displayName: "DeepInfra 视频生成",
    description: "DeepInfra 视频生成后端，支持文生视频与图生视频，实时拉取可用模型目录。",
  },
  "video_gen/fal": {
    displayName: "FAL.ai 视频生成",
    description: "FAL.ai 视频生成后端，支持 Veo 3.1、Kling、Pixverse 等文生视频与图生视频模型。",
  },
  "video_gen/openrouter": {
    displayName: "OpenRouter 视频生成",
    description: "通过 OpenRouter 统一调用 Veo、Sora、Kling、Seedance、Wan 等视频生成与参考生视频模型。",
  },
  "video_gen/xai": {
    displayName: "xAI 视频生成",
    description: "xAI Grok Imagine 视频生成后端，支持文生视频、图生视频、视频编辑、续写与链接存储。",
  },
};

/**
 * 全部 96 个 Core 预装插件的中文名称与说明（按 manifest `name` 索引；同名插件另由上方复合键精确覆盖）。
 */
export const BUNDLED_PLUGIN_TRANSLATIONS: Record<string, PluginTranslation> = {
  // —— browser ——
  "browser-browser-use": {
    displayName: "Browser Use 云浏览器",
    description: "Browser Use 云端浏览器后端，支持直连 API Key 或通过 Nous 订阅托管调用。",
  },
  "browser-browserbase": {
    displayName: "Browserbase 云浏览器",
    description: "Browserbase 云端浏览器后端，支持隐身模式、代理与会话保活，需配置 API Key 与项目 ID。",
  },
  "browser-firecrawl": {
    displayName: "Firecrawl 云浏览器",
    description: "Firecrawl 云端浏览器后端，与网页检索共用 API Key，但使用独立的浏览器接口。",
  },

  // —— computer_use ——
  cua: {
    displayName: "Cua 后台桌面操控",
    description: "内置后台桌面操控驱动，支持 macOS、Windows 和 Linux，不抢占光标与窗口焦点。",
  },

  // —— config_backends ——
  remote: {
    displayName: "远程配置后端",
    description: "启动时从远程配置面拉取档案配置并支持 ETag 轮询刷新与并发校验写回，仅在指定环境变量时启用。",
  },

  // —— cron_providers ——
  chronos: {
    displayName: "Chronos 托管定时调度",
    description: "面向可缩容至零的托管实例，由 Nous 服务代管一次性唤醒回调以触发定时任务。",
  },

  // —— dashboard_auth ——
  basic: {
    displayName: "用户名密码认证",
    description: "为自托管控制界面提供轻量用户名密码登录，使用 scrypt 摘要与 HMAC 签名会话。",
  },
  drain: {
    displayName: "排空控制令牌认证",
    description: "为网关优雅排空接口提供共享 Bearer 密钥校验，采用常量时间比对并拒绝弱密钥。",
  },
  nous: {
    displayName: "Nous Portal OAuth 认证",
    description: "基于 OAuth 2.0（授权码 + PKCE）接入 Nous Portal，配置 Client ID 后自动启用。",
  },
  "self-hosted": {
    displayName: "自托管 OIDC 单点登录",
    description: "支持接入 Authentik、Keycloak、Zitadel、Auth0、Okta 等标准 OpenID Connect 身份源。",
  },
  "session-token": {
    displayName: "会话令牌认证",
    description: "将部署会话令牌作为 Bearer 与 WebSocket 鉴权凭据，适合仅令牌部署的远程网关场景。",
  },

  // —— delegation ——
  default: {
    displayName: "默认任务委派策略",
    description: "所有委派子任务默认遵循 delegation 配置段，未单独指定时继承主对话模型与凭据。",
  },

  // —— disk-cleanup ——
  "disk-cleanup": {
    displayName: "临时文件自动清理",
    description: "通过钩子自动追踪并清理对话期间生成的测试脚本、临时输出与定时任务日志。",
  },

  // —— image_gen ——
  deepinfra: BUNDLED_PLUGIN_TRANSLATIONS_BY_COMPOSITE["image_gen/deepinfra"],
  fal: BUNDLED_PLUGIN_TRANSLATIONS_BY_COMPOSITE["image_gen/fal"],
  krea: {
    displayName: "Krea 图片生成",
    description: "Krea 图像生成后端，支持 Krea 3（生图与编辑）与 Krea 2 系列，可直连 API Key 或走 Nous 托管。",
  },
  "meta-ai-image-gen": {
    displayName: "Meta AI 图片生成",
    description: "Meta Model API 生图后端（muse-image），兼容 OpenAI 接口并将结果保存至本地缓存目录。",
  },
  "openai-codex": {
    displayName: "OpenAI Codex 图片生成",
    description: "复用 ChatGPT / Codex OAuth 订阅直接生成与编辑图片（gpt-image-2）。",
  },
  openai: {
    displayName: "OpenAI 图片生成",
    description: "OpenAI 官方图像生成后端，支持 GPT Image 2 与 GPT Image 2.5 系列模型。",
  },
  openrouter: BUNDLED_PLUGIN_TRANSLATIONS_BY_COMPOSITE["image_gen/openrouter"],
  xai: BUNDLED_PLUGIN_TRANSLATIONS_BY_COMPOSITE["image_gen/xai"],

  // —— model-providers ——
  "actual-provider": {
    displayName: "Actual Computer 模型服务",
    description: "接入 Actual Computer 推理服务。",
  },
  "ai-gateway-provider": {
    displayName: "Vercel AI Gateway 模型服务",
    description: "通过 Vercel AI Gateway 统一调用多种大模型。",
  },
  "alibaba-coding-plan-provider": {
    displayName: "阿里云百炼 Coding Plan",
    description: "接入阿里云百炼 Coding Plan 编程套餐接口。",
  },
  "alibaba-provider": {
    displayName: "阿里云百炼（国际站）",
    description: "接入阿里云 DashScope 国际站模型服务。",
  },
  "anthropic-provider": {
    displayName: "Anthropic（Claude）",
    description: "接入 Anthropic Claude 系列模型接口。",
  },
  "arcee-provider": {
    displayName: "Arcee AI 模型服务",
    description: "接入 Arcee AI 推理服务。",
  },
  "azure-foundry-provider": {
    displayName: "Microsoft Foundry 模型服务",
    description: "接入微软 Azure AI Foundry 托管模型接口。",
  },
  "bedrock-provider": {
    displayName: "AWS Bedrock 模型服务",
    description: "通过 AWS Bedrock 接入云端大模型。",
  },
  "commandcode-provider": {
    displayName: "CommandCode 模型服务",
    description: "统一多模型接口，同时支持 OpenAI 与 Anthropic 消息协议。",
  },
  "custom-provider": {
    displayName: "自定义 / 本地兼容接口",
    description: "接入 Ollama、自建网关或其他兼容 OpenAI 协议的模型地址。",
  },
  "deepinfra-provider": {
    displayName: "DeepInfra 模型服务",
    description: "按量计费的开源模型推理服务，提供百余款模型。",
  },
  "deepseek-provider": {
    displayName: "DeepSeek 模型服务",
    description: "接入 DeepSeek 官方大模型接口。",
  },
  "fireworks-provider": {
    displayName: "Fireworks AI 模型服务",
    description: "面向开源与商用模型的高速推理服务。",
  },
  "gmi-provider": {
    displayName: "GMI Cloud 模型服务",
    description: "接入 GMI Cloud 模型推理服务。",
  },
  "huggingface-provider": {
    displayName: "Hugging Face 推理服务",
    description: "接入 Hugging Face Inference Providers 多模型路由。",
  },
  "kilocode-provider": {
    displayName: "Kilo Code 模型服务",
    description: "接入 Kilo Code 提供的模型服务。",
  },
  "kimi-coding-provider": {
    displayName: "Moonshot Kimi 编程套餐",
    description: "接入月之暗面 Kimi Coding 套餐（支持国际与国内节点）。",
  },
  "lmstudio-provider": {
    displayName: "LM Studio 本地模型服务",
    description: "接入本机或局域网运行的 LM Studio 推理服务。",
  },
  "meta-ai-provider": {
    displayName: "Meta Model API 模型服务",
    description: "接入 Meta Model API 的 Muse Spark 系列模型。",
  },
  "minimax-provider": {
    displayName: "MiniMax 模型服务",
    description: "接入 MiniMax M 系列模型，支持国际、国内节点及 OAuth 登录。",
  },
  "nebius-token-factory-provider": {
    displayName: "Nebius Token Factory",
    description: "Nebius 提供的兼容 OpenAI 协议推理服务。",
  },
  "nous-provider": {
    displayName: "Nous Research Portal",
    description: "接入 Nous Research 官方门户模型与订阅通道。",
  },
  "novita-provider": {
    displayName: "Novita AI 模型服务",
    description: "面向开发者与智能体的 Novita AI 云端推理服务。",
  },
  "nvidia-provider": {
    displayName: "NVIDIA NIM 模型服务",
    description: "接入 NVIDIA NIM 云端或本地模型推理接口。",
  },
  "ollama-cloud-provider": {
    displayName: "Ollama Cloud 模型服务",
    description: "接入 Ollama 官方云端托管开源模型。",
  },
  "openai-codex-provider": {
    displayName: "OpenAI Codex（Responses）",
    description: "通过 Responses API 接入 OpenAI Codex 订阅模型。",
  },
  "opencode-zen-provider": {
    displayName: "OpenCode（Zen 与 Go）",
    description: "接入 OpenCode 旗下的 Zen 与 Go 模型套餐。",
  },
  "openrouter-provider": {
    displayName: "OpenRouter 聚合服务",
    description: "通过 OpenRouter 聚合路由调用多厂商大模型。",
  },
  "qwen-oauth-provider": {
    displayName: "Qwen Portal（OAuth）",
    description: "通过 Qwen Portal OAuth 方式接入通义千问模型。",
  },
  "router-provider": {
    displayName: "Ramp Router 模型网关",
    description: "兼容 OpenAI Responses 协议的 Ramp Router（router.com）模型网关。",
  },
  "stepfun-provider": {
    displayName: "阶跃星辰 Step Plan",
    description: "接入阶跃星辰 StepFun Step Plan 套餐服务。",
  },
  "tencent-tokenhub-provider": {
    displayName: "腾讯 TokenHub",
    description: "接入腾讯云 TokenHub 模型网关服务。",
  },
  "upstage-provider": {
    displayName: "Upstage（Solar）",
    description: "接入 Upstage Solar 系列大模型接口。",
  },
  "vertex-provider": {
    displayName: "Google Vertex AI",
    description: "通过 OAuth2 接入 Google Vertex AI 的兼容 OpenAI Gemini 接口。",
  },
  "volcengine-provider": {
    displayName: "火山方舟（豆包）",
    description: "接入字节跳动火山方舟大模型服务。",
  },
  "xai-provider": {
    displayName: "xAI Grok（Responses）",
    description: "通过 Responses API 接入 xAI Grok 系列模型。",
  },
  "xiaomi-provider": {
    displayName: "小米 MiMo 模型服务",
    description: "接入小米 MiMo 系列大模型接口。",
  },
  "zai-provider": {
    displayName: "Z.AI / 智谱 GLM",
    description: "接入 Z.AI 与智谱 GLM 系列大模型接口。",
  },

  // —— platforms ——
  "a2a-platform": {
    displayName: "A2A 智能体互通协议",
    description: "实现 A2A v1.0 双向通信：既可发现并调用外部智能体，也能将 Hermes 暴露为带注入过滤与凭据脱敏的 A2A 节点。",
  },
  "bluebubbles-platform": {
    displayName: "BlueBubbles（iMessage）",
    description: "连接本地 macOS BlueBubbles 服务，收发 iMessage 消息、媒体附件、输入状态与定时推送。",
  },
  "buzz-platform": {
    displayName: "Buzz 社区中继",
    description: "接入基于 Nostr 的 Buzz 协作中继，通过 buzz CLI 在频道、私信与 Hermes 之间转发消息。",
  },
  "discord-platform": {
    displayName: "Discord 消息平台",
    description: "接入 Discord 服务器与私信，支持语音、斜杠命令、线程、表情反馈与频道技能绑定。",
  },
  "email-platform": {
    displayName: "电子邮箱（IMAP / SMTP）",
    description: "定时拉取 IMAP 收件箱并通过 SMTP 回复邮件线程。",
  },
  "google_chat-platform": {
    displayName: "Google Chat 消息平台",
    description: "支持回调或 Pub/Sub 接收事件，通过 REST API 发送回复并支持个人 OAuth 附件发送。",
  },
  "irc-platform": {
    displayName: "IRC 聊天平台",
    description: "基于 Python 标准库 asyncio 直连 IRC 频道与私信，无需额外依赖。",
  },
  "line-platform": {
    displayName: "LINE 消息平台",
    description: "通过带 HMAC 签名校验的 Webhook 接入 LINE 单聊与群聊，优先使用免费回复令牌并在慢响应时提供取回按钮。",
  },
  "matrix-platform": {
    displayName: "Matrix 消息平台",
    description: "通过 mautrix 连接 Matrix 服务（可选端到端加密），支持线程、媒体上传、@提及触发与房间白名单。",
  },
  "mattermost-platform": {
    displayName: "Mattermost 消息平台",
    description: "通过 v4 REST API 与 WebSocket 接入自托管或云端 Mattermost，支持线程回复与文件上传。",
  },
  "ntfy-platform": {
    displayName: "ntfy 推送通知平台",
    description: "轻量订阅 ntfy.sh 或自托管主题并回发回复；建议使用私密主题配合读取令牌确保边界安全。",
  },
  "photon-platform": {
    displayName: "Photon Spectrum（iMessage）",
    description: "通过 Photon 托管服务与长连接 gRPC 接入 iMessage，无需公网回调地址，提供免费共享线路起步。",
  },
  "raft-platform": {
    displayName: "Raft 工作区桥接",
    description: "通过本地唤醒桥接接入 Raft 工作区，消息内容经由 Raft CLI 读写以保持隔离。",
  },
  "signal-platform": {
    displayName: "Signal 消息平台",
    description: "通过 signal-cli HTTP 守护进程接入 Signal 私信与白名单群组，日志中自动保护手机号隐私。",
  },
  "simplex-platform": {
    displayName: "SimpleX Chat 私密聊天",
    description: "连接本地 simplex-chat 服务收发消息，采用无持久化用户 ID 的去中心化高隐私通信架构。",
  },
  "slack-platform": {
    displayName: "Slack 消息平台",
    description: "通过 Socket Mode 接入 Slack 频道与私信，支持斜杠命令、线程、审批卡片与频道白名单。",
  },
  "sms-platform": {
    displayName: "Twilio 短信平台",
    description: "通过 Twilio API 与 Webhook 收发手机短信，自动将 Markdown 转为纯文本。",
  },
  "teams-platform": {
    displayName: "Microsoft Teams",
    description: "通过 Bot Framework 接入 Teams 私聊、群聊与频道，支持 Adaptive Card 审批提示。",
  },
  "telegram-platform": {
    displayName: "Telegram 消息平台",
    description: "接入 Telegram 私聊、群组与话题，支持流式编辑、媒体、内联键盘、斜杠命令与直连容灾。",
  },
  "whatsapp-platform": {
    displayName: "WhatsApp（本地桥接）",
    description: "通过本地 Node.js WhatsApp Web 桥接转发消息，支持私聊与群聊策略、@提及与白名单。",
  },
  "whatsapp_cloud-platform": {
    displayName: "WhatsApp Business 云接口",
    description: "对接 Meta 官方 Cloud API 与带签名校验的 Webhook，支持文本、语音、媒体与交互按钮。",
  },

  // —— security-guidance ——
  "security-guidance": {
    displayName: "代码写入安全提醒",
    description: "在写文件工具返回前扫描 25 条高危模式（如 eval、pickle.load、os.system、XXE 等），仅提示模型自纠不阻断写入。",
  },

  // —— web ——
  "web-brave-free": {
    displayName: "Brave 网页搜索（免费层）",
    description: "接入 Brave Search API，需配置 BRAVE_SEARCH_API_KEY（免费层每月 2,000 次查询）。",
  },
  "web-ddgs": {
    displayName: "DuckDuckGo 网页搜索",
    description: "通过 ddgs Python 包免密钥搜索网页，需预先安装 ddgs。",
  },
  "web-exa": {
    displayName: "Exa 网页搜索与抓取",
    description: "接入 Exa AI 网页搜索与正文提取，需配置 EXA_API_KEY。",
  },
  "web-firecrawl": {
    displayName: "Firecrawl 搜索与抓取",
    description: "支持免密钥云端试用、直连 API Key 以及 Nous 订阅托管路由。",
  },
  "web-keenable": {
    displayName: "Keenable 网页搜索",
    description: "独立网页索引与正文抓取，默认支持免密钥免费轮换，填入 API Key 可提高额度。",
  },
  "web-openai-native": {
    displayName: "OpenAI 原生联网搜索",
    description: "声明 Responses API 服务端内置搜索能力，需搭配 Codex 传输与 OAuth 登录。",
  },
  "web-parallel": {
    displayName: "Parallel 网页搜索与提取",
    description: "面向目标优化的高并行网页搜索与异步正文提取，需配置 PARALLEL_API_KEY。",
  },
  "web-perplexity": {
    displayName: "Perplexity 网页搜索",
    description: "接入 Perplexity Search API 获取排序结果与相关网页片段，需配置 PERPLEXITY_API_KEY。",
  },
  "web-searxng": {
    displayName: "SearXNG 自托管元搜索",
    description: "免费、隐私友好的自托管元搜索引擎，需配置 SEARXNG_URL 指向实例地址。",
  },
  "web-tavily": {
    displayName: "Tavily 网页搜索与抽取",
    description: "支持免密钥按需启用，配置 TAVILY_API_KEY 可获得更高调用额度。",
  },
  "web-xai": {
    displayName: "xAI Grok 联网搜索",
    description: "调用 Grok 的 Responses API 联网搜索能力，需 xAI OAuth 登录或 XAI_API_KEY。",
  },
};

/** 常见权限能力的中文说明，用于安全审查弹窗。 */
export const PLUGIN_CAPABILITY_DESCRIPTIONS: Record<string, string> = {
  "tools.override": "允许替换或覆盖系统内置工具的执行行为。",
  "llm.provider_override": "允许切换当前对话使用的模型服务商。",
  "llm.model_override": "允许指定或覆盖调用的具体模型名称。",
  "llm.agent_id_override": "允许以指定的智能体身份发起模型请求。",
  "llm.profile_override": "允许切换到其他认证档案及其凭证。",
  "llm.task_override": "允许调用后台辅助任务模型通道。",
  "llm.side_question": "允许在每轮回复结束后发起额外追问。",
  "llm.session_fork": "允许在每轮回复结束后后台派生新对话。",
  "conversation.cards": "允许向对话流中插入自定义展示卡片。",
  "gateway.platform_actions": "允许调用聊天平台上的消息或管理操作。",
};

/** 安全扫描严重级别的中文标签。 */
export const PLUGIN_SCAN_SEVERITY_LABELS: Record<string, string> = {
  dangerous: "高危拦截",
  critical: "高危",
  high: "高风险",
  medium: "中风险",
  caution: "需确认",
  low: "低风险",
  info: "提示",
};

/** 常见安全扫描规则描述的中文映射。 */
const SCAN_FINDING_PATTERNS: ReadonlyArray<{ test: RegExp; zh: string }> = [
  { test: /dynamic\s+eval/i, zh: "检测到动态代码求值（eval），可能执行不可信代码。" },
  { test: /\bexec\s*\(/i, zh: "检测到动态执行语句（exec），可能运行任意代码。" },
  { test: /os\.system|subprocess.*shell\s*=\s*true/i, zh: "检测到通过系统 Shell 执行命令，存在命令注入风险。" },
  { test: /curl\s+.*\|\s*(?:ba)?sh|wget\s+.*\|\s*(?:ba)?sh/i, zh: "检测到下载并直接执行远程脚本的行为，风险较高。" },
  { test: /exfiltrat.*(?:secret|token|key|env|cred)/i, zh: "检测到疑似向外传输密钥、令牌或环境变量的行为。" },
  { test: /pickle\.load/i, zh: "检测到不安全的 pickle 反序列化，加载恶意数据可能触发代码执行。" },
  { test: /yaml\.load/i, zh: "检测到未受限的 yaml.load 解析，可能存在反序列化风险。" },
  { test: /ssh|authorized_keys/i, zh: "检测到访问或修改 SSH 密钥配置的行为。" },
  { test: /(?:\.env\b|hermes_env|api_key|secret)/i, zh: "检测到读取敏感配置或密钥环境变量的行为。" },
  { test: /base64.*decode|obfuscat/i, zh: "检测到疑似编码混淆或隐藏载荷的特征。" },
  { test: /rm\s+-rf|destructive/i, zh: "检测到可能导致文件丢失的破坏性操作。" },
  { test: /prompt\s+injection/i, zh: "检测到疑似提示词注入模式。" },
  { test: /dangerouslySetInnerHTML|innerHTML/i, zh: "检测到直接写入 HTML 的操作，可能引入脚本注入风险。" },
  { test: /verify\s*=\s*false/i, zh: "检测到禁用 TLS 证书校验，可能导致中间人攻击风险。" },
  { test: /network|http request|outbound/i, zh: "检测到外部网络请求行为，请确认目标服务可信。" },
];

/** 按复合键（`top_dir/name` / `top_dir/dir`）与插件名查找内置插件中文翻译。 */
export function translateBundledPlugin(
  name: string,
  nested?: { category: string; dir: string } | null,
): PluginTranslation | null {
  if (nested) {
    const byCategoryAndName =
      BUNDLED_PLUGIN_TRANSLATIONS_BY_COMPOSITE[`${nested.category}/${name}`];
    if (byCategoryAndName) return byCategoryAndName;
    const byCategoryAndDir =
      BUNDLED_PLUGIN_TRANSLATIONS_BY_COMPOSITE[`${nested.category}/${nested.dir}`];
    if (byCategoryAndDir) return byCategoryAndDir;
  }
  return BUNDLED_PLUGIN_TRANSLATIONS[name] ?? null;
}

/** 翻译安全扫描严重级别。 */
export function translateScanSeverity(severity: string | null | undefined): string {
  const key = (severity ?? "").trim().toLowerCase();
  return PLUGIN_SCAN_SEVERITY_LABELS[key] ?? "安全提示";
}

/** 翻译权限声明说明；未知说明时保留原文避免隐藏安全信息。 */
export function translateCapabilityDescription(
  capId: string,
  rawDescription?: string | null,
): string {
  if (rawDescription && CJK_RE.test(rawDescription)) return rawDescription;
  if (PLUGIN_CAPABILITY_DESCRIPTIONS[capId]) return PLUGIN_CAPABILITY_DESCRIPTIONS[capId];
  const trimmed = rawDescription?.trim();
  return trimmed ? `权限说明（原文）：${trimmed}` : "";
}

/** 翻译安全扫描发现项说明；未匹配规则时保留技术原文，不隐藏任何风险细节。 */
export function translateScanFindingDescription(rawDescription?: string | null): string {
  const trimmed = (rawDescription ?? "").trim();
  if (!trimmed) return "触发安全扫描提示，请确认插件来源可信。";
  if (CJK_RE.test(trimmed)) return trimmed;
  for (const rule of SCAN_FINDING_PATTERNS) {
    if (rule.test.test(trimmed)) return rule.zh;
  }
  return `检测到安全风险提示（原文：${trimmed}）`;
}

/** 翻译权限变更兜底文本行（如 `tools: foo`、`capabilities: bar`）。 */
export function translateConsentDeltaLine(
  line: string,
  capabilityLabelFn: (capId: string) => string,
): string {
  const trimmed = line.trim();
  if (!trimmed || CJK_RE.test(trimmed)) return trimmed;
  const match = trimmed.match(/^(capabilities|tools|hooks|python_dependencies|desktop|requires_auth|oauth)\s*:\s*(.+)$/i);
  if (!match) return trimmed;
  const key = match[1].toLowerCase();
  const value = match[2].trim();
  const labels: Record<string, string> = {
    capabilities: "新增系统权限",
    tools: "新增工具",
    hooks: "新增钩子",
    python_dependencies: "新增 Python 依赖",
    desktop: "新增桌面界面扩展",
    requires_auth: "新增账号授权",
    oauth: "新增 OAuth 授权",
  };
  const renderedVal =
    key === "capabilities"
      ? value.split(",").map((s) => capabilityLabelFn(s.trim())).join("、")
      : value;
  return `${labels[key] ?? key}：${renderedVal}`;
}

/** 将英文能力摘要（如 `2 tools, 1 hook`）转为中文展示。 */
export function translateCapabilitySummary(summary: string | null | undefined): string {
  const trimmed = (summary ?? "").trim();
  if (!trimmed || CJK_RE.test(trimmed)) return trimmed;
  const parts = trimmed.split(",").map((part) => {
    const p = part.trim();
    const m = p.match(/^(\d+)\s+(tools?|hooks?|commands?|middlewares?)$/i);
    if (!m) return p;
    const count = m[1];
    const kind = m[2].toLowerCase();
    if (kind.startsWith("tool")) return `${count} 个工具`;
    if (kind.startsWith("hook")) return `${count} 个钩子`;
    if (kind.startsWith("command")) return `${count} 个命令`;
    return `${count} 个中间件`;
  });
  return parts.join("、");
}
