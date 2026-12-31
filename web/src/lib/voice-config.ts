import type { ConfigSchemaResponse, EnvVarInfo } from "@hermes/protocol";
import { buildNestedConfigUpdate, mergeConfigUpdate } from "@/lib/config-update";
import type { VoiceLiveStatusResponse } from "@/lib/voice-live-protocol";
import {
  DOUBAO_LIVE_DEFAULT_MODEL,
  DOUBAO_LIVE_DEFAULT_RESOURCE_ID,
  DOUBAO_LIVE_DEFAULT_SPEAKER,
  DOUBAO_LIVE_PROVIDER_ID,
  DOUBAO_LIVE_RESOURCE_OPTIONS,
  DOUBAO_LIVE_SPEAKER_OPTIONS,
  DOUBAO_PROVIDER_ID,
  DOUBAO_STT_DEFAULT_RESOURCE_ID,
  DOUBAO_STT_RESOURCE_OPTIONS,
  DOUBAO_TTS_DEFAULT_RESOURCE_ID,
  DOUBAO_TTS_DEFAULT_SPEAKER,
  DOUBAO_TTS_RESOURCE_OPTIONS,
  DOUBAO_TTS_SPEAKER_OPTIONS,
  LIVE_PROVIDER_META,
  STT_PROVIDER_META,
  TTS_PROVIDER_META,
  VOICE_AUTO_TTS_MODE_LABELS,
  VOICE_FIELD_LABELS,
  VOICE_FIELD_PLACEHOLDERS,
  VOICE_SELECT_OPTIONS,
  VOICE_STT_LANGUAGE_OPTIONS,
  VOICE_TTS_SPEED_OPTIONS,
  VOLCENGINE_VOICE_ACCESS_TOKEN_ENV_KEY,
  VOLCENGINE_VOICE_APP_ID_ENV_KEY,
  type VoiceAutoTtsMode,
  type VoiceChoiceOption,
  type VoiceConfigKind,
  type VoiceProviderMeta,
} from "./voice-catalog";

export {
  DOUBAO_LIVE_DEFAULT_MODEL,
  DOUBAO_LIVE_DEFAULT_RESOURCE_ID,
  DOUBAO_LIVE_DEFAULT_SPEAKER,
  DOUBAO_LIVE_PROVIDER_ID,
  DOUBAO_LIVE_RESOURCE_OPTIONS,
  DOUBAO_LIVE_SPEAKER_OPTIONS,
  DOUBAO_PROVIDER_ID,
  DOUBAO_STT_DEFAULT_RESOURCE_ID,
  DOUBAO_STT_RESOURCE_OPTIONS,
  DOUBAO_TTS_DEFAULT_RESOURCE_ID,
  DOUBAO_TTS_DEFAULT_SPEAKER,
  DOUBAO_TTS_RESOURCE_OPTIONS,
  DOUBAO_TTS_SPEAKER_OPTIONS,
  VOICE_AUTO_TTS_MODE_LABELS,
  VOICE_FIELD_LABELS,
  VOICE_FIELD_PLACEHOLDERS,
  VOICE_SELECT_OPTIONS,
  VOICE_STT_LANGUAGE_OPTIONS,
  VOICE_TTS_SPEED_OPTIONS,
  VOLCENGINE_VOICE_ACCESS_TOKEN_ENV_KEY,
  VOLCENGINE_VOICE_APP_ID_ENV_KEY,
  type VoiceAutoTtsMode,
  type VoiceChoiceOption,
  type VoiceConfigKind,
  type VoiceProviderMeta,
};

const REDACTED_SENTINEL_WRAP_RE = /^«redacted:(.*)»$/;
const REDACTED_MASK_RE = /^(?:\*{2,}|•{2,}|.{2,6}(?:\*{2,}|\.\.\.).{0,6})$/;

export interface VoiceKernelCapabilities {
  supportsLiveVoice: boolean;
  supportsDoubao: boolean;
  supportsDoubaoLive: boolean;
  supportsDoubaoStt: boolean;
  supportsDoubaoTts: boolean;
  doubaoLiveAvailable?: boolean;
  doubaoLiveReason?: string | null;
}

export interface VoiceSettingsDraft {
  sttEnabled: boolean;
  sttProvider: string;
  ttsProvider: string;
  autoTts: boolean;
  maxRecordingSeconds: number;
  values: Record<string, string | boolean | number>;
  sttApiKey: string;
  ttsApiKey: string;
  /** Canonical voice.voice_chat_mode ("doubao-live" | "openai" | "elevenlabs" | "chained"). */
  liveProvider?: string;
  liveApiKey?: string;
  /** Unsaved VOLCENGINE_VOICE_APP_ID draft; never prefilled with redacted masks. */
  doubaoAppId?: string;
  /** Unsaved VOLCENGINE_VOICE_ACCESS_TOKEN draft; never prefilled with redacted masks. */
  doubaoAccessToken?: string;
  /** voice.doubao_live.resource_id (default volc.speech.dialog). */
  doubaoLiveResourceId?: string;
  /** voice.doubao_live.speaker (default zh_female_vv_jupiter_bigtts). */
  doubaoLiveSpeaker?: string;
  /** voice.doubao_live.model (default 1.2.1.1). */
  doubaoLiveModel?: string;
  /** voice.doubao_live.instructions. */
  doubaoLiveInstructions?: string;
  /** stt.doubao.resource_id (default volc.bigasr.sauc.duration). */
  doubaoSttResourceId?: string;
  /** tts.doubao.resource_id (default volc.service_type.10029). */
  doubaoTtsResourceId?: string;
  /** tts.doubao.speaker (default zh_female_shuangkuaisisi_moon_bigtts). */
  doubaoTtsSpeaker?: string;
  doubaoUnifiedCredentials?: boolean;
  liveBargeIn?: boolean;
  liveGreeting?: boolean;
  liveConciseReply?: boolean;
  sttStreaming?: boolean;
  sttLanguage?: string;
  ttsSpeed?: number;
  autoTtsMode?: VoiceAutoTtsMode;
}

export interface VoiceEnvUpdate {
  key: string;
  value: string;
}

export function isRedactedVoiceSecret(raw?: string | null): boolean {
  const trimmed = raw?.trim() ?? "";
  if (!trimmed) return false;
  return (
    trimmed.startsWith("«redacted") ||
    trimmed === "***" ||
    REDACTED_MASK_RE.test(trimmed)
  );
}

export function formatRedactedVoicePreview(
  raw: string | null | undefined,
  fallback: string,
): string {
  const trimmed = raw?.trim() ?? "";
  if (!trimmed) return fallback;
  const match = REDACTED_SENTINEL_WRAP_RE.exec(trimmed);
  const inner = (match ? match[1] : trimmed).trim();
  if (!inner || inner === "***" || /^•+$/.test(inner)) return fallback;
  return inner;
}

export function sanitizeSecretInput(raw?: string | null): string {
  const trimmed = raw?.trim() ?? "";
  if (!trimmed || isRedactedVoiceSecret(trimmed)) return "";
  return trimmed;
}

export function normalizeLiveProviderId(raw?: string | null): string {
  const trimmed = raw?.trim().toLowerCase() ?? "";
  if (!trimmed) return DOUBAO_LIVE_PROVIDER_ID;
  if (trimmed === "doubao" || trimmed === "volcengine" || trimmed === "volcengine-live") {
    return DOUBAO_LIVE_PROVIDER_ID;
  }
  return trimmed;
}

export function normalizeSttTtsProviderId(raw: string | null | undefined, fallback: string): string {
  const trimmed = raw?.trim().toLowerCase() ?? "";
  if (!trimmed) return fallback;
  if (trimmed === "volcengine") return DOUBAO_PROVIDER_ID;
  return trimmed;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

export function getVoiceConfigValue(config: Record<string, unknown> | null | undefined, path: string): unknown {
  if (!config) return undefined;
  return path.split(".").reduce<unknown>((current, key) => asRecord(current)?.[key], config);
}

function currentProvider(config: Record<string, unknown> | null | undefined, kind: VoiceConfigKind): string {
  if (kind === "live") {
    const mode = getVoiceConfigValue(config, "voice.voice_chat_mode");
    if (typeof mode === "string" && mode.trim()) return normalizeLiveProviderId(mode);
    const legacy = getVoiceConfigValue(config, "voice.live.provider");
    if (typeof legacy === "string" && legacy.trim()) return normalizeLiveProviderId(legacy);
    return DOUBAO_LIVE_PROVIDER_ID;
  }
  const key = kind === "stt" ? "stt.provider" : "tts.provider";
  const fallback = kind === "stt" ? "local" : "edge";
  const value = getVoiceConfigValue(config, key);
  return typeof value === "string" && value.trim()
    ? normalizeSttTtsProviderId(value, fallback)
    : fallback;
}

function providerMeta(kind: VoiceConfigKind, id: string): VoiceProviderMeta {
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

export function detectVoiceKernelCapabilities(
  schema: ConfigSchemaResponse | null | undefined,
  voiceLiveStatus?: VoiceLiveStatusResponse | null,
): VoiceKernelCapabilities {
  const fields = schema?.fields ?? {};
  const liveOptions = (fields["voice.voice_chat_mode"]?.options ?? fields["voice.live.provider"]?.options ?? []).map(
    (item) => normalizeLiveProviderId(item),
  );
  const sttOptions = fields["stt.provider"]?.options ?? [];
  const ttsOptions = fields["tts.provider"]?.options ?? [];

  const statusEngine = voiceLiveStatus?.supported ? voiceLiveStatus.engines[DOUBAO_LIVE_PROVIDER_ID] : undefined;
  const hasStatusEngine = Boolean(statusEngine);
  const hasStatusOtherEngines = Boolean(
    voiceLiveStatus?.supported && Object.keys(voiceLiveStatus.engines).length > 0,
  );

  const schemaDeclaresDoubaoLive =
    liveOptions.includes(DOUBAO_LIVE_PROVIDER_ID) ||
    "voice.doubao_live.resource_id" in fields ||
    "voice.doubao_live.speaker" in fields;

  // Contract Section 1: GET /api/audio/voice-live/status engines["doubao-live"] is the
  // authoritative signal when available; fall back to schema when status is absent.
  const supportsDoubaoLive =
    voiceLiveStatus !== undefined && voiceLiveStatus !== null
      ? hasStatusEngine
      : schemaDeclaresDoubaoLive;
  const supportsLiveVoice =
    voiceLiveStatus !== undefined && voiceLiveStatus !== null
      ? hasStatusEngine || hasStatusOtherEngines
      : liveOptions.length > 0 || "voice.voice_chat_mode" in fields || "voice.live.provider" in fields;
  const supportsDoubaoStt = sttOptions.includes(DOUBAO_PROVIDER_ID) || hasStatusEngine;
  const supportsDoubaoTts = ttsOptions.includes(DOUBAO_PROVIDER_ID) || hasStatusEngine;
  const supportsDoubao = supportsDoubaoLive || supportsDoubaoStt || supportsDoubaoTts;

  return {
    supportsLiveVoice,
    supportsDoubao,
    supportsDoubaoLive,
    supportsDoubaoStt,
    supportsDoubaoTts,
    doubaoLiveAvailable: statusEngine?.available,
    doubaoLiveReason: statusEngine?.reason ?? null,
  };
}

export function voiceProviderOptions(
  kind: "stt" | "tts",
  schema: ConfigSchemaResponse | null | undefined,
  current: string,
): VoiceProviderMeta[] {
  const schemaKey = kind === "stt" ? "stt.provider" : "tts.provider";
  const supported = schema?.fields[schemaKey]?.options ?? [];

  const options = supported.map((id) => providerMeta(kind, id));
  if (current && !supported.includes(current)) {
    options.push({
      ...providerMeta(kind, current),
      label: `${providerMeta(kind, current).label}（当前配置）`,
      description: "配置里用了这个服务商，但当前内核不支持它，建议换成列表里的其他选项。",
      unsupported: true,
    });
  }
  return options;
}

export function voiceLiveProviderOptions(
  schema: ConfigSchemaResponse | null | undefined,
  current: string,
  voiceLiveStatus?: VoiceLiveStatusResponse | null,
): VoiceProviderMeta[] {
  const caps = detectVoiceKernelCapabilities(schema, voiceLiveStatus);
  const normalizedCurrent = normalizeLiveProviderId(current);
  const rawSupported = schema?.fields["voice.voice_chat_mode"]?.options ?? [];
  const normalizedSupported = rawSupported.map((id) => normalizeLiveProviderId(id));
  const baseOrder = normalizedSupported.length > 0
    ? Array.from(new Set([DOUBAO_LIVE_PROVIDER_ID, ...normalizedSupported, "openai", "elevenlabs", "chained"]))
    : [DOUBAO_LIVE_PROVIDER_ID, "openai", "elevenlabs", "chained"];

  const options = baseOrder.map((id) => {
    const meta = providerMeta("live", id);
    const kernelUnsupported =
      id === DOUBAO_LIVE_PROVIDER_ID
        ? !caps.supportsDoubaoLive
        : id === "chained"
          ? false
          : !caps.supportsLiveVoice;
    return kernelUnsupported ? { ...meta, kernelUnsupported: true } : meta;
  });

  if (normalizedCurrent && !baseOrder.includes(normalizedCurrent)) {
    options.push({
      ...providerMeta("live", normalizedCurrent),
      label: `${providerMeta("live", normalizedCurrent).label}（当前配置）`,
      description: "配置里用了这个实时语音服务商，但当前内核不支持它，建议切换其他服务商。",
      unsupported: true,
    });
  }
  return options;
}

export function voiceSectionProviderOptions(
  kind: "stt" | "tts",
  schema: ConfigSchemaResponse | null | undefined,
  current: string,
  voiceLiveStatus?: VoiceLiveStatusResponse | null,
): VoiceProviderMeta[] {
  const caps = detectVoiceKernelCapabilities(schema, voiceLiveStatus);
  const schemaOptions = voiceProviderOptions(kind, schema, current);
  const alreadyHasDoubao = schemaOptions.some((item) => item.id === DOUBAO_PROVIDER_ID);
  if (alreadyHasDoubao) {
    const doubaoIndex = schemaOptions.findIndex((item) => item.id === DOUBAO_PROVIDER_ID);
    if (doubaoIndex <= 0) return schemaOptions;
    const [doubao] = schemaOptions.splice(doubaoIndex, 1);
    return [doubao!, ...schemaOptions];
  }
  const doubaoSupported = kind === "stt" ? caps.supportsDoubaoStt : caps.supportsDoubaoTts;
  return [
    {
      ...providerMeta(kind, DOUBAO_PROVIDER_ID),
      kernelUnsupported: !doubaoSupported,
    },
    ...schemaOptions,
  ];
}

function normalizeBoolean(value: unknown, fallback: boolean): boolean {
  if (typeof value === "boolean") return value;
  return fallback;
}

function normalizeNumber(value: unknown, fallback: number): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

function normalizeString(value: unknown, fallback: string): string {
  if (typeof value === "string" && value.trim() && !isRedactedVoiceSecret(value)) {
    return value.trim();
  }
  return fallback;
}

export function normalizeAutoTtsMode(
  modeValue: unknown,
  legacyAutoTts: boolean,
): VoiceAutoTtsMode {
  if (modeValue === "off" || modeValue === "voice_only" || modeValue === "all") {
    return modeValue;
  }
  return legacyAutoTts ? "all" : "off";
}

export function resolveDraftAutoTtsMode(draft: VoiceSettingsDraft): VoiceAutoTtsMode {
  if (draft.autoTtsMode === "off" || draft.autoTtsMode === "voice_only" || draft.autoTtsMode === "all") {
    return draft.autoTtsMode;
  }
  return draft.autoTts ? "all" : "off";
}

export function voiceSettingsDraftFromConfig(
  config: Record<string, unknown> | null | undefined,
): VoiceSettingsDraft {
  const liveProvider = currentProvider(config, "live");
  const sttProvider = currentProvider(config, "stt");
  const ttsProvider = currentProvider(config, "tts");
  const values: Record<string, string | boolean | number> = {};
  for (const meta of [
    providerMeta("live", liveProvider),
    providerMeta("stt", sttProvider),
    providerMeta("tts", ttsProvider),
  ]) {
    for (const key of meta.configKeys) {
      const value = getVoiceConfigValue(config, key);
      if (typeof value === "boolean" || typeof value === "number") {
        values[key] = value;
      } else if (typeof value === "string" && !isRedactedVoiceSecret(value)) {
        values[key] = value;
      } else {
        values[key] = "";
      }
    }
  }

  const legacyAutoTts = normalizeBoolean(getVoiceConfigValue(config, "voice.auto_tts"), false);
  const autoTtsMode = normalizeAutoTtsMode(getVoiceConfigValue(config, "voice.auto_tts_mode"), legacyAutoTts);
  const doubaoLiveResourceId = normalizeString(
    getVoiceConfigValue(config, "voice.doubao_live.resource_id"),
    DOUBAO_LIVE_DEFAULT_RESOURCE_ID,
  );
  const doubaoLiveSpeaker = normalizeString(
    getVoiceConfigValue(config, "voice.doubao_live.speaker"),
    DOUBAO_LIVE_DEFAULT_SPEAKER,
  );
  const doubaoLiveModel = normalizeString(
    getVoiceConfigValue(config, "voice.doubao_live.model"),
    DOUBAO_LIVE_DEFAULT_MODEL,
  );
  const doubaoLiveInstructions = normalizeString(
    getVoiceConfigValue(config, "voice.doubao_live.instructions"),
    "",
  );
  const doubaoSttResourceId = normalizeString(
    getVoiceConfigValue(config, "stt.doubao.resource_id"),
    DOUBAO_STT_DEFAULT_RESOURCE_ID,
  );
  const doubaoTtsResourceId = normalizeString(
    getVoiceConfigValue(config, "tts.doubao.resource_id"),
    DOUBAO_TTS_DEFAULT_RESOURCE_ID,
  );
  const doubaoTtsSpeaker = normalizeString(
    getVoiceConfigValue(config, "tts.doubao.speaker"),
    DOUBAO_TTS_DEFAULT_SPEAKER,
  );
  const sttLanguage = normalizeString(
    getVoiceConfigValue(config, "stt.language") ?? getVoiceConfigValue(config, "stt.local.language"),
    "zh-en",
  );
  const unifiedDefault = sttProvider === DOUBAO_PROVIDER_ID && ttsProvider === DOUBAO_PROVIDER_ID;

  return {
    sttEnabled: normalizeBoolean(getVoiceConfigValue(config, "stt.enabled"), true),
    sttProvider,
    ttsProvider,
    autoTts: autoTtsMode !== "off",
    autoTtsMode,
    maxRecordingSeconds: normalizeNumber(getVoiceConfigValue(config, "voice.max_recording_seconds"), 120),
    values: {
      ...values,
      "stt.doubao.resource_id": doubaoSttResourceId,
      "tts.doubao.resource_id": doubaoTtsResourceId,
      "tts.doubao.speaker": doubaoTtsSpeaker,
    },
    sttApiKey: "",
    ttsApiKey: "",
    liveProvider,
    liveApiKey: "",
    // Both App ID and Access Token are .env credentials; never prefill from config or masks.
    doubaoAppId: "",
    doubaoAccessToken: "",
    doubaoLiveResourceId,
    doubaoLiveSpeaker,
    doubaoLiveModel,
    doubaoLiveInstructions,
    doubaoSttResourceId,
    doubaoTtsResourceId,
    doubaoTtsSpeaker,
    doubaoUnifiedCredentials: unifiedDefault,
    liveBargeIn: normalizeBoolean(getVoiceConfigValue(config, "voice.barge_in"), true),
    liveGreeting: normalizeBoolean(getVoiceConfigValue(config, "voice.greeting"), true),
    liveConciseReply: normalizeBoolean(getVoiceConfigValue(config, "voice.concise_reply"), true),
    sttStreaming: normalizeBoolean(getVoiceConfigValue(config, "stt.streaming"), true),
    sttLanguage,
    ttsSpeed: normalizeNumber(getVoiceConfigValue(config, "tts.speed"), 1.0),
  };
}

function shouldPersistValue(value: string | boolean | number | undefined): value is string | boolean | number {
  if (typeof value === "boolean" || typeof value === "number") return true;
  return typeof value === "string" && value.trim().length > 0 && !isRedactedVoiceSecret(value);
}

export function buildVoiceSaveConfig(
  current: Record<string, unknown>,
  draft: VoiceSettingsDraft,
): Record<string, unknown> {
  const liveProvider = draft.liveProvider ? normalizeLiveProviderId(draft.liveProvider) : undefined;
  const effectiveLiveMeta = providerMeta("live", liveProvider ?? DOUBAO_LIVE_PROVIDER_ID);
  const sttMeta = providerMeta("stt", draft.sttProvider);
  const ttsMeta = providerMeta("tts", draft.ttsProvider);
  const autoTtsMode = resolveDraftAutoTtsMode(draft);
  const effectiveAutoTts = draft.autoTtsMode ? autoTtsMode !== "off" : draft.autoTts;

  const patches: Record<string, unknown>[] = [
    buildNestedConfigUpdate("stt.enabled", draft.sttEnabled),
    buildNestedConfigUpdate("stt.provider", draft.sttProvider),
    buildNestedConfigUpdate("tts.provider", draft.ttsProvider),
    buildNestedConfigUpdate("voice.auto_tts", effectiveAutoTts),
    buildNestedConfigUpdate("voice.max_recording_seconds", Math.max(1, Math.trunc(draft.maxRecordingSeconds || 120))),
  ];

  if (draft.autoTtsMode !== undefined) {
    patches.push(buildNestedConfigUpdate("voice.auto_tts_mode", draft.autoTtsMode));
  }
  if (draft.sttStreaming !== undefined) {
    patches.push(buildNestedConfigUpdate("stt.streaming", draft.sttStreaming));
    patches.push(buildNestedConfigUpdate("voice.streaming_stt", draft.sttStreaming ? "auto" : "off"));
  }
  if (draft.sttLanguage && !isRedactedVoiceSecret(draft.sttLanguage)) {
    patches.push(buildNestedConfigUpdate("stt.language", draft.sttLanguage.trim()));
  }
  if (typeof draft.ttsSpeed === "number" && Number.isFinite(draft.ttsSpeed)) {
    patches.push(buildNestedConfigUpdate("tts.speed", draft.ttsSpeed));
  }
  if (liveProvider !== undefined) {
    patches.push(buildNestedConfigUpdate("voice.voice_chat_mode", liveProvider));
  }
  if (draft.liveBargeIn !== undefined) {
    patches.push(buildNestedConfigUpdate("voice.barge_in", draft.liveBargeIn));
  }
  if (draft.liveGreeting !== undefined) {
    patches.push(buildNestedConfigUpdate("voice.greeting", draft.liveGreeting));
  }
  if (draft.liveConciseReply !== undefined) {
    patches.push(buildNestedConfigUpdate("voice.concise_reply", draft.liveConciseReply));
  }

  // Contract Section 1: voice.doubao_live.{resource_id, speaker, model, instructions}
  if (draft.doubaoLiveResourceId && !isRedactedVoiceSecret(draft.doubaoLiveResourceId)) {
    patches.push(buildNestedConfigUpdate("voice.doubao_live.resource_id", draft.doubaoLiveResourceId.trim()));
  }
  if (draft.doubaoLiveSpeaker && !isRedactedVoiceSecret(draft.doubaoLiveSpeaker)) {
    patches.push(buildNestedConfigUpdate("voice.doubao_live.speaker", draft.doubaoLiveSpeaker.trim()));
  }
  if (draft.doubaoLiveModel && !isRedactedVoiceSecret(draft.doubaoLiveModel)) {
    patches.push(buildNestedConfigUpdate("voice.doubao_live.model", draft.doubaoLiveModel.trim()));
  }
  if (draft.doubaoLiveInstructions !== undefined && !isRedactedVoiceSecret(draft.doubaoLiveInstructions)) {
    patches.push(buildNestedConfigUpdate("voice.doubao_live.instructions", draft.doubaoLiveInstructions));
  }

  // Contract Section 1: stt.doubao.resource_id & tts.doubao.{resource_id, speaker}
  if (draft.sttProvider === DOUBAO_PROVIDER_ID) {
    const sttRes = sanitizeSecretInput(
      String(draft.values["stt.doubao.resource_id"] || draft.doubaoSttResourceId || DOUBAO_STT_DEFAULT_RESOURCE_ID),
    );
    if (sttRes) patches.push(buildNestedConfigUpdate("stt.doubao.resource_id", sttRes));
  }
  if (draft.ttsProvider === DOUBAO_PROVIDER_ID) {
    const ttsRes = sanitizeSecretInput(
      String(draft.values["tts.doubao.resource_id"] || draft.doubaoTtsResourceId || DOUBAO_TTS_DEFAULT_RESOURCE_ID),
    );
    const ttsSpeaker = sanitizeSecretInput(
      String(draft.values["tts.doubao.speaker"] || draft.doubaoTtsSpeaker || DOUBAO_TTS_DEFAULT_SPEAKER),
    );
    if (ttsRes) patches.push(buildNestedConfigUpdate("tts.doubao.resource_id", ttsRes));
    if (ttsSpeaker) patches.push(buildNestedConfigUpdate("tts.doubao.speaker", ttsSpeaker));
  }

  const handledDoubaoKeys = new Set([
    "voice.doubao_live.resource_id",
    "voice.doubao_live.speaker",
    "voice.doubao_live.model",
    "voice.doubao_live.instructions",
    "stt.doubao.resource_id",
    "tts.doubao.resource_id",
    "tts.doubao.speaker",
  ]);
  for (const key of [...effectiveLiveMeta.configKeys, ...sttMeta.configKeys, ...ttsMeta.configKeys]) {
    if (handledDoubaoKeys.has(key)) continue;
    const value = draft.values[key];
    if (shouldPersistValue(value)) patches.push(buildNestedConfigUpdate(key, value));
  }

  return patches.reduce((next, patch) => mergeConfigUpdate(next, patch), current);
}

export function buildVoiceEnvUpdates(draft: VoiceSettingsDraft): VoiceEnvUpdate[] {
  const updates = new Map<string, string>();
  const liveProvider = normalizeLiveProviderId(draft.liveProvider ?? DOUBAO_LIVE_PROVIDER_ID);
  const liveEnv = voiceProviderEnvKey("live", liveProvider);
  const sttEnv = voiceProviderEnvKey("stt", draft.sttProvider);
  const ttsEnv = voiceProviderEnvKey("tts", draft.ttsProvider);

  // Contract Section 2: VOLCENGINE_VOICE_APP_ID & VOLCENGINE_VOICE_ACCESS_TOKEN
  const doubaoAppId = sanitizeSecretInput(draft.doubaoAppId);
  const doubaoToken = sanitizeSecretInput(draft.doubaoAccessToken);
  const liveKey = sanitizeSecretInput(draft.liveApiKey);
  const sttKey = sanitizeSecretInput(draft.sttApiKey);
  const ttsKey = sanitizeSecretInput(draft.ttsApiKey);

  if (doubaoAppId) updates.set(VOLCENGINE_VOICE_APP_ID_ENV_KEY, doubaoAppId);
  if (doubaoToken) updates.set(VOLCENGINE_VOICE_ACCESS_TOKEN_ENV_KEY, doubaoToken);
  if (liveEnv && liveKey && liveEnv !== VOLCENGINE_VOICE_ACCESS_TOKEN_ENV_KEY) updates.set(liveEnv, liveKey);
  if (sttEnv && sttKey) updates.set(sttEnv, sttKey);
  if (ttsEnv && ttsKey) updates.set(ttsEnv, ttsKey);
  return Array.from(updates, ([key, value]) => ({ key, value }));
}

export function envConfigured(envVars: Record<string, EnvVarInfo> | undefined, key: string | undefined): boolean {
  if (!key) return true;
  return Boolean(envVars?.[key]?.is_set);
}

export function envKeysConfigured(
  envVars: Record<string, EnvVarInfo> | undefined,
  keys: readonly string[],
): boolean {
  if (keys.length === 0) return true;
  return keys.every((key) => Boolean(envVars?.[key]?.is_set));
}

export function doubaoCredentialsConfigured(envVars: Record<string, EnvVarInfo> | undefined): boolean {
  return (
    envConfigured(envVars, VOLCENGINE_VOICE_APP_ID_ENV_KEY) &&
    envConfigured(envVars, VOLCENGINE_VOICE_ACCESS_TOKEN_ENV_KEY)
  );
}
