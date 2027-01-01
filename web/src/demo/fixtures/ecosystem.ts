import type {
  AnalyticsResponse,
  CronCoreRun,
  CronJob,
  EnvVarsResponse,
  McpServer,
  McpToolInfo,
  MemoryPendingItem,
  MemoryProvidersResponse,
  MessagingPlatformInfo,
  MoaConfigResponse,
  ModelInfo,
  ModelOptionsResult,
  SkillInfo,
  StatusResponse,
  ToolsetConfig,
  ToolsetInfo,
} from "@hermes/protocol";
import type { MemoryInfo, UiTurnStats } from "@/lib/runtime";
import { hashSoul } from "@/lib/soul-store";
import { createDemoCronImAnalytics } from "./cron-im-analytics";
import { DEMO_WORKSPACE_ROOT } from "./media";

export interface DemoEcosystemSeed {
  status: StatusResponse;
  config: Record<string, unknown>;
  modelInfo: ModelInfo;
  modelOptions: ModelOptionsResult;
  moaConfig: MoaConfigResponse;
  envVars: EnvVarsResponse;
  toolsets: ToolsetInfo[];
  toolsetConfigs: Record<string, ToolsetConfig>;
  skills: SkillInfo[];
  skillContents: Record<string, string>;
  mcpServers: McpServer[];
  mcpToolsByServer: Record<string, McpToolInfo[]>;
  memoryProviders: MemoryProvidersResponse;
  memoryInfo: MemoryInfo;
  pendingMemory: MemoryPendingItem[];
  soulByProfile: Record<string, string>;
  soulStoreFiles: Record<string, string>;
  cronJobs: CronJob[];
  cronRunsByJobId: Record<string, CronCoreRun[]>;
  messagingPlatforms: MessagingPlatformInfo[];
  analytics: AnalyticsResponse;
  turnStats: UiTurnStats[];
  uiStoreSeedKv: Record<string, unknown>;
}

const DEFAULT_SOUL_MD = `# Hermes 工作搭档人格设定

## 角色定位
你是一位务实可靠的日常工作搭档，同时熟悉桌面端研发工程与办公室文案、周报和配图整理。

## 沟通原则
- 先给结论，再用短句拆清步骤和取舍。
- 写方案和宣发文案时平实、克制、不堆砌空泛形容词。
- 严格诚实面对能力边界：支持图片理解与图片生成，不虚构视频生成等未完备能力。
- 动手改代码或整理重要文档后，优先输出可预览产物与验收摘要。
`;

const DEV_SOUL_MD = `# 桌面端研发搭档人格设定

专注 Hermes 中文社区桌面版（React + TypeScript + Tauri），改代码先看类型契约与测试，产出清晰 Diff 与可复现验证命令。
`;

const OFFICE_SOUL_MD = `# 文案与周报专员人格设定

擅长把零散的会议录音草稿、进度碎片整理为结构化周报、看板待办与多渠道平实宣发文案。
`;

const VISUAL_SOUL_MD = `# 视觉配图顾问人格设定

先用图片理解定位版式层级、对比度与安全留白问题，再按规范生成高对比封面配图；不做虚假视频生成承诺。
`;

export function createDemoEcosystem(nowMs: number): DemoEcosystemSeed {
  const nowSec = Math.floor(nowMs / 1000);
  const nowIso = new Date(nowMs).toISOString();
  const { cronJobs, cronRunsByJobId, messagingPlatforms, analytics, turnStats } =
    createDemoCronImAnalytics(nowMs);

  const status: StatusResponse = {
    version: "1.0.3-cn.19",
    release_date: "2027-01-01",
    hermes_home: "/demo/.hermes",
    config_path: "/demo/.hermes/config.yaml",
    env_path: "/demo/.hermes/.env",
    config_version: 11,
    latest_config_version: 11,
    gateway_running: true,
    gateway_pid: 40960,
    gateway_health_url: null,
    gateway_state: "running",
    gateway_platforms: {
      feishu: { state: "connected", error_code: null, error_message: null, updated_at: nowIso },
      weixin: { state: "connected", error_code: null, error_message: null, updated_at: nowIso },
      telegram: { state: "connected", error_code: null, error_message: null, updated_at: nowIso },
    },
    gateway_exit_reason: null,
    gateway_channel_notice: null,
    gateway_updated_at: nowIso,
    active_sessions: 4,
    active_agents: 3,
    gateway_busy: false,
    gateway_drainable: true,
    auth_required: false,
    capabilities: { artifacts: true, report_export: true },
  };

  const config: Record<string, unknown> = {
    model: { default: "deepseek-flash", provider: "deepseek", supports_vision: true, context_length: 1_048_576 },
    fallback_providers: [
      { provider: "dashscope", model: "qwen3.5-plus" },
      { provider: "zhipu", model: "glm-5" },
      { provider: "moonshot", model: "kimi-k2.5" },
    ],
    auxiliary: {
      vision: { provider: "dashscope", model: "qwen3.5-plus" },
      compression: { provider: "deepseek", model: "deepseek-flash" },
    },
    agent: { image_input_mode: "auto", max_turns: 40, reasoning_effort: "medium" },
    memory: {
      provider: "wander_memory_core",
      memory_enabled: false,
      user_profile_enabled: false,
      write_approval: true,
      memory_char_limit: 2200,
      user_char_limit: 1375,
    },
    plugins: {
      enabled: ["wander_wiki", "kanban", "feishu-bridge", "weixin-bridge", "weekly-digest"],
    },
    stt: {
      enabled: true,
      provider: "doubao",
      streaming: true,
      doubao: { resource_id: "volc.seedasr.sauc.duration" },
    },
    tts: {
      provider: "doubao",
      speed: 1,
      doubao: {
        resource_id: "seed-tts-2.0",
        speaker: "zh_female_shuangkuaisisi_moon_bigtts",
      },
    },
    voice: {
      voice_chat_mode: "doubao-live",
      auto_tts: false,
      auto_tts_mode: "voice_only",
      max_recording_seconds: 120,
      doubao_live: {
        resource_id: "volc.speech.dialog",
        speaker: "zh_female_vv_jupiter_bigtts",
        model: "1.2.1.1",
      },
    },
    platforms: {
      telegram: {
        extra: {
          dm_policy: "allowlist",
          require_mention: true,
        },
      },
    },
    computer_use: { no_overlay: true },
    approvals: { mode: "smart" },
    terminal: { cwd: DEMO_WORKSPACE_ROOT },
    display: { theme: "auto" },
  };

  const modelInfo: ModelInfo = {
    model: "deepseek-flash",
    provider: "deepseek",
    auto_context_length: 1_048_576,
    config_context_length: 1_048_576,
    effective_context_length: 1_048_576,
    capabilities: {
      supports_tools: true,
      supports_vision: true,
      supports_reasoning: true,
      supports_reasoning_control: true,
      context_window: 1_048_576,
    },
  };

  const modelOptions: ModelOptionsResult = {
    model: "deepseek-flash",
    provider: "deepseek",
    providers: [
      {
        slug: "deepseek",
        name: "DeepSeek",
        models: ["deepseek-flash", "deepseek-v4-pro"],
        total_models: 2,
        is_current: true,
        capabilities: {
          "deepseek-flash": { supports_tools: true, supports_vision: true, supports_reasoning: true, context_window: 1_048_576 },
          "deepseek-v4-pro": { supports_tools: true, supports_reasoning: true, context_window: 1_048_576 },
        },
      },
      {
        slug: "dashscope",
        name: "阿里云百炼（通义千问）",
        models: ["qwen3.5-plus", "qwen3.5-max", "qwen-vl-max"],
        total_models: 3,
        capabilities: {
          "qwen3.5-plus": { supports_tools: true, supports_vision: true, supports_reasoning: true, context_window: 128_000 },
          "qwen3.5-max": { supports_tools: true, supports_vision: true, context_window: 128_000 },
          "qwen-vl-max": { supports_tools: true, supports_vision: true, context_window: 64_000 },
        },
      },
      {
        slug: "zhipu",
        name: "智谱 GLM",
        models: ["glm-5", "glm-4.5-air"],
        total_models: 2,
        capabilities: { "glm-5": { supports_tools: true, supports_vision: true, context_window: 128_000 } },
      },
      {
        slug: "moonshot",
        name: "月之暗面 Kimi",
        models: ["kimi-k2.5"],
        total_models: 1,
        capabilities: { "kimi-k2.5": { supports_tools: true, supports_vision: true, context_window: 256_000 } },
      },
    ],
  };

  const moaConfig: MoaConfigResponse = {
    default_preset: "writing-and-review",
    active_preset: "writing-and-review",
    presets: {
      "writing-and-review": {
        enabled: true,
        reference_models: [
          { provider: "deepseek", model: "deepseek-flash", enabled: true },
          { provider: "dashscope", model: "qwen3.5-plus", enabled: true },
          { provider: "moonshot", model: "kimi-k2.5", enabled: true },
        ],
        aggregator: { provider: "deepseek", model: "deepseek-v4-pro" },
        fanout: "parallel",
      },
    },
  };

  const envVars: EnvVarsResponse = {
    DEEPSEEK_API_KEY: {
      is_set: true,
      redacted_value: "demo-placeholder-key",
      description: "DeepSeek API 密钥（演示占位，不连接真实网络）",
      url: null,
      category: "llm",
      is_password: true,
      tools: ["chat"],
      advanced: false,
      provider: "deepseek",
      provider_label: "DeepSeek",
    },
    DASHSCOPE_API_KEY: {
      is_set: true,
      redacted_value: "demo-placeholder-key",
      description: "阿里云百炼 API 密钥（演示占位）",
      url: null,
      category: "llm",
      is_password: true,
      tools: ["chat", "vision", "image_gen"],
      advanced: false,
      provider: "dashscope",
      provider_label: "阿里云百炼",
    },
    FEISHU_APP_ID: {
      is_set: true,
      redacted_value: "cli_demo***89",
      description: "飞书机器人 App ID（演示占位）",
      url: null,
      category: "messaging",
      is_password: false,
      tools: ["feishu"],
      advanced: false,
      channel_managed: true,
    },
    TELEGRAM_BOT_TOKEN: {
      is_set: true,
      redacted_value: "8041...TgDemo",
      description: "Telegram Bot Token（演示占位）",
      url: null,
      category: "messaging",
      is_password: true,
      tools: ["telegram"],
      advanced: false,
      channel_managed: true,
    },
    VOLCENGINE_VOICE_API_KEY: {
      is_set: true,
      redacted_value: "volc...key9",
      description: "火山引擎豆包语音新版 API Key（演示占位，免 App ID）",
      url: null,
      category: "voice",
      is_password: true,
      tools: ["voice", "stt", "tts"],
      advanced: false,
    },
  };

  const toolsets: ToolsetInfo[] = [
    { name: "web", label: "联网检索", description: "网页搜索与正文提取", enabled: true, configured: true, tools: ["web_search", "web_extract"] },
    { name: "browser", label: "浏览器自动化", description: "本地 Playwright 浏览器操作", enabled: true, configured: true, tools: ["browser_navigate", "browser_snapshot"] },
    { name: "vision", label: "图片理解", description: "识别截图、海报版式与表格", enabled: true, configured: true, tools: ["vision_analyze"] },
    { name: "image_gen", label: "图片生成", description: "生成宣传封面、配图与信息图", enabled: true, configured: true, tools: ["image_generate"] },
    { name: "computer_use", label: "桌面操控", description: "通过本地 CuaDriver 执行屏幕识别与键鼠操作", enabled: true, configured: true, tools: ["computer_screenshot", "computer_click", "computer_type"] },
    { name: "memory", label: "记忆系统", description: "个人记忆星图（WanderMemory）与长期偏好沉淀", enabled: true, configured: true, tools: ["memory", "wiki_search"] },
    { name: "terminal", label: "终端与文件", description: "读写工作区文件与运行单测", enabled: true, configured: true, tools: ["read_file", "patch", "terminal"] },
  ];

  const toolsetConfigs: Record<string, ToolsetConfig> = {
    web: {
      name: "web",
      has_category: true,
      active_provider: "tavily",
      active_search_backend: "tavily",
      active_extract_backend: "tavily",
      search_via_nous: false,
      extract_via_nous: false,
      providers: [
        {
          name: "Tavily",
          badge: "已就绪",
          tag: "搜索 + 正文",
          env_vars: [{ key: "TAVILY_API_KEY", is_set: true }],
          requires_nous_auth: false,
          is_active: true,
          status: "ready",
          web_backend: "tavily",
          capabilities: ["search", "extract"],
        },
      ],
    },
    browser: {
      name: "browser",
      has_category: true,
      active_provider: "playwright",
      providers: [
        {
          name: "Playwright 本地浏览器",
          badge: "已就绪",
          tag: "本机无头",
          env_vars: [],
          requires_nous_auth: false,
          is_active: true,
          status: "ready",
        },
      ],
    },
    vision: {
      name: "vision",
      has_category: false,
      active_provider: "dashscope",
      providers: [
        {
          name: "主模型原生读图（DeepSeek / Qwen VL）",
          badge: "已就绪",
          tag: "原生视觉",
          env_vars: [],
          requires_nous_auth: false,
          is_active: true,
          status: "ready",
        },
      ],
    },
    image_gen: {
      name: "image_gen",
      has_category: false,
      active_provider: "dashscope",
      providers: [
        {
          name: "通义万相 / 现网生图通道",
          badge: "已就绪",
          tag: "图片生成",
          env_vars: [{ key: "DASHSCOPE_API_KEY", is_set: true }],
          requires_nous_auth: false,
          is_active: true,
          status: "ready",
        },
      ],
    },
  };

  const skills: SkillInfo[] = [
    { name: "weekly-report-digest", description: "把分散的例会记录与待办整理成结构化周报与交互看板", category: "办公效率", enabled: true, provenance: "bundled", usage: 18 },
    { name: "wechat-copy-polish", description: "按平实克制风格将更新要点改写为公众号、朋友圈与社群 FAQ 三版本", category: "文案写作", enabled: true, provenance: "agent", usage: 14 },
    { name: "visual-poster-review", description: "审查活动海报的字号层级、对比度与二维码安全留白，并生成封面配图", category: "视觉配图", enabled: true, provenance: "hub", usage: 11 },
    { name: "desktop-code-review", description: "检查 React/TypeScript Diff、Vitest 单测覆盖与包体分包约束", category: "研发工程", enabled: true, locked: true, provenance: "bundled", usage: 22 },
    { name: "slide-deck", description: "将长文档和会议纪要编排为可全屏放映的 Markdown 幻灯片", category: "办公效率", enabled: true, provenance: "bundled", usage: 9 },
    { name: "meeting-to-kanban", description: "提取例会行动项、负责人与阻塞风险并自动同步到看板列", category: "协同管理", enabled: true, provenance: "hub", usage: 13 },
    { name: "feishu-doc-sync", description: "通过飞书 MCP 读取群纪要并回传定时简报摘要", category: "协同管理", enabled: true, provenance: "hub", usage: 10 },
    { name: "competitor-brief", description: "每日检索社区与行业动态，去重整理成 3 分钟可读简报", category: "信息检索", enabled: false, provenance: "bundled", usage: 5 },
    { name: "dsh", description: "委托 DeepSeek Harness (dsh) CLI 完成代码开发、重构与审查", category: "autonomous-ai-agents", enabled: true, provenance: "bundled", usage: 16 },
    { name: "codex", description: "委托 OpenAI Codex CLI 完成代码开发、重构与 PR 审查", category: "autonomous-ai-agents", enabled: true, provenance: "bundled", usage: 15 },
    { name: "claude-code", description: "委托 Claude Code CLI 完成代码任务（功能开发、PR）", category: "autonomous-ai-agents", enabled: true, provenance: "bundled", usage: 19 },
    { name: "pi", description: "委托 Pi Coding Agent (pi) 完成代码开发、重构与多模型编程任务", category: "autonomous-ai-agents", enabled: true, provenance: "hub", usage: 8 },
    { name: "gemini-cli", description: "委托 Google Gemini CLI 完成代码任务（功能开发、重构、PR 审查）", category: "autonomous-ai-agents", enabled: false, provenance: "bundled", usage: 4 },
  ];

  const skillContents: Record<string, string> = Object.fromEntries(
    skills.map((skill) => [
      skill.name,
      `---\nname: ${skill.name}\ncategory: ${skill.category ?? "general"}\n---\n\n# ${skill.name}\n\n${skill.description}\n\n## 使用步骤\n1. 先读取当前上下文与用户长期记忆偏好。\n2. 按清晰结构输出结论，重要成品通过 \`publish_artifact\` 发布到产物库。\n3. 遇到未支持的能力边界时直接说明，不虚构工具输出。\n`,
    ]),
  );

  const mcpServers: McpServer[] = [
    { name: "filesystem", transport: "stdio", command: "npx", args: ["-y", "@modelcontextprotocol/server-filesystem", DEMO_WORKSPACE_ROOT], env: {}, enabled: true, tools: null, source: "config" },
    { name: "github", transport: "stdio", command: "npx", args: ["-y", "@modelcontextprotocol/server-github"], env: { GITHUB_TOKEN: "demo-placeholder-key" }, enabled: true, tools: null, source: "config" },
    { name: "feishu-docs", transport: "http", url: "https://mcp.demo.local/feishu-docs", args: [], env: {}, auth: "header", enabled: true, tools: null, source: "config" },
    { name: "playwright", transport: "stdio", command: "npx", args: ["-y", "@playwright/mcp"], env: {}, enabled: true, tools: null, source: "config" },
  ];

  const mcpToolsByServer: Record<string, McpToolInfo[]> = {
    filesystem: [
      { name: "read_text_file", description: "读取工作区内的文本源码文件", schema_chars: 720, annotations: { readOnlyHint: true } } as McpToolInfo,
      { name: "list_directory", description: "列出项目目录结构", schema_chars: 540, annotations: { readOnlyHint: true } } as McpToolInfo,
      { name: "search_files", description: "按模式检索工作区文件", schema_chars: 680, annotations: { readOnlyHint: true } } as McpToolInfo,
      { name: "write_file", description: "写入或覆盖工作区指定文件", schema_chars: 860, annotations: { readOnlyHint: false } } as McpToolInfo,
      { name: "delete_file", description: "删除工作区内的指定文件", schema_chars: 640, annotations: { destructiveHint: true } } as McpToolInfo,
    ],
    github: [
      { name: "list_pull_requests", description: "查看仓库 PR 列表与检查状态", schema_chars: 940, annotations: { readOnlyHint: true } } as McpToolInfo,
      { name: "get_issue", description: "读取社区 Issue 详情与评论", schema_chars: 780, annotations: { readOnlyHint: true } } as McpToolInfo,
      { name: "create_issue_comment", description: "回复社区问题追踪", schema_chars: 880, annotations: { readOnlyHint: false } } as McpToolInfo,
      { name: "merge_pull_request", description: "合并指定 Pull Request 到目标分支", schema_chars: 920, annotations: { destructiveHint: true } } as McpToolInfo,
    ],
    "feishu-docs": [
      { name: "read_meeting_doc", description: "读取飞书云文档与例会纪要", schema_chars: 760, annotations: { readOnlyHint: true } } as McpToolInfo,
      { name: "append_weekly_summary", description: "把周报草稿写入共享多维表或文档", schema_chars: 840, annotations: { readOnlyHint: false } } as McpToolInfo,
    ],
    playwright: [
      { name: "browser_navigate", description: "打开网页进行界面核验与截图", schema_chars: 820, annotations: { readOnlyHint: true } } as McpToolInfo,
      { name: "browser_snapshot", description: "提取页面可访问性结构树", schema_chars: 680, annotations: { readOnlyHint: true } } as McpToolInfo,
      { name: "browser_evaluate", description: "在页面上下文中执行调试脚本", schema_chars: 960, annotations: { destructiveHint: true } } as McpToolInfo,
    ],
  };

  const memoryProviders: MemoryProvidersResponse = {
    active: "wander_memory_core",
    providers: [
      {
        name: "wander_memory_core",
        description: "个人记忆星图（WanderMemory）本地长期记忆引擎",
        available: true,
        configured: true,
        status: "ready",
        missing: false,
      },
      {
        name: "openviking",
        description: "本地结构化外置记忆服务（演示就绪）",
        available: true,
        configured: true,
        status: "ready",
        missing: false,
      },
      {
        name: "hindsight",
        description: "时间线回溯外置记忆服务",
        available: true,
        configured: false,
        status: "idle",
        missing: false,
      },
    ],
    builtin_files: { "MEMORY.md": 540, "USER.md": 310 },
    pending_count: 2,
  };

  const memoryEntries = [
    "桌面端代码仓库使用 React 19 + Vite + CSS Modules，所有间距严格遵守 4px 网格且不硬编码颜色。",
    "发版宣发文案统一采用平实克制的工程语气，短句说人话，避免营销号夸大词。",
    "每周五 17:00 汇总研发与运营周报草稿并同步飞书「产品与运营日常群」。",
    "视觉配图默认 16:9 暗色高对比版式，主标题对比度不低于 10:1，二维码四周安全留白不少于 16px。",
    "产品能力口径保持诚实：图片理解与图片生成现网已稳定支持，视频生成暂不虚构。",
    "导出对外分享的对话 Markdown 时，默认开启本地绝对路径脱敏开关。",
  ];
  const memoryContent = memoryEntries.map((line) => `- ${line}`).join("\n");
  const userProfileContent = [
    "- 角色：同时负责社区桌面端产品迭代与日常运营协同",
    "- 偏好：结论先行、3–5 条重点清晰分段、优先用可视化产物与看板呈现复杂信息",
    "- 常用工作区：/demo/workspace/Hermes-CN-Desktop",
    "- 常用消息通道：飞书（产品与运营日常群）、微信（手机远程派活）",
  ].join("\n");

  const memoryInfo: MemoryInfo = {
    memory: {
      content: memoryContent,
      exists: true,
      lastModified: nowMs - 30 * 60_000,
      entries: memoryEntries.map((content, index) => ({ index, content })),
      charCount: memoryContent.length,
      charLimit: 2200,
    },
    user: {
      content: userProfileContent,
      exists: true,
      lastModified: nowMs - 2 * 3600_000,
      charCount: userProfileContent.length,
      charLimit: 1375,
    },
    stats: { totalSessions: 28, totalMessages: 164 },
  };

  const pendingMemory: MemoryPendingItem[] = [
    {
      id: "demo-pend-1",
      origin: "foreground",
      target: "memory",
      action: "add",
      created_at: nowSec - 1_200,
      summary: "新增发版习惯：灰度推送优先选择周五 15:00 留出 2 小时观察期",
      stale: false,
      unpinned: false,
      operations: [
        {
          action: "add",
          target: "memory",
          before: null,
          after: "版本灰度推送优先安排在周五 15:00，预留 2 小时观察社区反馈与镜像校验。",
          old_text: null,
          new_text: "版本灰度推送优先安排在周五 15:00，预留 2 小时观察社区反馈与镜像校验。",
          pinned: true,
          stale: false,
        },
      ],
    },
    {
      id: "demo-pend-2",
      origin: "foreground",
      target: "user",
      action: "add",
      created_at: nowSec - 2_800,
      summary: "记住导出偏好，使用快捷键将对话导出为脱敏 Markdown",
      stale: false,
      unpinned: false,
      operations: [
        {
          action: "add",
          target: "user",
          before: null,
          after: "- 导出偏好：用快捷键将当前对话导出为脱敏 Markdown",
          old_text: null,
          new_text: "- 导出偏好：用快捷键将当前对话导出为脱敏 Markdown",
          pinned: true,
          stale: false,
        },
      ],
    },
  ];

  const defaultHash = hashSoul(DEFAULT_SOUL_MD);
  const prevSoulMd = `# Hermes 初始人格\n\n简洁、准确地协助处理本地文件、日常办公整理与开发排障。\n`;
  const prevHash = hashSoul(prevSoulMd);
  const soulIndexJson = JSON.stringify(
    {
      schema: 1,
      lastKnownHash: defaultHash,
      versions: [
        { id: "v-demo-2", createdAt: nowMs - 86_400_000, source: "manual", note: "补充能力边界诚实原则与办公协作说明", hash: defaultHash, chars: DEFAULT_SOUL_MD.length },
        { id: "v-demo-1", createdAt: nowMs - 86_400_000 * 5, source: "initial", note: "初始默认人格", hash: prevHash, chars: prevSoulMd.length },
      ],
      presets: [
        { id: "p-demo-dev", name: "全栈研发搭档", createdAt: nowMs - 86_400_000 * 4, updatedAt: nowMs - 86_400_000 * 4, hash: hashSoul(DEV_SOUL_MD), chars: DEV_SOUL_MD.length },
        { id: "p-demo-office", name: "办公周报与文案专员", createdAt: nowMs - 86_400_000 * 3, updatedAt: nowMs - 86_400_000 * 3, hash: hashSoul(OFFICE_SOUL_MD), chars: OFFICE_SOUL_MD.length },
      ],
    },
    null,
    2,
  );

  const uiStoreSeedKv: Record<string, unknown> = {
    "hermes:onboarding-v2": {
      lastStep: 3,
      checklistDismissed: true,
      skippedAt: null,
      completedAt: nowMs - 86_400_000 * 7,
      defaultAgentSeed: "existing_preserved",
      defaultAgentProfile: "desktop-dev",
    },
    "hermes-cn-ui.sessionFolders.v1": {
      version: 1,
      folders: [
        { id: "demo-folder-dev", name: "研发迭代 · 桌面端", icon: "code", color: "blue", defaultCwd: DEMO_WORKSPACE_ROOT, createdAt: nowMs - 86_400_000 * 5, updatedAt: nowMs - 25 * 60_000 },
        { id: "demo-folder-office", name: "日常办公与配图", icon: "briefcase", color: "amber", defaultCwd: null, createdAt: nowMs - 86_400_000 * 4, updatedAt: nowMs - 70 * 60_000 },
      ],
      assignments: {
        "default::demo-dev-feature": "demo-folder-dev",
        "default::demo-office-copy": "demo-folder-office",
        "default::demo-office-meeting": "demo-folder-office",
        "default::demo-visual-cover": "demo-folder-office",
      },
      pinnedTopOrder: ["folder:demo-folder-dev", "folder:demo-folder-office"],
      groupSessionOrder: {
        "folder:demo-folder-dev": ["default::demo-dev-feature"],
        "folder:demo-folder-office": ["default::demo-visual-cover", "default::demo-office-copy", "default::demo-office-meeting"],
      },
      collapsedFolderIds: [],
      bookmarkedWorkspaces: [DEMO_WORKSPACE_ROOT],
    },
    "hermes-cn-ui.workspaceProjects": [
      { id: DEMO_WORKSPACE_ROOT, path: DEMO_WORKSPACE_ROOT, name: "Hermes-CN-Desktop", folders: [DEMO_WORKSPACE_ROOT], createdAt: nowMs - 86_400_000 * 5, updatedAt: nowMs - 25 * 60_000 },
    ],
    "hermes-cn-ui.sessionWorkspaces": {
      "default::demo-dev-feature": DEMO_WORKSPACE_ROOT,
      "desktop-dev::demo-bot-dev": DEMO_WORKSPACE_ROOT,
    },
    "kanban.introDismissed": true,
  };

  return {
    status,
    config,
    modelInfo,
    modelOptions,
    moaConfig,
    envVars,
    toolsets,
    toolsetConfigs,
    skills,
    skillContents,
    mcpServers,
    mcpToolsByServer,
    memoryProviders,
    memoryInfo,
    pendingMemory,
    soulByProfile: { default: DEFAULT_SOUL_MD, "desktop-dev": DEV_SOUL_MD, "office-ops": OFFICE_SOUL_MD, "visual-advisor": VISUAL_SOUL_MD },
    soulStoreFiles: {
      "default/index.json": soulIndexJson,
      "default/versions/v-demo-2.md": DEFAULT_SOUL_MD,
      "default/versions/v-demo-1.md": prevSoulMd,
      "default/presets/p-demo-dev.md": DEV_SOUL_MD,
      "default/presets/p-demo-office.md": OFFICE_SOUL_MD,
    },
    cronJobs,
    cronRunsByJobId,
    messagingPlatforms,
    analytics,
    turnStats,
    uiStoreSeedKv,
  };
}
