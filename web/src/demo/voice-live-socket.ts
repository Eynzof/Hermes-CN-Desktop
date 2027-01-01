import type { VoiceLiveSocketLike } from "@/hooks/use-voice-live-session";
import type { VoiceLiveSessionResponse } from "@/lib/voice-live-protocol";

/**
 * In-memory simulated live voice socket for Demo Mode (`?demo=1`).
 * Emits realistic ready / user transcript / assistant reply events and honors
 * mute, interrupt, and stop control frames without opening real network sockets.
 */
export async function openDemoVoiceLiveSocket(
  _session: VoiceLiveSessionResponse,
): Promise<VoiceLiveSocketLike> {
  let readyState = 1;
  let closed = false;
  const timers: number[] = [];

  const clearTimers = () => {
    while (timers.length > 0) {
      window.clearTimeout(timers.pop());
    }
  };

  const emitJson = (payload: Record<string, unknown>) => {
    if (closed || readyState !== 1) return;
    socket.onmessage?.(new MessageEvent("message", { data: JSON.stringify(payload) }));
  };

  const schedule = (ms: number, fn: () => void) => {
    const id = window.setTimeout(() => {
      if (!closed && readyState === 1) fn();
    }, ms);
    timers.push(id);
  };

  const socket: VoiceLiveSocketLike = {
    get readyState() {
      return readyState;
    },
    set readyState(next: number) {
      readyState = next;
    },
    binaryType: "arraybuffer",
    onopen: null,
    onmessage: null,
    onerror: null,
    onclose: null,
    send(data) {
      if (closed || readyState !== 1 || typeof data !== "string") return;
      try {
        const frame = JSON.parse(data) as Record<string, unknown>;
        if (typeof frame.session_id === "string") {
          schedule(40, () => {
            emitJson({
              type: "ready",
              format: "pcm_s16le",
              input_sample_rate: 16000,
              output_sample_rate: 24000,
              channels: 1,
            });
          });
          schedule(120, () => {
            emitJson({
              type: "transcript",
              role: "user",
              text: "帮我总结一下当前分支的语音模块改动重点。",
              final: true,
            });
          });
          schedule(240, () => {
            emitJson({ type: "thinking" });
          });
          schedule(420, () => {
            emitJson({
              type: "transcript",
              role: "assistant",
              text: "已整理好：新版 API Key 设为默认并折叠旧版凭据，全双工音频链路支持 16kHz 采集与 24kHz 实时插话播报。",
              final: false,
            });
            if (!closed && readyState === 1) {
              // Emit a tiny silent 24 kHz PCM frame so LiveVoiceCallBar enters speaking phase cleanly.
              socket.onmessage?.(new MessageEvent("message", { data: new ArrayBuffer(960) }));
            }
          });
          return;
        }
        if (frame.type === "interrupt") {
          clearTimers();
          emitJson({ type: "interrupted" });
          return;
        }
        if (frame.type === "mute") {
          emitJson({ type: "mute", muted: frame.muted === true });
          return;
        }
        if (frame.type === "stop") {
          clearTimers();
          emitJson({ type: "end" });
        }
      } catch {
        // Ignore malformed test frames.
      }
    },
    close() {
      if (closed) return;
      closed = true;
      readyState = 3;
      clearTimers();
    },
  };

  return socket;
}
