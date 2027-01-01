// @vitest-environment jsdom
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as transport from "@/lib/transport";
import { GooseComposer } from "@/components/chat/goose-composer";
import { LiveVoiceCallBar } from "@/components/voice/live-voice-call-bar";
import type { VoiceLiveAudioEngine, VoiceLiveAudioEngineOptions } from "@/lib/voice-live-audio";
import type { VoiceLiveSocketLike } from "./use-voice-live-session";
import { useLiveVoiceCall } from "./use-live-voice-call";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function createFakeSocket(): VoiceLiveSocketLike & {
  sent: Array<string | ArrayBuffer | ArrayBufferView | Blob>;
  emitMessage: (data: string | ArrayBuffer) => void;
  closed: boolean;
} {
  const sent: Array<string | ArrayBuffer | ArrayBufferView | Blob> = [];
  const sock = {
    readyState: 1,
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
    emitMessage(data: string | ArrayBuffer) {
      sock.onmessage?.(new MessageEvent("message", { data }));
    },
  };
  return sock;
}

function createFakeEngine(opts: VoiceLiveAudioEngineOptions) {
  const acquireMic = vi.fn(async () => undefined);
  const startCapture = vi.fn(async () => "worklet" as const);
  const enqueuePlaybackPcm = vi.fn();
  const clearPlaybackQueue = vi.fn();
  const setMuted = vi.fn();
  const dispose = vi.fn();
  const engine = {
    acquireMic,
    startCapture,
    enqueuePlaybackPcm,
    clearPlaybackQueue,
    setMuted,
    dispose,
    triggerPcm: (pcm: ArrayBuffer) => opts.onPcmChunk?.(pcm),
  };
  return engine;
}

describe("useLiveVoiceCall + GooseComposer + LiveVoiceCallBar integration", () => {
  it("starts live call from composer button, docks LiveVoiceCallBar, disables dictation, supports mute/interrupt/hangup, and cleans up on session switch", async () => {
    const engines: Array<ReturnType<typeof createFakeEngine>> = [];
    const sockets: Array<ReturnType<typeof createFakeSocket>> = [];
    vi.spyOn(transport, "postJSON").mockResolvedValue({
      ok: true,
      engine: "doubao-live",
      session_id: "sess-chat-1",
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

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData(["env", "default"], {
      VOLCENGINE_VOICE_API_KEY: {
        is_set: true,
        redacted_value: "volc...key9",
        description: "",
        url: null,
        category: "voice",
        is_password: true,
        tools: [],
        advanced: false,
      },
    });
    qc.setQueryData(["audio-voice-live-status", "default"], {
      ok: true,
      supported: true,
      engines: { "doubao-live": { available: true } },
    });

    function ChatHarness({ sessionKey }: { sessionKey: string }) {
      const liveCall = useLiveVoiceCall({
        profile: "default",
        sessionKey,
        config: {
          stt: { enabled: true, provider: "doubao" },
          voice: { voice_chat_mode: "doubao-live", doubao_live: { speaker: "zh_female_vv_jupiter_bigtts" } },
        },
        createAudioEngine: (opts) => {
          const eng = createFakeEngine(opts);
          engines.push(eng);
          return eng as unknown as VoiceLiveAudioEngine;
        },
        openSocket: async () => {
          const sock = createFakeSocket();
          sockets.push(sock);
          return sock;
        },
      });
      return (
        <div>
          {liveCall.barProps ? <LiveVoiceCallBar {...liveCall.barProps} staticWaveform /> : null}
          <GooseComposer
            draftScopeKey={sessionKey}
            voiceConfig={{ stt: { enabled: true } }}
            liveVoiceCall={liveCall.composerControl}
          />
        </div>
      );
    }

    const { rerender } = render(
      <MemoryRouter>
        <QueryClientProvider client={qc}>
          <ChatHarness sessionKey="sess-a" />
        </QueryClientProvider>
      </MemoryRouter>,
    );

    // Live call button renders beside dictation mic button.
    const liveBtn = screen.getByTestId("composer-live-voice-btn");
    const micBtnBefore = screen.getByRole("button", { name: /语音输入/ }) as HTMLButtonElement;
    expect(micBtnBefore.disabled).toBe(false);

    // Clicking live call acquires mic FIRST, starts WS session, docks LiveVoiceCallBar, and disables dictation.
    fireEvent.click(liveBtn);
    await waitFor(() => expect(sockets.length).toBe(1));
    expect(engines[0]!.acquireMic).toHaveBeenCalledTimes(1);

    const sock = sockets[0]!;
    act(() => {
      sock.emitMessage(
        JSON.stringify({
          type: "ready",
          format: "pcm_s16le",
          input_sample_rate: 16000,
          output_sample_rate: 24000,
          channels: 1,
        }),
      );
    });
    expect(engines[0]!.startCapture).toHaveBeenCalledWith(16000);
    expect(screen.getByTestId("live-voice-call-bar")).toBeTruthy();

    // Dictation mic button is disabled while live voice call is active.
    const micBtnDuring = screen.getByRole("button", { name: "实时语音通话进行中" }) as HTMLButtonElement;
    expect(micBtnDuring.disabled).toBe(true);

    // Captured PCM flows through WS; incoming audio feeds 24kHz playback queue.
    act(() => engines[0]!.triggerPcm(new ArrayBuffer(960)));
    expect(sock.sent.some((item) => item instanceof ArrayBuffer && item.byteLength === 960)).toBe(true);

    act(() => sock.emitMessage(new ArrayBuffer(1920)));
    expect(engines[0]!.enqueuePlaybackPcm).toHaveBeenCalledWith(expect.any(ArrayBuffer), 24000, 1);

    // Interrupt clears playback queue immediately.
    fireEvent.click(screen.getByRole("button", { name: "打断" }));
    expect(engines[0]!.clearPlaybackQueue).toHaveBeenCalled();

    // Mute gates audio engine.
    fireEvent.click(screen.getByRole("button", { name: "静音" }));
    expect(engines[0]!.setMuted).toHaveBeenCalledWith(true);

    // Switching sessions tears down WS + disposes audio engine cleanly.
    rerender(
      <MemoryRouter>
        <QueryClientProvider client={qc}>
          <ChatHarness sessionKey="sess-b" />
        </QueryClientProvider>
      </MemoryRouter>,
    );
    expect(engines[0]!.dispose).toHaveBeenCalled();
    expect(sock.closed).toBe(true);
    expect(screen.queryByTestId("live-voice-call-bar")).toBeNull();
  });

  it("fails fast on denied microphone BEFORE creating a remote Doubao session", async () => {
    const postSpy = vi.spyOn(transport, "postJSON");
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData(["env", "default"], {
      VOLCENGINE_VOICE_API_KEY: {
        is_set: true,
        redacted_value: "volc...key9",
        description: "",
        url: null,
        category: "voice",
        is_password: true,
        tools: [],
        advanced: false,
      },
    });
    qc.setQueryData(["audio-voice-live-status", "default"], {
      ok: true,
      supported: true,
      engines: { "doubao-live": { available: true } },
    });

    function DeniedMicHarness() {
      const liveCall = useLiveVoiceCall({
        profile: "default",
        sessionKey: "sess-denied",
        config: { voice: { voice_chat_mode: "doubao-live" } },
        createAudioEngine: (opts) => {
          const eng = createFakeEngine(opts);
          eng.acquireMic.mockRejectedValueOnce(new Error("麦克风权限已被拒绝，请在系统设置中允许 Hermes 访问麦克风。"));
          return eng as unknown as VoiceLiveAudioEngine;
        },
      });
      return (
        <div>
          {liveCall.barProps ? <LiveVoiceCallBar {...liveCall.barProps} staticWaveform /> : null}
          <GooseComposer draftScopeKey="sess-denied" liveVoiceCall={liveCall.composerControl} />
        </div>
      );
    }

    render(
      <MemoryRouter>
        <QueryClientProvider client={qc}>
          <DeniedMicHarness />
        </QueryClientProvider>
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByTestId("composer-live-voice-btn"));
    const errBar = await screen.findByTestId("live-voice-call-error");
    expect(errBar.textContent).toContain("麦克风权限已被拒绝");
    expect(postSpy).not.toHaveBeenCalled();
  });

  it("shows actionable setup hint with /voice action when doubao-live mode lacks credentials", async () => {
    const onOpenVoiceSettings = vi.fn();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData(["env", "default"], {});
    qc.setQueryData(["audio-voice-live-status", "default"], {
      ok: true,
      supported: true,
      engines: { "doubao-live": { available: false, reason: "missing_credentials" } },
    });

    function MissingCredsHarness() {
      const liveCall = useLiveVoiceCall({
        profile: "default",
        sessionKey: "sess-nocreds",
        config: { voice: { voice_chat_mode: "doubao-live" } },
        onOpenVoiceSettings,
      });
      return (
        <div>
          {liveCall.barProps ? <LiveVoiceCallBar {...liveCall.barProps} staticWaveform /> : null}
          <GooseComposer draftScopeKey="sess-nocreds" liveVoiceCall={liveCall.composerControl} />
        </div>
      );
    }

    render(
      <MemoryRouter>
        <QueryClientProvider client={qc}>
          <MissingCredsHarness />
        </QueryClientProvider>
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByTestId("composer-live-voice-btn"));
    const errBar = await screen.findByTestId("live-voice-call-error");
    expect(errBar.textContent).toContain("尚未配置豆包语音凭据");
    fireEvent.click(screen.getByRole("button", { name: "前往语音设置" }));
    expect(onOpenVoiceSettings).toHaveBeenCalledTimes(1);
  });
});
