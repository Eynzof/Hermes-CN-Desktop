export type VoiceConfigKind = "live" | "stt" | "tts";
export type VoiceAutoTtsMode = "off" | "voice_only" | "all";

export const VOLCENGINE_VOICE_API_KEY_ENV_KEY = "VOLCENGINE_VOICE_API_KEY";
export const VOLCENGINE_VOICE_APP_ID_ENV_KEY = "VOLCENGINE_VOICE_APP_ID";
export const VOLCENGINE_VOICE_ACCESS_TOKEN_ENV_KEY = "VOLCENGINE_VOICE_ACCESS_TOKEN";
export const AUTO_LIVE_PROVIDER_ID = "auto";
export const CHAINED_LIVE_PROVIDER_ID = "chained";
export const GPT_LIVE_PROVIDER_ID = "gpt-live";
export const GROK_LIVE_PROVIDER_ID = "grok-live";
export const GEMINI_LIVE_PROVIDER_ID = "gemini-live";
export const DOUBAO_LIVE_PROVIDER_ID = "doubao-live";
export const ELEVENLABS_LIVE_PROVIDER_ID = "elevenlabs-live";
export const DOUBAO_PROVIDER_ID = "doubao";

export const AUTO_LIVE_FALLBACK_ORDER = [
  GPT_LIVE_PROVIDER_ID,
  GROK_LIVE_PROVIDER_ID,
  GEMINI_LIVE_PROVIDER_ID,
] as const;

export const CANONICAL_VOICE_CHAT_MODES = [
  AUTO_LIVE_PROVIDER_ID,
  CHAINED_LIVE_PROVIDER_ID,
  GPT_LIVE_PROVIDER_ID,
  GROK_LIVE_PROVIDER_ID,
  GEMINI_LIVE_PROVIDER_ID,
  DOUBAO_LIVE_PROVIDER_ID,
  ELEVENLABS_LIVE_PROVIDER_ID,
] as const;

export const DOUBAO_LIVE_DEFAULT_RESOURCE_ID = "volc.speech.dialog";
export const DOUBAO_STT_DEFAULT_RESOURCE_ID = "volc.bigasr.sauc.duration";
export const DOUBAO_TTS_DEFAULT_RESOURCE_ID = "volc.service_type.10029";
export const DOUBAO_LIVE_DEFAULT_MODEL = "1.2.1.1";

export const DOUBAO_LIVE_DEFAULT_SPEAKER = "zh_female_vv_jupiter_bigtts";
export const DOUBAO_TTS_DEFAULT_SPEAKER = "zh_female_shuangkuaisisi_moon_bigtts";

export interface VoiceChoiceOption {
  value: string;
  label: string;
  shortLabel?: string;
}

export interface VoiceProviderMeta {
  id: string;
  label: string;
  shortLabel?: string;
  description: string;
  badgeText?: string;
  notice?: string;
  envKey?: string;
  requiredEnvKeys?: readonly string[];
  acceptedEnvKeys?: readonly string[];
  configKeys: readonly string[];
  local?: boolean;
  auto?: boolean;
  unsupported?: boolean;
  kernelUnsupported?: boolean;
}

export const DOUBAO_LIVE_RESOURCE_OPTIONS: readonly VoiceChoiceOption[] = [
  {
    value: "volc.speech.dialog",
    label: "volc.speech.dialog · 端到端实时语音大模型",
    shortLabel: "端到端实时语音大模型",
  },
];

export const DOUBAO_STT_RESOURCE_OPTIONS: readonly VoiceChoiceOption[] = [
  {
    value: "volc.seedasr.sauc.duration",
    label: "volc.seedasr.sauc.duration · 流式语音识别 2.0 · 小时版",
    shortLabel: "流式语音识别 2.0 · 小时版",
  },
  {
    value: "volc.seedasr.sauc.concurrent",
    label: "volc.seedasr.sauc.concurrent · 流式语音识别 2.0 · 并发版",
    shortLabel: "流式语音识别 2.0 · 并发版",
  },
  {
    value: "volc.bigasr.sauc.duration",
    label: "volc.bigasr.sauc.duration · 流式语音识别 1.0 · 兼容",
    shortLabel: "流式语音识别 1.0 · 兼容",
  },
];

export const DOUBAO_TTS_RESOURCE_OPTIONS: readonly VoiceChoiceOption[] = [
  {
    value: "seed-tts-2.0",
    label: "seed-tts-2.0 · 语音合成 2.0",
    shortLabel: "语音合成 2.0",
  },
  {
    value: "volc.service_type.10029",
    label: "volc.service_type.10029 · 语音合成 1.0 · 兼容",
    shortLabel: "语音合成 1.0 · 兼容",
  },
];

/** Live end-to-end realtime voice speakers (separate catalog from TTS synthesis speakers). */
export const DOUBAO_LIVE_SPEAKER_OPTIONS: readonly VoiceChoiceOption[] = [
  {
    value: "zh_female_vv_jupiter_bigtts",
    label: "VV · 自然对话女声（默认）",
    shortLabel: "VV",
  },
  {
    value: "zh_female_xiaohe_jupiter_bigtts",
    label: "小何 · 亲切自然女声",
    shortLabel: "小何",
  },
  {
    value: "zh_male_yunzhou_jupiter_bigtts",
    label: "云舟 · 清朗自然男声",
    shortLabel: "云舟",
  },
  {
    value: "zh_male_xiaotian_jupiter_bigtts",
    label: "小天 · 阳光活力男声",
    shortLabel: "小天",
  },
];

/** TTS reply synthesis speakers (separate catalog from Live realtime speakers). */
export const DOUBAO_TTS_SPEAKER_OPTIONS: readonly VoiceChoiceOption[] = [
  {
    value: "zh_female_shuangkuaisisi_moon_bigtts",
    label: "爽快思思 · 干练自然女声（默认）",
    shortLabel: "爽快思思",
  },
  {
    value: "zh_female_wenroutaozi_moon_bigtts",
    label: "温柔桃子 · 亲切柔和女声",
    shortLabel: "温柔桃子",
  },
  {
    value: "zh_male_yangguangazhe_moon_bigtts",
    label: "阳光阿哲 · 清亮活力男声",
    shortLabel: "阳光阿哲",
  },
  {
    value: "zh_female_zhixinglinxi_moon_bigtts",
    label: "知性林溪 · 清晰播音女声",
    shortLabel: "知性林溪",
  },
  {
    value: "zh_male_chenwenyunfeng_moon_bigtts",
    label: "沉稳云峰 · 专业磁性男声",
    shortLabel: "沉稳云峰",
  },
];

export const VOICE_STT_LANGUAGE_OPTIONS: readonly VoiceChoiceOption[] = [
  { value: "zh-en", label: "自动检测（中文优先）" },
  { value: "zh", label: "简体中文" },
  { value: "en", label: "英文" },
];

export const VOICE_TTS_SPEED_OPTIONS: readonly VoiceChoiceOption[] = [
  { value: "0.9", label: "0.9x · 稍慢清晰" },
  { value: "1", label: "1.0x · 标准自然" },
  { value: "1.15", label: "1.15x · 轻快流畅" },
  { value: "1.25", label: "1.25x · 高效速听" },
];

export const VOICE_AUTO_TTS_MODE_LABELS: Record<VoiceAutoTtsMode, string> = {
  off: "手动点击朗读",
  voice_only: "仅语音提问后朗读",
  all: "自动朗读全部新回复",
};

const DOUBAO_REQUIRED_ENV_KEYS = [
  VOLCENGINE_VOICE_API_KEY_ENV_KEY,
] as const;

const OPENAI_LIVE_ACCEPTED_ENV_KEYS = [
  "VOICE_TOOLS_OPENAI_KEY",
  "OPENAI_API_KEY",
] as const;

const GEMINI_LIVE_ACCEPTED_ENV_KEYS = [
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "GEMINI_LIVE_API_KEY",
] as const;

export const LIVE_PROVIDER_META: Record<string, VoiceProviderMeta> = {
  [DOUBAO_LIVE_PROVIDER_ID]: {
    id: DOUBAO_LIVE_PROVIDER_ID,
    label: "火山引擎 · 豆包语音",
    shortLabel: "豆包语音",
    description: "国内直连低延迟，支持端到端双向实时语音、中文自然打断与实时字幕。",
    badgeText: "推荐 · 国内低延迟",
    envKey: VOLCENGINE_VOICE_API_KEY_ENV_KEY,
    requiredEnvKeys: DOUBAO_REQUIRED_ENV_KEYS,
    configKeys: [
      "voice.doubao_live.resource_id",
      "voice.doubao_live.speaker",
      "voice.doubao_live.model",
      "voice.doubao_live.instructions",
    ],
  },
  [AUTO_LIVE_PROVIDER_ID]: {
    id: AUTO_LIVE_PROVIDER_ID,
    label: "自动选择",
    shortLabel: "自动选择",
    description:
      "按已配置密钥依次匹配 OpenAI、Grok 或 Gemini 实时语音，未配置时回退分段串联（不含豆包与 ElevenLabs，避免复用密钥产生静默计费）。",
    auto: true,
    configKeys: [],
  },
  [CHAINED_LIVE_PROVIDER_ID]: {
    id: CHAINED_LIVE_PROVIDER_ID,
    label: "分段串联模式",
    shortLabel: "分段串联",
    description: "依次调用下方已选的语音识别与回复朗读，支持工具执行并兼容本地与免费语音。",
    local: true,
    configKeys: [],
  },
  [GPT_LIVE_PROVIDER_ID]: {
    id: GPT_LIVE_PROVIDER_ID,
    label: "OpenAI 实时语音",
    shortLabel: "OpenAI",
    description: "端到端双向实时语音，支持 OpenAI API Key 或 ChatGPT 订阅，可联动工具执行。",
    envKey: "VOICE_TOOLS_OPENAI_KEY",
    acceptedEnvKeys: OPENAI_LIVE_ACCEPTED_ENV_KEYS,
    configKeys: [
      "voice.gpt_live.model",
      "voice.gpt_live.voice",
      "voice.gpt_live.auth",
      "voice.gpt_live.instructions",
    ],
  },
  [GROK_LIVE_PROVIDER_ID]: {
    id: GROK_LIVE_PROVIDER_ID,
    label: "Grok 实时语音",
    shortLabel: "Grok",
    description: "xAI 实时语音对话通道，支持 xAI API Key 或 SuperGrok 订阅，可随时打断并联动工具。",
    envKey: "XAI_API_KEY",
    acceptedEnvKeys: ["XAI_API_KEY"],
    configKeys: [
      "voice.grok_live.model",
      "voice.grok_live.voice",
      "voice.grok_live.auth",
      "voice.grok_live.instructions",
    ],
  },
  [GEMINI_LIVE_PROVIDER_ID]: {
    id: GEMINI_LIVE_PROVIDER_ID,
    label: "Gemini 实时语音",
    shortLabel: "Gemini",
    description: "Google Gemini 双向实时语音，支持多语种低延迟交流与可调断句灵敏度。",
    envKey: "GEMINI_API_KEY",
    acceptedEnvKeys: GEMINI_LIVE_ACCEPTED_ENV_KEYS,
    configKeys: [
      "voice.gemini_live.model",
      "voice.gemini_live.voice",
      "voice.gemini_live.turn_detection",
      "voice.gemini_live.instructions",
    ],
  },
  [ELEVENLABS_LIVE_PROVIDER_ID]: {
    id: ELEVENLABS_LIVE_PROVIDER_ID,
    label: "ElevenLabs 实时语音",
    shortLabel: "ElevenLabs",
    description: "高拟真表现力实时人声，支持细腻停顿与自定义音色，需配置 ElevenLabs API Key。",
    envKey: "ELEVENLABS_API_KEY",
    acceptedEnvKeys: ["ELEVENLABS_API_KEY"],
    configKeys: [
      "voice.elevenlabs_live.model",
      "voice.elevenlabs_live.voice",
      "voice.elevenlabs_live.instructions",
    ],
  },
};

export const STT_PROVIDER_META: Record<string, VoiceProviderMeta> = {
  doubao: {
    id: "doubao",
    label: "火山引擎 · 豆包语音",
    shortLabel: "豆包语音",
    description: "中文流式识别，边说边出字幕，中英混说与专有名词准确率高。",
    envKey: VOLCENGINE_VOICE_API_KEY_ENV_KEY,
    requiredEnvKeys: DOUBAO_REQUIRED_ENV_KEYS,
    configKeys: ["stt.doubao.resource_id"],
  },
  local: {
    id: "local",
    label: "本地 Whisper",
    shortLabel: "本地 Whisper",
    description: "完全在本机离线完成转写，语音数据不上传云端。",
    local: true,
    configKeys: ["stt.local.model", "stt.local.language"],
  },
  groq: {
    id: "groq",
    label: "Groq Whisper",
    shortLabel: "Groq",
    description: "云端 Whisper 语音识别，速度快、有免费额度，需填写 API Key。",
    envKey: "GROQ_API_KEY",
    configKeys: ["stt.groq.model"],
  },
  openai: {
    id: "openai",
    label: "OpenAI Whisper",
    shortLabel: "OpenAI",
    description: "支持多语种精准转写与云端流式实时出字。",
    envKey: "VOICE_TOOLS_OPENAI_KEY",
    configKeys: ["stt.openai.model"],
  },
  xai: {
    id: "xai",
    label: "xAI Grok STT",
    shortLabel: "xAI",
    description: "xAI Grok 语音识别，需填写 API Key 或登录 xAI 账号。",
    envKey: "XAI_API_KEY",
    configKeys: [],
  },
  elevenlabs: {
    id: "elevenlabs",
    label: "ElevenLabs Scribe",
    shortLabel: "ElevenLabs",
    description: "高精度语音转写，支持标点恢复与说话人区分。",
    envKey: "ELEVENLABS_API_KEY",
    configKeys: [
      "stt.elevenlabs.model_id",
      "stt.elevenlabs.language_code",
      "stt.elevenlabs.tag_audio_events",
      "stt.elevenlabs.diarize",
    ],
  },
};

export const TTS_PROVIDER_META: Record<string, VoiceProviderMeta> = {
  doubao: {
    id: "doubao",
    label: "火山引擎 · 豆包语音",
    shortLabel: "豆包语音",
    description: "大模型自然中文语音，支持逐句流式合成与丰富人声风格。",
    envKey: VOLCENGINE_VOICE_API_KEY_ENV_KEY,
    requiredEnvKeys: DOUBAO_REQUIRED_ENV_KEYS,
    configKeys: ["tts.doubao.resource_id", "tts.doubao.speaker"],
  },
  edge: {
    id: "edge",
    label: "Edge 免费语音",
    shortLabel: "Edge 语音",
    description: "微软神经网络语音，无需填写密钥即可免费朗读。",
    notice:
      "注意：Edge TTS 不是 macOS 或 Edge 浏览器自带的，需要本机能调用 edge-tts。如果试听不可用，请安装后重试，或切换为豆包语音、OpenAI、ElevenLabs 或 NeuTTS。",
    local: true,
    configKeys: ["tts.edge.voice"],
  },
  openai: {
    id: "openai",
    label: "OpenAI 语音合成",
    shortLabel: "OpenAI",
    description: "支持流式播放与多种英文、多语种人声。",
    envKey: "VOICE_TOOLS_OPENAI_KEY",
    configKeys: ["tts.openai.model", "tts.openai.voice"],
  },
  elevenlabs: {
    id: "elevenlabs",
    label: "ElevenLabs 朗读",
    shortLabel: "ElevenLabs",
    description: "高质量情感合成与个性化音色库。",
    envKey: "ELEVENLABS_API_KEY",
    configKeys: ["tts.elevenlabs.voice_id", "tts.elevenlabs.model_id"],
  },
  neutts: {
    id: "neutts",
    label: "NeuTTS",
    shortLabel: "NeuTTS",
    description: "本地语音合成，需要本机已安装 NeuTTS。",
    local: true,
    configKeys: ["tts.neutts.model", "tts.neutts.device", "tts.neutts.ref_audio", "tts.neutts.ref_text"],
  },
  xai: {
    id: "xai",
    label: "xAI Grok TTS",
    shortLabel: "xAI",
    description: "xAI Grok 语音合成，支持 xAI 账号或 API Key。",
    envKey: "XAI_API_KEY",
    configKeys: ["tts.xai.voice_id", "tts.xai.language", "tts.xai.speed", "tts.xai.auto_speech_tags"],
  },
  minimax: {
    id: "minimax",
    label: "MiniMax TTS",
    shortLabel: "MiniMax",
    description: "MiniMax 语音合成，需填写 API Key。",
    envKey: "MINIMAX_API_KEY",
    configKeys: ["tts.minimax.model", "tts.minimax.voice_id"],
  },
  mistral: {
    id: "mistral",
    label: "Mistral TTS",
    shortLabel: "Mistral",
    description: "Mistral Voxtral 语音合成，需填写 API Key。",
    envKey: "MISTRAL_API_KEY",
    configKeys: ["tts.mistral.model", "tts.mistral.voice_id"],
  },
  gemini: {
    id: "gemini",
    label: "Gemini TTS",
    shortLabel: "Gemini",
    description: "Google Gemini 语音合成，需填写 API Key。",
    envKey: "GEMINI_API_KEY",
    configKeys: ["tts.gemini.model", "tts.gemini.voice"],
  },
  kittentts: {
    id: "kittentts",
    label: "KittenTTS",
    shortLabel: "KittenTTS",
    description: "本地语音合成，需要本机已安装 KittenTTS。",
    local: true,
    configKeys: ["tts.kittentts.model", "tts.kittentts.voice"],
  },
  piper: {
    id: "piper",
    label: "Piper",
    shortLabel: "Piper",
    description: "轻量的本地语音合成，需要本机已安装 Piper。",
    local: true,
    configKeys: ["tts.piper.voice"],
  },
};

export const VOICE_FIELD_LABELS: Record<string, string> = {
  "voice.gpt_live.model": "实时语音模型",
  "voice.gpt_live.voice": "默认音色",
  "voice.gpt_live.auth": "认证方式",
  "voice.gpt_live.instructions": "实时对话提示词（可选）",
  "voice.grok_live.model": "实时语音模型",
  "voice.grok_live.voice": "默认音色",
  "voice.grok_live.auth": "认证方式",
  "voice.grok_live.instructions": "实时对话提示词（可选）",
  "voice.gemini_live.model": "实时语音模型",
  "voice.gemini_live.voice": "默认音色",
  "voice.gemini_live.turn_detection": "断句灵敏度",
  "voice.gemini_live.instructions": "实时对话提示词（可选）",
  "voice.elevenlabs_live.model": "实时语音模型",
  "voice.elevenlabs_live.voice": "默认音色",
  "voice.elevenlabs_live.instructions": "实时对话提示词（可选）",
  "stt.doubao.resource_id": "豆包识别资源 ID",
  "stt.local.model": "本地识别模型",
  "stt.local.language": "识别语言",
  "stt.openai.model": "OpenAI 识别模型",
  "stt.groq.model": "Groq 识别模型",
  "stt.elevenlabs.model_id": "ElevenLabs STT 模型",
  "stt.elevenlabs.language_code": "ElevenLabs 语言代码",
  "stt.elevenlabs.tag_audio_events": "标记音频事件",
  "stt.elevenlabs.diarize": "说话人区分",
  "tts.doubao.resource_id": "豆包合成资源 ID",
  "tts.doubao.speaker": "豆包朗读音色",
  "tts.edge.voice": "Edge 语音",
  "tts.openai.model": "OpenAI TTS 模型",
  "tts.openai.voice": "OpenAI 语音",
  "tts.elevenlabs.voice_id": "ElevenLabs 语音",
  "tts.elevenlabs.model_id": "ElevenLabs 模型",
  "tts.xai.voice_id": "xAI 语音",
  "tts.xai.language": "xAI 语言",
  "tts.xai.speed": "xAI 语速",
  "tts.xai.auto_speech_tags": "xAI 自动语音标签",
  "tts.minimax.model": "MiniMax 模型",
  "tts.minimax.voice_id": "MiniMax 语音",
  "tts.mistral.model": "Mistral 模型",
  "tts.mistral.voice_id": "Mistral 语音",
  "tts.gemini.model": "Gemini 模型",
  "tts.gemini.voice": "Gemini 语音",
  "tts.kittentts.model": "KittenTTS 模型",
  "tts.kittentts.voice": "KittenTTS 语音",
  "tts.piper.voice": "Piper 语音",
  "tts.neutts.model": "NeuTTS 模型",
  "tts.neutts.device": "NeuTTS 设备",
  "tts.neutts.ref_audio": "NeuTTS 参考音频",
  "tts.neutts.ref_text": "NeuTTS 参考文本",
};

export const VOICE_FIELD_PLACEHOLDERS: Record<string, string> = {
  "voice.gpt_live.model": "gpt-live-1",
  "voice.gpt_live.voice": "cedar",
  "voice.gpt_live.instructions": "例如：回复保持口语化，每次不超过三句话",
  "voice.grok_live.model": "grok-voice-latest",
  "voice.grok_live.voice": "ara",
  "voice.grok_live.instructions": "例如：回复保持口语化，每次不超过三句话",
  "voice.gemini_live.model": "gemini-3.8-live",
  "voice.gemini_live.voice": "Kore",
  "voice.gemini_live.instructions": "例如：回复保持口语化，每次不超过三句话",
  "voice.elevenlabs_live.model": "eleven_realtime_v1_mini",
  "voice.elevenlabs_live.voice": "brian",
  "voice.elevenlabs_live.instructions": "例如：回复保持口语化，每次不超过三句话",
  "stt.doubao.resource_id": DOUBAO_STT_DEFAULT_RESOURCE_ID,
  "stt.local.model": "base",
  "stt.local.language": "zh",
  "stt.groq.model": "whisper-large-v3-turbo",
  "stt.openai.model": "whisper-1",
  "stt.elevenlabs.model_id": "scribe_v2",
  "stt.elevenlabs.language_code": "zho",
  "tts.doubao.resource_id": DOUBAO_TTS_DEFAULT_RESOURCE_ID,
  "tts.doubao.speaker": DOUBAO_TTS_DEFAULT_SPEAKER,
  "tts.edge.voice": "zh-CN-XiaoxiaoNeural",
  "tts.openai.model": "gpt-4o-mini-tts",
  "tts.openai.voice": "alloy",
  "tts.elevenlabs.model_id": "eleven_multilingual_v2",
  "tts.xai.voice_id": "eve",
  "tts.xai.language": "en",
  "tts.xai.speed": "1.0",
  "tts.minimax.model": "speech-02-hd",
  "tts.minimax.voice_id": "English_expressive_narrator",
  "tts.mistral.model": "voxtral-mini-tts-2603",
  "tts.mistral.voice_id": "c69964a6-ab8b-4f8a-9465-ec0925096ec8",
  "tts.gemini.model": "gemini-2.5-flash-preview-tts",
  "tts.gemini.voice": "Kore",
  "tts.kittentts.model": "KittenML/kitten-tts-nano-0.8-int8",
  "tts.kittentts.voice": "Jasper",
  "tts.piper.voice": "en_US-lessac-medium",
  "tts.neutts.device": "cpu",
};

export const VOICE_SELECT_OPTIONS: Record<string, string[]> = {
  "voice.gpt_live.auth": ["auto", "subscription", "api_key"],
  "voice.gpt_live.voice": [
    "cedar", "marin", "quartz", "ripple", "vesper", "willow", "stone",
    "gleam", "meridian", "bossa", "tempo", "beacon", "delta", "cinder",
  ],
  "voice.grok_live.auth": ["auto", "subscription", "api_key"],
  "voice.grok_live.voice": ["ara", "eve", "rex", "sal", "leo"],
  "voice.gemini_live.voice": [
    "Kore", "Puck", "Charon", "Fenrir", "Aoede", "Leda", "Orus", "Zephyr", "Laomedeia",
  ],
  "voice.gemini_live.turn_detection": ["patient", "balanced", "snappy"],
  "voice.elevenlabs_live.model": ["eleven_realtime_v1_mini", "eleven_realtime_v1_max"],
  "stt.doubao.resource_id": DOUBAO_STT_RESOURCE_OPTIONS.map((item) => item.value),
  "stt.local.model": ["tiny", "base", "small", "medium", "large-v3"],
  "stt.openai.model": ["whisper-1", "gpt-4o-mini-transcribe", "gpt-4o-transcribe", "gpt-transcribe"],
  "stt.elevenlabs.model_id": ["scribe_v2", "scribe_v1"],
  "tts.doubao.resource_id": DOUBAO_TTS_RESOURCE_OPTIONS.map((item) => item.value),
  "tts.doubao.speaker": DOUBAO_TTS_SPEAKER_OPTIONS.map((item) => item.value),
  "tts.openai.model": ["gpt-4o-mini-tts", "gpt-4o-tts", "tts-1", "tts-1-hd"],
  "tts.openai.voice": [
    "alloy", "ash", "ballad", "cedar", "coral", "echo", "fable",
    "marin", "nova", "onyx", "sage", "shimmer", "verse",
  ],
};

const LIVE_PROVIDER_ALIASES: Readonly<Record<string, string>> = {
  openai: GPT_LIVE_PROVIDER_ID,
  gptlive: GPT_LIVE_PROVIDER_ID,
  live: GPT_LIVE_PROVIDER_ID,
  grok: GROK_LIVE_PROVIDER_ID,
  groklive: GROK_LIVE_PROVIDER_ID,
  "grok-voice": GROK_LIVE_PROVIDER_ID,
  xai: GROK_LIVE_PROVIDER_ID,
  gemini: GEMINI_LIVE_PROVIDER_ID,
  geminilive: GEMINI_LIVE_PROVIDER_ID,
  doubao: DOUBAO_LIVE_PROVIDER_ID,
  volcengine: DOUBAO_LIVE_PROVIDER_ID,
  "volcengine-live": DOUBAO_LIVE_PROVIDER_ID,
  elevenlabs: ELEVENLABS_LIVE_PROVIDER_ID,
  elevenlabslive: ELEVENLABS_LIVE_PROVIDER_ID,
  "eleven-live": ELEVENLABS_LIVE_PROVIDER_ID,
  "11labs": ELEVENLABS_LIVE_PROVIDER_ID,
};

export function normalizeLiveProviderId(raw?: string | null): string {
  const trimmed = raw?.trim().toLowerCase().replace(/_/g, "-") ?? "";
  if (!trimmed) return DOUBAO_LIVE_PROVIDER_ID;
  return LIVE_PROVIDER_ALIASES[trimmed] ?? trimmed;
}

export function normalizeSttTtsProviderId(raw: string | null | undefined, fallback: string): string {
  const trimmed = raw?.trim().toLowerCase() ?? "";
  if (!trimmed) return fallback;
  if (trimmed === "volcengine") return DOUBAO_PROVIDER_ID;
  return trimmed;
}

export function isDoubaoProviderId(provider: string | undefined | null): boolean {
  const normalized = provider?.trim().toLowerCase().replace(/_/g, "-") ?? "";
  return (
    normalized === DOUBAO_PROVIDER_ID ||
    normalized === DOUBAO_LIVE_PROVIDER_ID ||
    normalized === "volcengine" ||
    normalized === "volcengine-live"
  );
}

export function providerMeta(kind: VoiceConfigKind, id: string): VoiceProviderMeta {
  const normalizedId = kind === "live" ? normalizeLiveProviderId(id) : id;
  const catalog = kind === "live" ? LIVE_PROVIDER_META : kind === "stt" ? STT_PROVIDER_META : TTS_PROVIDER_META;
  return catalog[normalizedId] ?? {
    id: normalizedId,
    label: normalizedId,
    shortLabel: normalizedId,
    description: "内核支持这个服务商，但桌面端暂时还没有它的说明。",
    configKeys: [],
  };
}

export function voiceProviderEnvKey(kind: VoiceConfigKind, provider: string): string | undefined {
  return providerMeta(kind, provider).envKey;
}

export function voiceProviderRequiredEnvKeys(kind: VoiceConfigKind, provider: string): readonly string[] {
  const meta = providerMeta(kind, provider);
  if (meta.requiredEnvKeys && meta.requiredEnvKeys.length > 0) return meta.requiredEnvKeys;
  return meta.envKey ? [meta.envKey] : [];
}

export function voiceProviderAcceptedEnvKeys(kind: VoiceConfigKind, provider: string): readonly string[] {
  const meta = providerMeta(kind, provider);
  if (meta.acceptedEnvKeys && meta.acceptedEnvKeys.length > 0) return meta.acceptedEnvKeys;
  return voiceProviderRequiredEnvKeys(kind, provider);
}

export function voiceProviderLabel(kind: VoiceConfigKind, provider: string): string {
  return providerMeta(kind, provider).label;
}

export function voiceProviderShortLabel(kind: VoiceConfigKind, provider: string): string {
  const meta = providerMeta(kind, provider);
  return meta.shortLabel ?? meta.label;
}

export function doubaoLiveSpeakerShortLabel(speakerId: string | undefined): string {
  const trimmed = speakerId?.trim() ?? "";
  if (!trimmed) return DOUBAO_LIVE_SPEAKER_OPTIONS[0]!.shortLabel!;
  const matched = DOUBAO_LIVE_SPEAKER_OPTIONS.find(
    (item) => item.value === trimmed || item.shortLabel === trimmed || item.label === trimmed,
  );
  return matched?.shortLabel ?? trimmed;
}

export function doubaoTtsSpeakerShortLabel(speakerId: string | undefined): string {
  const trimmed = speakerId?.trim() ?? "";
  if (!trimmed) return DOUBAO_TTS_SPEAKER_OPTIONS[0]!.shortLabel!;
  const matched = DOUBAO_TTS_SPEAKER_OPTIONS.find(
    (item) => item.value === trimmed || item.shortLabel === trimmed || item.label === trimmed,
  );
  return matched?.shortLabel ?? trimmed;
}

export function doubaoResourceShortLabel(resourceId: string | undefined): string {
  const trimmed = resourceId?.trim() ?? "";
  if (!trimmed) return DOUBAO_LIVE_RESOURCE_OPTIONS[0]!.shortLabel!;
  const all = [
    ...DOUBAO_LIVE_RESOURCE_OPTIONS,
    ...DOUBAO_STT_RESOURCE_OPTIONS,
    ...DOUBAO_TTS_RESOURCE_OPTIONS,
  ];
  return all.find((item) => item.value === trimmed)?.shortLabel ?? trimmed;
}
