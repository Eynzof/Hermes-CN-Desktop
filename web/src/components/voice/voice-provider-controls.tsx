import { ChatDeleteIcon } from "@hermes/icons";
import { LoadingIndicator, Select } from "@hermes/shared-ui";
import type {
  ConfigSchemaResponse,
  ElevenLabsVoicesResponse,
  EnvVarInfo,
} from "@hermes/protocol";
import type { VoiceLiveStatusResponse } from "@/lib/voice-live-protocol";
import { DOUBAO_KERNEL_UPGRADE_NOTICE } from "@/lib/voice";
import {
  AUTO_LIVE_PROVIDER_ID,
  CHAINED_LIVE_PROVIDER_ID,
  DOUBAO_STT_DEFAULT_RESOURCE_ID,
  DOUBAO_STT_RESOURCE_OPTIONS,
  DOUBAO_TTS_DEFAULT_RESOURCE_ID,
  DOUBAO_TTS_DEFAULT_SPEAKER,
  DOUBAO_TTS_RESOURCE_OPTIONS,
  DOUBAO_TTS_SPEAKER_OPTIONS,
  VOICE_FIELD_LABELS,
  VOICE_FIELD_PLACEHOLDERS,
  VOICE_SELECT_OPTIONS,
  VOLCENGINE_VOICE_API_KEY_ENV_KEY,
  doubaoApiKeyConfigured,
  doubaoCredentialsConfigured,
  doubaoLegacyCredentialsConfigured,
  envConfigured,
  envKeysConfigured,
  type VoiceConfigKind,
  type VoiceProviderMeta,
  type VoiceSettingsDraft,
} from "@/lib/voice-config";
import { VoiceBrandIcon } from "./voice-brand-icon";
import s from "@/routes/voice.module.css";

function fieldValue(draft: VoiceSettingsDraft, key: string): string | boolean | number {
  return draft.values[key] ?? "";
}

function fieldOptions(
  key: string,
  schema: ConfigSchemaResponse,
  elevenLabsVoices?: ElevenLabsVoicesResponse | null,
): string[] | undefined {
  if (key === "tts.elevenlabs.voice_id" && elevenLabsVoices?.available && elevenLabsVoices.voices.length > 0) {
    return elevenLabsVoices.voices.map((voice) => voice.voice_id);
  }
  const schemaOptions = schema.fields[key]?.options;
  if (key === "stt.doubao.resource_id" || key === "tts.doubao.resource_id") {
    const catalogOptions = VOICE_SELECT_OPTIONS[key] ?? [];
    if (schemaOptions && schemaOptions.length > 0) {
      return Array.from(new Set([...catalogOptions, ...schemaOptions]));
    }
    return catalogOptions;
  }
  if (schemaOptions && schemaOptions.length > 0) return schemaOptions;
  return VOICE_SELECT_OPTIONS[key];
}

function fieldOptionLabel(key: string, value: string, elevenLabsVoices?: ElevenLabsVoicesResponse | null): string {
  if (key === "tts.elevenlabs.voice_id" && elevenLabsVoices?.voices.length) {
    return elevenLabsVoices.voices.find((voice) => voice.voice_id === value)?.label ?? value;
  }
  if (key === "tts.doubao.speaker") {
    return DOUBAO_TTS_SPEAKER_OPTIONS.find((item) => item.value === value)?.label ?? value;
  }
  if (key === "tts.doubao.resource_id") {
    return DOUBAO_TTS_RESOURCE_OPTIONS.find((item) => item.value === value)?.label ?? value;
  }
  if (key === "stt.doubao.resource_id") {
    return DOUBAO_STT_RESOURCE_OPTIONS.find((item) => item.value === value)?.label ?? value;
  }
  if (key === "voice.gpt_live.auth") {
    if (value === "auto") return "自动（优先 ChatGPT 订阅，回退密钥）";
    if (value === "subscription") return "仅使用 ChatGPT 订阅";
    if (value === "api_key") return "仅使用 OpenAI API Key";
  }
  if (key === "voice.grok_live.auth") {
    if (value === "auto") return "自动（优先 SuperGrok 订阅，回退密钥）";
    if (value === "subscription") return "仅使用 SuperGrok 订阅";
    if (value === "api_key") return "仅使用 xAI API Key";
  }
  if (key === "voice.gemini_live.turn_detection") {
    if (value === "patient") return "宽松（允许较长停顿）";
    if (value === "balanced") return "均衡（默认）";
    if (value === "snappy") return "灵敏（快速响应）";
  }
  return value;
}

export function VoiceEnvBadge({
  envVars,
  envKey,
  requiredEnvKeys,
  acceptedEnvKeys,
  engineAvailable,
  compact = false,
  localFreeLabel,
  neutralLabel,
  kernelUnsupported = false,
}: {
  envVars?: Record<string, EnvVarInfo>;
  envKey?: string;
  requiredEnvKeys?: readonly string[];
  acceptedEnvKeys?: readonly string[];
  engineAvailable?: boolean;
  compact?: boolean;
  localFreeLabel?: string;
  neutralLabel?: string;
  kernelUnsupported?: boolean;
}) {
  const keys = requiredEnvKeys && requiredEnvKeys.length > 0
    ? requiredEnvKeys
    : envKey
      ? [envKey]
      : [];
  const accepted = acceptedEnvKeys && acceptedEnvKeys.length > 0 ? acceptedEnvKeys : keys;
  const isDoubaoKeys = keys.includes(VOLCENGINE_VOICE_API_KEY_ENV_KEY);
  const configured = isDoubaoKeys
    ? doubaoCredentialsConfigured(envVars)
    : acceptedEnvKeys && acceptedEnvKeys.length > 0
      ? acceptedEnvKeys.some((key) => Boolean(envVars?.[key]?.is_set)) || engineAvailable === true
      : keys.length > 0
        ? envKeysConfigured(envVars, keys) || engineAvailable === true
        : true;

  if (kernelUnsupported) {
    return (
      <span className={s.badge} data-tone="info" title={DOUBAO_KERNEL_UPGRADE_NOTICE}>
        {compact ? "待升级" : "需升级内核"}
      </span>
    );
  }
  if (neutralLabel) {
    return <span className={s.badge}>{neutralLabel}</span>;
  }
  if (keys.length === 0) {
    return (
      <span className={s.badge} data-tone="ok">
        {localFreeLabel ?? (compact ? "免密钥" : "无需密钥")}
      </span>
    );
  }
  const matchedAccepted = accepted.filter((key) => Boolean(envVars?.[key]?.is_set));
  const fullLabel = isDoubaoKeys
    ? doubaoApiKeyConfigured(envVars)
      ? `${VOLCENGINE_VOICE_API_KEY_ENV_KEY} 已配置`
      : doubaoLegacyCredentialsConfigured(envVars)
        ? "旧版 App ID / Access Token 已配置"
        : "需要配置新版 API Key（或旧版 App ID + Access Token）"
    : configured
      ? matchedAccepted.length > 0
        ? `${matchedAccepted.join(" / ")} 已配置`
        : "账号订阅或凭据已就绪"
      : `需要 ${accepted.join(" 或 ")}`;
  const label = compact ? (configured ? "已配置" : "需密钥") : configured ? "密钥已配置" : "需要配置密钥";
  return (
    <span className={s.badge} data-tone={configured ? "ok" : "warn"} title={fullLabel}>
      {label}
    </span>
  );
}

export function VoiceProviderPicker({
  kind,
  value,
  providers,
  envVars,
  voiceLiveStatus,
  disabled = false,
  onChange,
}: {
  kind: VoiceConfigKind;
  value: string;
  providers: VoiceProviderMeta[];
  envVars?: Record<string, EnvVarInfo>;
  voiceLiveStatus?: VoiceLiveStatusResponse | null;
  disabled?: boolean;
  onChange?: (provider: string) => void;
}) {
  return (
    <div className={s.providerGrid} data-kind={kind} data-testid={`voice-provider-grid-${kind}`}>
      {providers.map((provider) => (
        <button
          key={provider.id}
          type="button"
          className={s.providerCard}
          data-active={provider.id === value ? "true" : undefined}
          data-unsupported={provider.unsupported ? "true" : undefined}
          disabled={disabled}
          onClick={() => onChange?.(provider.id)}
        >
          <span className={s.providerName}>
            <span className={s.providerBrand}>
              <VoiceBrandIcon providerId={provider.id} size={20} />
              <span>{provider.label}</span>
            </span>
            <VoiceEnvBadge
              envVars={envVars}
              envKey={provider.envKey}
              requiredEnvKeys={provider.requiredEnvKeys}
              acceptedEnvKeys={provider.acceptedEnvKeys}
              engineAvailable={
                kind === "live" && voiceLiveStatus?.supported
                  ? voiceLiveStatus.engines[provider.id]?.available
                  : undefined
              }
              compact
              neutralLabel={provider.id === AUTO_LIVE_PROVIDER_ID ? "自动路由" : undefined}
              localFreeLabel={provider.id === CHAINED_LIVE_PROVIDER_ID ? "免额外密钥" : undefined}
              kernelUnsupported={provider.kernelUnsupported}
            />
          </span>
          <p>{provider.description}</p>
          {provider.badgeText ? (
            <div className={s.providerTags}>
              <span className={s.badge} data-tone="info">{provider.badgeText}</span>
            </div>
          ) : null}
        </button>
      ))}
    </div>
  );
}

export function VoiceProviderFields({
  provider,
  draft,
  schema,
  elevenLabsVoices,
  disabled = false,
  excludeKeys,
  onDraftChange,
}: {
  provider?: VoiceProviderMeta;
  draft: VoiceSettingsDraft;
  schema: ConfigSchemaResponse;
  elevenLabsVoices?: ElevenLabsVoicesResponse | null;
  disabled?: boolean;
  excludeKeys?: ReadonlySet<string>;
  onDraftChange?: (draft: VoiceSettingsDraft) => void;
}) {
  const keys = (provider?.configKeys ?? []).filter((key) => !excludeKeys?.has(key));
  if (keys.length === 0) return null;

  const updateValue = (key: string, value: string | boolean | number) => {
    if (disabled) return;
    const extra: Partial<VoiceSettingsDraft> =
      key === "tts.doubao.speaker" && typeof value === "string"
        ? { doubaoTtsSpeaker: value }
        : key === "tts.doubao.resource_id" && typeof value === "string"
          ? { doubaoTtsResourceId: value }
          : key === "stt.doubao.resource_id" && typeof value === "string"
            ? { doubaoSttResourceId: value }
            : {};
    onDraftChange?.({
      ...draft,
      ...extra,
      values: { ...draft.values, [key]: value },
    });
  };

  return (
    <div className={s.formGrid}>
      {keys.map((key) => {
        const field = schema.fields[key];
        const value =
          key === "tts.doubao.speaker"
            ? String(draft.doubaoTtsSpeaker || fieldValue(draft, key) || DOUBAO_TTS_DEFAULT_SPEAKER)
            : key === "tts.doubao.resource_id"
              ? String(draft.doubaoTtsResourceId || fieldValue(draft, key) || DOUBAO_TTS_DEFAULT_RESOURCE_ID)
              : key === "stt.doubao.resource_id"
                ? String(draft.doubaoSttResourceId || fieldValue(draft, key) || DOUBAO_STT_DEFAULT_RESOURCE_ID)
                : fieldValue(draft, key);
        const options = fieldOptions(key, schema, elevenLabsVoices);
        const strValue = String(value ?? "");
        const hasCustomOption = Boolean(options && strValue && !options.includes(strValue));
        const label = VOICE_FIELD_LABELS[key] ?? key;
        if (field?.type === "boolean") {
          return (
            <div key={key} className={s.switchRow}>
              <span className={s.switchText}>
                <strong>{label}</strong>
              </span>
              <button
                type="button"
                className={s.toggle}
                data-on={Boolean(value) ? "true" : undefined}
                aria-label={label}
                disabled={disabled}
                onClick={() => updateValue(key, !Boolean(value))}
              />
            </div>
          );
        }
        return (
          <div key={key} className={s.field}>
            <label htmlFor={`voice-field-${key}`}>{label}</label>
            {options ? (
              <Select
                id={`voice-field-${key}`}
                className={s.select}
                value={strValue}
                disabled={disabled}
                onChange={(event) => updateValue(key, event.target.value)}
              >
                <option value="">使用默认值</option>
                {hasCustomOption ? (
                  <option value={strValue}>
                    {fieldOptionLabel(key, strValue, elevenLabsVoices)}
                  </option>
                ) : null}
                {options.map((option) => (
                  <option key={option} value={option}>
                    {fieldOptionLabel(key, option, elevenLabsVoices)}
                  </option>
                ))}
              </Select>
            ) : (
              <input
                id={`voice-field-${key}`}
                className={s.input}
                value={String(value ?? "")}
                disabled={disabled}
                placeholder={VOICE_FIELD_PLACEHOLDERS[key] ?? "使用默认值"}
                onChange={(event) => {
                  const nextValue = field?.type === "number" && event.target.value.trim()
                    ? Number(event.target.value)
                    : event.target.value;
                  updateValue(key, nextValue);
                }}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}

export function VoiceApiKeyField({
  kind,
  inputId,
  envKey,
  value,
  configured,
  fallbackConfigured = false,
  busy,
  clearing,
  onChange,
  onClear,
}: {
  kind: VoiceConfigKind;
  inputId: string;
  envKey: string;
  value: string;
  configured: boolean;
  fallbackConfigured?: boolean;
  busy: boolean;
  clearing: boolean;
  onChange: (next: string) => void;
  onClear?: () => void;
}) {
  return (
    <div className={s.field}>
      <label htmlFor={inputId}>API Key</label>
      <div className={s.keyInputRow}>
        <input
          id={inputId}
          className={s.input}
          type="password"
          value={value}
          disabled={busy || clearing}
          placeholder={
            configured
              ? "已配置密钥，留空保持不变"
              : fallbackConfigured
                ? "当前档案已有可用凭据，留空将自动复用"
                : "请输入 API Key"
          }
          autoComplete="off"
          onChange={(event) => onChange(event.target.value)}
        />
        {configured ? (
          <button
            type="button"
            className={s.dangerButton}
            data-testid={`voice-clear-${kind}-key`}
            title={`清除 ${envKey}`}
            disabled={busy || clearing}
            onClick={onClear}
          >
            {clearing ? <LoadingIndicator size="sm" /> : <ChatDeleteIcon size={12} aria-hidden="true" />}
            {clearing ? "清除中…" : "清除密钥"}
          </button>
        ) : null}
      </div>
    </div>
  );
}

export { envConfigured };
