import { RECOMMENDED_LOCAL_CONTEXT_LENGTH } from "@/lib/local-provider-context";

export const PROVIDER_GROUPS: { prefix: string; name: string; priority: number }[] = [
  { prefix: "NOUS_", name: "Nous Portal", priority: 0 },
  { prefix: "ANTHROPIC_", name: "Anthropic", priority: 1 },
  { prefix: "DASHSCOPE_", name: "DashScope (Qwen)", priority: 2 },
  { prefix: "HERMES_QWEN_", name: "DashScope (Qwen)", priority: 2 },
  { prefix: "DEEPSEEK_", name: "DeepSeek", priority: 3 },
  { prefix: "GOOGLE_", name: "Gemini", priority: 4 },
  { prefix: "GEMINI_", name: "Gemini", priority: 4 },
  { prefix: "GLM_", name: "GLM / Z.AI", priority: 5 },
  { prefix: "ZAI_", name: "GLM / Z.AI", priority: 5 },
  { prefix: "Z_AI_", name: "GLM / Z.AI", priority: 5 },
  { prefix: "STEP_", name: "StepFun", priority: 6 },
  { prefix: "HF_", name: "Hugging Face", priority: 6 },
  { prefix: "KIMI_", name: "Kimi / Moonshot", priority: 7 },
  { prefix: "ARK_", name: "Volcengine", priority: 8 },
  { prefix: "MINIMAX_CN_", name: "MiniMax (China)", priority: 9 },
  { prefix: "MINIMAX_", name: "MiniMax", priority: 8 },
  { prefix: "OPENCODE_GO_", name: "OpenCode Go", priority: 10 },
  { prefix: "OPENCODE_ZEN_", name: "OpenCode Zen", priority: 11 },
  { prefix: "OPENROUTER_", name: "OpenRouter", priority: 12 },
  { prefix: "XIAOMI_", name: "Xiaomi MiMo", priority: 13 },
  { prefix: "MIMO_", name: "Xiaomi MiMo", priority: 13 },
  { prefix: "COMPSHARE_", name: "优云智算 (Compshare)", priority: 14 },
];

export type ModelSettingsTab = "main" | "auxiliary" | "image" | "moa";
export type CustomProviderMode = "custom" | "local";
export type CustomProviderApiMode =
  | "chat_completions"
  | "anthropic_messages"
  | "codex_responses";

export type BuiltinAuxiliaryTaskId =
  | "vision"
  | "compression"
  | "web_extract"
  | "title_generation"
  | "approval"
  | "review"
  | "mcp"
  | "voice_chat"
  | "memory_query_rewrite"
  | "tts_audio_tags"
  | "skills_hub"
  | "triage_specifier"
  | "kanban_decomposer"
  | "profile_describer"
  | "goal_judge"
  | "group_router"
  | "curator"
  | "monitor"
  | "background_review";

export type AuxiliaryTaskId = BuiltinAuxiliaryTaskId | (string & {});

export type AuxiliaryTaskCategory = "common" | "collaboration" | "automation" | "plugin";

export interface AuxiliaryTaskDefinition {
  id: AuxiliaryTaskId;
  name: string;
  shortName: string;
  description: string;
  defaultTimeout: number;
  group: "common" | "advanced";
  category?: AuxiliaryTaskCategory;
  supportsTimeout?: boolean;
  supportsExtraBody?: boolean;
  supportsApiMode?: boolean;
  supportsEnabledToggle?: boolean;
  supportsAllowMainFallback?: boolean;
  defaultAllowMainFallback?: boolean;
  plugin?: string;
  inheritFrom?: string | null;
  effective?: {
    provider: string;
    model: string;
    base_url: string;
  };
}

export interface AuxiliaryTaskForm {
  provider: string;
  model: string;
  timeout: string;
  baseUrl: string;
  apiKey: string;
  downloadTimeout: string;
  extraBody: string;
  apiMode?: string;
  enabled?: boolean;
  allowMainFallback?: boolean;
}

export interface LocalProviderPreset {
  name: string;
  baseUrl: string;
  model: string;
  tutorial: string;
}

export function initialCustomProviderForm(mode: CustomProviderMode) {
  return {
    name: "",
    baseUrl: "",
    apiKey: "",
    model: "",
    contextWindow: mode === "local" ? String(RECOMMENDED_LOCAL_CONTEXT_LENGTH) : "",
    apiMode: "chat_completions" as CustomProviderApiMode,
    // 用户手动选过格式后，Base URL 启发式不再覆盖选择。
    apiModeTouched: false,
  };
}

export const AUXILIARY_TASKS: AuxiliaryTaskDefinition[] = [
  {
    id: "vision",
    name: "视觉分析",
    shortName: "视觉",
    description: "负责看图：分析图片附件和浏览器截图。主模型不支持图片时尤其需要。",
    defaultTimeout: 120,
    group: "common",
    category: "common",
  },
  {
    id: "compression",
    name: "上下文压缩",
    shortName: "压缩",
    description: "负责在对话太长时压缩和总结上下文，建议选便宜、上下文长的模型。",
    defaultTimeout: 120,
    group: "common",
    category: "common",
  },
  // Core (hermes_cli/config_defaults.py) no longer uses aux LLM for web_extract, session_search, or skills_hub.
  {
    id: "title_generation",
    name: "标题生成",
    shortName: "标题",
    description: "负责给新对话起标题，用又快又便宜的小模型就够了。",
    defaultTimeout: 30,
    group: "common",
    category: "common",
  },
  {
    id: "approval",
    name: "智能审批",
    shortName: "审批",
    description: "智能审批时负责判断命令的风险，要求稳定，不需要大模型。",
    defaultTimeout: 30,
    group: "common",
    category: "common",
  },
  {
    id: "mcp",
    name: "MCP 路由",
    shortName: "MCP",
    description: "负责挑选要用的 MCP 工具，适合响应快的模型。",
    defaultTimeout: 30,
    group: "common",
    category: "common",
  },
  {
    id: "review",
    name: "代码与会话审查",
    shortName: "审查",
    description: "负责 /review 异步审查子代理，默认沿用主模型；可单独指定模型与接口协议。",
    defaultTimeout: 120,
    group: "common",
    category: "common",
    supportsTimeout: false,
    supportsExtraBody: false,
    supportsApiMode: true,
  },
  {
    id: "voice_chat",
    name: "语音对话",
    shortName: "语音",
    description: "负责语音模式下的实时口语回复，建议选延迟低的模型。",
    defaultTimeout: 120,
    group: "common",
    category: "common",
  },
  {
    id: "group_router",
    name: "群聊自动路由",
    shortName: "群聊",
    description: "群聊自动路由模式下决定由哪位成员回复，适合快速、低成本模型。",
    defaultTimeout: 20,
    group: "advanced",
    category: "collaboration",
  },
  {
    id: "goal_judge",
    name: "目标评估",
    shortName: "目标",
    description: "负责 /goal 目标达成判定与契约草拟的 JSON 评估调用。",
    defaultTimeout: 60,
    group: "advanced",
    category: "collaboration",
  },
  {
    id: "triage_specifier",
    name: "看板需求扩写",
    shortName: "扩写",
    description: "把看板里的一句话需求扩写成可执行的详细说明。",
    defaultTimeout: 120,
    group: "advanced",
    category: "collaboration",
  },
  {
    id: "kanban_decomposer",
    name: "看板任务拆分",
    shortName: "拆分",
    description: "把看板任务拆成若干子任务，并分派到合适的档案。",
    defaultTimeout: 180,
    group: "advanced",
    category: "collaboration",
  },
  {
    id: "profile_describer",
    name: "档案描述生成",
    shortName: "档案",
    description: "自动为档案生成一段简短的能力描述。",
    defaultTimeout: 60,
    group: "advanced",
    category: "collaboration",
  },
  {
    id: "background_review",
    name: "后台复盘自改进",
    shortName: "复盘",
    description: "回合结束后在后台自动提炼长期记忆或修补技能；可单独开关或路由到低成本模型。",
    defaultTimeout: 120,
    group: "advanced",
    category: "automation",
    supportsEnabledToggle: true,
  },
  {
    id: "curator",
    name: "技能审查",
    shortName: "审查",
    description: "负责审查技能的使用情况，可能需要几分钟。",
    defaultTimeout: 600,
    group: "advanced",
    category: "automation",
  },
  {
    id: "monitor",
    name: "重要消息监控评分",
    shortName: "监控",
    description: "为监控邮件/消息打 0–10 重要性评分，高频调用适合小模型。",
    defaultTimeout: 60,
    group: "advanced",
    category: "automation",
  },
  {
    id: "memory_query_rewrite",
    name: "记忆检索改写",
    shortName: "检索",
    description: "检索外置记忆前改写查询词以提升召回，追求极快响应。",
    defaultTimeout: 8,
    group: "advanced",
    category: "automation",
  },
  {
    id: "tts_audio_tags",
    name: "语音标签改写",
    shortName: "标签",
    description: "为 Gemini TTS 朗读稿件插入停顿与情感标签。",
    defaultTimeout: 30,
    group: "advanced",
    category: "automation",
  },
];

export const LOCAL_PROVIDER_PRESETS: LocalProviderPreset[] = [
  {
    name: "LM Studio",
    baseUrl: "http://127.0.0.1:1234/v1",
    model: "local-model",
    tutorial:
      "打开 Developer / Local Server，在模型设置里把 Context Length 调到 65536 或以上，重新加载模型后点击 Start Server。",
  },
  {
    name: "Ollama",
    baseUrl: "http://127.0.0.1:11434/v1",
    model: "qwen2.5-coder:7b",
    tutorial:
      "先运行 ollama pull，再用 ollama run <model> -c 65536 或 Modelfile 设置上下文长度。API Key 一般留空。",
  },
  {
    name: "vLLM",
    baseUrl: "http://127.0.0.1:8000/v1",
    model: "Qwen/Qwen2.5-Coder-7B-Instruct",
    tutorial:
      "启动 OpenAI 兼容服务时加上 --max-model-len 64k，并用 --served-model-name 固定模型名。",
  },
  {
    name: "llama.cpp",
    baseUrl: "http://127.0.0.1:8080/v1",
    model: "local-model",
    tutorial:
      "启动 llama-server 的 OpenAI 兼容接口时加上 --ctx-size 65536。没开鉴权的话 API Key 留空即可。",
  },
];
