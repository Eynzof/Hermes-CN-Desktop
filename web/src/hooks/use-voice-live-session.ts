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

export const VOICE_LIVE_NATIVE_UNAVAILABLE_NOTICE =
  "桌面原生端实时语音安全通道尚未接通，请等待对话页原生桥接上线或在 WebApp 端使用。";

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
  /** Optional override for the ready handshake timeout (ms). */
  readyTimeoutMs?: number;
  /** Optional custom socket factory (used by native interactive-ticket bridge or tests). */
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
const MIN_READY_TIMEOUT_MS = 5_000;
const MAX_READY_TIMEOUT_MS = 30_000;

class VoiceLiveNativeTransportError extends Error {
  constructor() {
    super(VOICE_LIVE_NATIVE_UNAVAILABLE_NOTICE);
    this.name = "VoiceLiveNativeTransportError";
  }
}

function isTauriNativeSurface(): boolean {
  return runtime.platform === "tauri" && !runtime.isGatewayWebapp();
}

async function defaultOpenVoiceLiveSocket(
  session: VoiceLiveSessionResponse,
  profile?: string | null,
): Promise<VoiceLiveSocketLike> {
  // P0 fail-closed: Tauri native gateway requires Origin-free interactive ticket WS bridge.
  // Never emit an unauthenticated WebView WebSocket that Core would reject with 4401/4403.
  if (isTauriNativeSurface()) {
    throw new VoiceLiveNativeTransportError();
  }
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

function viewToArrayBuffer(view: ArrayBufferView): ArrayBuffer {
  const copy = new Uint8Array(view.byteLength);
  copy.set(new Uint8Array(view.buffer, view.byteOffset, view.byteLength));
  return copy.buffer;
}

function isNormalCloseEvent(ev: CloseEvent | undefined): boolean {
  if (!ev) return false;
  return ev.wasClean === true && (ev.code === 1000 || ev.code === 1005);
}

function closeErrorMessage(ev: CloseEvent | undefined): string {
  const code = ev?.code ?? 0;
  if (code === 4401 || code === 4403) {
    return "实时语音鉴权失败或会话已失效，请重新发起通话。";
  }
  return "实时语音连接意外中断，请重新发起通话。";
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
  readyTimeoutMs,
  openSocket,
  onReadyAudio,
  onAudioChunk,
  onClearPlaybackQueue,
  onMuteChanged,
}: UseVoiceLiveSessionOptions = {}) {
  const [state, setState] = useState<VoiceLiveCallMachineState>(INITIAL_VOICE_LIVE_CALL_STATE);
  const stateRef = useRef<VoiceLiveCallMachineState>(state);
  stateRef.current = state;

  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const socketRef = useRef<VoiceLiveSocketLike | null>(null);
  const sessionEpochRef = useRef(0);
  const timerRef = useRef<number | null>(null);
  const readyTimerRef = useRef<number | null>(null);
  const prevProfileRef = useRef(profile);

  const callbacksRef = useRef({
    openSocket,
    onReadyAudio,
    onAudioChunk,
    onClearPlaybackQueue,
    onMuteChanged,
  });
  callbacksRef.current = {
    openSocket,
    onReadyAudio,
    onAudioChunk,
    onClearPlaybackQueue,
    onMuteChanged,
  };

  const commitState = useCallback(
    (
      updater:
        | VoiceLiveCallMachineState
        | ((prev: VoiceLiveCallMachineState) => VoiceLiveCallMachineState),
    ) => {
      setState((prev) => {
        const next = typeof updater === "function" ? updater(prev) : updater;
        stateRef.current = next;
        return next;
      });
    },
    [],
  );

  const stopElapsedTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const stopReadyTimer = useCallback(() => {
    if (readyTimerRef.current !== null) {
      window.clearTimeout(readyTimerRef.current);
      readyTimerRef.current = null;
    }
  }, []);

  const stopAllTimers = useCallback(() => {
    stopElapsedTimer();
    stopReadyTimer();
  }, [stopElapsedTimer, stopReadyTimer]);

  const closeSocket = useCallback((sendStop: boolean): boolean => {
    const ws = socketRef.current;
    socketRef.current = null;
    if (!ws) return false;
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
    return true;
  }, []);

  const startCall = useCallback(async () => {
    const epoch = ++sessionEpochRef.current;
    const hadSocket = closeSocket(true);
    stopAllTimers();
    if (hadSocket || stateRef.current.status === "active" || stateRef.current.status === "connecting") {
      callbacksRef.current.onClearPlaybackQueue?.();
    }
    setElapsedSeconds(0);

    const customOpenSocket = callbacksRef.current.openSocket;
    // P0 fail-closed BEFORE minting a one-time session_id when Tauri native lacks a bridge.
    if (!customOpenSocket && isTauriNativeSurface()) {
      const next: VoiceLiveCallMachineState = {
        ...INITIAL_VOICE_LIVE_CALL_STATE,
        status: "error",
        statusMessage: VOICE_LIVE_NATIVE_UNAVAILABLE_NOTICE,
      };
      stateRef.current = next;
      setState(next);
      return;
    }

    const connectingState: VoiceLiveCallMachineState = {
      ...INITIAL_VOICE_LIVE_CALL_STATE,
      status: "connecting",
    };
    stateRef.current = connectingState;
    setState(connectingState);

    try {
      const session = await createVoiceLiveSession(
        { engine, voice, model, history },
        profile,
      );
      if (sessionEpochRef.current !== epoch) return;

      const socketFactory = customOpenSocket ?? defaultOpenVoiceLiveSocket;
      const ws = await socketFactory(session, profile);
      if (sessionEpochRef.current !== epoch) {
        try {
          ws.close();
        } catch {}
        return;
      }

      socketRef.current = ws;

      const effectiveReadyTimeoutMs =
        typeof readyTimeoutMs === "number" && Number.isFinite(readyTimeoutMs) && readyTimeoutMs > 0
          ? readyTimeoutMs
          : Math.min(
              MAX_READY_TIMEOUT_MS,
              Math.max(MIN_READY_TIMEOUT_MS, Math.round((session.expiresIn || 60) * 1000)),
            );

      readyTimerRef.current = window.setTimeout(() => {
        if (sessionEpochRef.current !== epoch) return;
        readyTimerRef.current = null;
        if (stateRef.current.status !== "connecting") return;
        stopElapsedTimer();
        closeSocket(false);
        callbacksRef.current.onClearPlaybackQueue?.();
        commitState({
          ...INITIAL_VOICE_LIVE_CALL_STATE,
          status: "error",
          statusMessage: "连接实时语音超时，未收到服务就绪响应，请重试。",
        });
      }, effectiveReadyTimeoutMs);

      const sendInit = () => {
        if (sessionEpochRef.current !== epoch) return;
        ws.send(encodeVoiceLiveInitFrame(session.sessionId));
      };

      if (ws.readyState === WS_OPEN) {
        sendInit();
      } else {
        ws.onopen = sendInit;
      }

      const deliverAudioBuffer = (buffer: ArrayBuffer) => {
        if (sessionEpochRef.current !== epoch) return;
        callbacksRef.current.onAudioChunk?.(buffer);
        commitState((prev) => reduceVoiceLiveCallState(prev, { type: "speaking_audio" }));
      };

      ws.onmessage = (ev: MessageEvent) => {
        if (sessionEpochRef.current !== epoch) return;
        if (typeof ev.data === "string") {
          const parsed = parseVoiceLiveServerEvent(ev.data);
          if (!parsed) return;
          if (parsed.type === "ready") {
            stopReadyTimer();
            callbacksRef.current.onReadyAudio?.(parsed.audio);
            stopElapsedTimer();
            const startedAt = Date.now();
            timerRef.current = window.setInterval(() => {
              setElapsedSeconds(Math.floor((Date.now() - startedAt) / 1000));
            }, 1000);
          } else if (parsed.type === "interrupted") {
            callbacksRef.current.onClearPlaybackQueue?.();
          } else if (parsed.type === "mute") {
            callbacksRef.current.onMuteChanged?.(parsed.muted);
          } else if (parsed.type === "end" || parsed.type === "error") {
            stopAllTimers();
            closeSocket(false);
            callbacksRef.current.onClearPlaybackQueue?.();
          }
          commitState((prev) => reduceVoiceLiveCallState(prev, parsed));
          return;
        }
        if (ev.data instanceof ArrayBuffer) {
          deliverAudioBuffer(ev.data);
          return;
        }
        if (ArrayBuffer.isView(ev.data)) {
          deliverAudioBuffer(viewToArrayBuffer(ev.data));
          return;
        }
        if (typeof Blob !== "undefined" && ev.data instanceof Blob) {
          void ev.data
            .arrayBuffer()
            .then((buffer) => {
              deliverAudioBuffer(buffer);
            })
            .catch(() => {});
        }
      };

      ws.onerror = () => {
        if (sessionEpochRef.current !== epoch) return;
        stopAllTimers();
        callbacksRef.current.onClearPlaybackQueue?.();
        commitState((prev) =>
          prev.status === "ended"
            ? prev
            : { ...prev, status: "error", statusMessage: "实时语音连接异常，请重新发起通话。" },
        );
      };

      ws.onclose = (ev: CloseEvent) => {
        if (sessionEpochRef.current !== epoch) return;
        stopAllTimers();
        socketRef.current = null;
        callbacksRef.current.onClearPlaybackQueue?.();
        const normalClose = isNormalCloseEvent(ev);
        const message = closeErrorMessage(ev);
        commitState((prev) => {
          if (prev.status !== "active" && prev.status !== "connecting") return prev;
          if (normalClose) return { ...prev, status: "ended", muted: false };
          return { ...prev, status: "error", muted: false, statusMessage: message };
        });
      };
    } catch (error) {
      if (sessionEpochRef.current !== epoch) return;
      stopAllTimers();
      callbacksRef.current.onClearPlaybackQueue?.();
      if (error instanceof VoiceLiveNativeTransportError) {
        commitState({
          ...INITIAL_VOICE_LIVE_CALL_STATE,
          status: "error",
          statusMessage: error.message,
        });
      } else if (isUnsupportedVoiceLiveError(error)) {
        commitState({
          ...INITIAL_VOICE_LIVE_CALL_STATE,
          status: "unsupported",
          statusMessage: DOUBAO_KERNEL_UPGRADE_NOTICE,
        });
      } else {
        commitState({
          ...INITIAL_VOICE_LIVE_CALL_STATE,
          status: "error",
          statusMessage: voiceErrorMessage(error, "发起实时语音通话失败"),
        });
      }
    }
  }, [
    closeSocket,
    commitState,
    engine,
    history,
    model,
    profile,
    readyTimeoutMs,
    stopAllTimers,
    stopElapsedTimer,
    stopReadyTimer,
    voice,
  ]);

  const sendPcmChunk = useCallback((pcm: ArrayBuffer | Uint8Array) => {
    const ws = socketRef.current;
    if (!ws || ws.readyState !== WS_OPEN) return;
    if (stateRef.current.status !== "active" || stateRef.current.muted) return;
    ws.send(pcm);
  }, []);

  const toggleMute = useCallback(() => {
    if (stateRef.current.status !== "active") return;
    const nextMuted = !stateRef.current.muted;
    const nextState: VoiceLiveCallMachineState = { ...stateRef.current, muted: nextMuted };
    stateRef.current = nextState;
    setState(nextState);
    const ws = socketRef.current;
    if (ws && ws.readyState === WS_OPEN) {
      ws.send(encodeVoiceLiveMuteFrame(nextMuted));
    }
    callbacksRef.current.onMuteChanged?.(nextMuted);
  }, []);

  const interrupt = useCallback(() => {
    if (stateRef.current.status !== "active") return;
    const ws = socketRef.current;
    if (ws && ws.readyState === WS_OPEN) {
      ws.send(encodeVoiceLiveInterruptFrame());
    }
    callbacksRef.current.onClearPlaybackQueue?.();
    commitState((prev) => ({ ...prev, phase: "listening" }));
  }, [commitState]);

  const hangup = useCallback(() => {
    sessionEpochRef.current += 1;
    stopAllTimers();
    closeSocket(true);
    callbacksRef.current.onClearPlaybackQueue?.();
    commitState((prev) => ({ ...prev, status: "ended", muted: false }));
  }, [closeSocket, commitState, stopAllTimers]);

  // Hang up and reset immediately if the active profile changes.
  useEffect(() => {
    if (prevProfileRef.current === profile) return;
    prevProfileRef.current = profile;
    sessionEpochRef.current += 1;
    stopAllTimers();
    const hadSocket = closeSocket(true);
    if (hadSocket || stateRef.current.status === "active" || stateRef.current.status === "connecting") {
      callbacksRef.current.onClearPlaybackQueue?.();
    }
    setElapsedSeconds(0);
    stateRef.current = INITIAL_VOICE_LIVE_CALL_STATE;
    setState(INITIAL_VOICE_LIVE_CALL_STATE);
  }, [closeSocket, profile, stopAllTimers]);

  useEffect(
    () => () => {
      sessionEpochRef.current += 1;
      stopAllTimers();
      closeSocket(true);
      callbacksRef.current.onClearPlaybackQueue?.();
    },
    [closeSocket, stopAllTimers],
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
