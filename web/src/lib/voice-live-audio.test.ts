// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  VoiceLiveAudioEngine,
  computeFloat32Rms,
  computePcm16Rms,
  float32ToPcm16Le,
  pcm16LeToFloat32,
  resampleFloat32Linear,
  resolveVoiceLiveWorkletUrl,
} from "./voice-live-audio";

function createFakeMediaStream() {
  const stop = vi.fn();
  const track = { stop, enabled: true } as unknown as MediaStreamTrack;
  const stream = {
    getTracks: () => [track],
  } as unknown as MediaStream;
  return { stream, track, stop };
}

function createFakeAudioContext(sampleRate = 48000, withWorklet = false) {
  let currentTime = 0.5;
  const createdSources: Array<{
    buffer: AudioBuffer | null;
    startedAt: number | null;
    stopped: boolean;
    disconnected: boolean;
    onended: (() => void) | null;
    connect: ReturnType<typeof vi.fn>;
    disconnect: ReturnType<typeof vi.fn>;
    start: ReturnType<typeof vi.fn>;
    stop: ReturnType<typeof vi.fn>;
  }> = [];
  let scriptProcessor: {
    onaudioprocess: ((ev: AudioProcessingEvent) => void) | null;
    connect: ReturnType<typeof vi.fn>;
    disconnect: ReturnType<typeof vi.fn>;
  } | null = null;
  const close = vi.fn(async () => {
    ctx.state = "closed";
  });
  const resume = vi.fn(async () => {
    ctx.state = "running";
  });
  const addModule = vi.fn(async () => undefined);

  const ctx = {
    sampleRate,
    state: "running" as AudioContextState,
    destination: {} as AudioDestinationNode,
    get currentTime() {
      return currentTime;
    },
    setCurrentTime(next: number) {
      currentTime = next;
    },
    audioWorklet: withWorklet ? { addModule } : undefined,
    resume,
    close,
    createGain: vi.fn(() => ({
      gain: { value: 1 },
      connect: vi.fn(),
      disconnect: vi.fn(),
    })),
    createMediaStreamSource: vi.fn(() => ({
      connect: vi.fn(),
      disconnect: vi.fn(),
    })),
    createScriptProcessor: vi.fn(() => {
      scriptProcessor = {
        onaudioprocess: null,
        connect: vi.fn(),
        disconnect: vi.fn(),
      };
      return scriptProcessor as unknown as ScriptProcessorNode;
    }),
    createBuffer: vi.fn((channels: number, length: number, rate: number) => {
      const channelData = Array.from({ length: channels }, () => new Float32Array(length));
      return {
        numberOfChannels: channels,
        length,
        sampleRate: rate,
        duration: length / rate,
        getChannelData: (ch: number) => channelData[ch]!,
      } as unknown as AudioBuffer;
    }),
    createBufferSource: vi.fn(() => {
      const src = {
        buffer: null as AudioBuffer | null,
        startedAt: null as number | null,
        stopped: false,
        disconnected: false,
        onended: null as (() => void) | null,
        connect: vi.fn(),
        disconnect: vi.fn(() => {
          src.disconnected = true;
        }),
        start: vi.fn((when = 0) => {
          src.startedAt = when;
        }),
        stop: vi.fn(() => {
          src.stopped = true;
        }),
      };
      createdSources.push(src);
      return src as unknown as AudioBufferSourceNode;
    }),
  };

  return {
    ctx: ctx as unknown as AudioContext,
    raw: ctx,
    createdSources,
    getScriptProcessor: () => scriptProcessor,
    addModule,
    close,
  };
}

describe("voice-live-audio pure DSP helpers", () => {
  it("resolves a CSP-safe 'self' AudioWorklet URL without blob: scheme", () => {
    const url = resolveVoiceLiveWorkletUrl();
    expect(url).toContain("/audio/voice-live-worklet.js");
    expect(url.startsWith("blob:")).toBe(false);
  });

  it("resamples 48 kHz mono Float32 audio down to 16 kHz cleanly", () => {
    // 4800 samples @ 48kHz = 100ms -> 1600 samples @ 16kHz
    const input = new Float32Array(4800);
    for (let i = 0; i < input.length; i += 1) {
      input[i] = Math.sin((2 * Math.PI * 440 * i) / 48000);
    }
    const output = resampleFloat32Linear(input, 48000, 16000);
    expect(output.length).toBe(1600);
    // Spot-check exact integer multiples (i * 3)
    expect(output[0]).toBeCloseTo(input[0]!, 5);
    expect(output[100]).toBeCloseTo(input[300]!, 5);
    expect(output[500]).toBeCloseTo(input[1500]!, 5);
  });

  it("round-trips Float32 <-> signed 16-bit little-endian PCM accurately with clamping", () => {
    const samples = new Float32Array([-1.5, -1, -0.5, 0, 0.5, 1, 1.5]);
    const pcm = float32ToPcm16Le(samples);
    expect(pcm.byteLength).toBe(samples.length * 2);

    const view = new DataView(pcm);
    expect(view.getInt16(0, true)).toBe(-32768);
    expect(view.getInt16(2, true)).toBe(-32768);
    expect(view.getInt16(6, true)).toBe(0);
    expect(view.getInt16(10, true)).toBe(32767);
    expect(view.getInt16(12, true)).toBe(32767);

    const decoded = pcm16LeToFloat32(pcm);
    expect(decoded[1]).toBeCloseTo(-1, 4);
    expect(decoded[2]).toBeCloseTo(-0.5, 3);
    expect(decoded[3]).toBe(0);
    expect(decoded[4]).toBeCloseTo(0.5, 3);
    expect(decoded[5]).toBeCloseTo(1, 4);
  });

  it("computes accurate RMS amplitude for silence, constant tone, and PCM16 buffers", () => {
    expect(computeFloat32Rms(new Float32Array(0))).toBe(0);
    expect(computeFloat32Rms(new Float32Array([0, 0, 0, 0]))).toBe(0);
    expect(computeFloat32Rms(new Float32Array([0.5, -0.5, 0.5, -0.5]))).toBeCloseTo(0.5, 5);

    const pcm = float32ToPcm16Le(new Float32Array([0.5, -0.5, 0.5, -0.5]));
    expect(computePcm16Rms(pcm)).toBeCloseTo(0.5, 3);
  });
});

describe("VoiceLiveAudioEngine", () => {
  it("falls back to ScriptProcessorNode when AudioWorklet is unavailable, streams 16kHz PCM chunks, and enforces mute gating", async () => {
    const fakeMic = createFakeMediaStream();
    const fakeAudio = createFakeAudioContext(48000, false);
    const chunks: ArrayBuffer[] = [];
    const micLevels: number[] = [];

    const engine = new VoiceLiveAudioEngine({
      inputSampleRate: 16000,
      chunkSamples: 480,
      onPcmChunk: (pcm) => chunks.push(pcm),
      onMicLevel: (rms) => micLevels.push(rms),
      createAudioContext: () => fakeAudio.ctx,
      getUserMedia: vi.fn(async (constraints) => {
        expect(constraints).toEqual({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
            channelCount: 1,
          },
        });
        return fakeMic.stream;
      }),
      requestMicrophoneAccess: vi.fn(async () => true),
    });

    const mode = await engine.startCapture(16000);
    expect(mode).toBe("script-processor");

    const processor = fakeAudio.getScriptProcessor()!;
    expect(processor.onaudioprocess).toBeTypeOf("function");

    // Feed 2048 samples @ 48 kHz (~683 samples @ 16 kHz -> emits 1 chunk of 480 samples = 960 bytes)
    const activeInput = new Float32Array(2048).fill(0.25);
    processor.onaudioprocess!({
      inputBuffer: { getChannelData: () => activeInput },
    } as unknown as AudioProcessingEvent);

    expect(chunks.length).toBe(1);
    expect(chunks[0]!.byteLength).toBe(960);
    expect(micLevels.at(-1)!).toBeCloseTo(0.25, 2);

    // Mute immediately zeroes mic level and blocks outgoing PCM chunks.
    engine.setMuted(true);
    expect(micLevels.at(-1)).toBe(0);
    const chunksBeforeMute = chunks.length;
    processor.onaudioprocess!({
      inputBuffer: { getChannelData: () => activeInput },
    } as unknown as AudioProcessingEvent);
    expect(chunks.length).toBe(chunksBeforeMute);

    // Unmuting resumes PCM streaming.
    engine.setMuted(false);
    processor.onaudioprocess!({
      inputBuffer: { getChannelData: () => activeInput },
    } as unknown as AudioProcessingEvent);
    expect(chunks.length).toBe(chunksBeforeMute + 1);

    // Dispose stops tracks, closes AudioContext, and is idempotent.
    engine.dispose();
    engine.dispose();
    expect(fakeMic.stop).toHaveBeenCalledTimes(1);
    expect(fakeAudio.close).toHaveBeenCalledTimes(1);
    expect(engine.isDisposed).toBe(true);
  });

  it("schedules gapless 24 kHz PCM playback and silences all queued buffers immediately on barge-in clearPlaybackQueue()", () => {
    const fakeAudio = createFakeAudioContext(48000, false);
    const playbackLevels: number[] = [];

    const engine = new VoiceLiveAudioEngine({
      outputSampleRate: 24000,
      onPlaybackLevel: (rms) => playbackLevels.push(rms),
      createAudioContext: () => fakeAudio.ctx,
    });

    // 2400 samples @ 24 kHz = 0.1s per chunk
    const chunkA = float32ToPcm16Le(new Float32Array(2400).fill(0.4));
    const chunkB = float32ToPcm16Le(new Float32Array(2400).fill(0.6));

    engine.enqueuePlaybackPcm(chunkA, 24000, 1);
    engine.enqueuePlaybackPcm(chunkB, 24000, 1);

    expect(fakeAudio.createdSources).toHaveLength(2);
    const [srcA, srcB] = fakeAudio.createdSources;
    // Chunk A starts at currentTime (0.5) + 0.01 = 0.51; chunk B schedules gaplessly at 0.61
    expect(srcA!.startedAt).toBeCloseTo(0.51, 4);
    expect(srcB!.startedAt).toBeCloseTo(0.61, 4);
    expect(engine.activePlaybackCount).toBe(2);
    expect(playbackLevels.at(-1)!).toBeCloseTo(0.6, 2);

    // Barge-in clears every queued/playing source immediately.
    engine.clearPlaybackQueue();
    expect(srcA!.stopped).toBe(true);
    expect(srcA!.disconnected).toBe(true);
    expect(srcB!.stopped).toBe(true);
    expect(srcB!.disconnected).toBe(true);
    expect(engine.activePlaybackCount).toBe(0);
    expect(playbackLevels.at(-1)).toBe(0);

    // Subsequent chunk schedules fresh from currentTime + 0.01 (nextPlaybackTime reset).
    fakeAudio.raw.setCurrentTime(1.0);
    engine.enqueuePlaybackPcm(chunkA, 24000, 1);
    expect(fakeAudio.createdSources[2]!.startedAt).toBeCloseTo(1.01, 4);

    engine.dispose();
  });

  it("maps denied microphone permission cleanly during acquireMic()", async () => {
    const engine = new VoiceLiveAudioEngine({
      getUserMedia: vi.fn(async () => {
        throw new DOMException("Permission denied", "NotAllowedError");
      }),
      requestMicrophoneAccess: vi.fn(async () => true),
    });

    await expect(engine.acquireMic()).rejects.toThrow("麦克风权限已被拒绝");
    engine.dispose();
  });

  it("executes web/public/audio/voice-live-worklet.js processor cleanly across 48 kHz -> 16 kHz quanta and honors stop", () => {
    const src = readFileSync(resolve(__dirname, "../../public/audio/voice-live-worklet.js"), "utf8");
    expect(src).not.toContain("blob:");

    let registeredName = "";
    let RegisteredCtor: (new (opts?: unknown) => {
      port: { onmessage: ((ev: { data: unknown }) => void) | null; postMessage: ReturnType<typeof vi.fn> };
      process: (inputs: Float32Array[][]) => boolean;
    }) | null = null;

    class MockAudioWorkletProcessor {
      port = {
        onmessage: null as ((ev: { data: unknown }) => void) | null,
        postMessage: vi.fn(),
      };
    }

    const loader = new Function("AudioWorkletProcessor", "registerProcessor", "sampleRate", src);
    loader(
      MockAudioWorkletProcessor,
      (name: string, ctor: typeof RegisteredCtor) => {
        registeredName = name;
        RegisteredCtor = ctor;
      },
      48000,
    );

    expect(registeredName).toBe("voice-live-capture");
    expect(RegisteredCtor).toBeTruthy();

    const proc = new RegisteredCtor!({
      processorOptions: { targetSampleRate: 16000, chunkSamples: 480 },
    });

    // Feed 12 x 128 = 1536 samples @ 48 kHz -> 512 samples @ 16 kHz -> emits 1 chunk of 480 samples (960 bytes)
    const block = new Float32Array(128).fill(0.5);
    for (let i = 0; i < 12; i += 1) {
      expect(proc.process([[block]])).toBe(true);
    }

    expect(proc.port.postMessage).toHaveBeenCalledTimes(1);
    const [payload, transfer] = proc.port.postMessage.mock.calls[0] as [
      { type: string; buffer: ArrayBuffer; rms: number },
      ArrayBuffer[],
    ];
    expect(payload.type).toBe("pcm");
    expect(payload.buffer).toBeInstanceOf(ArrayBuffer);
    expect(payload.buffer.byteLength).toBe(960);
    expect(payload.rms).toBeCloseTo(0.5, 2);
    expect(transfer).toEqual([payload.buffer]);

    // Sending stop message makes process() return false cleanly
    proc.port.onmessage?.({ data: { type: "stop" } });
    expect(proc.process([[block]])).toBe(false);
  });
});
