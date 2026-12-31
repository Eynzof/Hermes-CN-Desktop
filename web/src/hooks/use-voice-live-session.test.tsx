// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as transport from "@/lib/transport";
import { LiveVoiceCallBar } from "@/components/voice/live-voice-call-bar";
import { useVoiceLiveSession, type VoiceLiveSocketLike } from "./use-voice-live-session";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function createFakeSocket(): VoiceLiveSocketLike & {
  sent: Array<string | ArrayBuffer | ArrayBufferView | Blob>;
  emitMessage: (data: string | ArrayBuffer) => void;
  emitOpen: () => void;
  closed: boolean;
} {
  const sent: Array<string | ArrayBuffer | ArrayBufferView | Blob> = [];
  const sock = {
    readyState: 0,
    binaryType: "arraybuffer",
    onopen: null as ((ev: Event) => void) | null,
    onmessage: null as ((ev: MessageEvent) => void) | null,
    onerror: null as ((ev: Event) => void) | null,
    onclose: null as ((ev: CloseEvent) => void) | null,
    sent,
    closed: false,
    send(data: string | ArrayBuffer | ArrayBufferView | Blob) {
      sent.push(data);
    },
    close() {
      sock.readyState = 3;
      sock.closed = true;
    },
    emitOpen() {
      sock.readyState = 1;
      sock.onopen?.(new Event("open"));
    },
    emitMessage(data: string | ArrayBuffer) {
      sock.onmessage?.(new MessageEvent("message", { data }));
    },
  };
  return sock;
}

describe("useVoiceLiveSession + LiveVoiceCallBar integration (H301)", () => {
  it("runs full WS session_id handshake, transcripts, speaking audio, interrupt, mute, stop, and redial with fresh session_id", async () => {
    const sockets: Array<ReturnType<typeof createFakeSocket>> = [];
    const onClearPlaybackQueue = vi.fn();
    const postSpy = vi
      .spyOn(transport, "postJSON")
      .mockResolvedValueOnce({
        ok: true,
        engine: "doubao-live",
        session_id: "sess-1",
        expires_in: 60,
        transport: {
          type: "websocket",
          url: "/api/audio/transcribe-stream?purpose=doubao-live",
          format: "pcm_s16le",
          input_sample_rate: 16000,
          output_sample_rate: 24000,
          channels: 1,
        },
      })
      .mockResolvedValueOnce({
        ok: true,
        engine: "doubao-live",
        session_id: "sess-2",
        expires_in: 60,
        transport: {
          type: "websocket",
          url: "/api/audio/transcribe-stream?purpose=doubao-live",
          format: "pcm_s16le",
          input_sample_rate: 16000,
          output_sample_rate: 24000,
          channels: 1,
        },
      });

    function Harness() {
      const live = useVoiceLiveSession({
        profile: "default",
        voiceLabel: "VV",
        onClearPlaybackQueue,
        openSocket: async () => {
          const sock = createFakeSocket();
          sockets.push(sock);
          return sock;
        },
      });
      return (
        <div>
          <button type="button" onClick={() => void live.startCall()}>
            发起通话
          </button>
          <LiveVoiceCallBar {...live.callBarProps} staticWaveform />
        </div>
      );
    }

    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "发起通话" }));

    await waitFor(() => expect(sockets.length).toBe(1));
    const sock1 = sockets[0]!;
    act(() => sock1.emitOpen());
    expect(sock1.sent[0]).toBe(JSON.stringify({ session_id: "sess-1" }));

    act(() => {
      sock1.emitMessage(
        JSON.stringify({ type: "ready", format: "pcm_s16le", input_sample_rate: 16000, output_sample_rate: 24000, channels: 1 }),
      );
      sock1.emitMessage(
        JSON.stringify({ type: "transcript", role: "user", text: "明天十点开会", final: true }),
      );
      sock1.emitMessage(new ArrayBuffer(640));
      sock1.emitMessage(
        JSON.stringify({ type: "transcript", role: "assistant", text: "好的，已记下。", final: false }),
      );
    });

    expect(screen.getByText("正在回复")).toBeTruthy();
    expect(screen.getByText("明天十点开会")).toBeTruthy();
    expect(screen.getByText("好的，已记下。")).toBeTruthy();

    // Interrupt sends {"type":"interrupt"} and clears playback queue
    fireEvent.click(screen.getByRole("button", { name: "打断" }));
    expect(sock1.sent).toContain(JSON.stringify({ type: "interrupt" }));
    expect(onClearPlaybackQueue).toHaveBeenCalledTimes(1);

    // Mute sends {"type":"mute","muted":true}
    fireEvent.click(screen.getByRole("button", { name: "静音" }));
    expect(sock1.sent).toContain(JSON.stringify({ type: "mute", muted: true }));
    expect(screen.getByText("已静音")).toBeTruthy();

    // Hangup sends {"type":"stop"} and renders ended bar with redial
    fireEvent.click(screen.getByRole("button", { name: "挂断" }));
    expect(sock1.sent).toContain(JSON.stringify({ type: "stop" }));
    expect(screen.getByTestId("live-voice-call-ended")).toBeTruthy();

    // Redial mints a brand-new one-time session_id ("sess-2")
    fireEvent.click(screen.getByRole("button", { name: "重新发起通话" }));
    await waitFor(() => expect(sockets.length).toBe(2));
    expect(postSpy).toHaveBeenCalledTimes(2);
    act(() => sockets[1]!.emitOpen());
    expect(sockets[1]!.sent[0]).toBe(JSON.stringify({ session_id: "sess-2" }));
  });

  it("downgrades gracefully to unsupported notice on legacy cn.18 HTTP 404", async () => {
    vi.spyOn(transport, "postJSON").mockRejectedValueOnce(new Error("HTTP 404: Not Found"));

    function Harness() {
      const live = useVoiceLiveSession({ profile: "default" });
      return (
        <div>
          <button type="button" onClick={() => void live.startCall()}>
            发起通话
          </button>
          <LiveVoiceCallBar {...live.callBarProps} staticWaveform />
        </div>
      );
    }

    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "发起通话" }));
    const notice = await screen.findByTestId("live-voice-call-unsupported");
    expect(notice.textContent).toContain("当前内核版本暂未开启豆包实时语音接口");
  });
});
