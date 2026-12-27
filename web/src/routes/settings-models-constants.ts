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

export type AuxiliaryTaskId =
  | "vision"
  | "compression"
  | "web_extract"
  | "title_generation"
  | "approval"
  | "mcp"
  | "skills_hub"
  | "triage_specifier"
  | "kanban_decomposer"
  | "profile_describer"
  | "curator";

export interface AuxiliaryTaskDefinition {
  id: AuxiliaryTaskId;
  name: string;
  shortName: string;
  description: string;
  defaultTimeout: number;
  group: "common" | "advanced";
}

export interface AuxiliaryTaskForm {
  provider: string;
  model: string;
  timeout: string;
  baseUrl: string;
  apiKey: string;
  downloadTimeout: string;
  extraBody: string;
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
  },
  {
    id: "compression",
    name: "上下文压缩",
    shortName: "压缩",
    description: "负责在对话太长时压缩和总结上下文，建议选便宜、上下文长的模型。",
    defaultTimeout: 120,
    group: "common",
  },
  {
    id: "web_extract",
    name: "网页抽取",
    shortName: "抽取",
    description: "负责总结从网页、PDF 等抓取的内容，默认超时时间较长。",
    defaultTimeout: 360,
    group: "common",
  },
  {
    id: "title_generation",
    name: "标题生成",
    shortName: "标题",
    description: "负责给新对话起标题，用又快又便宜的小模型就够了。",
    defaultTimeout: 30,
    group: "common",
  },
  {
    id: "approval",
    name: "智能审批",
    shortName: "审批",
    description: "智能审批时负责判断命令的风险，要求稳定，不需要大模型。",
    defaultTimeout: 30,
    group: "common",
  },
  {
    id: "mcp",
    name: "MCP 路由",
    shortName: "MCP",
    description: "负责挑选要用的 MCP 工具，适合响应快的模型。",
    defaultTimeout: 30,
    group: "common",
  },
  {
    id: "skills_hub",
    name: "技能中心",
    shortName: "技能",
    description: "技能中心里的辅助调用由它负责。",
    defaultTimeout: 30,
    group: "advanced",
  },
  {
    id: "triage_specifier",
    name: "看板需求扩写",
    shortName: "扩写",
    description: "把看板里的一句话需求扩写成可执行的详细说明。",
    defaultTimeout: 120,
    group: "advanced",
  },
  {
    id: "kanban_decomposer",
    name: "看板任务拆分",
    shortName: "拆分",
    description: "把看板任务拆成若干子任务，并分派到合适的档案。",
    defaultTimeout: 180,
    group: "advanced",
  },
  {
    id: "profile_describer",
    name: "档案描述生成",
    shortName: "档案",
    description: "自动为档案生成一段简短的能力描述。",
    defaultTimeout: 60,
    group: "advanced",
  },
  {
    id: "curator",
    name: "技能审查",
    shortName: "审查",
    description: "负责审查技能的使用情况，可能需要几分钟。",
    defaultTimeout: 600,
    group: "advanced",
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
