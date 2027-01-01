import type { ConfigSchemaResponse, EnvVarInfo } from "@hermes/protocol";
import { buildNestedConfigUpdate, mergeConfigUpdate } from "@/lib/config-update";
import type { VoiceLiveStatusResponse } from "@/lib/voice-live-protocol";
import {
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
  VOLCENGINE_VOICE_ACCESS_TOKEN_ENV_KEY,
  VOLCENGINE_VOICE_API_KEY_ENV_KEY,
  VOLCENGINE_VOICE_APP_ID_ENV_KEY,
  type VoiceAutoTtsMode,
  type VoiceConfigKind,
  type VoiceProviderMeta,
} from "./voice-catalog";

export {
  DOUBAO_LIVE_DEFAULT_MODEL, DOUBAO_LIVE_DEFAULT_RESOURCE_ID, DOUBAO_LIVE_DEFAULT_SPEAKER,
  DOUBAO_LIVE_PROVIDER_ID, DOUBAO_LIVE_RESOURCE_OPTIONS, DOUBAO_LIVE_SPEAKER_OPTIONS,
  DOUBAO_PROVIDER_ID, DOUBAO_STT_DEFAULT_RESOURCE_ID, DOUBAO_STT_RESOURCE_OPTIONS,
  DOUBAO_TTS_DEFAULT_RESOURCE_ID, DOUBAO_TTS_DEFAULT_SPEAKER, DOUBAO_TTS_RESOURCE_OPTIONS,
  DOUBAO_TTS_SPEAKER_OPTIONS, VOICE_AUTO_TTS_MODE_LABELS, VOICE_FIELD_LABELS,
  VOICE_FIELD_PLACEHOLDERS, VOICE_SELECT_OPTIONS, VOICE_STT_LANGUAGE_OPTIONS,
  VOICE_TTS_SPEED_OPTIONS, VOLCENGINE_VOICE_ACCESS_TOKEN_ENV_KEY,
  VOLCENGINE_VOICE_API_KEY_ENV_KEY, VOLCENGINE_VOICE_APP_ID_ENV_KEY,
  type VoiceAutoTtsMode, type VoiceChoiceOption, type VoiceConfigKind, type VoiceProviderMeta,
} from "./voice-catalog";

const REDACTED_SENTINEL_WRAP_RE = /^«redacted:(.*)»$/;
// Matches backend secret redaction masks (***, ••••, a***z, volc...89ab, volc…89ab).
const REDACTED_MASK_RE = /^(?:\*{2,}|•{2,}|.{1,8}(?:\*{2,}|\.{3}|…)\s*.{0,8})$/;

export type VoiceLiveStatusQueryState = "loading" | "ready" | "error";

export interface VoiceKernelCapabilities {
  supportsLiveVoice: boolean;
  supportsDoubao: boolean;
  supportsDoubaoLive: boolean;
  supportsDoubaoStt: boolean;
  supportsDoubaoTts: boolean;
  doubaoLiveAvailable?: boolean;
  doubaoLiveReason?: string | null;
  liveStatusState?: VoiceLiveStatusQueryState;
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
  /** Canonical voice.voice_chat_mode ("doubao-live" | "openai" | "elevenlabs" | "chained"); undefined if untouched & absent in config. */
  liveProvider?: string;
  liveApiKey?: string;
  /** Unsaved VOLCENGINE_VOICE_API_KEY draft (new console single API Key); never prefilled with masks. */
  doubaoApiKey?: string;
  /** Unsaved VOLCENGINE_VOICE_APP_ID draft; never prefilled with redacted masks. */
  doubaoAppId?: string;
  /** Unsaved VOLCENGINE_VOICE_ACCESS_TOKEN draft; never prefilled with redacted masks. */
  doubaoAccessToken?: string;
  /** voice.doubao_live.resource_id (undefined if absent in config and untouched). */
  doubaoLiveResourceId?: string;
  /** voice.doubao_live.speaker (undefined if absent in config and untouched). */
  doubaoLiveSpeaker?: string;
  /** voice.doubao_live.model (undefined if absent in config and untouched). */
  doubaoLiveModel?: string;
  /** voice.doubao_live.instructions (non-secret prompt text; never filtered by secret mask regex). */
  doubaoLiveInstructions?: string;
  /** stt.doubao.resource_id. */
  doubaoSttResourceId?: string;
  /** tts.doubao.resource_id. */
  doubaoTtsResourceId?: string;
  /** tts.doubao.speaker. */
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

export interface BuildVoiceSaveOptions {
  supportsDoubaoLive?: boolean;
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
  if (!inner || inner === "***" || inner === "..." || inner === "…" || /^•+$/.test(inner)) {
    return fallback;
  }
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

function readExplicitLiveProvider(config: Record<string, unknown> | null | undefined): string | undefined {
  const mode = getVoiceConfigValue(config, "voice.voice_chat_mode");
  if (typeof mode === "string" && mode.trim()) return normalizeLiveProviderId(mode);
  const legacy = getVoiceConfigValue(config, "voice.live.provider");
  if (typeof legacy === "string" && legacy.trim()) return normalizeLiveProviderId(legacy);
  return undefined;
}

function currentSttOrTtsProvider(config: Record<string, unknown> | null | undefined, kind: "stt" | "tts"): string {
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
  statusState?: VoiceLiveStatusQueryState,
): VoiceKernelCapabilities {
  const fields = schema?.fields ?? {};
  const liveOptions = (fields["voice.voice_chat_mode"]?.options ?? fields["voice.live.provider"]?.options ?? []).map(
    (item) => normalizeLiveProviderId(item),
  );
  const sttOptions = fields["stt.provider"]?.options ?? [];
  const ttsOptions = fields["tts.provider"]?.options ?? [];

  const effectiveState: VoiceLiveStatusQueryState =
    statusState ?? (voiceLiveStatus !== undefined && voiceLiveStatus !== null ? "ready" : "ready");

  const statusEngine = voiceLiveStatus?.supported ? voiceLiveStatus.engines[DOUBAO_LIVE_PROVIDER_ID] : undefined;
  const hasStatusEngine = Boolean(statusEngine);
  const hasStatusOtherEngines = Boolean(
    voiceLiveStatus?.supported && Object.keys(voiceLiveStatus.engines).length > 0,
  );

  const schemaDeclaresDoubaoLive =
    liveOptions.includes(DOUBAO_LIVE_PROVIDER_ID) ||
    "voice.doubao_live.resource_id" in fields ||
    "voice.doubao_live.speaker" in fields;

  // When audio-voice-live-status is loading or failed with a transient 500/network error,
  // avoid falsely branding the kernel as legacy cn.18 until a definitive 200 or 404/405/501 arrives.
  const isUncertainStatus = effectiveState === "loading" || effectiveState === "error";

  const supportsDoubaoLive = isUncertainStatus
    ? true
    : voiceLiveStatus !== undefined && voiceLiveStatus !== null
      ? hasStatusEngine
      : schemaDeclaresDoubaoLive;
  const supportsLiveVoice = isUncertainStatus
    ? true
    : voiceLiveStatus !== undefined && voiceLiveStatus !== null
      ? hasStatusEngine || hasStatusOtherEngines
      : liveOptions.length > 0 || "voice.voice_chat_mode" in fields || "voice.live.provider" in fields;
  const supportsDoubaoStt = isUncertainStatus || sttOptions.includes(DOUBAO_PROVIDER_ID) || hasStatusEngine;
  const supportsDoubaoTts = isUncertainStatus || ttsOptions.includes(DOUBAO_PROVIDER_ID) || hasStatusEngine;
  const supportsDoubao = supportsDoubaoLive || supportsDoubaoStt || supportsDoubaoTts;

  return {
    supportsLiveVoice,
    supportsDoubao,
    supportsDoubaoLive,
    supportsDoubaoStt,
    supportsDoubaoTts,
    doubaoLiveAvailable: statusEngine?.available,
    doubaoLiveReason: statusEngine?.reason ?? null,
    liveStatusState: effectiveState,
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
  statusState?: VoiceLiveStatusQueryState,
): VoiceProviderMeta[] {
  const caps = detectVoiceKernelCapabilities(schema, voiceLiveStatus, statusState);
  const normalizedCurrent = normalizeLiveProviderId(current);
  const rawSupported = schema?.fields["voice.voice_chat_mode"]?.options ?? [];
  const normalizedSupported = rawSupported.map((id) => normalizeLiveProviderId(id));
  const baseOrder = normalizedSupported.length > 0
    ? Array.from(new Set([DOUBAO_LIVE_PROVIDER_ID, ...normalizedSupported, "openai", "elevenlabs", "chained"]))
    : [DOUBAO_LIVE_PROVIDER_ID, "openai", "elevenlabs", "chained"];

  const options = baseOrder.map((id) => {
    const meta = providerMeta("live", id);
    const kernelUnsupported =
      caps.liveStatusState !== "ready"
        ? false
        : id === DOUBAO_LIVE_PROVIDER_ID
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
  statusState?: VoiceLiveStatusQueryState,
): VoiceProviderMeta[] {
  const caps = detectVoiceKernelCapabilities(schema, voiceLiveStatus, statusState);
  const schemaOptions = voiceProviderOptions(kind, schema, current);
  const alreadyHasDoubao = schemaOptions.some((item) => item.id === DOUBAO_PROVIDER_ID);
  if (alreadyHasDoubao) {
    const doubaoIndex = schemaOptions.findIndex((item) => item.id === DOUBAO_PROVIDER_ID);
    if (doubaoIndex <= 0) return schemaOptions;
    const [doubao] = schemaOptions.splice(doubaoIndex, 1);
    return [doubao!, ...schemaOptions];
  }
  const doubaoSupported =
    caps.liveStatusState !== "ready"
      ? true
      : kind === "stt"
        ? caps.supportsDoubaoStt
        : caps.supportsDoubaoTts;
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

function readOptionalBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

function normalizeNumber(value: unknown, fallback: number): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

function readOptionalNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function readOptionalSafeString(value: unknown): string | undefined {
  if (typeof value === "string" && value.trim() && !isRedactedVoiceSecret(value)) {
    return value.trim();
  }
  return undefined;
}

function readOptionalRawString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export function normalizeAutoTtsMode(
  modeValue: unknown,
  autoTtsEnabled: boolean,
): VoiceAutoTtsMode {
  // Core contract (hermes_cli/config_defaults_voice.py & config_value_checks.py):
  // `voice.auto_tts` is the master boolean gate (default false), while `voice.auto_tts_mode`
  // is the sub-mode ("all" | "voice_only", default "all") applied only when `auto_tts` is true.
  if (!autoTtsEnabled) return "off";
  if (modeValue === "off") return "off";
  if (modeValue === "voice_only") return "voice_only";
  return "all";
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
  const liveProvider = readExplicitLiveProvider(config);
  const sttProvider = currentSttOrTtsProvider(config, "stt");
  const ttsProvider = currentSttOrTtsProvider(config, "tts");

  // P2-12: retain existing sub-configs across ALL known providers so switching
  // away and back does not discard previously configured provider parameters.
  const allMetas: VoiceProviderMeta[] = [
    ...Object.values(LIVE_PROVIDER_META),
    ...Object.values(STT_PROVIDER_META),
    ...Object.values(TTS_PROVIDER_META),
  ];
  const values: Record<string, string | boolean | number> = {};
  for (const meta of allMetas) {
    for (const key of meta.configKeys) {
      if (key in values) continue;
      const value = getVoiceConfigValue(config, key);
      if (typeof value === "boolean" || typeof value === "number") {
        values[key] = value;
      } else if (key === "voice.doubao_live.instructions") {
        if (typeof value === "string") values[key] = value;
      } else if (typeof value === "string" && !isRedactedVoiceSecret(value)) {
        if (value) values[key] = value;
      }
    }
  }
  // Ensure active provider keys always have an explicit entry for controlled inputs.
  const activeMetas = [
    ...(liveProvider ? [providerMeta("live", liveProvider)] : []),
    providerMeta("stt", sttProvider),
    providerMeta("tts", ttsProvider),
  ];
  for (const meta of activeMetas) {
    for (const key of meta.configKeys) {
      if (!(key in values)) values[key] = "";
    }
  }

  const rawAutoTts = normalizeBoolean(getVoiceConfigValue(config, "voice.auto_tts"), false);
  const rawAutoTtsMode = getVoiceConfigValue(config, "voice.auto_tts_mode");
  const normalizedAutoTtsMode = normalizeAutoTtsMode(rawAutoTtsMode, rawAutoTts);
  const effectiveAutoTts = normalizedAutoTtsMode !== "off";
  const autoTtsMode: VoiceAutoTtsMode | undefined =
    rawAutoTtsMode === "off" || rawAutoTtsMode === "voice_only" || rawAutoTtsMode === "all"
      ? normalizedAutoTtsMode
      : undefined;

  const doubaoLiveResourceId = readOptionalSafeString(getVoiceConfigValue(config, "voice.doubao_live.resource_id"));
  const doubaoLiveSpeaker = readOptionalSafeString(getVoiceConfigValue(config, "voice.doubao_live.speaker"));
  const doubaoLiveModel = readOptionalSafeString(getVoiceConfigValue(config, "voice.doubao_live.model"));
  // P1-7: instructions are non-secret user prompt text; never pass through REDACTED_MASK_RE.
  const doubaoLiveInstructions = readOptionalRawString(getVoiceConfigValue(config, "voice.doubao_live.instructions"));
  const doubaoSttResourceId = readOptionalSafeString(getVoiceConfigValue(config, "stt.doubao.resource_id"));
  const doubaoTtsResourceId = readOptionalSafeString(getVoiceConfigValue(config, "tts.doubao.resource_id"));
  const doubaoTtsSpeaker = readOptionalSafeString(getVoiceConfigValue(config, "tts.doubao.speaker"));
  const sttLanguage = readOptionalSafeString(
    getVoiceConfigValue(config, "stt.language") ?? getVoiceConfigValue(config, "stt.local.language"),
  );
  const unifiedDefault = sttProvider === DOUBAO_PROVIDER_ID && ttsProvider === DOUBAO_PROVIDER_ID;

  return {
    sttEnabled: normalizeBoolean(getVoiceConfigValue(config, "stt.enabled"), true),
    sttProvider,
    ttsProvider,
    autoTts: effectiveAutoTts,
    autoTtsMode,
    maxRecordingSeconds: normalizeNumber(getVoiceConfigValue(config, "voice.max_recording_seconds"), 120),
    values,
    sttApiKey: "",
    ttsApiKey: "",
    liveProvider,
    liveApiKey: "",
    // Volcengine .env credentials are never prefilled from config or redacted masks.
    doubaoApiKey: "",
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
    liveBargeIn: readOptionalBoolean(getVoiceConfigValue(config, "voice.barge_in")),
    liveGreeting: readOptionalBoolean(getVoiceConfigValue(config, "voice.greeting")),
    liveConciseReply: readOptionalBoolean(getVoiceConfigValue(config, "voice.concise_reply")),
    sttStreaming: readOptionalBoolean(getVoiceConfigValue(config, "stt.streaming")),
    sttLanguage,
    ttsSpeed: readOptionalNumber(getVoiceConfigValue(config, "tts.speed")),
  };
}

function shouldPersistValue(value: string | boolean | number | undefined): value is string | boolean | number {
  if (typeof value === "boolean" || typeof value === "number") return true;
  return typeof value === "string" && value.trim().length > 0 && !isRedactedVoiceSecret(value);
}

function hasDoubaoLiveEdits(current: Record<string, unknown>, draft: VoiceSettingsDraft): boolean {
  const curRes = readOptionalSafeString(getVoiceConfigValue(current, "voice.doubao_live.resource_id"));
  const curSpk = readOptionalSafeString(getVoiceConfigValue(current, "voice.doubao_live.speaker"));
  const curModel = readOptionalSafeString(getVoiceConfigValue(current, "voice.doubao_live.model"));
  const curInst = readOptionalRawString(getVoiceConfigValue(current, "voice.doubao_live.instructions"));
  return (
    (draft.doubaoLiveResourceId !== undefined && draft.doubaoLiveResourceId !== curRes) ||
    (draft.doubaoLiveSpeaker !== undefined && draft.doubaoLiveSpeaker !== curSpk) ||
    (draft.doubaoLiveModel !== undefined && draft.doubaoLiveModel !== curModel) ||
    (draft.doubaoLiveInstructions !== undefined && draft.doubaoLiveInstructions !== curInst)
  );
}

/**
 * P1-1: Sparse config patch for `usePatchConfig` (`PUT /api/config`).
 * Only emits voice-owned subtrees (`stt`, `tts`, `voice`), never echoes unrelated
 * root config keys, never fabricates `voice.voice_chat_mode` / `voice.doubao_live`
 * when untouched, and never overwrites independent `voice.streaming_stt`.
 */
export function buildVoiceSavePatch(
  current: Record<string, unknown>,
  draft: VoiceSettingsDraft,
  options?: BuildVoiceSaveOptions,
): Record<string, unknown> {
  const explicitCurrentLive = readExplicitLiveProvider(current);
  const liveProvider = draft.liveProvider ? normalizeLiveProviderId(draft.liveProvider) : undefined;
  const sttMeta = providerMeta("stt", draft.sttProvider);
  const ttsMeta = providerMeta("tts", draft.ttsProvider);
  const autoTtsMode = resolveDraftAutoTtsMode(draft);
  const effectiveAutoTts = autoTtsMode !== "off";

  const patches: Record<string, unknown>[] = [
    buildNestedConfigUpdate("stt.enabled", draft.sttEnabled),
    buildNestedConfigUpdate("stt.provider", draft.sttProvider),
    buildNestedConfigUpdate("tts.provider", draft.ttsProvider),
    buildNestedConfigUpdate("voice.auto_tts", effectiveAutoTts),
    buildNestedConfigUpdate("voice.max_recording_seconds", Math.max(1, Math.trunc(draft.maxRecordingSeconds || 120))),
  ];

  // Core validator (`config_value_checks.py`) accepts ONLY "all" | "voice_only" for
  // `voice.auto_tts_mode` and rejects "off". Never emit "off"; if an older desktop build
  // previously wrote "off", heal it back to "all" while keeping `voice.auto_tts: false`.
  if (autoTtsMode === "voice_only" || autoTtsMode === "all") {
    if (draft.autoTtsMode !== undefined) {
      patches.push(buildNestedConfigUpdate("voice.auto_tts_mode", autoTtsMode));
    }
  } else if (getVoiceConfigValue(current, "voice.auto_tts_mode") === "off") {
    patches.push(buildNestedConfigUpdate("voice.auto_tts_mode", "all"));
  }
  if (draft.sttStreaming !== undefined) {
    patches.push(buildNestedConfigUpdate("stt.streaming", draft.sttStreaming));
  }
  if (draft.sttLanguage && !isRedactedVoiceSecret(draft.sttLanguage)) {
    const lang = draft.sttLanguage.trim();
    patches.push(buildNestedConfigUpdate("stt.language", lang));
    if (draft.sttProvider === "local") {
      patches.push(buildNestedConfigUpdate("stt.local.language", lang));
    }
  }
  if (typeof draft.ttsSpeed === "number" && Number.isFinite(draft.ttsSpeed)) {
    patches.push(buildNestedConfigUpdate("tts.speed", draft.ttsSpeed));
  }

  const canWriteDoubaoLive =
    options?.supportsDoubaoLive !== false ||
    explicitCurrentLive === DOUBAO_LIVE_PROVIDER_ID ||
    Boolean(asRecord(getVoiceConfigValue(current, "voice.doubao_live")));

  const doubaoLiveEdited = hasDoubaoLiveEdits(current, draft);
  const effectiveLiveProvider =
    liveProvider ?? (canWriteDoubaoLive && doubaoLiveEdited ? DOUBAO_LIVE_PROVIDER_ID : undefined);

  if (effectiveLiveProvider !== undefined) {
    if (effectiveLiveProvider !== DOUBAO_LIVE_PROVIDER_ID || canWriteDoubaoLive) {
      patches.push(buildNestedConfigUpdate("voice.voice_chat_mode", effectiveLiveProvider));
    }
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

  // Only persist voice.doubao_live.* when Doubao Live is actively selected (and supported)
  // or the user explicitly edited a Doubao Live setting.
  const shouldWriteDoubaoLive =
    (effectiveLiveProvider === DOUBAO_LIVE_PROVIDER_ID && canWriteDoubaoLive) ||
    (canWriteDoubaoLive && doubaoLiveEdited);

  if (shouldWriteDoubaoLive) {
    const resId =
      draft.doubaoLiveResourceId?.trim() ||
      (effectiveLiveProvider === DOUBAO_LIVE_PROVIDER_ID ? DOUBAO_LIVE_DEFAULT_RESOURCE_ID : "");
    if (resId && !isRedactedVoiceSecret(resId)) {
      patches.push(buildNestedConfigUpdate("voice.doubao_live.resource_id", resId));
    }
    const speaker =
      draft.doubaoLiveSpeaker?.trim() ||
      (effectiveLiveProvider === DOUBAO_LIVE_PROVIDER_ID ? DOUBAO_LIVE_DEFAULT_SPEAKER : "");
    if (speaker && !isRedactedVoiceSecret(speaker)) {
      patches.push(buildNestedConfigUpdate("voice.doubao_live.speaker", speaker));
    }
    if (draft.doubaoLiveModel !== undefined && !isRedactedVoiceSecret(draft.doubaoLiveModel)) {
      const trimmedModel = draft.doubaoLiveModel.trim();
      if (trimmedModel) {
        patches.push(buildNestedConfigUpdate("voice.doubao_live.model", trimmedModel));
      }
    }
    // P1-7: instructions are non-secret user text; preserve ** and ... verbatim.
    if (draft.doubaoLiveInstructions !== undefined) {
      patches.push(buildNestedConfigUpdate("voice.doubao_live.instructions", draft.doubaoLiveInstructions));
    }
  }

  // Contract Section 1: stt.doubao.resource_id & tts.doubao.{resource_id, speaker}
  if (draft.sttProvider === DOUBAO_PROVIDER_ID) {
    const sttRes = sanitizeSecretInput(
      String(draft.doubaoSttResourceId || draft.values["stt.doubao.resource_id"] || DOUBAO_STT_DEFAULT_RESOURCE_ID),
    );
    if (sttRes) patches.push(buildNestedConfigUpdate("stt.doubao.resource_id", sttRes));
  }
  if (draft.ttsProvider === DOUBAO_PROVIDER_ID) {
    const ttsRes = sanitizeSecretInput(
      String(draft.doubaoTtsResourceId || draft.values["tts.doubao.resource_id"] || DOUBAO_TTS_DEFAULT_RESOURCE_ID),
    );
    const ttsSpeaker = sanitizeSecretInput(
      String(draft.doubaoTtsSpeaker || draft.values["tts.doubao.speaker"] || DOUBAO_TTS_DEFAULT_SPEAKER),
    );
    if (ttsRes) patches.push(buildNestedConfigUpdate("tts.doubao.resource_id", ttsRes));
    if (ttsSpeaker) patches.push(buildNestedConfigUpdate("tts.doubao.speaker", ttsSpeaker));
  }

  const handledKeys = new Set([
    "voice.doubao_live.resource_id",
    "voice.doubao_live.speaker",
    "voice.doubao_live.model",
    "voice.doubao_live.instructions",
    "stt.doubao.resource_id",
    "tts.doubao.resource_id",
    "tts.doubao.speaker",
    "stt.local.language",
  ]);
  const liveKeys = liveProvider ? providerMeta("live", liveProvider).configKeys : [];
  for (const key of [...liveKeys, ...sttMeta.configKeys, ...ttsMeta.configKeys]) {
    if (handledKeys.has(key)) continue;
    const value = draft.values[key];
    if (shouldPersistValue(value)) patches.push(buildNestedConfigUpdate(key, value));
  }

  return patches.reduce<Record<string, unknown>>(
    (next, patch) => mergeConfigUpdate(next, patch),
    {},
  );
}

export function buildVoiceSaveConfig(
  current: Record<string, unknown>,
  draft: VoiceSettingsDraft,
  options?: BuildVoiceSaveOptions,
): Record<string, unknown> {
  return mergeConfigUpdate(current, buildVoiceSavePatch(current, draft, options));
}

export function buildVoiceEnvUpdates(draft: VoiceSettingsDraft): VoiceEnvUpdate[] {
  const updates = new Map<string, string>();
  const liveProvider = draft.liveProvider ? normalizeLiveProviderId(draft.liveProvider) : undefined;
  const liveEnv = liveProvider ? voiceProviderEnvKey("live", liveProvider) : undefined;
  const sttEnv = voiceProviderEnvKey("stt", draft.sttProvider);
  const ttsEnv = voiceProviderEnvKey("tts", draft.ttsProvider);

  // Volcengine credentials: single VOLCENGINE_VOICE_API_KEY (recommended) + legacy App ID / Access Token.
  const doubaoApiKey = sanitizeSecretInput(draft.doubaoApiKey);
  const doubaoAppId = sanitizeSecretInput(draft.doubaoAppId);
  const doubaoToken = sanitizeSecretInput(draft.doubaoAccessToken);
  const liveKey = sanitizeSecretInput(draft.liveApiKey);
  const sttKey = sanitizeSecretInput(draft.sttApiKey);
  const ttsKey = sanitizeSecretInput(draft.ttsApiKey);

  if (doubaoApiKey) updates.set(VOLCENGINE_VOICE_API_KEY_ENV_KEY, doubaoApiKey);
  if (doubaoAppId) updates.set(VOLCENGINE_VOICE_APP_ID_ENV_KEY, doubaoAppId);
  if (doubaoToken) updates.set(VOLCENGINE_VOICE_ACCESS_TOKEN_ENV_KEY, doubaoToken);
  if (
    liveEnv &&
    liveKey &&
    liveEnv !== VOLCENGINE_VOICE_API_KEY_ENV_KEY &&
    liveEnv !== VOLCENGINE_VOICE_ACCESS_TOKEN_ENV_KEY
  ) {
    updates.set(liveEnv, liveKey);
  }
  if (sttEnv && sttKey && sttEnv !== VOLCENGINE_VOICE_API_KEY_ENV_KEY) updates.set(sttEnv, sttKey);
  if (ttsEnv && ttsKey && ttsEnv !== VOLCENGINE_VOICE_API_KEY_ENV_KEY) updates.set(ttsEnv, ttsKey);
  return Array.from(updates, ([key, value]) => ({ key, value }));
}

export function isDoubaoProviderId(provider: string | undefined | null): boolean {
  const normalized = provider?.trim().toLowerCase() ?? "";
  return (
    normalized === DOUBAO_PROVIDER_ID ||
    normalized === DOUBAO_LIVE_PROVIDER_ID ||
    normalized === "volcengine" ||
    normalized === "volcengine-live"
  );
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

export function doubaoApiKeyConfigured(envVars: Record<string, EnvVarInfo> | undefined): boolean {
  return envConfigured(envVars, VOLCENGINE_VOICE_API_KEY_ENV_KEY);
}

export function doubaoLegacyCredentialsConfigured(envVars: Record<string, EnvVarInfo> | undefined): boolean {
  return (
    envConfigured(envVars, VOLCENGINE_VOICE_APP_ID_ENV_KEY) &&
    envConfigured(envVars, VOLCENGINE_VOICE_ACCESS_TOKEN_ENV_KEY)
  );
}

export function doubaoAnyLegacyCredentialConfigured(envVars: Record<string, EnvVarInfo> | undefined): boolean {
  return (
    envConfigured(envVars, VOLCENGINE_VOICE_APP_ID_ENV_KEY) ||
    envConfigured(envVars, VOLCENGINE_VOICE_ACCESS_TOKEN_ENV_KEY)
  );
}

export function doubaoCredentialsConfigured(envVars: Record<string, EnvVarInfo> | undefined): boolean {
  return doubaoApiKeyConfigured(envVars) || doubaoLegacyCredentialsConfigured(envVars);
}

export function hasVoiceCredentialConfigured(
  envVars: Record<string, EnvVarInfo> | undefined,
  kind: VoiceConfigKind,
  provider: string,
): boolean {
  if (isDoubaoProviderId(provider)) return doubaoCredentialsConfigured(envVars);
  return envKeysConfigured(envVars, voiceProviderRequiredEnvKeys(kind, provider));
}
