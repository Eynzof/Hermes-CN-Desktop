import type { EnvVarTranslation } from "./env-translations";

/**
 * Core `v1.0-stable` 缺失的非服务商环境变量中文表。
 * 与 `env-translations.ts` 拆开存放，控制单文件行数符合架构棘轮上限。
 */
export const EXTRA_ENV_VAR_TRANSLATIONS: Record<string, EnvVarTranslation> = {
  // ── 工具密钥：Firecrawl / 工具网关 / 联网检索 / 唤醒词 ───────────────────
  FIRECRAWL_API_URL: {
    label: "Firecrawl 服务地址",
    description: "自托管 Firecrawl 实例的 API 地址（可选，留空使用云端服务）。",
  },
  FIRECRAWL_GATEWAY_URL: {
    label: "Firecrawl 工具网关地址",
    description: "仅面向 Nous 订阅用户的 Firecrawl 工具网关地址覆盖项（可选）。",
  },
  TOOL_GATEWAY_URL: {
    label: "共享工具网关地址",
    description: "用于托管服务商与媒体上传的共享工具网关地址（可选，留空按域名推导）。",
  },
  CONNECTOR_GATEWAY_URL: {
    label: "连接器网关地址",
    description: "连接器接口的网关地址覆盖项（可选，留空按域名推导）。",
  },
  TOOL_GATEWAY_DOMAIN: {
    label: "工具网关域名后缀",
    description: "仅面向 Nous 订阅用户，用于推导各托管工具服务域名后缀。",
  },
  TOOL_GATEWAY_SCHEME: {
    label: "工具网关协议",
    description: "仅面向 Nous 订阅用户，指定网关请求协议（默认 https，本地调试可设 http）。",
  },
  TOOL_GATEWAY_USER_TOKEN: {
    label: "工具网关用户令牌",
    description: "显式指定 Nous 订阅用户的工具网关访问令牌（可选，留空自动读取本机登录态）。",
  },
  PERPLEXITY_API_KEY: {
    label: "Perplexity API Key",
    description: "用于 Perplexity Search API 网页检索，返回排序结果与相关页面片段。",
  },
  KEENABLE_API_KEY: {
    label: "Keenable API Key",
    description: "用于 Keenable 独立索引网页搜索与正文抓取（可选，免密钥免费层可直接使用）。",
  },
  PORCUPINE_ACCESS_KEY: {
    label: "Porcupine 唤醒词密钥",
    description: "Picovoice 访问密钥，用于 Porcupine“Hey Hermes”语音唤醒引擎（可选，默认免费使用 openWakeWord）。",
  },

  // ── 技能密钥 ──────────────────────────────────────────────────────────
  NOTION_API_KEY: {
    label: "Notion API Key",
    description: "Notion 集成令牌，用于 Teams 会议流水线等技能写入 Notion。",
  },
  LINEAR_API_KEY: {
    label: "Linear API Key",
    description: "Linear 个人访问密钥，供 linear 技能读取与管理工单。",
  },
  TENOR_API_KEY: {
    label: "Tenor API Key",
    description: "Tenor API Key，供 gif-search 技能搜索 GIF 动图。",
  },

  // ── 工具密钥：外部持久记忆 ────────────────────────────────────────────
  HINDSIGHT_API_KEY: {
    label: "Hindsight API Key",
    description: "用于 Hindsight 图谱感知持久记忆服务的访问密钥。",
  },
  HINDSIGHT_API_URL: {
    label: "Hindsight 服务地址",
    description: "Hindsight API 基础地址（默认 https://api.hindsight.vectorize.io）。",
  },
  SUPERMEMORY_API_KEY: {
    label: "Supermemory API Key",
    description: "用于 Supermemory 会话级持久记忆服务的访问密钥。",
  },
  MEM0_API_KEY: {
    label: "Mem0 API Key",
    description: "用于 Mem0 平台语义持久记忆服务的访问密钥。",
  },
  OPENVIKING_API_KEY: {
    label: "OpenViking API Key",
    description: "OpenViking 服务访问密钥（本地开发模式可留空）。",
  },
  OPENVIKING_ENDPOINT: {
    label: "OpenViking 服务地址",
    description: "OpenViking 服务连接地址（默认 http://127.0.0.1:1933）。",
  },

  // ── 消息平台与网关 API ────────────────────────────────────────────────
  SLACK_ALLOWED_USERS: {
    label: "Slack 允许用户",
    description: "允许使用 Hermes 的 Slack 成员 ID 白名单（英文逗号分隔，如 U01ABC2DEF3）。",
  },
  MATRIX_REQUIRE_MENTION: {
    label: "Matrix 房间需 @",
    description: "在 Matrix 房间内是否必须 @ 机器人才响应（默认 true，设为 false 响应全部消息）。",
  },
  MATRIX_FREE_RESPONSE_ROOMS: {
    label: "Matrix 自由响应房间",
    description: "无需 @ 即可响应的 Matrix 房间 ID 白名单（英文逗号分隔）。",
  },
  MATRIX_AUTO_THREAD: {
    label: "Matrix 房间自动开话题",
    description: "在 Matrix 房间回复消息时是否自动创建话题线程（默认 true）。",
  },
  MATRIX_DM_AUTO_THREAD: {
    label: "Matrix 私聊自动开话题",
    description: "在 Matrix 私聊回复消息时是否自动创建话题线程（默认 false）。",
  },
  MATRIX_DEVICE_ID: {
    label: "Matrix 设备 ID",
    description: "用于重启后保持端到端加密状态的固定 Matrix 设备 ID（如 HERMES_BOT）。",
  },
  MATRIX_RECOVERY_KEY: {
    label: "Matrix 恢复密钥",
    description: "设备密钥轮换后用于交叉签名验证的恢复密钥（在 Element 安全设置中获取）。",
  },
  GATEWAY_ALLOW_ALL_USERS: {
    label: "消息平台允许所有用户",
    description: "是否允许所有用户与消息机器人交互（true/false，默认 false，不建议在公网开启）。",
  },
  API_SERVER_ENABLED: {
    label: "启用兼容 OpenAI 的 API 服务",
    description: "开启后允许 Open WebUI、LobeChat 等前端接入（true/false）。",
  },
  API_SERVER_KEY: {
    label: "API 服务鉴权密钥",
    description: "API 服务启用时必填的 Bearer 鉴权令牌，未配置时服务将拒绝启动。",
  },
  API_SERVER_PORT: {
    label: "API 服务端口",
    description: "兼容 OpenAI 的 API 服务监听端口（默认 8642）。",
  },
  API_SERVER_HOST: {
    label: "API 服务监听地址",
    description: "兼容 OpenAI 的 API 服务绑定地址（默认 127.0.0.1），即使本机监听也需设置鉴权密钥。",
  },
  API_SERVER_MODEL_NAME: {
    label: "API 服务对外模型名",
    description: "在 /v1/models 接口展示的模型名称（默认使用当前档案名或 hermes-agent）。",
  },
  GATEWAY_PROXY_URL: {
    label: "远程代理网关地址",
    description: "转发消息至远程 Hermes API 服务的地址（如 Docker 端到端容器中继至宿主机）。",
  },
  GATEWAY_PROXY_KEY: {
    label: "远程代理鉴权密钥",
    description: "连接远程 Hermes API 服务使用的 Bearer 令牌，需与对方 API_SERVER_KEY 一致。",
  },

  // ── 设置 ─────────────────────────────────────────────────────────────
  HERMES_PROXY_TOKEN: {
    label: "代理调用方令牌",
    description: "固定 hermes proxy 客户端必须携带的鉴权令牌；留空时读取本地令牌文件或自动生成。",
  },
};
