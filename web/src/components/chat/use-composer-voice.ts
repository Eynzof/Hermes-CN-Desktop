import { useCallback, useEffect, useRef, useState, type MutableRefObject } from "react";
import { useMicRecorder } from "@/hooks/use-mic-recorder";
import { transcribeAudioBlob, voiceErrorMessage } from "@/lib/voice";

export type ComposerVoiceStatus = "idle" | "recording" | "transcribing";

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
  const { handle: micRecorder, level: voiceLevel } = useMicRecorder();

  const voiceStatusRef = useRef<ComposerVoiceStatus>(voiceStatus);
  const voiceStartedAtRef = useRef(0);
  const voiceIntervalRef = useRef<number | null>(null);
  const voiceTimeoutRef = useRef<number | null>(null);
  const voiceSessionRef = useRef(0);
  const voiceProfileRef = useRef(voiceProfile);
  voiceProfileRef.current = voiceProfile;
  const micRecordingActiveRef = useRef(false);

  const clearVoiceTimers = useCallback(() => {
    if (voiceIntervalRef.current !== null) {
      window.clearInterval(voiceIntervalRef.current);
      voiceIntervalRef.current = null;
    }
    if (voiceTimeoutRef.current !== null) {
      window.clearTimeout(voiceTimeoutRef.current);
      voiceTimeoutRef.current = null;
    }
  }, []);

  const resetForScopeChange = useCallback(() => {
    voiceSessionRef.current += 1;
    if (voiceStatusRef.current !== "idle") {
      voiceStatusRef.current = "idle";
      setVoiceStatus("idle");
      setVoiceElapsedSeconds(0);
    }
  }, []);

  const stopVoiceRecording = useCallback(async () => {
    if (voiceStatusRef.current !== "recording") return;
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
      }
    }
  }, [clearVoiceTimers, draftScopeEpochRef, draftScopeKeyRef, insertTranscript, micRecorder, setSubmitError]);

  const startVoiceRecording = useCallback(async () => {
    if (controlsDisabled || voiceStatus !== "idle") return;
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

    setSubmitError("");
    try {
      await micRecorder.start({
        onError: (error) => {
          if (isStaleVoice()) return;
          setSubmitError(voiceErrorMessage(error, "录音失败"));
        },
      });
      if (isStaleVoice()) {
        void micRecorder.stop().catch(() => {});
        return;
      }
      micRecordingActiveRef.current = true;
      voiceStartedAtRef.current = Date.now();
      setVoiceElapsedSeconds(0);
      voiceStatusRef.current = "recording";
      setVoiceStatus("recording");
      voiceIntervalRef.current = window.setInterval(() => {
        if (isStaleVoice()) return;
        setVoiceElapsedSeconds((Date.now() - voiceStartedAtRef.current) / 1000);
      }, 250);
      voiceTimeoutRef.current = window.setTimeout(() => {
        if (isStaleVoice()) return;
        void stopVoiceRecording();
      }, maxRecordingSeconds * 1000);
    } catch (error) {
      if (isStaleVoice()) return;
      clearVoiceTimers();
      micRecordingActiveRef.current = false;
      voiceStatusRef.current = "idle";
      setVoiceStatus("idle");
      setSubmitError(voiceErrorMessage(error, "录音失败"));
    }
  }, [
    clearVoiceTimers,
    controlsDisabled,
    draftScopeEpochRef,
    draftScopeKeyRef,
    maxRecordingSeconds,
    micRecorder,
    setSubmitError,
    stopVoiceRecording,
    sttEnabled,
    voiceStatus,
  ]);

  const toggleVoiceRecording = useCallback(() => {
    if (voiceStatus === "recording") {
      void stopVoiceRecording();
      return;
    }
    if (voiceStatus === "idle") {
      void startVoiceRecording();
    }
  }, [startVoiceRecording, stopVoiceRecording, voiceStatus]);

  useEffect(() => {
    voiceStatusRef.current = voiceStatus;
  }, [voiceStatus]);

  const prevEffectDraftScopeRef = useRef(draftScopeKey);
  useEffect(() => {
    if (prevEffectDraftScopeRef.current === draftScopeKey) return;
    prevEffectDraftScopeRef.current = draftScopeKey;
    clearVoiceTimers();
    if (micRecordingActiveRef.current) {
      micRecordingActiveRef.current = false;
      void micRecorder.stop().catch(() => {});
    }
  }, [clearVoiceTimers, draftScopeKey, micRecorder]);

  useEffect(() => () => clearVoiceTimers(), [clearVoiceTimers]);

  return {
    voiceStatus,
    voiceElapsedSeconds,
    voiceLevel,
    toggleVoiceRecording,
    resetForScopeChange,
  };
}
