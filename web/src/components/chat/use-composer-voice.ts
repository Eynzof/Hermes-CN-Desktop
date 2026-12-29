import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type MutableRefObject,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { useMicRecorder } from "@/hooks/use-mic-recorder";
import { transcribeAudioBlob, voiceErrorMessage } from "@/lib/voice";

export type ComposerVoiceStatus = "idle" | "recording" | "transcribing";

export const VOICE_HOLD_MS = 350;
export const VOICE_CANCEL_DRAG_PX = 56;
export const VOICE_WAVEFORM_BARS = 14;
const VOICE_WAVE_TICK_MS = 110;

export function formatVoiceElapsed(seconds: number): string {
  const safeSeconds = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(safeSeconds / 60);
  const remainingSeconds = safeSeconds % 60;
  return `${minutes}:${remainingSeconds.toString().padStart(2, "0")}`;
}

/**
 * Run an async route/effort picker action and restore focus to the composer textarea
 * afterward ONLY if the user did not click elsewhere while the action was running.
 */
export async function runWithComposerFocusRestore<T>(
  action: () => Promise<T> | T,
  composerBoxEl: HTMLElement | null,
  textareaEl: HTMLTextAreaElement | null,
): Promise<T> {
  let clickedElsewhere = false;
  const trackClick = (ev: PointerEvent) => {
    const target = ev.target as HTMLElement | null;
    if (!target?.closest('[aria-modal="true"]') && !composerBoxEl?.contains(target)) {
      clickedElsewhere = true;
    }
  };
  document.addEventListener("pointerdown", trackClick, true);
  try {
    const result = await action();
    if (!clickedElsewhere) {
      window.requestAnimationFrame(() => {
        if (!textareaEl || textareaEl.disabled) return;
        if (document.querySelector('[aria-modal="true"]')) return;
        const activeEl = document.activeElement as HTMLElement | null;
        if (activeEl && activeEl !== document.body && !composerBoxEl?.contains(activeEl)) return;
        textareaEl.focus({ preventScroll: true });
      });
    }
    return result;
  } finally {
    document.removeEventListener("pointerdown", trackClick, true);
  }
}

const LATIN_OR_DIGIT_END = /[A-Za-z0-9\u00C0-\u024F]$/;
const LATIN_OR_DIGIT_START = /^[A-Za-z0-9\u00C0-\u024F]/;

/**
 * Join a dictated transcript between `before` and `after` without inserting stray
 * ASCII spaces at CJK-to-CJK or CJK-punctuation boundaries. Spaces are inserted
 * only between adjacent Latin/digit tokens.
 */
export function smartJoinTranscript(
  before: string,
  transcript: string,
  after: string,
): { text: string; cursor: number } {
  const trimmed = transcript.trim();
  if (!trimmed) {
    return { text: `${before}${after}`, cursor: before.length };
  }
  const prefix =
    before.length > 0 && LATIN_OR_DIGIT_END.test(before) && LATIN_OR_DIGIT_START.test(trimmed)
      ? " "
      : "";
  const suffix =
    after.length > 0 && LATIN_OR_DIGIT_END.test(trimmed) && LATIN_OR_DIGIT_START.test(after)
      ? " "
      : "";
  const text = `${before}${prefix}${trimmed}${suffix}${after}`;
  const cursor = before.length + prefix.length + trimmed.length;
  return { text, cursor };
}

function emptyWaveSamples(): number[] {
  return Array.from({ length: VOICE_WAVEFORM_BARS }, () => 0);
}

export interface UseComposerVoiceOptions {
  controlsDisabled: boolean;
  sttEnabled: boolean;
  maxRecordingSeconds: number;
  voiceProfile: string | null | undefined;
  draftScopeKey: string | undefined;
  draftScopeKeyRef: MutableRefObject<string | undefined>;
  draftScopeEpochRef: MutableRefObject<number>;
  insertTranscript: (transcript: string) => void;
  setSubmitError: (message: string) => void;
}

export function useComposerVoice({
  controlsDisabled,
  sttEnabled,
  maxRecordingSeconds,
  voiceProfile,
  draftScopeKey,
  draftScopeKeyRef,
  draftScopeEpochRef,
  insertTranscript,
  setSubmitError,
}: UseComposerVoiceOptions) {
  const [voiceStatus, setVoiceStatus] = useState<ComposerVoiceStatus>("idle");
  const [voiceElapsedSeconds, setVoiceElapsedSeconds] = useState(0);
  const [voiceWaveSamples, setVoiceWaveSamples] = useState<number[]>(emptyWaveSamples);
  const [voiceHolding, setVoiceHolding] = useState(false);
  const [voiceCancelArmed, setVoiceCancelArmed] = useState(false);
  const { handle: micRecorder, level: voiceLevel } = useMicRecorder();

  const voiceStatusRef = useRef<ComposerVoiceStatus>(voiceStatus);
  const voiceLevelRef = useRef(voiceLevel);
  voiceLevelRef.current = voiceLevel;
  const voiceStartedAtRef = useRef(0);
  const voiceIntervalRef = useRef<number | null>(null);
  const voiceWaveIntervalRef = useRef<number | null>(null);
  const voiceTimeoutRef = useRef<number | null>(null);
  const voiceSessionRef = useRef(0);
  const voiceProfileRef = useRef(voiceProfile);
  voiceProfileRef.current = voiceProfile;
  const micRecordingActiveRef = useRef(false);
  const voiceStartingRef = useRef(false);
  const stopOnStartRef = useRef(false);

  // Hold-to-talk gesture state
  const holdTimerRef = useRef<number | null>(null);
  const holdActiveRef = useRef(false);
  const holdPointerIdRef = useRef<number | null>(null);
  const holdOriginYRef = useRef(0);
  const cancelArmedRef = useRef(false);
  const suppressNextClickRef = useRef(false);
  const suppressClickTimerRef = useRef<number | null>(null);

  const clearSuppressClickTimer = useCallback(() => {
    if (suppressClickTimerRef.current !== null) {
      window.clearTimeout(suppressClickTimerRef.current);
      suppressClickTimerRef.current = null;
    }
  }, []);

  const scheduleSuppressClickReset = useCallback(() => {
    clearSuppressClickTimer();
    suppressClickTimerRef.current = window.setTimeout(() => {
      suppressClickTimerRef.current = null;
      suppressNextClickRef.current = false;
    }, 0);
  }, [clearSuppressClickTimer]);

  const clearHoldGesture = useCallback(() => {
    if (holdTimerRef.current !== null) {
      window.clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
    holdActiveRef.current = false;
    holdPointerIdRef.current = null;
    cancelArmedRef.current = false;
    setVoiceHolding(false);
    setVoiceCancelArmed(false);
  }, []);

  const clearVoiceTimers = useCallback(() => {
    if (voiceIntervalRef.current !== null) {
      window.clearInterval(voiceIntervalRef.current);
      voiceIntervalRef.current = null;
    }
    if (voiceWaveIntervalRef.current !== null) {
      window.clearInterval(voiceWaveIntervalRef.current);
      voiceWaveIntervalRef.current = null;
    }
    if (voiceTimeoutRef.current !== null) {
      window.clearTimeout(voiceTimeoutRef.current);
      voiceTimeoutRef.current = null;
    }
  }, []);

  const resetForScopeChange = useCallback(() => {
    voiceSessionRef.current += 1;
    voiceStartingRef.current = false;
    stopOnStartRef.current = false;
    suppressNextClickRef.current = false;
    clearSuppressClickTimer();
    clearHoldGesture();
    if (voiceStatusRef.current !== "idle") {
      voiceStatusRef.current = "idle";
      setVoiceStatus("idle");
      setVoiceElapsedSeconds(0);
      setVoiceWaveSamples(emptyWaveSamples());
    }
  }, [clearHoldGesture, clearSuppressClickTimer]);

  const cancelVoiceRecording = useCallback(() => {
    clearHoldGesture();
    const wasStarting = voiceStartingRef.current;
    voiceStartingRef.current = false;
    stopOnStartRef.current = false;
    if (voiceStatusRef.current === "idle" && !wasStarting) return;
    voiceSessionRef.current += 1;
    clearVoiceTimers();
    micRecordingActiveRef.current = false;
    micRecorder.cancel();
    voiceStatusRef.current = "idle";
    setVoiceStatus("idle");
    setVoiceElapsedSeconds(0);
    setVoiceWaveSamples(emptyWaveSamples());
    setSubmitError("");
  }, [clearHoldGesture, clearVoiceTimers, micRecorder, setSubmitError]);

  const stopVoiceRecording = useCallback(async () => {
    clearHoldGesture();
    if (voiceStatusRef.current !== "recording") {
      if (voiceStartingRef.current) stopOnStartRef.current = true;
      return;
    }
    const startedEpoch = draftScopeEpochRef.current;
    const startedScopeKey = draftScopeKeyRef.current;
    const startedVoiceSession = voiceSessionRef.current;
    const targetVoiceProfile = voiceProfileRef.current;
    const isStaleVoice = () =>
      draftScopeEpochRef.current !== startedEpoch ||
      draftScopeKeyRef.current !== startedScopeKey ||
      voiceSessionRef.current !== startedVoiceSession;

    clearVoiceTimers();
    micRecordingActiveRef.current = false;
    voiceStatusRef.current = "transcribing";
    setVoiceStatus("transcribing");
    try {
      const result = await micRecorder.stop();
      if (isStaleVoice()) return;
      if (!result) {
        voiceStatusRef.current = "idle";
        setVoiceStatus("idle");
        setVoiceWaveSamples(emptyWaveSamples());
        return;
      }
      const response = await transcribeAudioBlob(result.audio, targetVoiceProfile);
      if (isStaleVoice()) return;
      const transcript = response.transcript.trim();
      if (!transcript) {
        setSubmitError("没听清，请再说一次。");
      } else {
        setSubmitError("");
        insertTranscript(transcript);
      }
    } catch (error) {
      if (isStaleVoice()) return;
      setSubmitError(voiceErrorMessage(error, "语音转写失败"));
    } finally {
      if (!isStaleVoice()) {
        voiceStatusRef.current = "idle";
        setVoiceStatus("idle");
        setVoiceElapsedSeconds(0);
        setVoiceWaveSamples(emptyWaveSamples());
      }
    }
  }, [clearHoldGesture, clearVoiceTimers, draftScopeEpochRef, draftScopeKeyRef, insertTranscript, micRecorder, setSubmitError]);

  const startVoiceRecording = useCallback(async () => {
    if (controlsDisabled || voiceStatusRef.current !== "idle" || voiceStartingRef.current) return;
    if (!sttEnabled) {
      setSubmitError("语音识别已关闭，请先在“语音”页开启。");
      return;
    }

    const startedEpoch = draftScopeEpochRef.current;
    const startedScopeKey = draftScopeKeyRef.current;
    const startedVoiceSession = (voiceSessionRef.current += 1);
    const isStaleVoice = () =>
      draftScopeEpochRef.current !== startedEpoch ||
      draftScopeKeyRef.current !== startedScopeKey ||
      voiceSessionRef.current !== startedVoiceSession;

    voiceStartingRef.current = true;
    stopOnStartRef.current = false;
    setSubmitError("");
    try {
      await micRecorder.start({
        onError: (error) => {
          if (isStaleVoice()) return;
          setSubmitError(voiceErrorMessage(error, "录音失败"));
        },
      });
      if (isStaleVoice()) {
        micRecorder.cancel();
        return;
      }
      voiceStartingRef.current = false;
      micRecordingActiveRef.current = true;
      if (stopOnStartRef.current) {
        stopOnStartRef.current = false;
        voiceStatusRef.current = "recording";
        void stopVoiceRecording();
        return;
      }
      voiceStartedAtRef.current = Date.now();
      setVoiceElapsedSeconds(0);
      setVoiceWaveSamples(emptyWaveSamples());
      voiceStatusRef.current = "recording";
      setVoiceStatus("recording");
      voiceIntervalRef.current = window.setInterval(() => {
        if (isStaleVoice()) return;
        setVoiceElapsedSeconds((Date.now() - voiceStartedAtRef.current) / 1000);
      }, 250);
      voiceWaveIntervalRef.current = window.setInterval(() => {
        if (isStaleVoice()) return;
        const sample = Math.max(0, Math.min(1, voiceLevelRef.current));
        setVoiceWaveSamples((prev) => [...prev.slice(1), sample]);
      }, VOICE_WAVE_TICK_MS);
      voiceTimeoutRef.current = window.setTimeout(() => {
        if (isStaleVoice()) return;
        void stopVoiceRecording();
      }, maxRecordingSeconds * 1000);
    } catch (error) {
      if (isStaleVoice()) return;
      voiceStartingRef.current = false;
      stopOnStartRef.current = false;
      clearVoiceTimers();
      clearHoldGesture();
      micRecordingActiveRef.current = false;
      voiceStatusRef.current = "idle";
      setVoiceStatus("idle");
      setSubmitError(voiceErrorMessage(error, "录音失败"));
    }
  }, [
    clearHoldGesture,
    clearVoiceTimers,
    controlsDisabled,
    draftScopeEpochRef,
    draftScopeKeyRef,
    maxRecordingSeconds,
    micRecorder,
    setSubmitError,
    stopVoiceRecording,
    sttEnabled,
  ]);

  const toggleVoiceRecording = useCallback(() => {
    if (voiceStatusRef.current === "recording") {
      void stopVoiceRecording();
      return;
    }
    if (voiceStatusRef.current === "idle") {
      void startVoiceRecording();
    }
  }, [startVoiceRecording, stopVoiceRecording]);

  const onMicPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLButtonElement>) => {
      if ((typeof event.button === "number" && event.button !== 0) || controlsDisabled || !sttEnabled || voiceStatusRef.current !== "idle") {
        return;
      }
      clearHoldGesture();
      suppressNextClickRef.current = false;
      const pointerId = typeof event.pointerId === "number" ? event.pointerId : 0;
      holdPointerIdRef.current = pointerId;
      holdOriginYRef.current = typeof event.clientY === "number" ? event.clientY : 0;
      try {
        event.currentTarget.setPointerCapture?.(pointerId);
      } catch {}
      holdTimerRef.current = window.setTimeout(() => {
        holdTimerRef.current = null;
        if (holdPointerIdRef.current === null) return;
        holdActiveRef.current = true;
        suppressNextClickRef.current = true;
        setVoiceHolding(true);
        void startVoiceRecording();
      }, VOICE_HOLD_MS);
    },
    [clearHoldGesture, controlsDisabled, startVoiceRecording, sttEnabled],
  );

  const onMicPointerMove = useCallback((event: ReactPointerEvent<HTMLButtonElement>) => {
    const pointerId = typeof event.pointerId === "number" ? event.pointerId : 0;
    if (!holdActiveRef.current || holdPointerIdRef.current !== pointerId) return;
    const clientY = typeof event.clientY === "number" ? event.clientY : holdOriginYRef.current;
    const armed = holdOriginYRef.current - clientY > VOICE_CANCEL_DRAG_PX;
    if (armed !== cancelArmedRef.current) {
      cancelArmedRef.current = armed;
      setVoiceCancelArmed(armed);
    }
  }, []);

  const onMicPointerUp = useCallback(
    (event: ReactPointerEvent<HTMLButtonElement>) => {
      const pointerId = typeof event.pointerId === "number" ? event.pointerId : 0;
      if (holdPointerIdRef.current !== pointerId) return;
      try {
        event.currentTarget.releasePointerCapture?.(pointerId);
      } catch {}
      const wasHolding = holdActiveRef.current;
      const shouldCancel = cancelArmedRef.current;
      clearHoldGesture();
      if (suppressNextClickRef.current) scheduleSuppressClickReset();
      if (!wasHolding) return;
      if (shouldCancel) {
        cancelVoiceRecording();
      } else {
        void stopVoiceRecording();
      }
    },
    [cancelVoiceRecording, clearHoldGesture, scheduleSuppressClickReset, stopVoiceRecording],
  );

  const onMicPointerCancel = useCallback(
    (event: ReactPointerEvent<HTMLButtonElement>) => {
      const pointerId = typeof event.pointerId === "number" ? event.pointerId : 0;
      if (holdPointerIdRef.current !== pointerId) return;
      const wasHolding = holdActiveRef.current;
      clearHoldGesture();
      if (suppressNextClickRef.current) scheduleSuppressClickReset();
      if (wasHolding) cancelVoiceRecording();
    },
    [cancelVoiceRecording, clearHoldGesture, scheduleSuppressClickReset],
  );

  const onMicClick = useCallback(() => {
    if (suppressNextClickRef.current) {
      clearSuppressClickTimer();
      suppressNextClickRef.current = false;
      return;
    }
    toggleVoiceRecording();
  }, [clearSuppressClickTimer, toggleVoiceRecording]);

  useEffect(() => {
    voiceStatusRef.current = voiceStatus;
  }, [voiceStatus]);

  // Escape cancels active recording anywhere in the window without calling STT,
  // unless a top-level modal dialog is open and owns Escape.
  useEffect(() => {
    if (voiceStatus !== "recording" && !voiceHolding) return;
    const handleWindowKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      if (document.querySelector('[aria-modal="true"]')) return;
      event.preventDefault();
      event.stopPropagation();
      cancelVoiceRecording();
    };
    window.addEventListener("keydown", handleWindowKeyDown, true);
    return () => window.removeEventListener("keydown", handleWindowKeyDown, true);
  }, [cancelVoiceRecording, voiceHolding, voiceStatus]);

  const prevEffectDraftScopeRef = useRef(draftScopeKey);
  useEffect(() => {
    if (prevEffectDraftScopeRef.current === draftScopeKey) return;
    prevEffectDraftScopeRef.current = draftScopeKey;
    voiceStartingRef.current = false;
    stopOnStartRef.current = false;
    suppressNextClickRef.current = false;
    clearSuppressClickTimer();
    clearVoiceTimers();
    clearHoldGesture();
    if (micRecordingActiveRef.current) {
      micRecordingActiveRef.current = false;
      micRecorder.cancel();
    }
  }, [clearHoldGesture, clearSuppressClickTimer, clearVoiceTimers, draftScopeKey, micRecorder]);

  useEffect(
    () => () => {
      clearSuppressClickTimer();
      clearVoiceTimers();
      clearHoldGesture();
    },
    [clearHoldGesture, clearSuppressClickTimer, clearVoiceTimers],
  );

  return {
    voiceStatus,
    voiceElapsedSeconds,
    voiceLevel,
    voiceWaveSamples,
    voiceHolding,
    voiceCancelArmed,
    startVoiceRecording,
    stopVoiceRecording,
    cancelVoiceRecording,
    toggleVoiceRecording,
    micPointerHandlers: {
      onPointerDown: onMicPointerDown,
      onPointerMove: onMicPointerMove,
      onPointerUp: onMicPointerUp,
      onPointerCancel: onMicPointerCancel,
      onClick: onMicClick,
    },
    resetForScopeChange,
  };
}
