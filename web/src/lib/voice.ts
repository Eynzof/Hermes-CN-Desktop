import { AudioSpeakResponse, AudioTranscriptionResponse, ElevenLabsVoicesResponse } from "@hermes/protocol";
import { withProfileQuery } from "@/lib/session-profile";
import { fetchJSON, postJSON } from "@/lib/transport";
import { recordFeatureUsed } from "@/lib/telemetry-features";
import {
  DOUBAO_LIVE_PROVIDER_ID,
  DOUBAO_PROVIDER_ID,
  normalizeAutoTtsMode,
  normalizeLiveProviderId,
  type VoiceAutoTtsMode,
} from "@/lib/voice-config";

const DEFAULT_MAX_RECORDING_SECONDS = 120;
const MIN_RECORDING_SECONDS = 1;
const MAX_RECORDING_SECONDS = 600;
const MAX_AUDITION_TEXT_CHARS = 200;

export const DOUBAO_KERNEL_UPGRADE_NOTICE =
  "当前内核版本暂未开启豆包实时语音接口，升级内核后即可生效";

const EMOJI_RE = /(?:[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}]|[\u{FE0F}\u{200D}]|[\u{E0020}-\u{E007F}])+/gu;
const FENCED_CODE_RE = /```[\s\S]*?(?:```|$)/g;
const INLINE_CODE_RE = /`([^`]+)`/g;
const MARKDOWN_IMAGE_RE = /!\[([^\]]*)\]\([^)]+\)/g;
const MARKDOWN_LINK_RE = /\[([^\]]+)\]\([^)]+\)/g;
const PARAGRAPH_BREAK_RE = /[ \t]*\n{2,}[ \t]*/g;
const SOFT_BREAK_RE = /[ \t]*\n[ \t]*/g;
const THINKING_PREFIX_RE =
  /^\s*(?:\([^\)\n]{1,48}\)\s*)?(?:processing|thinking|reasoning|analyzing|pondering|contemplating|musing|cogitating|ruminating|deliberating|mulling|reflecting|computing|synthesizing|formulating|brainstorming)\.{2,}\s*/i;
const URL_RE = /\bhttps?:\/\/\S+/gi;

/** Contract Section 3: POST /api/audio/probe (strict keys — no extra fields allowed). */
export interface AudioProbeRequest {
  provider: string;
  capability?: "live" | "stt" | "tts";
  resourceId?: string;
  speaker?: string;
}

export interface AudioProbeResult {
  ok: boolean;
  supported: boolean;
  provider: string;
  capability: "live" | "stt" | "tts";
  latencyMs: number | null;
  detail: string;
  message?: string | null;
  resourceId?: string | null;
  speaker?: string | null;
  checkedAt: number;
}

/** Contract Section 4: optional preview override on POST /api/audio/speak. */
export interface SpeakTextOptions {
  provider?: string;
  speaker?: string;
  resourceId?: string;
}

const PROBE_DETAIL_MESSAGES: Record<string, string> = {
  ok: "连接正常",
  missing_credentials: "尚未配置火山引擎语音凭据，请先填写新版 API Key（或旧版 App ID + Access Token）并保存后再测试。",
  resource_not_granted: "API Key 校验通过，但火山引擎控制台尚未向该 Key 开通对应语音模型资源；请在控制台同一项目下开通对应服务后重试。",
  access_denied: "凭据鉴权未通过，请核对 API Key（或旧版 App ID + Access Token）是否填写正确。",
  timeout: "连接火山引擎超时，请检查本机网络或代理设置后重试。",
  invalid_proxy: "当前网络代理配置无效，请检查代理地址后重试。",
  connection_failed: "无法连接火山引擎语音服务，请检查网络连通性后重试。",
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function nestedValue(config: Record<string, unknown> | undefined | null, path: string): unknown {
  if (!config) return undefined;
  return path.split(".").reduce<unknown>((current, key) => asRecord(current)?.[key], config);
}

function clampRecordingSeconds(value: number): number {
  return Math.max(
    MIN_RECORDING_SECONDS,
    Math.min(MAX_RECORDING_SECONDS, Math.trunc(value)),
  );
}

export function voiceMaxRecordingSecondsFromConfig(
  config: Record<string, unknown> | undefined | null,
): number {
  const value = nestedValue(config, "voice.max_recording_seconds");
  if (typeof value === "number" && Number.isFinite(value)) {
    return clampRecordingSeconds(value);
  }
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return clampRecordingSeconds(parsed);
  }
  return DEFAULT_MAX_RECORDING_SECONDS;
}

export function voiceAutoTtsModeFromConfig(
  config: Record<string, unknown> | undefined | null,
): VoiceAutoTtsMode {
  const rawAutoTts = nestedValue(config, "voice.auto_tts");
  const enabled =
    rawAutoTts === true ||
    (typeof rawAutoTts === "string" && /^(?:1|true|yes|on)$/i.test(rawAutoTts.trim()));
  return normalizeAutoTtsMode(nestedValue(config, "voice.auto_tts_mode"), enabled);
}

export function voiceAutoTtsFromConfig(
  config: Record<string, unknown> | undefined | null,
): boolean {
  return voiceAutoTtsModeFromConfig(config) !== "off";
}

export function sttEnabledFromConfig(
  config: Record<string, unknown> | undefined | null,
): boolean {
  return nestedValue(config, "stt.enabled") !== false;
}

function normalizeLineBreaks(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/(\p{L})-\n(\p{L})/gu, "$1$2")
    .replace(PARAGRAPH_BREAK_RE, "。 ")
    .replace(SOFT_BREAK_RE, " ");
}

export function sanitizeTextForSpeech(text: string): string {
  return normalizeLineBreaks(text)
    .replace(FENCED_CODE_RE, " ")
    .replace(THINKING_PREFIX_RE, " ")
    .replace(MARKDOWN_IMAGE_RE, "$1")
    .replace(MARKDOWN_LINK_RE, "$1")
    .replace(INLINE_CODE_RE, "$1")
    .replace(URL_RE, "链接")
    .replace(EMOJI_RE, " ")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/[*_~>#]/g, "")
    .replace(/^\s*[-+*]\s+/gm, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("无法读取录音数据"));
    reader.onload = () => {
      if (typeof reader.result === "string") {
        resolve(reader.result);
      } else {
        reject(new Error("录音数据格式无效"));
      }
    };
    reader.readAsDataURL(blob);
  });
}

function audioProfilePath(path: string, profile?: string | null): string {
  const safeProfile = typeof profile === "string" ? profile : undefined;
  return withProfileQuery(path, safeProfile);
}

export async function transcribeAudioBlob(
  blob: Blob,
  profile?: string | null,
): Promise<AudioTranscriptionResponse> {
  recordFeatureUsed("chat_voice_stt");
  const dataUrl = await blobToDataUrl(blob);
  return postJSON(
    audioProfilePath("/api/audio/transcribe", profile),
    {
      data_url: dataUrl,
      mime_type: blob.type || undefined,
    },
    AudioTranscriptionResponse,
  );
}

export function speakText(
  text: string,
  profile?: string | null,
  options?: SpeakTextOptions,
): Promise<AudioSpeakResponse> {
  recordFeatureUsed("chat_voice_tts");
  const payload: Record<string, string> = {
    text: options?.provider ? text.trim().slice(0, MAX_AUDITION_TEXT_CHARS) : text,
  };
  if (options?.provider?.trim()) payload.provider = options.provider.trim();
  if (options?.speaker?.trim()) payload.speaker = options.speaker.trim();
  if (options?.resourceId?.trim()) payload.resource_id = options.resourceId.trim();
  return postJSON(
    audioProfilePath("/api/audio/speak", profile),
    payload,
    AudioSpeakResponse,
  );
}

export function getElevenLabsVoices(profile?: string | null): Promise<ElevenLabsVoicesResponse> {
  return fetchJSON(
    audioProfilePath("/api/audio/elevenlabs/voices", profile),
    undefined,
    ElevenLabsVoicesResponse,
  );
}

export function extractHttpStatus(error: unknown): number | null {
  if (error && typeof error === "object" && "status" in error) {
    const status = (error as { status?: unknown }).status;
    if (typeof status === "number" && Number.isFinite(status)) return status;
  }
  const raw = error instanceof Error ? error.message : String(error || "");
  const match = /\bhttp\s+(\d{3})\b/i.exec(raw);
  if (!match) return null;
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) ? parsed : null;
}

export function isUnsupportedAudioEndpointError(error: unknown): boolean {
  const status = extractHttpStatus(error);
  const raw = error instanceof Error ? error.message : String(error || "");
  const lower = raw.toLowerCase();
  if (status !== null) {
    if (status === 404 || status === 405 || status === 501) return true;
    return lower.includes("unsupported provider") || lower.includes("unknown provider: doubao");
  }
  return (
    lower.includes("method not allowed") ||
    lower.includes("not implemented") ||
    lower.includes("unsupported provider") ||
    lower.includes("unknown provider: doubao")
  );
}

export function probeDetailMessage(detail: string | null | undefined, ok: boolean): string {
  const key = detail?.trim() ?? "";
  if (key && key in PROBE_DETAIL_MESSAGES) return PROBE_DETAIL_MESSAGES[key]!;
  if (ok) return PROBE_DETAIL_MESSAGES.ok!;
  return key || "语音连通性检测失败";
}

function parseAudioProbePayload(
  raw: unknown,
  fallbackProvider: string,
  capability: "live" | "stt" | "tts",
  snapshot: { resourceId: string | null; speaker: string | null },
): AudioProbeResult {
  const rec = asRecord(raw);
  const latencyCandidate = rec?.latency_ms ?? rec?.latencyMs;
  const latencyMs =
    typeof latencyCandidate === "number" && Number.isFinite(latencyCandidate)
      ? Math.max(0, Math.round(latencyCandidate))
      : null;
  const supported = rec?.supported !== false;
  const ok = Boolean(rec?.ok) && supported;
  const provider =
    typeof rec?.provider === "string" && rec.provider.trim()
      ? rec.provider.trim()
      : fallbackProvider;
  const detailRaw =
    typeof rec?.detail === "string" && rec.detail.trim()
      ? rec.detail.trim()
      : ok
        ? "ok"
        : "connection_failed";

  return {
    ok,
    supported,
    provider,
    capability,
    latencyMs,
    detail: detailRaw,
    message: !supported ? DOUBAO_KERNEL_UPGRADE_NOTICE : probeDetailMessage(detailRaw, ok),
    resourceId: snapshot.resourceId,
    speaker: snapshot.speaker,
    checkedAt: Date.now(),
  };
}

export async function probeAudioProvider(
  request: AudioProbeRequest,
  profile?: string | null,
): Promise<AudioProbeResult> {
  const capability = request.capability ?? "live";
  const normalizedProvider =
    normalizeLiveProviderId(request.provider) === DOUBAO_LIVE_PROVIDER_ID
      ? DOUBAO_PROVIDER_ID
      : request.provider;
  const resourceId = request.resourceId?.trim() || null;
  const speaker = request.speaker?.trim() || null;
  const payload: Record<string, string> = {
    provider: normalizedProvider,
    capability,
  };
  if (resourceId) payload.resource_id = resourceId;
  if (speaker) payload.speaker = speaker;

  try {
    const raw = await postJSON<unknown>(
      audioProfilePath("/api/audio/probe", profile),
      payload,
    );
    return parseAudioProbePayload(raw, normalizedProvider, capability, { resourceId, speaker });
  } catch (error) {
    if (isUnsupportedAudioEndpointError(error)) {
      return {
        ok: false,
        supported: false,
        provider: normalizedProvider,
        capability,
        latencyMs: null,
        detail: "unsupported",
        message: DOUBAO_KERNEL_UPGRADE_NOTICE,
        resourceId,
        speaker,
        checkedAt: Date.now(),
      };
    }
    return {
      ok: false,
      supported: true,
      provider: normalizedProvider,
      capability,
      latencyMs: null,
      detail: "connection_failed",
      message: voiceErrorMessage(error, "语音连通性检测失败"),
      resourceId,
      speaker,
      checkedAt: Date.now(),
    };
  }
}

export function isVoiceSetupErrorMessage(message: string): boolean {
  const lower = message.toLowerCase();
  return [
    "no stt provider available",
    "no tts provider available",
    "groq_api_key",
    "voice_tools_openai_key",
    "openai_api_key",
    "elevenlabs_api_key",
    "xai_api_key",
    "volcengine_voice_api_key",
    "volcengine_voice_app_id",
    "volcengine_voice_access_token",
    "resource_not_granted",
    "no xai credentials",
    "edge-tts",
    "faster-whisper",
    "hermes_local_stt_command",
    "语音识别尚未配置",
    "语音识别还没有可用",
    "回复朗读尚未配置",
    "回复朗读还没有可用",
    "需要配置",
  ].some((needle) => lower.includes(needle));
}

export function voiceErrorMessage(error: unknown, fallback: string): string {
  const raw = error instanceof Error ? error.message : String(error || "");
  const message = raw.trim();
  if (!message) return fallback;

  const lower = message.toLowerCase();
  if (lower.includes("no audio was received")) {
    return "语音服务没有返回音频。请确认音色支持当前文本语言（中文可用 zh-CN-XiaoxiaoNeural），然后重试。";
  }
  if (lower.includes("resource_not_granted")) {
    return PROBE_DETAIL_MESSAGES.resource_not_granted!;
  }
  if (
    lower.includes("volcengine_voice_api_key") ||
    lower.includes("volcengine_voice_app_id") ||
    lower.includes("volcengine_voice_access_token") ||
    lower.includes("missing_credentials")
  ) {
    return "豆包语音尚未配置凭据，请先在「语音」设置中填写新版 API Key（或旧版 App ID + Access Token）并保存。";
  }
  if (lower.includes("no stt provider available")) {
    return "语音识别还没有可用的服务商。请到“语音”设置选择本地识别，或填写豆包语音、Groq、OpenAI、xAI、ElevenLabs 的密钥。";
  }
  if (lower.includes("no tts provider available")) {
    return "回复朗读还没有可用的语音合成服务商。请到“语音”设置选择豆包语音、Edge 免费语音（需 edge-tts 依赖）、OpenAI、ElevenLabs 或本地 TTS。";
  }
  if (lower.includes("groq_api_key")) {
    return "Groq 语音识别需要配置 API Key，请到「语音」设置填写。";
  }
  if (lower.includes("voice_tools_openai_key") || lower.includes("openai_api_key")) {
    return "OpenAI 语音功能需要配置 API Key，请到「语音」设置填写。";
  }
  if (lower.includes("elevenlabs_api_key")) {
    return "ElevenLabs 语音功能需要配置 API Key，请到「语音」设置填写。";
  }
  if (lower.includes("xai_api_key") || lower.includes("no xai credentials")) {
    return "xAI 语音识别需要配置 API Key 或登录 xAI 账号，请到「语音」设置完成配置。";
  }
  if (lower.includes("edge-tts")) {
    return "Edge TTS 依赖不可用；macOS 不自带 edge-tts，请安装该依赖，或到“语音”设置切换其他朗读服务商。";
  }
  if (lower.includes("faster-whisper") || lower.includes("hermes_local_stt_command")) {
    return "本地语音识别依赖不可用，请安装 faster-whisper、本地 whisper CLI，或到“语音”设置切换云端识别服务商。";
  }
  if (extractHttpStatus(error) === 404) {
    return "当前内核不支持语音功能，请先更新内核。";
  }
  if (lower.includes("audio recording is empty")) {
    return "录音为空，请重新录制。";
  }
  if (lower.includes("audio recording is too large") || lower.includes("http 413")) {
    return "录音过长或文件过大，请缩短录音后重试。";
  }
  if (lower.includes("payload must be an audio recording")) {
    return "当前内核不支持这种录音格式，请换用系统默认麦克风后重试。";
  }
  if (lower.includes("text is required")) {
    return "没有可朗读的文本。";
  }
  if (message.includes("麦克风") || message.includes("权限") || message.includes("录音")) {
    return message;
  }
  return `${fallback}：${message}`;
}
