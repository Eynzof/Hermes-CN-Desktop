import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { sanitizeTextForSpeech, speakText, voiceErrorMessage } from "@/lib/voice";

export type SpeechPlaybackStatus = "idle" | "preparing" | "speaking";

export interface SpeechPlaybackState {
  messageId: string | null;
  status: SpeechPlaybackStatus;
}

export interface SpeechPlaybackError {
  message: string;
  messageId: string;
}

export interface SpeechPlaybackControls {
  error: SpeechPlaybackError | null;
  onSpeak: (messageId: string, text: string) => void;
  onStop: () => void;
  state: SpeechPlaybackState;
}

/**
 * 朗读消息：同一时间只念一条，换一条念或卸载时停掉上一条。普通对话和群聊共用。
 * `play` 给自动朗读用（等念完才返回），按钮用 `controls`。
 */
export function useSpeechPlayback(profile?: string | null): {
  controls: SpeechPlaybackControls;
  play: (messageId: string, text: string) => Promise<void>;
} {
  const profileRef = useRef(profile);
  profileRef.current = profile;
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const stopRef = useRef<(() => void) | null>(null);
  const sequenceRef = useRef(0);
  const [state, setState] = useState<SpeechPlaybackState>({ messageId: null, status: "idle" });
  const [error, setError] = useState<SpeechPlaybackError | null>(null);

  const release = useCallback(() => {
    sequenceRef.current += 1;
    stopRef.current?.();
    stopRef.current = null;
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.src = "";
      audioRef.current.load();
      audioRef.current = null;
    }
  }, []);

  const stop = useCallback(() => {
    release();
    setState({ messageId: null, status: "idle" });
  }, [release]);

  const play = useCallback(async (messageId: string, text: string) => {
    const speakableText = sanitizeTextForSpeech(text);
    if (!speakableText) {
      setError({ messageId, message: "这条消息没有可以朗读的文字。" });
      return;
    }

    stop();
    const ownSequence = sequenceRef.current;
    setError(null);
    setState({ messageId, status: "preparing" });

    try {
      const response = await speakText(speakableText, profileRef.current);
      if (sequenceRef.current !== ownSequence) return;

      const audio = new Audio(response.data_url);
      audioRef.current = audio;
      setState({ messageId, status: "speaking" });

      await new Promise<void>((resolve, reject) => {
        const cleanup = () => {
          audio.removeEventListener("ended", onEnded);
          audio.removeEventListener("error", onError);
          if (stopRef.current === onStop) stopRef.current = null;
        };
        const onEnded = () => {
          cleanup();
          resolve();
        };
        const onError = () => {
          cleanup();
          reject(new Error("音频播放失败"));
        };
        const onStop = () => {
          cleanup();
          resolve();
        };
        stopRef.current = onStop;
        audio.addEventListener("ended", onEnded, { once: true });
        audio.addEventListener("error", onError, { once: true });
        void audio.play().catch(reject);
      });

      if (sequenceRef.current !== ownSequence) return;
      audioRef.current = null;
      setState({ messageId: null, status: "idle" });
    } catch (err) {
      if (sequenceRef.current !== ownSequence) return;
      audioRef.current = null;
      stopRef.current = null;
      setState({ messageId: null, status: "idle" });
      setError({ messageId, message: voiceErrorMessage(err, "朗读失败") });
    }
  }, [stop]);

  useEffect(() => release, [release]);

  const controls = useMemo<SpeechPlaybackControls>(() => ({
    error,
    onSpeak: (messageId, text) => void play(messageId, text),
    onStop: stop,
    state,
  }), [error, play, state, stop]);

  return { controls, play };
}
