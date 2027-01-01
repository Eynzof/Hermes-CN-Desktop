import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import type { ComposerLiveVoiceCallProps } from "@/components/chat/composer-types";
import type { LiveVoiceCallBarProps } from "@/components/voice/live-voice-call-bar";
import { isDemoMode } from "@/demo/flag";
import { useEnvVars } from "@/hooks/use-env";
import {
  useVoiceLiveSession,
  type UseVoiceLiveSessionOptions,
} from "@/hooks/use-voice-live-session";
import { DOUBAO_KERNEL_UPGRADE_NOTICE, voiceErrorMessage } from "@/lib/voice";
import {
  DOUBAO_LIVE_DEFAULT_SPEAKER,
  DOUBAO_LIVE_PROVIDER_ID,
  doubaoCredentialsConfigured,
  doubaoLiveSpeakerShortLabel,
  getVoiceConfigValue,
  normalizeLiveProviderId,
} from "@/lib/voice-config";
import {
  VoiceLiveAudioEngine,
  type VoiceLiveAudioEngineOptions,
} from "@/lib/voice-live-audio";
import {
  getVoiceLiveStatus,
  type VoiceLiveAudioSpec,
} from "@/lib/voice-live-protocol";

const WAVE_BAR_COUNT = 16;
const WAVE_METER_INTERVAL_MS = 80;
const MAX_HISTORY_TURNS = 12;

export interface LiveVoiceHistoryMessage {
  role: string;
  content?: string | null;
}

export interface UseLiveVoiceCallOptions {
  profile?: string | null;
  sessionKey?: string | null;
  config?: Record<string, unknown> | null;
  disabled?: boolean;
  messages?: readonly LiveVoiceHistoryMessage[];
  createAudioEngine?: (options: VoiceLiveAudioEngineOptions) => VoiceLiveAudioEngine;
  openSocket?: UseVoiceLiveSessionOptions["openSocket"];
  onOpenVoiceSettings?: () => void;
}

interface LocalLiveCallError {
  message: string;
  showSetupAction?: boolean;
  unsupported?: boolean;
}

function emptyWaveLevels(): number[] {
  return Array.from({ length: WAVE_BAR_COUNT }, () => 0.16);
}

function extractRecentHistory(
  messages?: readonly LiveVoiceHistoryMessage[],
): Array<{ role: string; content: string }> | undefined {
  if (!messages || messages.length === 0) return undefined;
  const recent: Array<{ role: string; content: string }> = [];
  for (const item of messages) {
    if (item.role !== "user" && item.role !== "assistant") continue;
    const text = typeof item.content === "string" ? item.content.trim() : "";
    if (!text) continue;
    recent.push({ role: item.role, content: text.slice(0, 600) });
  }
  return recent.length > 0 ? recent.slice(-MAX_HISTORY_TURNS) : undefined;
}

export function useLiveVoiceCall({
  profile,
  sessionKey,
  config,
  disabled = false,
  messages,
  createAudioEngine,
  openSocket,
  onOpenVoiceSettings,
}: UseLiveVoiceCallOptions = {}) {
  const navigate = useNavigate();
  const normalizedProfile = profile?.trim() || "default";
  const { data: envVars } = useEnvVars(profile ?? undefined);
  const { data: voiceLiveStatus } = useQuery({
    queryKey: ["audio-voice-live-status", normalizedProfile],
    queryFn: () => getVoiceLiveStatus(profile),
    retry: false,
    staleTime: 60_000,
    refetchOnWindowFocus: false,
  });

  const explicitModeRaw = getVoiceConfigValue(config, "voice.voice_chat_mode");
  const explicitMode =
    typeof explicitModeRaw === "string" && explicitModeRaw.trim()
      ? normalizeLiveProviderId(explicitModeRaw)
      : undefined;
  const speakerRaw = getVoiceConfigValue(config, "voice.doubao_live.speaker");
  const speaker =
    typeof speakerRaw === "string" && speakerRaw.trim()
      ? speakerRaw.trim()
      : DOUBAO_LIVE_DEFAULT_SPEAKER;
  const modelRaw = getVoiceConfigValue(config, "voice.doubao_live.model");
  const model = typeof modelRaw === "string" && modelRaw.trim() ? modelRaw.trim() : undefined;
  const voiceLabel = doubaoLiveSpeakerShortLabel(speaker);

  const doubaoStatus = voiceLiveStatus?.engines?.[DOUBAO_LIVE_PROVIDER_ID];
  const kernelSupportsDoubaoLive = voiceLiveStatus
    ? Boolean(voiceLiveStatus.supported && doubaoStatus)
    : true;
  const hasCredentials =
    Boolean(doubaoStatus?.available) || doubaoCredentialsConfigured(envVars);
  const showButton =
    !disabled && (hasCredentials || explicitMode === DOUBAO_LIVE_PROVIDER_ID);

  const [acquiringMic, setAcquiringMic] = useState(false);
  const [localError, setLocalError] = useState<LocalLiveCallError | null>(null);
  const [audioLevels, setAudioLevels] = useState<number[] | undefined>(undefined);

  const engineRef = useRef<VoiceLiveAudioEngine | null>(null);
  const audioSpecRef = useRef<VoiceLiveAudioSpec | null>(null);
  const callEpochRef = useRef(0);
  const micLevelRef = useRef(0);
  const playbackLevelRef = useRef(0);
  const sendPcmChunkRef = useRef<(pcm: ArrayBuffer | Uint8Array) => void>(() => {});
  const hangupRef = useRef<() => void>(() => {});
  const prevSessionKeyRef = useRef(sessionKey);
  const prevProfileRef = useRef(profile);

  const disposeEngine = useCallback(() => {
    const engine = engineRef.current;
    engineRef.current = null;
    audioSpecRef.current = null;
    micLevelRef.current = 0;
    playbackLevelRef.current = 0;
    if (engine) {
      engine.dispose();
    }
    setAudioLevels(undefined);
  }, []);

  const history = useMemo(() => extractRecentHistory(messages), [messages]);

  const handleReadyAudio = useCallback(
    (spec: VoiceLiveAudioSpec) => {
      audioSpecRef.current = spec;
      const engine = engineRef.current;
      if (!engine || isDemoMode()) return;
      const epoch = callEpochRef.current;
      void engine.startCapture(spec.inputSampleRate).catch((error) => {
        if (callEpochRef.current !== epoch) return;
        disposeEngine();
        hangupRef.current();
        setLocalError({ message: voiceErrorMessage(error, "无法启动麦克风采集") });
      });
    },
    [disposeEngine],
  );

  const handleAudioChunk = useCallback((chunk: ArrayBuffer) => {
    const engine = engineRef.current;
    if (!engine) return;
    const spec = audioSpecRef.current;
    engine.enqueuePlaybackPcm(chunk, spec?.outputSampleRate ?? 24000, spec?.channels ?? 1);
  }, []);

  const handleClearPlaybackQueue = useCallback(() => {
    playbackLevelRef.current = 0;
    engineRef.current?.clearPlaybackQueue();
  }, []);

  const handleMuteChanged = useCallback((muted: boolean) => {
    if (muted) micLevelRef.current = 0;
    engineRef.current?.setMuted(muted);
  }, []);

  const live = useVoiceLiveSession({
    profile,
    engine: DOUBAO_LIVE_PROVIDER_ID,
    voice: speaker,
    model,
    providerLabel: "豆包实时语音",
    voiceLabel,
    history,
    openSocket,
    onReadyAudio: handleReadyAudio,
    onAudioChunk: handleAudioChunk,
    onClearPlaybackQueue: handleClearPlaybackQueue,
    onMuteChanged: handleMuteChanged,
  });

  const {
    state: liveState,
    callBarProps: liveCallBarProps,
    startCall: liveStartCall,
    hangup: liveHangup,
    dismiss: liveDismiss,
    toggleMute: liveToggleMute,
    interrupt: liveInterrupt,
    sendPcmChunk: liveSendPcmChunk,
  } = live;

  sendPcmChunkRef.current = liveSendPcmChunk;
  hangupRef.current = liveHangup;

  // Guarantee audio engine teardown when WS ends, errors, or becomes unsupported/idle.
  useEffect(() => {
    if (
      !acquiringMic &&
      liveState.status !== "connecting" &&
      liveState.status !== "active"
    ) {
      disposeEngine();
    }
  }, [acquiringMic, disposeEngine, liveState.status]);

  // Real-time 16-bar RMS waveform metering while active (mic during listening, playback during speaking).
  useEffect(() => {
    if (liveState.status !== "active" || liveState.muted) {
      setAudioLevels(undefined);
      return;
    }
    if (liveState.phase !== "listening" && liveState.phase !== "speaking") {
      setAudioLevels(undefined);
      return;
    }
    if (isDemoMode()) {
      setAudioLevels(undefined);
      return;
    }
    setAudioLevels((prev) => prev ?? emptyWaveLevels());
    const timer = window.setInterval(() => {
      const raw = liveState.phase === "speaking" ? playbackLevelRef.current : micLevelRef.current;
      // Gently boost voice RMS (typically 0.05..0.35) into a vivid [0.16..1] bar height.
      const scaled = Math.max(0.16, Math.min(1, 0.16 + raw * 3.1));
      setAudioLevels((prev) => {
        const next = prev ? prev.slice(1) : emptyWaveLevels().slice(1);
        next.push(Number(scaled.toFixed(2)));
        return next;
      });
    }, WAVE_METER_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [liveState.muted, liveState.phase, liveState.status]);

  const dismiss = useCallback(() => {
    callEpochRef.current += 1;
    setAcquiringMic(false);
    setLocalError(null);
    disposeEngine();
    liveDismiss();
  }, [disposeEngine, liveDismiss]);

  const hangup = useCallback(() => {
    callEpochRef.current += 1;
    setAcquiringMic(false);
    setLocalError(null);
    disposeEngine();
    liveHangup();
  }, [disposeEngine, liveHangup]);

  // Clean up on session switch, profile switch, or composer lock.
  useEffect(() => {
    if (prevSessionKeyRef.current === sessionKey && prevProfileRef.current === profile) return;
    prevSessionKeyRef.current = sessionKey;
    prevProfileRef.current = profile;
    callEpochRef.current += 1;
    setAcquiringMic(false);
    setLocalError(null);
    disposeEngine();
    liveDismiss();
  }, [disposeEngine, liveDismiss, profile, sessionKey]);

  const prevDisabledRef = useRef(disabled);
  useEffect(() => {
    const wasDisabled = prevDisabledRef.current;
    prevDisabledRef.current = disabled;
    if (!disabled || wasDisabled) return;
    callEpochRef.current += 1;
    setAcquiringMic(false);
    setLocalError(null);
    disposeEngine();
    liveDismiss();
  }, [disabled, disposeEngine, liveDismiss]);

  useEffect(
    () => () => {
      callEpochRef.current += 1;
      disposeEngine();
    },
    [disposeEngine],
  );

  const openVoiceSettings = useCallback(() => {
    if (onOpenVoiceSettings) {
      onOpenVoiceSettings();
      return;
    }
    navigate("/voice");
  }, [navigate, onOpenVoiceSettings]);

  const start = useCallback(async () => {
    if (disabled || acquiringMic) return;
    const epoch = ++callEpochRef.current;
    setLocalError(null);

    if (!kernelSupportsDoubaoLive) {
      setLocalError({ message: DOUBAO_KERNEL_UPGRADE_NOTICE, unsupported: true });
      return;
    }
    if (!hasCredentials) {
      setLocalError({
        message: "尚未配置豆包语音凭据，请先在「语音」设置中填写新版 API Key（或旧版凭据）。",
        showSetupAction: true,
      });
      return;
    }

    disposeEngine();

    const engineFactory =
      createAudioEngine ?? ((opts: VoiceLiveAudioEngineOptions) => new VoiceLiveAudioEngine(opts));
    const engine = engineFactory({
      onPcmChunk: (pcm) => sendPcmChunkRef.current(pcm),
      onMicLevel: (rms) => {
        micLevelRef.current = rms;
      },
      onPlaybackLevel: (rms) => {
        playbackLevelRef.current = rms;
      },
    });
    engineRef.current = engine;

    if (!isDemoMode()) {
      setAcquiringMic(true);
      try {
        await engine.acquireMic();
      } catch (error) {
        if (callEpochRef.current !== epoch) {
          engine.dispose();
          return;
        }
        setAcquiringMic(false);
        disposeEngine();
        setLocalError({ message: voiceErrorMessage(error, "无法获取麦克风权限") });
        return;
      }
      if (callEpochRef.current !== epoch) {
        engine.dispose();
        return;
      }
      setAcquiringMic(false);
    }

    await liveStartCall();
  }, [
    acquiringMic,
    createAudioEngine,
    disabled,
    disposeEngine,
    hasCredentials,
    kernelSupportsDoubaoLive,
    liveStartCall,
  ]);

  const inProgress =
    acquiringMic || liveState.status === "connecting" || liveState.status === "active";
  const active = Boolean(localError) || inProgress || liveState.status !== "idle";

  const toggle = useCallback(() => {
    if (inProgress) {
      hangup();
      return;
    }
    void start();
  }, [hangup, inProgress, start]);

  const barProps: LiveVoiceCallBarProps | null = useMemo(() => {
    if (localError) {
      return {
        status: localError.unsupported ? "unsupported" : "error",
        providerLabel: "豆包实时语音",
        voiceLabel,
        statusMessage: localError.message,
        actionLabel: localError.showSetupAction ? "前往语音设置" : undefined,
        onAction: localError.showSetupAction ? openVoiceSettings : undefined,
        onRedial: localError.showSetupAction || localError.unsupported ? undefined : () => void start(),
        onDismiss: dismiss,
      };
    }
    if (acquiringMic) {
      return {
        ...liveCallBarProps,
        status: "connecting",
        onHangup: hangup,
      };
    }
    if (liveState.status === "idle") return null;
    return {
      ...liveCallBarProps,
      audioLevels,
      onHangup: hangup,
      onRedial: () => void start(),
      onDismiss: dismiss,
    };
  }, [
    acquiringMic,
    audioLevels,
    dismiss,
    hangup,
    liveCallBarProps,
    liveState.status,
    localError,
    openVoiceSettings,
    start,
    voiceLabel,
  ]);

  const composerControl: ComposerLiveVoiceCallProps | null = useMemo(() => {
    if (!showButton) return null;
    return {
      visible: true,
      active: inProgress,
      connecting: acquiringMic || liveState.status === "connecting",
      disabled,
      title: inProgress
        ? "结束实时语音通话"
        : hasCredentials
          ? "实时语音通话"
          : "实时语音通话（需先配置豆包凭据）",
      onToggle: toggle,
    };
  }, [acquiringMic, disabled, hasCredentials, inProgress, liveState.status, showButton, toggle]);

  return {
    active,
    inProgress,
    status: acquiringMic ? "connecting" : localError ? (localError.unsupported ? "unsupported" : "error") : liveState.status,
    barProps,
    composerControl,
    start,
    hangup,
    dismiss,
    toggle,
    toggleMute: liveToggleMute,
    interrupt: liveInterrupt,
  };
}
