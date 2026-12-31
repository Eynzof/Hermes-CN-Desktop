import { useState } from "react";
import {
  AiAudioIcon,
  AiVoiceIcon,
  ChatPlayIcon,
  ChatSaveIcon,
  ChatSpeakerIcon,
} from "@hermes/icons";
import { Alert, LoadingIndicator, Select } from "@hermes/shared-ui";
import type {
  ConfigSchemaResponse,
  ElevenLabsVoicesResponse,
  EnvVarInfo,
  RemotePlacementPreset,
} from "@hermes/protocol";
import { MicrophonePermissionRecovery } from "@/components/microphone-permission-recovery";
import { PlacementSlot } from "@/components/remote-config/placement-slot";
import { VoiceLiveSection } from "@/components/voice/voice-live-section";
import { VoiceOverviewStrip } from "@/components/voice/voice-overview-strip";
import {
  VoiceApiKeyField,
  VoiceEnvBadge,
  VoiceProviderFields,
  VoiceProviderPicker,
} from "@/components/voice/voice-provider-controls";
import { SAVED_MICROPHONE_BLOCK } from "@/lib/microphone-permission";
import { DOUBAO_KERNEL_UPGRADE_NOTICE, type AudioProbeResult } from "@/lib/voice";
import {
  DOUBAO_LIVE_PROVIDER_ID,
  DOUBAO_PROVIDER_ID,
  DOUBAO_STT_DEFAULT_RESOURCE_ID,
  DOUBAO_TTS_DEFAULT_RESOURCE_ID,
  DOUBAO_TTS_DEFAULT_SPEAKER,
  VOICE_STT_LANGUAGE_OPTIONS,
  VOICE_TTS_SPEED_OPTIONS,
  detectVoiceKernelCapabilities,
  doubaoCredentialsConfigured,
  envConfigured,
  envKeysConfigured,
  normalizeLiveProviderId,
  resolveDraftAutoTtsMode,
  voiceLiveProviderOptions,
  voiceProviderEnvKey,
  voiceProviderRequiredEnvKeys,
  type VoiceAutoTtsMode,
  type VoiceConfigKind,
  type VoiceKernelCapabilities,
  type VoiceProviderMeta,
  type VoiceSettingsDraft,
} from "@/lib/voice-config";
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
  liveProviders?: VoiceProviderMeta[];
  sttProviders: VoiceProviderMeta[];
  ttsProviders: VoiceProviderMeta[];
  kernelCapabilities?: VoiceKernelCapabilities;
  liveStatusError?: boolean;
  onRetryLiveStatus?: () => void;
  elevenLabsVoices?: ElevenLabsVoicesResponse | null;
  saving?: boolean;
  clearingEnvKey?: string | null;
  sttTesting?: boolean;
  ttsTesting?: boolean;
  probingLive?: boolean;
  probeResult?: AudioProbeResult | null;
  doubaoExpanded?: boolean;
  doubaoAuditioning?: boolean;
  revealedEnvValues?: Record<string, string>;
  revealingEnvKey?: string | null;
  feedback?: VoiceFeedback | null;
  sttTestHint?: string | null;
  ttsTestHint?: string | null;
  ttsSampleText?: string;
  onDraftChange?: (draft: VoiceSettingsDraft) => void;
  onDoubaoExpandedChange?: (expanded: boolean) => void;
  onSave?: () => void;
  onClearEnvKey?: (kind: VoiceConfigKind, envKey: string) => void;
  onRevealEnvKey?: (envKey: string) => void;
  onHideRevealedEnvKey?: (envKey: string) => void;
  onTestLiveConnection?: () => void;
  onAuditionDoubaoVoice?: () => void;
  onNavigateToChat?: () => void;
  onTestStt?: () => void;
  onPermissionCleared?: () => void;
  onTestTts?: () => void;
  onTtsSampleTextChange?: (value: string) => void;
}

const EXCLUDED_STT_FIELD_KEYS = new Set(["stt.local.language"]);

function selectedProvider(providers: VoiceProviderMeta[], id: string): VoiceProviderMeta | undefined {
  return providers.find((provider) => provider.id === id);
}

export function VoiceSettingsView({
  draft,
  schema,
  envVars,
  liveProviders,
  sttProviders,
  ttsProviders,
  kernelCapabilities,
  liveStatusError = false,
  onRetryLiveStatus,
  elevenLabsVoices,
  saving = false,
  clearingEnvKey = null,
  sttTesting = false,
  ttsTesting = false,
  probingLive = false,
  probeResult = null,
  doubaoExpanded,
  doubaoAuditioning = false,
  revealedEnvValues,
  revealingEnvKey = null,
  feedback = null,
  sttTestHint = null,
  ttsTestHint = null,
  ttsSampleText = "你好，我是 Hermes。听到这段话，说明流式语音朗读已经准备好了。",
  onDraftChange,
  onDoubaoExpandedChange,
  onSave,
  onClearEnvKey,
  onRevealEnvKey,
  onHideRevealedEnvKey,
  onTestLiveConnection,
  onAuditionDoubaoVoice,
  onNavigateToChat,
  onTestStt,
  onPermissionCleared,
  onTestTts,
  onTtsSampleTextChange,
}: VoiceSettingsViewProps) {
  const [uncontrolledDoubaoExpanded, setUncontrolledDoubaoExpanded] = useState(false);
  const isDoubaoExpanded = doubaoExpanded ?? uncontrolledDoubaoExpanded;
  const setDoubaoExpanded = (next: boolean) => {
    if (doubaoExpanded === undefined) setUncontrolledDoubaoExpanded(next);
    onDoubaoExpandedChange?.(next);
  };

  const caps = kernelCapabilities ?? detectVoiceKernelCapabilities(schema);
  const liveProviderId = normalizeLiveProviderId(draft.liveProvider ?? DOUBAO_LIVE_PROVIDER_ID);
  const effectiveLiveProviders = liveProviders ?? voiceLiveProviderOptions(schema, liveProviderId);
  const sttProvider = selectedProvider(sttProviders, draft.sttProvider);
  const ttsProvider = selectedProvider(ttsProviders, draft.ttsProvider);
  const sttEnvKey = voiceProviderEnvKey("stt", draft.sttProvider);
  const ttsEnvKey = voiceProviderEnvKey("tts", draft.ttsProvider);
  const sttRequiredKeys = voiceProviderRequiredEnvKeys("stt", draft.sttProvider);
  const ttsRequiredKeys = voiceProviderRequiredEnvKeys("tts", draft.ttsProvider);
  const isClearing = Boolean(clearingEnvKey);
  const sttConfigured = sttRequiredKeys.length > 0 && envKeysConfigured(envVars, sttRequiredKeys);
  const ttsConfigured = ttsRequiredKeys.length > 0 && envKeysConfigured(envVars, ttsRequiredKeys);
  const doubaoConfigured = doubaoCredentialsConfigured(envVars);
  const autoTtsMode = resolveDraftAutoTtsMode(draft);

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

  const jumpToSection = (section: "live" | "stt" | "tts") => {
    if (typeof document === "undefined") return;
    const el = document.getElementById(`voice-sec-${section}`);
    if (el && typeof el.scrollIntoView === "function") {
      el.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  };

  const openDoubaoConfig = () => {
    onDraftChange?.({ ...draft, liveProvider: DOUBAO_LIVE_PROVIDER_ID });
    setDoubaoExpanded(true);
    jumpToSection("live");
    focusInputById("voice-doubao-app-id");
  };

  const handleToggleDoubaoUnified = (enabled: boolean) => {
    if (isClearing || !onDraftChange) return;
    if (enabled && !caps.supportsDoubaoStt && !caps.supportsDoubaoTts) return;
    const nextDraft: VoiceSettingsDraft = { ...draft, doubaoUnifiedCredentials: enabled };
    if (enabled) {
      if (caps.supportsDoubaoLive) {
        nextDraft.liveProvider = DOUBAO_LIVE_PROVIDER_ID;
      }
      if (caps.supportsDoubaoStt) {
        nextDraft.sttProvider = DOUBAO_PROVIDER_ID;
        nextDraft.sttApiKey = "";
        nextDraft.sttStreaming = true;
        nextDraft.doubaoSttResourceId = draft.doubaoSttResourceId || DOUBAO_STT_DEFAULT_RESOURCE_ID;
      }
      if (caps.supportsDoubaoTts) {
        nextDraft.ttsProvider = DOUBAO_PROVIDER_ID;
        nextDraft.ttsApiKey = "";
        nextDraft.doubaoTtsResourceId = draft.doubaoTtsResourceId || DOUBAO_TTS_DEFAULT_RESOURCE_ID;
        nextDraft.doubaoTtsSpeaker = draft.doubaoTtsSpeaker || DOUBAO_TTS_DEFAULT_SPEAKER;
      }
      nextDraft.values = {
        ...draft.values,
        "stt.doubao.resource_id": nextDraft.doubaoSttResourceId || DOUBAO_STT_DEFAULT_RESOURCE_ID,
        "tts.doubao.resource_id": nextDraft.doubaoTtsResourceId || DOUBAO_TTS_DEFAULT_RESOURCE_ID,
        "tts.doubao.speaker": nextDraft.doubaoTtsSpeaker || DOUBAO_TTS_DEFAULT_SPEAKER,
      };
    }
    onDraftChange(nextDraft);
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
          if (key.startsWith("stt.")) nextValues[key] = value;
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
          if (key.startsWith("tts.")) nextValues[key] = value;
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

  const setAutoTtsMode = (mode: VoiceAutoTtsMode) => {
    if (isClearing) return;
    onDraftChange?.({ ...draft, autoTtsMode: mode, autoTts: mode !== "off" });
  };

  return (
    <div className={s.page}>
      <section className={s.hero}>
        <div>
          <h2>语音设置</h2>
          <p>统一管理实时语音通话、语音识别与回复朗读，所有配置与凭据仅保存在当前档案。</p>
        </div>
        <div className={s.heroActions}>
          {onNavigateToChat ? (
            <button type="button" className={s.button} onClick={onNavigateToChat} disabled={isClearing}>
              <AiAudioIcon size={16} aria-hidden="true" />
              进入对话通话
            </button>
          ) : null}
          <button type="button" className={s.primaryButton} onClick={onSave} disabled={saving || isClearing}>
            {saving ? <LoadingIndicator size="sm" /> : <ChatSaveIcon size={16} aria-hidden="true" />}
            保存配置
          </button>
        </div>
      </section>

      {feedback ? (
        <div className={s.feedback} data-tone={feedback.tone === "info" ? undefined : feedback.tone} role="status">
          {feedback.message}
        </div>
      ) : null}

      <VoiceOverviewStrip
        draft={draft}
        envVars={envVars}
        kernelCapabilities={caps}
        probeResult={probeResult}
        onJumpToSection={jumpToSection}
      />

      <div className={s.grid}>
        <VoiceLiveSection
          draft={draft}
          schema={schema}
          envVars={envVars}
          providers={effectiveLiveProviders}
          kernelCapabilities={caps}
          liveStatusError={liveStatusError}
          onRetryLiveStatus={onRetryLiveStatus}
          elevenLabsVoices={elevenLabsVoices}
          saving={saving}
          clearingEnvKey={clearingEnvKey}
          probingLive={probingLive}
          probeResult={probeResult}
          doubaoExpanded={isDoubaoExpanded}
          doubaoAuditioning={doubaoAuditioning}
          revealedEnvValues={revealedEnvValues}
          revealingEnvKey={revealingEnvKey}
          onDoubaoExpandedChange={setDoubaoExpanded}
          onDraftChange={onDraftChange}
          onClearEnvKey={onClearEnvKey}
          onRevealEnvKey={onRevealEnvKey}
          onHideRevealedEnvKey={onHideRevealedEnvKey}
          onTestLiveConnection={onTestLiveConnection}
          onAuditionDoubaoVoice={onAuditionDoubaoVoice}
          onNavigateToChat={onNavigateToChat}
          onToggleUnified={handleToggleDoubaoUnified}
        />

        <section className={s.card} id="voice-sec-stt">
          <div className={s.cardHead}>
            <div>
              <div className={s.cardTitle}>
                <AiVoiceIcon size={16} aria-hidden="true" />
                <h3>语音识别</h3>
              </div>
              <p className={s.cardDesc}>
                选择把语音转成文字的服务商，对话输入框的麦克风按钮与分段通话会使用这里的配置。
              </p>
            </div>
            <VoiceEnvBadge
              envVars={envVars}
              envKey={sttEnvKey}
              requiredEnvKeys={sttRequiredKeys}
              kernelUnsupported={sttProvider?.kernelUnsupported}
            />
          </div>

          <VoiceProviderPicker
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
                doubaoUnifiedCredentials:
                  provider === DOUBAO_PROVIDER_ID && draft.ttsProvider === DOUBAO_PROVIDER_ID,
                ...(nextEnv !== sttEnvKey ? { sttApiKey: "" } : {}),
              });
            }}
          />

          {draft.sttProvider === DOUBAO_PROVIDER_ID && !caps.supportsDoubaoStt ? (
            <div className={s.sectionNotice}>
              <Alert tone="info" size="sm">
                {DOUBAO_KERNEL_UPGRADE_NOTICE}
              </Alert>
            </div>
          ) : null}

          <PlacementSlot
            slot="voice.stt"
            configured={sttConfigured}
            onApplyPreset={handleApplyVoicePreset}
          />

          {draft.sttProvider === DOUBAO_PROVIDER_ID ? (
            <div className={s.credentialLinkBar}>
              <span>
                {doubaoConfigured
                  ? "复用上方火山引擎 · 豆包语音凭据，无需重复填写 App ID 与 Access Token。"
                  : "请先在上方「火山引擎 · 豆包语音」中填写 App ID 与 Access Token。"}
              </span>
              <button type="button" className={s.button} onClick={openDoubaoConfig} disabled={isClearing}>
                {doubaoConfigured ? "查看豆包配置" : "前往填写凭据"}
              </button>
            </div>
          ) : sttEnvKey ? (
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

          <VoiceProviderFields
            provider={sttProvider}
            draft={draft}
            schema={schema}
            disabled={isClearing}
            excludeKeys={EXCLUDED_STT_FIELD_KEYS}
            onDraftChange={onDraftChange}
          />

          <div className={s.formGrid}>
            <div className={s.field}>
              <label htmlFor="voice-stt-language">识别语言</label>
              <Select
                id="voice-stt-language"
                className={s.select}
                value={draft.sttLanguage ?? "zh-en"}
                disabled={isClearing}
                onChange={(event) => {
                  const nextLang = event.target.value;
                  onDraftChange?.({
                    ...draft,
                    sttLanguage: nextLang,
                    values: {
                      ...draft.values,
                      "stt.local.language": nextLang,
                    },
                  });
                }}
              >
                {VOICE_STT_LANGUAGE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </Select>
            </div>
            <div className={s.field}>
              <div className={s.fieldLabelRow}>
                <label htmlFor="voice-stt-max-seconds">最长录音时长</label>
                <span className={s.fieldSub}>单位：秒（1–600）</span>
              </div>
              <input
                id="voice-stt-max-seconds"
                className={`${s.input} ${s.inputMono}`}
                type="number"
                min={1}
                max={600}
                value={draft.maxRecordingSeconds}
                disabled={isClearing}
                onChange={(event) =>
                  onDraftChange?.({ ...draft, maxRecordingSeconds: Number(event.target.value) })
                }
              />
            </div>
          </div>

          <div className={s.switchGroup}>
            <div className={s.switchRow}>
              <div className={s.switchText}>
                <strong>启用语音识别</strong>
                <span>关闭后，对话输入框的麦克风按钮将不可用。</span>
              </div>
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
              <div className={s.switchText}>
                <strong>流式实时转写</strong>
                <span>按住麦克风说话时实时显示识别文字，无需等说完再整体上传。</span>
              </div>
              <button
                type="button"
                className={s.toggle}
                data-on={draft.sttStreaming !== false ? "true" : undefined}
                aria-label="流式实时转写"
                disabled={isClearing || !draft.sttEnabled}
                onClick={() =>
                  onDraftChange?.({ ...draft, sttStreaming: !(draft.sttStreaming !== false) })
                }
              />
            </div>
          </div>

          <div className={s.cardActions}>
            <button
              type="button"
              className={s.button}
              onClick={onTestStt}
              disabled={sttTesting || isClearing || !draft.sttEnabled}
            >
              {sttTesting ? <LoadingIndicator size="sm" /> : <AiVoiceIcon size={16} aria-hidden="true" />}
              {sttTesting ? "正在录音…" : "测试识别"}
            </button>
            <MicrophonePermissionRecovery
              className={s.button}
              refreshOnDenial={feedback?.message === SAVED_MICROPHONE_BLOCK}
              onCleared={onPermissionCleared}
            />
            {sttTestHint ? <span className={s.fieldSub}>{sttTestHint}</span> : null}
          </div>
        </section>

        <section className={s.card} id="voice-sec-tts">
          <div className={s.cardHead}>
            <div>
              <div className={s.cardTitle}>
                <ChatSpeakerIcon size={16} aria-hidden="true" />
                <h3>回复朗读</h3>
              </div>
              <p className={s.cardDesc}>
                选择朗读助手回复的语音合成服务，支持回复边生成边播放，减少等待时间。
              </p>
            </div>
            <VoiceEnvBadge
              envVars={envVars}
              envKey={ttsEnvKey}
              requiredEnvKeys={ttsRequiredKeys}
              kernelUnsupported={ttsProvider?.kernelUnsupported}
            />
          </div>

          <VoiceProviderPicker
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
                doubaoUnifiedCredentials:
                  draft.sttProvider === DOUBAO_PROVIDER_ID && provider === DOUBAO_PROVIDER_ID,
                ...(nextEnv !== ttsEnvKey ? { ttsApiKey: "" } : {}),
              });
            }}
          />

          {draft.ttsProvider === DOUBAO_PROVIDER_ID && !caps.supportsDoubaoTts ? (
            <div className={s.sectionNotice}>
              <Alert tone="info" size="sm">
                {DOUBAO_KERNEL_UPGRADE_NOTICE}
              </Alert>
            </div>
          ) : null}

          <PlacementSlot
            slot="voice.tts"
            configured={ttsConfigured}
            onApplyPreset={handleApplyVoicePreset}
          />

          {draft.ttsProvider === DOUBAO_PROVIDER_ID ? (
            <div className={s.credentialLinkBar}>
              <span>
                {doubaoConfigured
                  ? "复用上方火山引擎 · 豆包语音凭据，无需重复填写 App ID 与 Access Token。"
                  : "请先在上方「火山引擎 · 豆包语音」中填写 App ID 与 Access Token。"}
              </span>
              <button type="button" className={s.button} onClick={openDoubaoConfig} disabled={isClearing}>
                {doubaoConfigured ? "查看豆包配置" : "前往填写凭据"}
              </button>
            </div>
          ) : ttsEnvKey ? (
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

          <VoiceProviderFields
            provider={ttsProvider}
            draft={draft}
            schema={schema}
            elevenLabsVoices={elevenLabsVoices}
            disabled={isClearing}
            onDraftChange={onDraftChange}
          />

          <div className={s.formGrid}>
            <div className={s.field}>
              <label htmlFor="voice-tts-speed">朗读语速</label>
              <Select
                id="voice-tts-speed"
                className={s.select}
                value={String(draft.ttsSpeed ?? 1)}
                disabled={isClearing}
                onChange={(event) => {
                  const parsed = Number(event.target.value);
                  onDraftChange?.({
                    ...draft,
                    ttsSpeed: Number.isFinite(parsed) ? parsed : 1,
                  });
                }}
              >
                {VOICE_TTS_SPEED_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </Select>
            </div>
          </div>

          {ttsProvider?.notice ? (
            <Alert
              tone="warning"
              size="sm"
              data-testid="voice-provider-notice"
              style={{ marginTop: 12, marginBottom: 16 }}
            >
              {ttsProvider.notice}
            </Alert>
          ) : null}

          <div className={s.switchGroup}>
            <div className={s.switchRow}>
              <div className={s.switchText}>
                <strong>自动朗读新回复</strong>
                <span>仅作用于新生成的回复，不会自动朗读历史消息。</span>
              </div>
              <div className={s.segControl} role="group" aria-label="自动朗读新回复">
                <button
                  type="button"
                  className={s.segBtn}
                  data-active={autoTtsMode === "off" ? "true" : undefined}
                  disabled={isClearing}
                  onClick={() => setAutoTtsMode("off")}
                >
                  关闭
                </button>
                <button
                  type="button"
                  className={s.segBtn}
                  data-active={autoTtsMode === "voice_only" ? "true" : undefined}
                  disabled={isClearing}
                  onClick={() => setAutoTtsMode("voice_only")}
                >
                  仅语音提问后
                </button>
                <button
                  type="button"
                  className={s.segBtn}
                  data-active={autoTtsMode === "all" ? "true" : undefined}
                  disabled={isClearing}
                  onClick={() => setAutoTtsMode("all")}
                >
                  全部新回复
                </button>
              </div>
            </div>
          </div>

          <div className={s.field} style={{ marginTop: 12 }}>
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
              {ttsTesting ? <LoadingIndicator size="sm" /> : <ChatPlayIcon size={16} aria-hidden="true" />}
              {ttsTesting ? "正在朗读…" : "试听"}
            </button>
            {ttsTestHint ? <span className={s.fieldSub}>{ttsTestHint}</span> : null}
          </div>
        </section>
      </div>
    </div>
  );
}
