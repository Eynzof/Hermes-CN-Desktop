import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useStore } from "jotai";
import { useQuery } from "@tanstack/react-query";
import {
  AiVoiceIcon,
  ChatPlayIcon,
  ChatSaveIcon,
  ChatSpeakerIcon,
  SysKeyIcon,
  SysSuccessIcon,
} from "@hermes/icons";
import { Alert, Button, LoadingIndicator, LoadingState, Select } from "@hermes/shared-ui";
import type { ConfigSchemaResponse, ElevenLabsVoicesResponse, EnvVarInfo } from "@hermes/protocol";
import { useConfig, useConfigSchema, useSaveConfig } from "@/hooks/use-config";
import { useEnvVars, useSetEnv } from "@/hooks/use-env";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { useMicRecorder } from "@/hooks/use-mic-recorder";
import { MicrophonePermissionRecovery } from "@/components/microphone-permission-recovery";
import { SAVED_MICROPHONE_BLOCK } from "@/lib/microphone-permission";
import {
  getProfileSwitchGeneration,
  isCurrentProfileGeneration,
  useProfileSwitchGeneration,
} from "@/lib/session-profile";
import { activeProfileAtom } from "@/stores/ui";
import {
  getElevenLabsVoices,
  speakText,
  transcribeAudioBlob,
  voiceErrorMessage,
} from "@/lib/voice";
import {
  VOICE_FIELD_LABELS,
  VOICE_FIELD_PLACEHOLDERS,
  VOICE_SELECT_OPTIONS,
  buildVoiceEnvUpdates,
  buildVoiceSaveConfig,
  envConfigured,
  getVoiceConfigValue,
  voiceProviderEnvKey,
  voiceProviderOptions,
  voiceSettingsDraftFromConfig,
  type VoiceProviderMeta,
  type VoiceSettingsDraft,
} from "@/lib/voice-config";
import { MediaHubTabs } from "@/components/app-shell/config-hub-tabs";
import { CapabilityBrandIcon, resolveCapabilityBrand } from "@/components/settings/capability-brand-icon";
import { SectionShell } from "./section-shell";
import s from "./voice.module.css";

type FeedbackTone = "info" | "ok" | "error";

interface Feedback {
  tone: FeedbackTone;
  message: string;
}

interface VoiceSettingsViewProps {
  draft: VoiceSettingsDraft;
  schema: ConfigSchemaResponse;
  envVars?: Record<string, EnvVarInfo>;
  sttProviders: VoiceProviderMeta[];
  ttsProviders: VoiceProviderMeta[];
  elevenLabsVoices?: ElevenLabsVoicesResponse | null;
  saving?: boolean;
  sttTesting?: boolean;
  ttsTesting?: boolean;
  feedback?: Feedback | null;
  ttsSampleText?: string;
  onDraftChange?: (draft: VoiceSettingsDraft) => void;
  onSave?: () => void;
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
  onChange,
}: {
  kind: "stt" | "tts";
  value: string;
  providers: VoiceProviderMeta[];
  envVars?: Record<string, EnvVarInfo>;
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
  onDraftChange,
}: {
  provider?: VoiceProviderMeta;
  draft: VoiceSettingsDraft;
  schema: ConfigSchemaResponse;
  elevenLabsVoices?: ElevenLabsVoicesResponse | null;
  onDraftChange?: (draft: VoiceSettingsDraft) => void;
}) {
  if (!provider || provider.configKeys.length === 0) return null;

  const updateValue = (key: string, value: string | boolean | number) => {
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

export function VoiceSettingsView({
  draft,
  schema,
  envVars,
  sttProviders,
  ttsProviders,
  elevenLabsVoices,
  saving = false,
  sttTesting = false,
  ttsTesting = false,
  feedback = null,
  ttsSampleText = "你好，我是 Hermes。听到这段话，说明语音朗读已经配置好了。",
  onDraftChange,
  onSave,
  onTestStt,
  onPermissionCleared,
  onTestTts,
  onTtsSampleTextChange,
}: VoiceSettingsViewProps) {
  const sttProvider = selectedProvider(sttProviders, draft.sttProvider);
  const ttsProvider = selectedProvider(ttsProviders, draft.ttsProvider);
  const sttEnvKey = voiceProviderEnvKey("stt", draft.sttProvider);
  const ttsEnvKey = voiceProviderEnvKey("tts", draft.ttsProvider);

  return (
    <div className={s.page}>
      <section className={s.hero}>
        <div>
          <h2>语音设置</h2>
          <p>设置输入框的语音输入和回复朗读。API Key 保存在当前档案的 .env，其他设置保存在 config.yaml。</p>
        </div>
        <div className={s.heroActions}>
          <button type="button" className={s.primaryButton} onClick={onSave} disabled={saving}>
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
            onChange={(provider) => onDraftChange?.({ ...draft, sttProvider: provider })}
          />

          {sttEnvKey ? (
            <div className={s.field}>
              <label htmlFor="voice-stt-api-key">API Key</label>
              <input
                id="voice-stt-api-key"
                className={s.input}
                type="password"
                value={draft.sttApiKey}
                placeholder={envConfigured(envVars, sttEnvKey) ? `已配置 ${sttEnvKey}，留空则不变` : `填写 ${sttEnvKey}`}
                onChange={(event) => onDraftChange?.({ ...draft, sttApiKey: event.target.value })}
              />
              <span className={s.fieldHint}><SysKeyIcon size={12} /> {sttEnvKey}</span>
            </div>
          ) : null}

          <ProviderFields
            provider={sttProvider}
            draft={draft}
            schema={schema}
            onDraftChange={onDraftChange}
          />

          <div className={s.cardActions}>
            <button type="button" className={s.button} onClick={onTestStt} disabled={sttTesting || !draft.sttEnabled}>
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
            onChange={(provider) => onDraftChange?.({ ...draft, ttsProvider: provider })}
          />

          {ttsEnvKey ? (
            <div className={s.field}>
              <label htmlFor="voice-tts-api-key">API Key</label>
              <input
                id="voice-tts-api-key"
                className={s.input}
                type="password"
                value={draft.ttsApiKey}
                placeholder={envConfigured(envVars, ttsEnvKey) ? `已配置 ${ttsEnvKey}，留空则不变` : `填写 ${ttsEnvKey}`}
                onChange={(event) => onDraftChange?.({ ...draft, ttsApiKey: event.target.value })}
              />
              <span className={s.fieldHint}><SysKeyIcon size={12} /> {ttsEnvKey}</span>
            </div>
          ) : null}

          <ProviderFields
            provider={ttsProvider}
            draft={draft}
            schema={schema}
            elevenLabsVoices={elevenLabsVoices}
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
            <button type="button" className={s.button} onClick={onTestTts} disabled={ttsTesting}>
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

function isVoiceDraftDirty(draft: VoiceSettingsDraft, baseline: VoiceSettingsDraft): boolean {
  if (draft.sttApiKey !== "" || draft.ttsApiKey !== "") return true;
  if (
    draft.sttProvider !== baseline.sttProvider ||
    draft.ttsProvider !== baseline.ttsProvider ||
    draft.sttEnabled !== baseline.sttEnabled ||
    draft.autoTts !== baseline.autoTts ||
    draft.maxRecordingSeconds !== baseline.maxRecordingSeconds
  ) {
    return true;
  }
  const draftKeys = Object.keys(draft.values);
  const baseKeys = Object.keys(baseline.values);
  if (draftKeys.length !== baseKeys.length) return true;
  return draftKeys.some((key) => draft.values[key] !== baseline.values[key]);
}

export function VoiceRoute() {
  const profile = useActiveProfileName();
  return <VoiceRouteInner key={profile} profile={profile} />;
}

function VoiceRouteInner({ profile }: { profile: string }) {
  const store = useStore();
  const initialStoreProfileRef = useRef(store.get(activeProfileAtom));
  const {
    data: config,
    isLoading: configLoading,
    isError: configIsError,
    error: configError,
    refetch: refetchConfig,
  } = useConfig(true, profile);
  const {
    data: schema,
    isLoading: schemaLoading,
    isError: schemaIsError,
    error: schemaError,
    refetch: refetchSchema,
  } = useConfigSchema();
  const { data: envVars } = useEnvVars(profile);
  const saveConfig = useSaveConfig(profile);
  const setEnv = useSetEnv(profile);
  const { handle: micRecorder } = useMicRecorder();
  const micRecorderRef = useRef(micRecorder);
  micRecorderRef.current = micRecorder;
  const initialDraft = config ? voiceSettingsDraftFromConfig(config) : null;
  const [draft, setDraft] = useState<VoiceSettingsDraft | null>(() => initialDraft);
  const baselineRef = useRef<VoiceSettingsDraft | null>(initialDraft);
  const draftRef = useRef<VoiceSettingsDraft | null>(draft);
  draftRef.current = draft;
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [sttTesting, setSttTesting] = useState(false);
  const [ttsTesting, setTtsTesting] = useState(false);
  const [ttsSampleText, setTtsSampleText] = useState("你好，我是 Hermes。听到这段话，说明语音朗读已经配置好了。");
  const switchGen = useProfileSwitchGeneration();
  const mountSwitchGenRef = useRef(switchGen);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const mountedRef = useRef(true);
  const sttTimerRef = useRef<number | null>(null);
  const sttTimerResolveRef = useRef<(() => void) | null>(null);
  const sttRecordingRef = useRef(false);

  const isScopeActive = useCallback(
    (startGen: number) =>
      mountedRef.current &&
      isCurrentProfileGeneration(startGen) &&
      store.get(activeProfileAtom) === initialStoreProfileRef.current,
    [store],
  );

  const cancelActiveStt = useCallback(() => {
    if (sttTimerRef.current !== null) {
      window.clearTimeout(sttTimerRef.current);
      sttTimerRef.current = null;
    }
    sttTimerResolveRef.current?.();
    sttTimerResolveRef.current = null;
    if (sttRecordingRef.current) {
      sttRecordingRef.current = false;
      micRecorderRef.current.cancel();
    }
  }, []);

  const cancelActiveMedia = useCallback(() => {
    cancelActiveStt();
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.src = "";
      audioRef.current = null;
    }
  }, [cancelActiveStt]);

  // Cancel active mic/audio immediately if a soft profile switch begins before key={profile} unmounts.
  useLayoutEffect(() => {
    if (switchGen !== mountSwitchGenRef.current) {
      cancelActiveMedia();
    }
  }, [cancelActiveMedia, switchGen]);

  // Only clean up media resources on true unmount / key={profile} switch — never on rerenders.
  useLayoutEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      cancelActiveMedia();
    };
  }, [cancelActiveMedia]);

  useEffect(() => {
    if (!config) return;
    const nextFromConfig = voiceSettingsDraftFromConfig(config);
    const prevBaseline = baselineRef.current;
    const prevDraft = draftRef.current;
    const dirty = Boolean(prevBaseline && prevDraft && isVoiceDraftDirty(prevDraft, prevBaseline));
    baselineRef.current = nextFromConfig;
    if (!dirty) {
      setDraft(nextFromConfig);
    }
  }, [config]);

  const activeDraft = draft ?? (config ? voiceSettingsDraftFromConfig(config) : null);

  const elevenLabsVoices = useQuery({
    queryKey: ["audio-elevenlabs-voices", profile, activeDraft?.ttsProvider],
    queryFn: () => getElevenLabsVoices(profile),
    enabled: activeDraft?.ttsProvider === "elevenlabs",
    retry: false,
  });

  const sttProviders = useMemo(
    () => activeDraft && schema ? voiceProviderOptions("stt", schema, activeDraft.sttProvider) : [],
    [activeDraft, schema],
  );
  const ttsProviders = useMemo(
    () => activeDraft && schema ? voiceProviderOptions("tts", schema, activeDraft.ttsProvider) : [],
    [activeDraft, schema],
  );

  const isDraftDirty = Boolean(
    activeDraft && baselineRef.current && isVoiceDraftDirty(activeDraft, baselineRef.current),
  );

  const saveDraft = async (options?: { silentSuccess?: boolean; startGen?: number }): Promise<boolean> => {
    if (!config || !activeDraft) return false;
    const startGen = options?.startGen ?? getProfileSwitchGeneration();
    if (!isScopeActive(startGen)) return false;
    setFeedback(null);
    try {
      await saveConfig.mutateAsync(buildVoiceSaveConfig(config, activeDraft));
      if (!isScopeActive(startGen)) return false;
      for (const update of buildVoiceEnvUpdates(activeDraft)) {
        if (!isScopeActive(startGen)) return false;
        await setEnv.mutateAsync(update);
        if (!isScopeActive(startGen)) return false;
      }
      const nextSavedDraft = { ...activeDraft, sttApiKey: "", ttsApiKey: "" };
      baselineRef.current = nextSavedDraft;
      if (isScopeActive(startGen)) {
        setDraft(nextSavedDraft);
        if (!options?.silentSuccess) {
          setFeedback({ tone: "ok", message: "语音设置已保存。" });
        }
      }
      return true;
    } catch (error) {
      if (isScopeActive(startGen)) {
        setFeedback({ tone: "error", message: voiceErrorMessage(error, "保存语音配置失败") });
      }
      return false;
    }
  };

  const save = async () => {
    await saveDraft();
  };

  const testStt = async () => {
    if (!activeDraft) return;
    const startGen = getProfileSwitchGeneration();
    setSttTesting(true);
    try {
      if (isDraftDirty) {
        const savedOk = await saveDraft({ silentSuccess: true, startGen });
        if (!savedOk || !isScopeActive(startGen)) return;
      }
      const testSeconds = Math.min(5, Math.max(1, Math.trunc(activeDraft.maxRecordingSeconds || 5)));
      setFeedback({ tone: "info", message: `请开始说话，试录将在 ${testSeconds} 秒后自动停止并识别。` });
      const recorder = micRecorderRef.current;
      sttRecordingRef.current = true;
      await recorder.start();
      if (!isScopeActive(startGen)) {
        sttRecordingRef.current = false;
        recorder.cancel();
        return;
      }
      await new Promise<void>((resolve) => {
        sttTimerResolveRef.current = resolve;
        sttTimerRef.current = window.setTimeout(() => {
          sttTimerRef.current = null;
          sttTimerResolveRef.current = null;
          resolve();
        }, testSeconds * 1000);
      });
      if (!isScopeActive(startGen)) {
        cancelActiveStt();
        return;
      }
      const recording = await recorder.stop();
      sttRecordingRef.current = false;
      if (!isScopeActive(startGen)) return;
      if (!recording?.audio) throw new Error("没有录到声音，请再试一次。");
      const result = await transcribeAudioBlob(recording.audio, profile);
      if (!isScopeActive(startGen)) return;
      setFeedback({
        tone: "ok",
        message: result.transcript
          ? `识别成功：${result.transcript}`
          : "识别完成，但没有识别出文字。请说得清楚一些，或换一个服务商试试。",
      });
    } catch (error) {
      cancelActiveStt();
      if (isScopeActive(startGen)) {
        setFeedback({ tone: "error", message: voiceErrorMessage(error, "语音识别测试失败") });
      }
    } finally {
      if (sttRecordingRef.current) cancelActiveStt();
      if (isScopeActive(startGen)) setSttTesting(false);
    }
  };

  const testTts = async () => {
    const text = ttsSampleText.trim();
    if (!text) {
      setFeedback({ tone: "error", message: "请先填写试听文本。" });
      return;
    }
    const startGen = getProfileSwitchGeneration();
    setTtsTesting(true);
    setFeedback(null);
    try {
      if (isDraftDirty) {
        const savedOk = await saveDraft({ silentSuccess: true, startGen });
        if (!savedOk || !isScopeActive(startGen)) return;
      }
      audioRef.current?.pause();
      const result = await speakText(text, profile);
      if (!isScopeActive(startGen)) return;
      const audio = new Audio(result.data_url);
      audioRef.current = audio;
      await audio.play();
      if (!isScopeActive(startGen)) {
        audio.pause();
        audio.src = "";
        return;
      }
      setFeedback({ tone: "ok", message: "正在播放试听…" });
    } catch (error) {
      if (isScopeActive(startGen)) {
        setFeedback({ tone: "error", message: voiceErrorMessage(error, "朗读测试失败") });
      }
    } finally {
      if (isScopeActive(startGen)) setTtsTesting(false);
    }
  };

  if (configIsError || schemaIsError) {
    const message =
      (configError instanceof Error ? configError.message : null) ??
      (schemaError instanceof Error ? schemaError.message : null) ??
      "语音配置加载失败";
    return (
      <SectionShell title="图像与语音" sub="图片理解、图片生成与语音识别 / 朗读配置" tabs={<MediaHubTabs active="voice" />}>
        <Alert
          tone="danger"
          title="语音配置加载失败"
          actions={(
            <Button
              variant="outline"
              onClick={() => {
                if (configIsError) void refetchConfig();
                if (schemaIsError) void refetchSchema();
              }}
            >
              重试
            </Button>
          )}
        >
          <p>{message}</p>
        </Alert>
      </SectionShell>
    );
  }

  if (configLoading || schemaLoading || !config || !schema || !activeDraft) {
    return (
      <SectionShell title="图像与语音" sub="图片理解、图片生成与语音识别 / 朗读配置" tabs={<MediaHubTabs active="voice" />}>
        <LoadingState variant="page" label="正在加载语音配置…" />
      </SectionShell>
    );
  }

  const existingStt = getVoiceConfigValue(config, "stt.provider");
  const existingTts = getVoiceConfigValue(config, "tts.provider");
  const sub = `语音识别：${typeof existingStt === "string" ? existingStt : "local"} · 回复朗读：${typeof existingTts === "string" ? existingTts : "edge"}`;

  return (
    <SectionShell title="图像与语音" sub={sub} tabs={<MediaHubTabs active="voice" />}>
      <VoiceSettingsView
        draft={activeDraft}
        schema={schema}
        envVars={envVars}
        sttProviders={sttProviders}
        ttsProviders={ttsProviders}
        elevenLabsVoices={elevenLabsVoices.data ?? null}
        saving={saveConfig.isPending || setEnv.isPending}
        sttTesting={sttTesting}
        ttsTesting={ttsTesting}
        feedback={feedback}
        ttsSampleText={ttsSampleText}
        onDraftChange={setDraft}
        onSave={() => void save()}
        onPermissionCleared={() => setFeedback(null)}
        onTestStt={() => void testStt()}
        onTestTts={() => void testTts()}
        onTtsSampleTextChange={setTtsSampleText}
      />
    </SectionShell>
  );
}
