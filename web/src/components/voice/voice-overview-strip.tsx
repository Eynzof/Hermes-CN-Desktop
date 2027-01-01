import type { EnvVarInfo } from "@hermes/protocol";
import type { AudioProbeResult } from "@/lib/voice";
import type { VoiceLiveStatusResponse } from "@/lib/voice-live-protocol";
import {
  AUTO_LIVE_PROVIDER_ID,
  CHAINED_LIVE_PROVIDER_ID,
  DOUBAO_LIVE_PROVIDER_ID,
  DOUBAO_PROVIDER_ID,
  VOICE_AUTO_TTS_MODE_LABELS,
  doubaoLiveSpeakerShortLabel,
  doubaoTtsSpeakerShortLabel,
  hasVoiceCredentialConfigured,
  isLiveEngineAvailable,
  normalizeLiveProviderId,
  resolveAutoLiveTarget,
  resolveDraftAutoTtsMode,
  voiceProviderLabel,
  voiceProviderRequiredEnvKeys,
  voiceProviderShortLabel,
  type VoiceKernelCapabilities,
  type VoiceSettingsDraft,
} from "@/lib/voice-config";
import s from "./voice-overview-strip.module.css";

export interface VoiceOverviewStripProps {
  draft: VoiceSettingsDraft;
  envVars?: Record<string, EnvVarInfo>;
  voiceLiveStatus?: VoiceLiveStatusResponse | null;
  kernelCapabilities: VoiceKernelCapabilities;
  probeResult?: AudioProbeResult | null;
  onJumpToSection?: (section: "live" | "stt" | "tts") => void;
}

export function VoiceOverviewStrip({
  draft,
  envVars,
  voiceLiveStatus,
  kernelCapabilities,
  probeResult,
  onJumpToSection,
}: VoiceOverviewStripProps) {
  const liveProvider = normalizeLiveProviderId(draft.liveProvider ?? DOUBAO_LIVE_PROVIDER_ID);
  const autoResolvedTarget = resolveAutoLiveTarget(envVars, voiceLiveStatus);
  const liveConfigured =
    liveProvider === AUTO_LIVE_PROVIDER_ID
      ? autoResolvedTarget !== CHAINED_LIVE_PROVIDER_ID
      : isLiveEngineAvailable(liveProvider, envVars, voiceLiveStatus);
  const liveProbeMatches =
    probeResult &&
    ((liveProvider === DOUBAO_LIVE_PROVIDER_ID && probeResult.provider === DOUBAO_PROVIDER_ID) ||
      probeResult.provider === liveProvider);
  const liveKernelMissing =
    (liveProvider === DOUBAO_LIVE_PROVIDER_ID && !kernelCapabilities.supportsDoubaoLive) ||
    (liveProvider !== CHAINED_LIVE_PROVIDER_ID &&
      liveProvider !== AUTO_LIVE_PROVIDER_ID &&
      liveProvider !== DOUBAO_LIVE_PROVIDER_ID &&
      !kernelCapabilities.supportsLiveVoice) ||
    Boolean(liveProbeMatches && probeResult?.supported === false);

  let liveBadgeTone: "ok" | "warn" | "info" | undefined = "ok";
  let liveBadgeText = "已配置";
  if (kernelCapabilities.liveStatusState === "error") {
    liveBadgeTone = "warn";
    liveBadgeText = "状态异常";
  } else if (liveKernelMissing) {
    liveBadgeTone = "info";
    liveBadgeText = "需升级内核";
  } else if (liveProvider === AUTO_LIVE_PROVIDER_ID) {
    if (autoResolvedTarget === CHAINED_LIVE_PROVIDER_ID) {
      liveBadgeTone = undefined;
      liveBadgeText = "自动回退";
    } else {
      liveBadgeTone = "ok";
      liveBadgeText = `已匹配 ${voiceProviderShortLabel("live", autoResolvedTarget)}`;
    }
  } else if (liveProvider === CHAINED_LIVE_PROVIDER_ID) {
    liveBadgeTone = "ok";
    liveBadgeText = "串联模式";
  } else if (!liveConfigured || (liveProvider === DOUBAO_LIVE_PROVIDER_ID && kernelCapabilities.doubaoLiveAvailable === false)) {
    liveBadgeTone = "warn";
    liveBadgeText = "凭据不齐";
  } else if (liveProbeMatches && probeResult?.ok && probeResult.latencyMs !== null) {
    liveBadgeTone = "ok";
    liveBadgeText = `已就绪 · ${probeResult.latencyMs} ms`;
  }

  const liveSpeaker = doubaoLiveSpeakerShortLabel(draft.doubaoLiveSpeaker);
  const liveMeta =
    liveProvider === AUTO_LIVE_PROVIDER_ID
      ? autoResolvedTarget === CHAINED_LIVE_PROVIDER_ID
        ? "当前自动回退：分段串联（复用识别与朗读）"
        : `当前自动匹配：${voiceProviderLabel("live", autoResolvedTarget)}`
      : liveProvider === CHAINED_LIVE_PROVIDER_ID
        ? "依次调用下方语音识别与回复朗读"
        : liveProvider === DOUBAO_LIVE_PROVIDER_ID
          ? draft.liveBargeIn !== false
            ? `音色：${liveSpeaker} · 端到端双向通话 · 支持打断`
            : `音色：${liveSpeaker} · 端到端双向通话`
          : draft.liveBargeIn !== false
            ? "双向实时语音 · 支持随时打断"
            : "双向实时语音";

  const sttConfigured = hasVoiceCredentialConfigured(envVars, "stt", draft.sttProvider);
  const sttKernelMissing = draft.sttProvider === DOUBAO_PROVIDER_ID && !kernelCapabilities.supportsDoubaoStt;

  let sttBadgeTone: "ok" | "warn" | "info" = "ok";
  let sttBadgeText = draft.sttStreaming !== false ? "流式已开启" : "已配置";
  if (!draft.sttEnabled) {
    sttBadgeTone = "warn";
    sttBadgeText = "已关闭";
  } else if (sttKernelMissing) {
    sttBadgeTone = "info";
    sttBadgeText = "需升级内核";
  } else if (!sttConfigured) {
    sttBadgeTone = "warn";
    sttBadgeText = "需配置密钥";
  }

  const sttMeta = !draft.sttEnabled
    ? "输入框麦克风已暂停使用"
    : draft.sttProvider === "local"
      ? "离线本机转写 · 隐私不出设备"
      : draft.sttStreaming !== false
        ? "边说边出字 · 自动中英识别"
        : "录音完成后转文字";

  const ttsRequiredKeys = voiceProviderRequiredEnvKeys("tts", draft.ttsProvider);
  const ttsConfigured = hasVoiceCredentialConfigured(envVars, "tts", draft.ttsProvider);
  const ttsKernelMissing = draft.ttsProvider === DOUBAO_PROVIDER_ID && !kernelCapabilities.supportsDoubaoTts;
  const autoTtsMode = resolveDraftAutoTtsMode(draft);

  let ttsBadgeTone: "ok" | "warn" | "info" = "ok";
  let ttsBadgeText = ttsRequiredKeys.length > 0 ? "已配置" : "免密钥";
  if (ttsKernelMissing) {
    ttsBadgeTone = "info";
    ttsBadgeText = "需升级内核";
  } else if (!ttsConfigured) {
    ttsBadgeTone = "warn";
    ttsBadgeText = "需配置密钥";
  }

  const voicePreview =
    draft.ttsProvider === DOUBAO_PROVIDER_ID
      ? doubaoTtsSpeakerShortLabel(draft.doubaoTtsSpeaker)
      : String(
          draft.values["tts.openai.voice"] ||
            draft.values["tts.edge.voice"] ||
            draft.values["tts.elevenlabs.voice_id"] ||
            "默认音色",
        );

  const ttsMeta = `音色：${voicePreview} · ${VOICE_AUTO_TTS_MODE_LABELS[autoTtsMode]}`;

  return (
    <section className={s.grid} aria-label="语音能力总览" data-testid="voice-overview-strip">
      <button type="button" className={s.tile} onClick={() => onJumpToSection?.("live")}>
        <div className={s.top}>
          <span className={s.label}>实时语音通话</span>
          <span className={s.badge} data-tone={liveBadgeTone}>{liveBadgeText}</span>
        </div>
        <div className={s.value}>{voiceProviderLabel("live", liveProvider)}</div>
        <div className={s.meta}>{liveMeta}</div>
      </button>

      <button type="button" className={s.tile} onClick={() => onJumpToSection?.("stt")}>
        <div className={s.top}>
          <span className={s.label}>语音识别</span>
          <span className={s.badge} data-tone={sttBadgeTone}>{sttBadgeText}</span>
        </div>
        <div className={s.value}>{voiceProviderLabel("stt", draft.sttProvider)}</div>
        <div className={s.meta}>{sttMeta}</div>
      </button>

      <button type="button" className={s.tile} onClick={() => onJumpToSection?.("tts")}>
        <div className={s.top}>
          <span className={s.label}>回复朗读</span>
          <span className={s.badge} data-tone={ttsBadgeTone}>{ttsBadgeText}</span>
        </div>
        <div className={s.value}>{voiceProviderLabel("tts", draft.ttsProvider)}</div>
        <div className={s.meta}>{ttsMeta}</div>
      </button>
    </section>
  );
}
