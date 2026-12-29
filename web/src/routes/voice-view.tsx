import {
  AiVoiceIcon,
  ChatDeleteIcon,
  ChatPlayIcon,
  ChatSaveIcon,
  ChatSpeakerIcon,
  SysKeyIcon,
  SysSuccessIcon,
} from "@hermes/icons";
import { LoadingIndicator, Select } from "@hermes/shared-ui";
import type {
  ConfigSchemaResponse,
  ElevenLabsVoicesResponse,
  EnvVarInfo,
  RemotePlacementPreset,
} from "@hermes/protocol";
import { MicrophonePermissionRecovery } from "@/components/microphone-permission-recovery";
import { PlacementSlot } from "@/components/remote-config/placement-slot";
import { SAVED_MICROPHONE_BLOCK } from "@/lib/microphone-permission";
import {
  VOICE_FIELD_LABELS,
  VOICE_FIELD_PLACEHOLDERS,
  VOICE_SELECT_OPTIONS,
  envConfigured,
  voiceProviderEnvKey,
  type VoiceProviderMeta,
  type VoiceSettingsDraft,
} from "@/lib/voice-config";
import { CapabilityBrandIcon, resolveCapabilityBrand } from "@/components/settings/capability-brand-icon";
import s from "./voice.module.css";

export type FeedbackTone = "info" | "ok" | "error";

export interface VoiceFeedback {
  tone: FeedbackTone;
  message: string;
}

export interface VoiceSettingsViewProps {
  draft: VoiceSettingsDraft;
  schema: ConfigSchemaResponse;
  envVars?: Record<string, EnvVarInfo>;
  sttProviders: VoiceProviderMeta[];
  ttsProviders: VoiceProviderMeta[];
  elevenLabsVoices?: ElevenLabsVoicesResponse | null;
  saving?: boolean;
  clearingEnvKey?: string | null;
  sttTesting?: boolean;
  ttsTesting?: boolean;
  feedback?: VoiceFeedback | null;
  ttsSampleText?: string;
  onDraftChange?: (draft: VoiceSettingsDraft) => void;
  onSave?: () => void;
  onClearEnvKey?: (kind: "stt" | "tts", envKey: string) => void;
  onTestStt?: () => void;
  onPermissionCleared?: () => void;
  onTestTts?: () => void;
  onTtsSampleTextChange?: (value: string) => void;
}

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
  // Schema-first: the backend CONFIG_SCHEMA is the source of truth for
  // select options. Fall back to the hardcoded snapshot only when the
  // schema declares no options (older backends / free-form fields).
  const schemaOptions = schema.fields[key]?.options;
  if (schemaOptions && schemaOptions.length > 0) return schemaOptions;
  return VOICE_SELECT_OPTIONS[key];
}

function fieldOptionLabel(key: string, value: string, elevenLabsVoices?: ElevenLabsVoicesResponse | null): string {
  if (key === "tts.elevenlabs.voice_id" && elevenLabsVoices?.voices.length) {
    return elevenLabsVoices.voices.find((voice) => voice.voice_id === value)?.label ?? value;
  }
  return value;
}

function selectedProvider(providers: VoiceProviderMeta[], id: string): VoiceProviderMeta | undefined {
  return providers.find((provider) => provider.id === id);
}

function EnvBadge({
  envVars,
  envKey,
  compact = false,
}: {
  envVars?: Record<string, EnvVarInfo>;
  envKey?: string;
  compact?: boolean;
}) {
  if (!envKey) return <span className={s.badge} data-tone="ok">{compact ? "免Key" : "无需密钥"}</span>;
  const configured = envConfigured(envVars, envKey);
  const fullLabel = configured ? `${envKey} 已配置` : `需要 ${envKey}`;
  const label = compact ? (configured ? "已配置" : "需Key") : fullLabel;
  return <span className={s.badge} data-tone={configured ? "ok" : "warn"} title={fullLabel}>{label}</span>;
}

function ProviderPicker({
  kind,
  value,
  providers,
  envVars,
  disabled = false,
  onChange,
}: {
  kind: "stt" | "tts";
  value: string;
  providers: VoiceProviderMeta[];
  envVars?: Record<string, EnvVarInfo>;
  disabled?: boolean;
  onChange?: (provider: string) => void;
}) {
  return (
    <div className={s.providerGrid} data-kind={kind}>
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
              <CapabilityBrandIcon
                brand={resolveCapabilityBrand(provider.id, false, "voice")}
                fallback="voice"
                size={20}
              />
              <span>{provider.label}</span>
            </span>
            <EnvBadge envVars={envVars} envKey={provider.envKey} compact />
          </span>
          <p>{provider.description}</p>
        </button>
      ))}
    </div>
  );
}

function ProviderFields({
  provider,
  draft,
  schema,
  elevenLabsVoices,
  disabled = false,
  onDraftChange,
}: {
  provider?: VoiceProviderMeta;
  draft: VoiceSettingsDraft;
  schema: ConfigSchemaResponse;
  elevenLabsVoices?: ElevenLabsVoicesResponse | null;
  disabled?: boolean;
  onDraftChange?: (draft: VoiceSettingsDraft) => void;
}) {
  if (!provider || provider.configKeys.length === 0) return null;

  const updateValue = (key: string, value: string | boolean | number) => {
    if (disabled) return;
    onDraftChange?.({
      ...draft,
      values: { ...draft.values, [key]: value },
    });
  };

  return (
    <div className={s.formGrid}>
      {provider.configKeys.map((key) => {
        const field = schema.fields[key];
        const value = fieldValue(draft, key);
        const options = fieldOptions(key, schema, elevenLabsVoices);
        const label = VOICE_FIELD_LABELS[key] ?? key;
        if (field?.type === "boolean") {
          return (
            <div key={key} className={s.switchRow}>
              <span className={s.switchText}>
                <strong>{label}</strong>
                <span>{key}</span>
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
                value={String(value ?? "")}
                disabled={disabled}
                onChange={(event) => updateValue(key, event.target.value)}
              >
                <option value="">使用默认值</option>
                {options.map((option) => (
                  <option key={option} value={option}>{fieldOptionLabel(key, option, elevenLabsVoices)}</option>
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
            <span className={s.fieldHint}>{key}</span>
          </div>
        );
      })}
    </div>
  );
}

function VoiceApiKeyField({
  kind,
  inputId,
  envKey,
  value,
  configured,
  busy,
  clearing,
  onChange,
  onClear,
}: {
  kind: "stt" | "tts";
  inputId: string;
  envKey: string;
  value: string;
  configured: boolean;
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
          placeholder={configured ? `已配置 ${envKey}，留空则不变` : `填写 ${envKey}`}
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
      <span className={s.fieldHint}><SysKeyIcon size={12} /> {envKey}</span>
    </div>
  );
}

export function VoiceSettingsView({
  draft,
  schema,
  envVars,
  sttProviders,
  ttsProviders,
  elevenLabsVoices,
  saving = false,
  clearingEnvKey = null,
  sttTesting = false,
  ttsTesting = false,
  feedback = null,
  ttsSampleText = "你好，我是 Hermes。听到这段话，说明语音朗读已经配置好了。",
  onDraftChange,
  onSave,
  onClearEnvKey,
  onTestStt,
  onPermissionCleared,
  onTestTts,
  onTtsSampleTextChange,
}: VoiceSettingsViewProps) {
  const sttProvider = selectedProvider(sttProviders, draft.sttProvider);
  const ttsProvider = selectedProvider(ttsProviders, draft.ttsProvider);
  const sttEnvKey = voiceProviderEnvKey("stt", draft.sttProvider);
  const ttsEnvKey = voiceProviderEnvKey("tts", draft.ttsProvider);
  const isClearing = Boolean(clearingEnvKey);
  const sttConfigured = Boolean(sttEnvKey && envConfigured(envVars, sttEnvKey));
  const ttsConfigured = Boolean(ttsEnvKey && envConfigured(envVars, ttsEnvKey));

  const focusInputById = (inputId: string) => {
    if (typeof window === "undefined" || typeof document === "undefined") return;
    const focus = () => {
      const el = document.getElementById(inputId);
      if (el instanceof HTMLElement) el.focus();
    };
    if (typeof window.requestAnimationFrame === "function") {
      window.requestAnimationFrame(focus);
    } else {
      window.setTimeout(focus, 0);
    }
  };

  // Safety boundary: `apply_preset` ONLY mutates form draft state and focuses
  // the API Key input. It NEVER calls `onSave` / `PUT /api/config` or writes `.env`.
  const handleApplyVoicePreset = (preset: RemotePlacementPreset) => {
    if (isClearing || !onDraftChange) return;
    if (preset.kind === "voice_stt") {
      if (!sttProviders.some((p) => p.id === preset.provider)) return;
      const nextEnv = voiceProviderEnvKey("stt", preset.provider);
      const nextValues = { ...draft.values };
      if (preset.fields) {
        for (const [key, value] of Object.entries(preset.fields)) {
          if (key.startsWith("stt.")) {
            nextValues[key] = value;
          }
        }
      }
      onDraftChange({
        ...draft,
        sttProvider: preset.provider,
        ...(nextEnv !== sttEnvKey ? { sttApiKey: "" } : {}),
        values: nextValues,
      });
      focusInputById("voice-stt-api-key");
      return;
    }
    if (preset.kind === "voice_tts") {
      if (!ttsProviders.some((p) => p.id === preset.provider)) return;
      const nextEnv = voiceProviderEnvKey("tts", preset.provider);
      const nextValues = { ...draft.values };
      if (preset.fields) {
        for (const [key, value] of Object.entries(preset.fields)) {
          if (key.startsWith("tts.")) {
            nextValues[key] = value;
          }
        }
      }
      onDraftChange({
        ...draft,
        ttsProvider: preset.provider,
        ...(nextEnv !== ttsEnvKey ? { ttsApiKey: "" } : {}),
        values: nextValues,
      });
      focusInputById("voice-tts-api-key");
    }
  };

  return (
    <div className={s.page}>
      <section className={s.hero}>
        <div>
          <h2>语音设置</h2>
          <p>设置输入框的语音输入和回复朗读。API Key 保存在当前档案的 .env，其他设置保存在 config.yaml。</p>
        </div>
        <div className={s.heroActions}>
          <button type="button" className={s.primaryButton} onClick={onSave} disabled={saving || isClearing}>
            {saving ? <LoadingIndicator size="sm" /> : <ChatSaveIcon size={16} />}
            保存配置
          </button>
        </div>
      </section>

      <div className={s.grid}>
        <section className={s.card}>
          <div className={s.cardHead}>
            <div>
              <div className={s.cardTitle}>
                <AiVoiceIcon size={16} />
                <h3>语音识别（STT）</h3>
              </div>
              <p className={s.cardDesc}>选择把语音转成文字的服务商，输入框的麦克风按钮会用这里的设置。</p>
            </div>
            <EnvBadge envVars={envVars} envKey={sttEnvKey} />
          </div>

          <ProviderPicker
            kind="stt"
            value={draft.sttProvider}
            providers={sttProviders}
            envVars={envVars}
            disabled={isClearing}
            onChange={(provider) => {
              if (isClearing) return;
              const nextEnv = voiceProviderEnvKey("stt", provider);
              onDraftChange?.({
                ...draft,
                sttProvider: provider,
                ...(nextEnv !== sttEnvKey ? { sttApiKey: "" } : {}),
              });
            }}
          />

          <PlacementSlot
            slot="voice.stt"
            configured={sttConfigured}
            onApplyPreset={handleApplyVoicePreset}
          />

          {sttEnvKey ? (
            <VoiceApiKeyField
              kind="stt"
              inputId="voice-stt-api-key"
              envKey={sttEnvKey}
              value={draft.sttApiKey}
              configured={envConfigured(envVars, sttEnvKey)}
              busy={saving || isClearing}
              clearing={clearingEnvKey === sttEnvKey}
              onChange={(next) => onDraftChange?.({ ...draft, sttApiKey: next })}
              onClear={() => onClearEnvKey?.("stt", sttEnvKey)}
            />
          ) : null}

          <ProviderFields
            provider={sttProvider}
            draft={draft}
            schema={schema}
            disabled={isClearing}
            onDraftChange={onDraftChange}
          />

          <div className={s.cardActions}>
            <button type="button" className={s.button} onClick={onTestStt} disabled={sttTesting || isClearing || !draft.sttEnabled}>
              {sttTesting ? <LoadingIndicator size="sm" /> : <AiVoiceIcon size={16} />}
              {sttTesting ? "正在录音…" : "测试识别"}
            </button>
            <MicrophonePermissionRecovery className={s.button} refreshOnDenial={feedback?.message === SAVED_MICROPHONE_BLOCK} onCleared={onPermissionCleared} />
          </div>
        </section>

        <section className={s.card}>
          <div className={s.cardHead}>
            <div>
              <div className={s.cardTitle}>
                <ChatSpeakerIcon size={16} />
                <h3>回复朗读（TTS）</h3>
              </div>
              <p className={s.cardDesc}>选择朗读回复的服务商，消息下方的“朗读”按钮会用这里的设置。</p>
            </div>
            <EnvBadge envVars={envVars} envKey={ttsEnvKey} />
          </div>

          <ProviderPicker
            kind="tts"
            value={draft.ttsProvider}
            providers={ttsProviders}
            envVars={envVars}
            disabled={isClearing}
            onChange={(provider) => {
              if (isClearing) return;
              const nextEnv = voiceProviderEnvKey("tts", provider);
              onDraftChange?.({
                ...draft,
                ttsProvider: provider,
                ...(nextEnv !== ttsEnvKey ? { ttsApiKey: "" } : {}),
              });
            }}
          />

          <PlacementSlot
            slot="voice.tts"
            configured={ttsConfigured}
            onApplyPreset={handleApplyVoicePreset}
          />

          {ttsEnvKey ? (
            <VoiceApiKeyField
              kind="tts"
              inputId="voice-tts-api-key"
              envKey={ttsEnvKey}
              value={draft.ttsApiKey}
              configured={envConfigured(envVars, ttsEnvKey)}
              busy={saving || isClearing}
              clearing={clearingEnvKey === ttsEnvKey}
              onChange={(next) => onDraftChange?.({ ...draft, ttsApiKey: next })}
              onClear={() => onClearEnvKey?.("tts", ttsEnvKey)}
            />
          ) : null}

          <ProviderFields
            provider={ttsProvider}
            draft={draft}
            schema={schema}
            elevenLabsVoices={elevenLabsVoices}
            disabled={isClearing}
            onDraftChange={onDraftChange}
          />

          {ttsProvider?.notice ? (
            <p className={s.providerNotice}>{ttsProvider.notice}</p>
          ) : null}

          <div className={s.field}>
            <label htmlFor="voice-tts-sample">试听文本</label>
            <textarea
              id="voice-tts-sample"
              className={s.textarea}
              value={ttsSampleText}
              onChange={(event) => onTtsSampleTextChange?.(event.target.value)}
            />
          </div>
          <div className={s.cardActions}>
            <button type="button" className={s.button} onClick={onTestTts} disabled={ttsTesting || isClearing}>
              {ttsTesting ? <LoadingIndicator size="sm" /> : <ChatPlayIcon size={16} />}
              {ttsTesting ? "正在朗读…" : "试听"}
            </button>
          </div>
        </section>

        <section className={s.card} data-wide="true">
          <div className={s.cardHead}>
            <div>
              <div className={s.cardTitle}>
                <SysSuccessIcon size={16} />
                <h3>体验设置</h3>
              </div>
              <p className={s.cardDesc}>调整录音方式，以及是否自动朗读新回复。</p>
            </div>
          </div>

          <div className={s.switchRow}>
            <span className={s.switchText}>
              <strong>启用语音识别</strong>
              <span>关闭后，输入框的麦克风按钮将不可用。</span>
            </span>
            <button
              type="button"
              className={s.toggle}
              data-on={draft.sttEnabled ? "true" : undefined}
              aria-label="启用语音识别"
              disabled={isClearing}
              onClick={() => onDraftChange?.({ ...draft, sttEnabled: !draft.sttEnabled })}
            />
          </div>
          <div className={s.switchRow}>
            <span className={s.switchText}>
              <strong>自动朗读回复</strong>
              <span>只朗读新的回复，不会朗读历史消息。</span>
            </span>
            <button
              type="button"
              className={s.toggle}
              data-on={draft.autoTts ? "true" : undefined}
              aria-label="自动朗读回复"
              disabled={isClearing}
              onClick={() => onDraftChange?.({ ...draft, autoTts: !draft.autoTts })}
            />
          </div>
          <div className={s.switchRow}>
            <span className={s.switchText}>
              <strong>最长录音时长</strong>
              <span>录满后自动停止并开始识别。</span>
            </span>
            <input
              className={s.input}
              type="number"
              min={1}
              max={600}
              value={draft.maxRecordingSeconds}
              disabled={isClearing}
              onChange={(event) => onDraftChange?.({ ...draft, maxRecordingSeconds: Number(event.target.value) })}
              aria-label="最长录音时长"
              style={{ width: 120 }}
            />
          </div>
        </section>
      </div>

      {feedback ? (
        <div className={s.feedback} data-tone={feedback.tone === "info" ? undefined : feedback.tone}>
          {feedback.message}
        </div>
      ) : null}
    </div>
  );
}
