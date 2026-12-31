import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { LiveVoiceCallBarProps } from "@/components/voice/live-voice-call-bar";
import { runtime } from "@/lib/runtime";
import {
  buildGatewayWebappSubprotocols,
  buildWebappWsTarget,
  mintWebappSocketTicket,
} from "@/lib/webapp-auth";
import { DOUBAO_KERNEL_UPGRADE_NOTICE, voiceErrorMessage } from "@/lib/voice";
import { DOUBAO_LIVE_PROVIDER_ID } from "@/lib/voice-config";
import {
  INITIAL_VOICE_LIVE_CALL_STATE,
  buildVoiceLiveWsPath,
  createVoiceLiveSession,
  encodeVoiceLiveInitFrame,
  encodeVoiceLiveInterruptFrame,
  encodeVoiceLiveMuteFrame,
  encodeVoiceLiveStopFrame,
  isUnsupportedVoiceLiveError,
  parseVoiceLiveServerEvent,
  reduceVoiceLiveCallState,
  type VoiceLiveAudioSpec,
  type VoiceLiveCallMachineState,
  type VoiceLiveSessionResponse,
} from "@/lib/voice-live-protocol";

export interface VoiceLiveSocketLike {
  readyState: number;
  binaryType: string;
  onopen: ((ev: Event) => void) | null;
  onmessage: ((ev: MessageEvent) => void) | null;
  onerror: ((ev: Event) => void) | null;
  onclose: ((ev: CloseEvent) => void) | null;
  send(data: string | ArrayBuffer | ArrayBufferView | Blob): void;
  close(code?: number, reason?: string): void;
}

export interface UseVoiceLiveSessionOptions {
  profile?: string | null;
  engine?: string;
  voice?: string;
  model?: string;
  providerLabel?: string;
  voiceLabel?: string;
  latencyMs?: number | null;
  history?: Array<{ role: string; content: string }>;
  /** Optional custom socket factory (used by native bridge or tests). */
  openSocket?: (
    session: VoiceLiveSessionResponse,
    profile?: string | null,
  ) => Promise<VoiceLiveSocketLike>;
  onReadyAudio?: (spec: VoiceLiveAudioSpec) => void;
  onAudioChunk?: (chunk: ArrayBuffer) => void;
  onClearPlaybackQueue?: () => void;
  onMuteChanged?: (muted: boolean) => void;
}

const WS_OPEN = 1;

async function defaultOpenVoiceLiveSocket(
  session: VoiceLiveSessionResponse,
  profile?: string | null,
): Promise<VoiceLiveSocketLike> {
  const wsPath = buildVoiceLiveWsPath(session.transport.url, profile);
  if (runtime.isGatewayWebapp()) {
    const { ticket } = await mintWebappSocketTicket("transcribe-stream", { profile });
    const target = new URL(buildWebappWsTarget(wsPath.split("?")[0]));
    const queryIndex = wsPath.indexOf("?");
    if (queryIndex >= 0) target.search = wsPath.slice(queryIndex);
    const ws = new WebSocket(target.toString(), buildGatewayWebappSubprotocols(ticket));
    ws.binaryType = "arraybuffer";
    return ws;
  }
  const baseUrl = new URL(
    runtime.getGatewayUrl(),
    typeof window === "undefined" ? "http://localhost" : window.location.href,
  );
  baseUrl.protocol = baseUrl.protocol === "https:" || baseUrl.protocol === "wss:" ? "wss:" : "ws:";
  const prefix = baseUrl.pathname.endsWith("/api/ws")
    ? baseUrl.pathname.slice(0, -"/api/ws".length)
    : "";
  const [pathnamePart, searchPart] = wsPath.split("?");
  baseUrl.pathname = `${prefix}${pathnamePart}`;
  const mergedParams = new URLSearchParams(searchPart ?? "");
  for (const [k, v] of baseUrl.searchParams.entries()) {
    if (!mergedParams.has(k)) mergedParams.set(k, v);
  }
  baseUrl.search = mergedParams.toString();
  const ws = new WebSocket(baseUrl.toString());
  ws.binaryType = "arraybuffer";
  return ws;
}

export function useVoiceLiveSession({
  profile,
  engine = DOUBAO_LIVE_PROVIDER_ID,
  voice,
  model,
  providerLabel = "豆包实时语音",
  voiceLabel = "VV",
  latencyMs = null,
  history,
  openSocket = defaultOpenVoiceLiveSocket,
  onReadyAudio,
  onAudioChunk,
  onClearPlaybackQueue,
  onMuteChanged,
}: UseVoiceLiveSessionOptions = {}) {
  const [state, setState] = useState<VoiceLiveCallMachineState>(INITIAL_VOICE_LIVE_CALL_STATE);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const socketRef = useRef<VoiceLiveSocketLike | null>(null);
  const sessionEpochRef = useRef(0);
  const timerRef = useRef<number | null>(null);

  const stopTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const closeSocket = useCallback((sendStop: boolean) => {
    const ws = socketRef.current;
    socketRef.current = null;
    if (!ws) return;
    ws.onopen = null;
    ws.onmessage = null;
    ws.onerror = null;
    ws.onclose = null;
    try {
      if (sendStop && ws.readyState === WS_OPEN) {
        ws.send(encodeVoiceLiveStopFrame());
      }
      ws.close(1000, "call_ended");
    } catch {
      // Ignore already-closing sockets.
    }
  }, []);

  const startCall = useCallback(async () => {
    const epoch = ++sessionEpochRef.current;
    closeSocket(false);
    stopTimer();
    setElapsedSeconds(0);
    setState({
      ...INITIAL_VOICE_LIVE_CALL_STATE,
      status: "connecting",
    });

    try {
      const session = await createVoiceLiveSession(
        { engine, voice, model, history },
        profile,
      );
      if (sessionEpochRef.current !== epoch) return;

      const ws = await openSocket(session, profile);
      if (sessionEpochRef.current !== epoch) {
        try {
          ws.close();
        } catch {}
        return;
      }

      socketRef.current = ws;

      const sendInit = () => {
        if (sessionEpochRef.current !== epoch) return;
        ws.send(encodeVoiceLiveInitFrame(session.sessionId));
      };

      if (ws.readyState === WS_OPEN) {
        sendInit();
      } else {
        ws.onopen = sendInit;
      }

      ws.onmessage = (ev: MessageEvent) => {
        if (sessionEpochRef.current !== epoch) return;
        if (typeof ev.data === "string") {
          const parsed = parseVoiceLiveServerEvent(ev.data);
          if (!parsed) return;
          if (parsed.type === "ready") {
            onReadyAudio?.(parsed.audio);
            stopTimer();
            const startedAt = Date.now();
            timerRef.current = window.setInterval(() => {
              setElapsedSeconds(Math.floor((Date.now() - startedAt) / 1000));
            }, 1000);
          } else if (parsed.type === "interrupted") {
            onClearPlaybackQueue?.();
          } else if (parsed.type === "mute") {
            onMuteChanged?.(parsed.muted);
          } else if (parsed.type === "end" || parsed.type === "error") {
            stopTimer();
            closeSocket(false);
          }
          setState((prev) => reduceVoiceLiveCallState(prev, parsed));
          return;
        }
        if (ev.data instanceof ArrayBuffer) {
          onAudioChunk?.(ev.data);
          setState((prev) => reduceVoiceLiveCallState(prev, { type: "speaking_audio" }));
        }
      };

      ws.onerror = () => {
        if (sessionEpochRef.current !== epoch) return;
        stopTimer();
        setState((prev) =>
          prev.status === "ended"
            ? prev
            : { ...prev, status: "error", statusMessage: "实时语音连接异常，请重新发起通话。" },
        );
      };

      ws.onclose = () => {
        if (sessionEpochRef.current !== epoch) return;
        stopTimer();
        socketRef.current = null;
        setState((prev) =>
          prev.status === "active" || prev.status === "connecting"
            ? { ...prev, status: "ended", muted: false }
            : prev,
        );
      };
    } catch (error) {
      if (sessionEpochRef.current !== epoch) return;
      stopTimer();
      if (isUnsupportedVoiceLiveError(error)) {
        setState({
          ...INITIAL_VOICE_LIVE_CALL_STATE,
          status: "unsupported",
          statusMessage: DOUBAO_KERNEL_UPGRADE_NOTICE,
        });
      } else {
        setState({
          ...INITIAL_VOICE_LIVE_CALL_STATE,
          status: "error",
          statusMessage: voiceErrorMessage(error, "发起实时语音通话失败"),
        });
      }
    }
  }, [
    closeSocket,
    engine,
    history,
    model,
    onAudioChunk,
    onClearPlaybackQueue,
    onMuteChanged,
    onReadyAudio,
    openSocket,
    profile,
    stopTimer,
    voice,
  ]);

  const sendPcmChunk = useCallback((pcm: ArrayBuffer | Uint8Array) => {
    const ws = socketRef.current;
    if (!ws || ws.readyState !== WS_OPEN) return;
    ws.send(pcm);
  }, []);

  const toggleMute = useCallback(() => {
    setState((prev) => {
      const nextMuted = !prev.muted;
      const ws = socketRef.current;
      if (ws && ws.readyState === WS_OPEN) {
        ws.send(encodeVoiceLiveMuteFrame(nextMuted));
      }
      onMuteChanged?.(nextMuted);
      return { ...prev, muted: nextMuted };
    });
  }, [onMuteChanged]);

  const interrupt = useCallback(() => {
    const ws = socketRef.current;
    if (ws && ws.readyState === WS_OPEN) {
      ws.send(encodeVoiceLiveInterruptFrame());
    }
    onClearPlaybackQueue?.();
    setState((prev) => ({ ...prev, muted: false, phase: "listening" }));
  }, [onClearPlaybackQueue]);

  const hangup = useCallback(() => {
    sessionEpochRef.current += 1;
    stopTimer();
    closeSocket(true);
    onClearPlaybackQueue?.();
    setState((prev) => ({ ...prev, status: "ended", muted: false }));
  }, [closeSocket, onClearPlaybackQueue, stopTimer]);

  useEffect(
    () => () => {
      sessionEpochRef.current += 1;
      stopTimer();
      closeSocket(true);
    },
    [closeSocket, stopTimer],
  );

  const callBarProps: LiveVoiceCallBarProps = useMemo(
    () => ({
      status: state.status,
      phase: state.phase,
      muted: state.muted,
      providerLabel,
      voiceLabel,
      latencyMs,
      elapsedSeconds,
      transcript: state.transcript,
      statusMessage: state.statusMessage,
      onToggleMute: toggleMute,
      onInterrupt: interrupt,
      onHangup: hangup,
      onRedial: () => void startCall(),
    }),
    [
      elapsedSeconds,
      hangup,
      interrupt,
      latencyMs,
      providerLabel,
      startCall,
      state.muted,
      state.phase,
      state.status,
      state.statusMessage,
      state.transcript,
      toggleMute,
      voiceLabel,
    ],
  );

  return {
    state,
    elapsedSeconds,
    startCall,
    redial: startCall,
    toggleMute,
    interrupt,
    hangup,
    sendPcmChunk,
    callBarProps,
  };
}
