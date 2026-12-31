/**
 * Canonical navigation labels and user-facing menu guidance paths.
 *
 * Keep sidebar items, offline maintenance shell navigation, settings cross-links,
 * and guidance copy aligned to one source of truth (`docs/copy/glossary.yaml`).
 */

export const NAV_LABELS = {
  // Primary hubs
  home: "首页",
  capabilities: "能力总览",
  models: "模型",
  subscriptions: "账号订阅",
  memory: "记忆系统",
  memoryObservatory: "记忆星图",
  soul: "人格设定",
  profiles: "档案管理",
  skills: "技能",
  plugins: "插件",
  mcp: "MCP 工具",
  cron: "定时任务",
  mobileAccess: "手机访问",

  // Capability pages
  webSearch: "联网搜索",
  browser: "浏览器自动化",
  vision: "图片理解",
  imageGen: "图片生成",
  voice: "语音",
  codingAgents: "编程 Agent",

  // Advanced hub groups
  preferencesGroup: "偏好设置",
  engineGroup: "引擎与连接",
  diagnosticsGroup: "诊断与日志",

  // Advanced hub pages
  general: "常规",
  appearance: "外观",
  notifications: "通知",
  security: "安全与隐私",
  connection: "连接与访问",
  connectionTarget: "连接目标",
  webappAccess: "远程网页访问",
  externalAccess: "外部工具接入",
  background: "后台服务",
  kernel: "内核管理",
  advancedConfig: "高级参数",
  envVars: "密钥与环境变量",
  analytics: "数据分析",
  health: "健康检查",
  environment: "本机环境",
  logs: "运行日志",
  debug: "调试与排障",
  console: "命令行",
  updates: "软件更新",
  about: "关于",

  // Offline / maintenance shell
  maintenanceMode: "维护模式",
  maintenanceStatus: "运行状态",
} as const;

export type NavLabelKey = keyof typeof NAV_LABELS;

/** Canonical breadcrumb strings for user-facing error hints and cross-links. */
export const NAV_GUIDE = {
  models: "配置 → 模型",
  subscriptions: "配置 → 账号订阅",
  connection: "高级 → 引擎与连接 → 连接与访问",
  kernelManagement: "高级 → 引擎与连接 → 内核管理",
  envVars: "高级 → 引擎与连接 → 密钥与环境变量",
  logs: "高级 → 诊断与日志 → 运行日志",
  debug: "高级 → 诊断与日志 → 调试与排障",
  security: "高级 → 偏好设置 → 安全与隐私",
  updates: "高级 → 软件更新",
} as const;
