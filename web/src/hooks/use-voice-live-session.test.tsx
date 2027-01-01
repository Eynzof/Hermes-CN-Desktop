// @vitest-environment jsdom
import { StrictMode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as transport from "@/lib/transport";
import * as tauriSocket from "@/lib/voice-live-tauri-socket";
import { LiveVoiceCallBar } from "@/components/voice/live-voice-call-bar";
import { useVoiceLiveSession, type VoiceLiveSocketLike } from "./use-voice-live-session";

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete window.__HERMES_RUNTIME__;
});

function createFakeSocket(): VoiceLiveSocketLike & {
  sent: Array<string | ArrayBuffer | ArrayBufferView | Blob>;
  emitMessage: (data: string | ArrayBuffer | Uint8Array | Blob) => void;
  emitOpen: () => void;
  emitClose: (code?: number, wasClean?: boolean, reason?: string) => void;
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
    emitMessage(data: string | ArrayBuffer | Uint8Array | Blob) {
      sock.onmessage?.(new MessageEvent("message", { data }));
    },
    emitClose(code = 1000, wasClean = true, reason = "") {
      sock.readyState = 3;
      sock.onclose?.(new CloseEvent("close", { code, wasClean, reason }));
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

  it("H340b: uses Tauri native IPC socket bridge on Tauri desktop instead of opening browser WebSocket", async () => {
    window.__HERMES_RUNTIME__ = {
      platform: "tauri",
      connectionMode: "managed",
      backendReady: true,
      nativeGateway: true,
      currentProfile: "default",
    };
    const wsCtor = vi.fn();
    vi.stubGlobal("WebSocket", wsCtor);
    vi.spyOn(transport, "postJSON").mockResolvedValueOnce({
      ok: true,
      engine: "doubao-live",
      session_id: "sess-tauri-1",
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
    const fakeNativeSock = createFakeSocket();
    fakeNativeSock.readyState = 1;
    const openTauriSpy = vi
      .spyOn(tauriSocket, "openTauriVoiceLiveSocket")
      .mockResolvedValueOnce(fakeNativeSock);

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

    await waitFor(() => expect(openTauriSpy).toHaveBeenCalledTimes(1));
    expect(wsCtor).not.toHaveBeenCalled();
    expect(fakeNativeSock.sent[0]).toBe(JSON.stringify({ session_id: "sess-tauri-1" }));

    act(() => {
      fakeNativeSock.emitMessage(
        JSON.stringify({ type: "ready", format: "pcm_s16le", input_sample_rate: 16000, output_sample_rate: 24000, channels: 1 }),
      );
    });
    expect(screen.getByText("正在聆听")).toBeTruthy();
  });

  it("H340b: fails gracefully when older Tauri desktop binary lacks voice_live_open command", async () => {
    window.__HERMES_RUNTIME__ = {
      platform: "tauri",
      connectionMode: "managed",
      backendReady: true,
      nativeGateway: true,
      currentProfile: "default",
    };
    vi.spyOn(transport, "postJSON").mockResolvedValueOnce({
      ok: true,
      engine: "doubao-live",
      session_id: "sess-old-shell",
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
    vi.spyOn(tauriSocket, "openTauriVoiceLiveSocket").mockRejectedValueOnce(
      new tauriSocket.VoiceLiveNativeCommandMissingError(),
    );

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
    const errBanner = await screen.findByTestId("live-voice-call-error");
    expect(errBanner.textContent).toContain("当前桌面端版本暂不支持原生实时语音通道");
  });

  it("P1-3: gates sendPcmChunk by ready/mute, avoids StrictMode double mute, keeps mute on interrupt, handles Uint8Array/Blob, abnormal close, timeout, redial, profile switch, and unmount cleanup", async () => {
    vi.useFakeTimers();
    const sockets: Array<ReturnType<typeof createFakeSocket>> = [];
    const chunks: ArrayBuffer[] = [];
    const onClearPlaybackQueue = vi.fn();
    const onMuteChanged = vi.fn();

    vi.spyOn(transport, "postJSON").mockImplementation(async () => ({
      ok: true,
      engine: "doubao-live",
      session_id: `sess-${sockets.length + 1}`,
      expires_in: 10,
      transport: {
        type: "websocket",
        url: "/api/audio/transcribe-stream?purpose=doubao-live",
        format: "pcm_s16le",
        input_sample_rate: 16000,
        output_sample_rate: 24000,
        channels: 1,
      },
    }));

    let apiRef!: ReturnType<typeof useVoiceLiveSession>;
    function Harness({ profile }: { profile: string }) {
      const live = useVoiceLiveSession({
        profile,
        onAudioChunk: (buf) => chunks.push(buf),
        onClearPlaybackQueue,
        onMuteChanged,
        openSocket: async () => {
          const sock = createFakeSocket();
          sockets.push(sock);
          return sock;
        },
      });
      apiRef = live;
      return <LiveVoiceCallBar {...live.callBarProps} staticWaveform />;
    }

    const { rerender, unmount } = render(
      <StrictMode>
        <Harness profile="profile-a" />
      </StrictMode>,
    );

    // 1. Start call: while connecting (before "ready"), sendPcmChunk MUST drop PCM
    await act(async () => {
      void apiRef.startCall();
      await Promise.resolve();
      await Promise.resolve();
    });
    const sock1 = sockets[0]!;
    act(() => sock1.emitOpen());
    act(() => apiRef.sendPcmChunk(new Uint8Array([1, 2, 3, 4])));
    // Only init frame sent; PCM dropped before ready!
    expect(sock1.sent.length).toBe(1);

    // Become ready
    act(() => {
      sock1.emitMessage(
        JSON.stringify({ type: "ready", format: "pcm_s16le", input_sample_rate: 16000, output_sample_rate: 24000, channels: 1 }),
      );
    });
    act(() => apiRef.sendPcmChunk(new Uint8Array([5, 6, 7, 8])));
    expect(sock1.sent.length).toBe(2);

    // 2. Toggle mute under StrictMode: sends exactly ONCE, blocks PCM, and interrupt() preserves muted=true!
    act(() => apiRef.toggleMute());
    const muteFrames = sock1.sent.filter((item) => item === JSON.stringify({ type: "mute", muted: true }));
    expect(muteFrames.length).toBe(1);
    expect(onMuteChanged).toHaveBeenCalledTimes(1);

    act(() => apiRef.sendPcmChunk(new Uint8Array([9, 10])));
    expect(sock1.sent.length).toBe(3); // unchanged while muted

    act(() => apiRef.interrupt());
    expect(apiRef.state.muted).toBe(true); // interrupt must NOT desync local mute state!

    // 3. Binary Uint8Array and Blob frames both deliver ArrayBuffer to onAudioChunk
    act(() => sock1.emitMessage(new Uint8Array([11, 12, 13, 14])));
    expect(chunks.length).toBe(1);
    expect(chunks[0]!.byteLength).toBe(4);
    const fakeBlob = {
      arrayBuffer: async () => new Uint8Array([21, 22]).buffer,
    } as unknown as Blob;
    Object.setPrototypeOf(fakeBlob, Blob.prototype);
    await act(async () => {
      sock1.emitMessage(fakeBlob);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(chunks.length).toBe(2);
    expect(chunks[1]!.byteLength).toBe(2);

    // 4. Redialing mid-call sends stop on old socket and clears playback queue
    onClearPlaybackQueue.mockClear();
    await act(async () => {
      void apiRef.startCall();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(sock1.sent).toContain(JSON.stringify({ type: "stop" }));
    expect(onClearPlaybackQueue).toHaveBeenCalled();

    // 5. Connecting timeout (expires_in=10s -> 10_000ms) transitions to error & clears playback queue
    const sock2 = sockets[1]!;
    act(() => sock2.emitOpen());
    onClearPlaybackQueue.mockClear();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(11_000);
    });
    expect(apiRef.state.status).toBe("error");
    expect(sock2.closed).toBe(true);
    expect(onClearPlaybackQueue).toHaveBeenCalled();

    // 6. Abnormal WS close (4401) enters error instead of ended and clears playback queue
    await act(async () => {
      void apiRef.startCall();
      await Promise.resolve();
      await Promise.resolve();
    });
    const sock3 = sockets[2]!;
    act(() => sock3.emitOpen());
    onClearPlaybackQueue.mockClear();
    act(() => sock3.emitClose(4401, false, "unauthorized"));
    expect(apiRef.state.status).toBe("error");
    expect(onClearPlaybackQueue).toHaveBeenCalled();

    // 7. Profile switch auto-hangs-up old socket, sends stop, and clears playback queue
    await act(async () => {
      void apiRef.startCall();
      await Promise.resolve();
      await Promise.resolve();
    });
    const sock4 = sockets[3]!;
    act(() => {
      sock4.emitOpen();
      sock4.emitMessage(
        JSON.stringify({ type: "ready", format: "pcm_s16le", input_sample_rate: 16000, output_sample_rate: 24000, channels: 1 }),
      );
    });
    onClearPlaybackQueue.mockClear();
    rerender(
      <StrictMode>
        <Harness profile="profile-b" />
      </StrictMode>,
    );
    expect(sock4.sent).toContain(JSON.stringify({ type: "stop" }));
    expect(onClearPlaybackQueue).toHaveBeenCalled();
    expect(apiRef.state.status).toBe("idle");

    // 8. Unmount also clears playback queue
    onClearPlaybackQueue.mockClear();
    unmount();
    expect(onClearPlaybackQueue).toHaveBeenCalled();
  });

  it("H340b R2: surfaces pre-close server error frames and classifies code:null Tauri drops as error instead of ended", async () => {
    const handlers = new Map<string, (event: { payload: unknown }) => void>();
    const listen = vi.fn(async (event: string, handler: (event: { payload: unknown }) => void) => {
      handlers.set(event, handler);
      return vi.fn();
    }) as unknown as tauriSocket.VoiceLiveTauriListen;

    vi.spyOn(transport, "postJSON").mockResolvedValue({
      ok: true,
      engine: "doubao-live",
      session_id: "sess-r2",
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

    // Case A: Early server error frame followed immediately by code:null close before onmessage attaches
    let attempt = 0;
    const invoke = vi.fn(async (command: string, args?: Record<string, unknown>) => {
      const input = args?.input as { connectionId?: string } | undefined;
      if (command === "voice_live_open" && input?.connectionId === "conn-r2-0") {
        handlers.get("voice-live-text")!({
          payload: {
            connectionId: "conn-r2-0",
            data: JSON.stringify({ type: "error", message: "火山引擎控制台尚未开通实时语音资源" }),
          },
        });
        handlers.get("voice-live-closed")!({
          payload: { connectionId: "conn-r2-0", code: null, reason: "语音连接异常中断" },
        });
      }
      return undefined;
    });

    function Harness() {
      const live = useVoiceLiveSession({
        profile: "default",
        openSocket: (session, prof) => {
          const idx = attempt;
          attempt += 1;
          return tauriSocket.openTauriVoiceLiveSocket(session, prof, {
            invoke,
            listen,
            createConnectionId: () => `conn-r2-${idx}`,
          });
        },
      });
      return (
        <div>
          <button type="button" onClick={() => void live.startCall()}>
            发起通话
          </button>
          <span data-testid="live-status">{live.state.status}</span>
          <LiveVoiceCallBar {...live.callBarProps} staticWaveform />
        </div>
      );
    }

    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "发起通话" }));
    const earlyErr = await screen.findByTestId("live-voice-call-error");
    expect(earlyErr.textContent).toContain("火山引擎控制台尚未开通实时语音资源");
    expect(screen.getByTestId("live-status").textContent).toBe("error");

    // Case B: Mid-call transport crash (code: null) transitions to error, not ended
    fireEvent.click(screen.getByRole("button", { name: "发起通话" }));
    await waitFor(() => expect(attempt).toBe(2));
    act(() => {
      handlers.get("voice-live-text")!({
        payload: {
          connectionId: "conn-r2-1",
          data: JSON.stringify({
            type: "ready",
            format: "pcm_s16le",
            input_sample_rate: 16000,
            output_sample_rate: 24000,
            channels: 1,
          }),
        },
      });
    });
    expect(screen.getByTestId("live-status").textContent).toBe("active");

    act(() => {
      handlers.get("voice-live-closed")!({
        payload: { connectionId: "conn-r2-1", code: null, reason: "语音连接异常中断" },
      });
    });
    expect(screen.getByTestId("live-status").textContent).toBe("error");
    expect(screen.getByTestId("live-voice-call-error").textContent).toContain("实时语音连接意外中断");
  });
});
