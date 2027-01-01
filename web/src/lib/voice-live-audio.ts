import { capturePermissionError } from "@/lib/microphone-permission";
import { runtime } from "@/lib/runtime";

export const VOICE_LIVE_DEFAULT_INPUT_SAMPLE_RATE = 16000;
export const VOICE_LIVE_DEFAULT_OUTPUT_SAMPLE_RATE = 24000;
export const VOICE_LIVE_DEFAULT_CHUNK_SAMPLES = 480; // 30ms @ 16kHz (960 bytes)
const VOICE_LIVE_MIN_CHUNK_SAMPLES = 320;
const VOICE_LIVE_MAX_CHUNK_SAMPLES = 640;
const VOICE_LIVE_PLAYBACK_LEAD_SECONDS = 0.01;
const VOICE_LIVE_WORKLET_NAME = "voice-live-capture";

type BrowserAudioContextCtor = typeof AudioContext;

export interface VoiceLiveAudioEngineOptions {
  inputSampleRate?: number;
  outputSampleRate?: number;
  chunkSamples?: number;
  onPcmChunk?: (pcm: ArrayBuffer) => void;
  onMicLevel?: (rms: number) => void;
  onPlaybackLevel?: (rms: number) => void;
  onPlaybackIdle?: () => void;
  /** Test/environment hooks for deterministic unit testing. */
  createAudioContext?: () => AudioContext;
  getUserMedia?: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
  requestMicrophoneAccess?: () => Promise<boolean | undefined>;
}

/**
 * Resolve the static `'self'` URL for the AudioWorklet module so it obeys
 * Tauri CSP (`script-src 'self' hermesui: http://hermesui.localhost`) from
 * any nested SPA route without ever using `blob:` URLs.
 */
export function resolveVoiceLiveWorkletUrl(): string {
  const basePath = runtime.getBasePath().replace(/\/+$/, "");
  const assetPath = `${basePath}/audio/voice-live-worklet.js`;
  if (typeof window !== "undefined" && window.location?.origin && window.location.origin !== "null") {
    return `${window.location.origin}${assetPath}`;
  }
  return assetPath;
}

/**
 * Linear-interpolation resampler for mono Float32 PCM frames.
 */
export function resampleFloat32Linear(
  input: Float32Array,
  fromSampleRate: number,
  toSampleRate: number,
): Float32Array {
  if (input.length === 0) return new Float32Array(0);
  if (!Number.isFinite(fromSampleRate) || fromSampleRate <= 0) return new Float32Array(input);
  if (!Number.isFinite(toSampleRate) || toSampleRate <= 0) return new Float32Array(input);
  if (fromSampleRate === toSampleRate) return new Float32Array(input);

  const ratio = fromSampleRate / toSampleRate;
  const outputLength = Math.max(1, Math.round(input.length / ratio));
  const output = new Float32Array(outputLength);
  const lastIndex = input.length - 1;

  for (let i = 0; i < outputLength; i += 1) {
    const srcPos = i * ratio;
    const idx0 = Math.floor(srcPos);
    if (idx0 >= lastIndex) {
      output[i] = input[lastIndex]!;
    } else {
      const frac = srcPos - idx0;
      const s0 = input[idx0]!;
      const s1 = input[idx0 + 1]!;
      output[i] = s0 + (s1 - s0) * frac;
    }
  }
  return output;
}

/**
 * Convert Float32 samples in [-1, 1] to signed 16-bit little-endian PCM bytes.
 */
export function float32ToPcm16Le(samples: Float32Array): ArrayBuffer {
  const buffer = new ArrayBuffer(samples.length * 2);
  const view = new DataView(buffer);
  for (let i = 0; i < samples.length; i += 1) {
    const clamped = Math.max(-1, Math.min(1, samples[i]!));
    const int16 = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
    view.setInt16(i * 2, Math.max(-32768, Math.min(32767, int16)), true);
  }
  return buffer;
}

/**
 * Decode signed 16-bit little-endian PCM bytes into Float32 samples in [-1, 1].
 */
export function pcm16LeToFloat32(pcm: ArrayBuffer | Uint8Array): Float32Array {
  const bytes = pcm instanceof Uint8Array ? pcm : new Uint8Array(pcm);
  const sampleCount = Math.floor(bytes.byteLength / 2);
  if (sampleCount === 0) return new Float32Array(0);
  const view = new DataView(bytes.buffer, bytes.byteOffset, sampleCount * 2);
  const output = new Float32Array(sampleCount);
  for (let i = 0; i < sampleCount; i += 1) {
    const sample = view.getInt16(i * 2, true);
    output[i] = sample < 0 ? sample / 0x8000 : sample / 0x7fff;
  }
  return output;
}

/**
 * Compute clamped root-mean-square amplitude in [0, 1] for Float32 PCM frames.
 */
export function computeFloat32Rms(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sumSq = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const v = samples[i]!;
    sumSq += v * v;
  }
  return Math.max(0, Math.min(1, Math.sqrt(sumSq / samples.length)));
}

/**
 * Compute clamped root-mean-square amplitude in [0, 1] directly from s16le PCM.
 */
export function computePcm16Rms(pcm: ArrayBuffer | Uint8Array): number {
  return computeFloat32Rms(pcm16LeToFloat32(pcm));
}

function normalizeMicError(error: unknown): Error {
  const name = error instanceof DOMException ? error.name : "";
  if (name === "NotAllowedError" || name === "SecurityError") {
    return new Error("麦克风权限已被拒绝，请在系统设置中允许 Hermes 访问麦克风。");
  }
  if (name === "NotFoundError" || name === "DevicesNotFoundError") {
    return new Error("没有找到可用麦克风，请连接麦克风后重试。");
  }
  if (name === "NotReadableError" || name === "TrackStartError") {
    return new Error("麦克风正被其他应用占用，请关闭占用应用后重试。");
  }
  if (name === "OverconstrainedError") {
    return new Error("当前麦克风不支持实时语音所需的音频格式。");
  }
  if (error instanceof Error) return error;
  return new Error("无法启动实时语音麦克风。");
}

function clampChunkSamples(raw?: number): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return VOICE_LIVE_DEFAULT_CHUNK_SAMPLES;
  return Math.max(VOICE_LIVE_MIN_CHUNK_SAMPLES, Math.min(VOICE_LIVE_MAX_CHUNK_SAMPLES, Math.trunc(raw)));
}

function createDefaultAudioContext(): AudioContext {
  const win = typeof window !== "undefined"
    ? (window as Window & { webkitAudioContext?: BrowserAudioContextCtor })
    : undefined;
  const Ctor = (typeof AudioContext !== "undefined" ? AudioContext : undefined) ?? win?.webkitAudioContext;
  if (!Ctor) {
    throw new Error("当前运行环境不支持实时音频播放与采集。");
  }
  return new Ctor();
}

export class VoiceLiveAudioEngine {
  private inputSampleRate: number;
  private readonly outputSampleRate: number;
  private readonly chunkSamples: number;
  private readonly onPcmChunk?: (pcm: ArrayBuffer) => void;
  private readonly onMicLevel?: (rms: number) => void;
  private readonly onPlaybackLevel?: (rms: number) => void;
  private readonly onPlaybackIdle?: () => void;
  private readonly createAudioContextFn: () => AudioContext;
  private readonly getUserMediaFn?: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
  private readonly requestMicrophoneAccessFn?: () => Promise<boolean | undefined>;

  private audioContext: AudioContext | null = null;
  private mediaStream: MediaStream | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private scriptProcessorNode: ScriptProcessorNode | null = null;
  private silentGainNode: GainNode | null = null;
  private captureMode: "worklet" | "script-processor" | null = null;

  private readonly activeSources = new Set<AudioBufferSourceNode>();
  private nextPlaybackTime = 0;
  private muted = false;
  private disposed = false;

  // Fallback ScriptProcessorNode streaming resampler state.
  private fallbackPending: number[] = [];

  constructor(options: VoiceLiveAudioEngineOptions = {}) {
    this.inputSampleRate = options.inputSampleRate ?? VOICE_LIVE_DEFAULT_INPUT_SAMPLE_RATE;
    this.outputSampleRate = options.outputSampleRate ?? VOICE_LIVE_DEFAULT_OUTPUT_SAMPLE_RATE;
    this.chunkSamples = clampChunkSamples(options.chunkSamples);
    this.onPcmChunk = options.onPcmChunk;
    this.onMicLevel = options.onMicLevel;
    this.onPlaybackLevel = options.onPlaybackLevel;
    this.onPlaybackIdle = options.onPlaybackIdle;
    this.createAudioContextFn = options.createAudioContext ?? createDefaultAudioContext;
    this.getUserMediaFn = options.getUserMedia;
    this.requestMicrophoneAccessFn = options.requestMicrophoneAccess;
  }

  get isMuted(): boolean {
    return this.muted;
  }

  get isDisposed(): boolean {
    return this.disposed;
  }

  get activePlaybackCount(): number {
    return this.activeSources.size;
  }

  get activeCaptureMode(): "worklet" | "script-processor" | null {
    return this.captureMode;
  }

  private ensureAudioContext(): AudioContext {
    if (!this.audioContext) {
      this.audioContext = this.createAudioContextFn();
    }
    if (this.audioContext.state === "suspended" && typeof this.audioContext.resume === "function") {
      void this.audioContext.resume().catch(() => {});
    }
    return this.audioContext;
  }

  /**
   * Acquire microphone permission & MediaStream BEFORE opening a remote live session
   * so denied permissions fail fast with a clear Chinese error.
   */
  async acquireMic(): Promise<void> {
    if (this.disposed) throw new Error("实时音频引擎已释放。");
    if (this.mediaStream) return;

    const requestAccess =
      this.requestMicrophoneAccessFn ??
      (() => window.hermesDesktop?.requestMicrophoneAccess?.() ?? Promise.resolve(undefined));
    const permitted = await requestAccess();
    if (this.disposed) return;
    if (permitted === false) {
      throw new Error("麦克风权限已被拒绝，请在系统设置中允许 Hermes 访问麦克风。");
    }

    const getUserMedia =
      this.getUserMediaFn ??
      (typeof navigator !== "undefined" && navigator.mediaDevices?.getUserMedia
        ? (constraints: MediaStreamConstraints) => navigator.mediaDevices.getUserMedia(constraints)
        : null);
    if (!getUserMedia) {
      throw new Error("当前运行环境不支持麦克风实时通话。");
    }

    let stream: MediaStream;
    try {
      stream = await getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          channelCount: 1,
        },
      });
    } catch (error) {
      throw (await capturePermissionError(error)) ?? normalizeMicError(error);
    }

    if (this.disposed) {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }
    this.mediaStream = stream;
  }

  /**
   * Start 16 kHz mono s16le mic capture using CSP-safe `'self'` AudioWorklet
   * with automatic graceful fallback to ScriptProcessorNode.
   */
  async startCapture(inputSampleRate?: number): Promise<"worklet" | "script-processor"> {
    if (this.disposed) throw new Error("实时音频引擎已释放。");
    if (typeof inputSampleRate === "number" && Number.isFinite(inputSampleRate) && inputSampleRate > 0) {
      this.inputSampleRate = Math.trunc(inputSampleRate);
    }
    if (!this.mediaStream) {
      await this.acquireMic();
    }
    if (this.disposed || !this.mediaStream) {
      throw new Error("实时音频引擎已释放。");
    }
    if (this.captureMode) {
      return this.captureMode;
    }

    const ctx = this.ensureAudioContext();
    if (ctx.state === "suspended" && typeof ctx.resume === "function") {
      try {
        await ctx.resume();
      } catch {
        // Proceed; some headless/test contexts resolve asynchronously.
      }
    }
    if (this.disposed || !this.mediaStream) {
      throw new Error("实时音频引擎已释放。");
    }

    const source = ctx.createMediaStreamSource(this.mediaStream);
    const silentGain = ctx.createGain();
    silentGain.gain.value = 0;
    silentGain.connect(ctx.destination);
    this.sourceNode = source;
    this.silentGainNode = silentGain;

    if (ctx.audioWorklet && typeof AudioWorkletNode !== "undefined") {
      try {
        await ctx.audioWorklet.addModule(resolveVoiceLiveWorkletUrl());
        if (this.disposed) throw new Error("实时音频引擎已释放。");
        const worklet = new AudioWorkletNode(ctx, VOICE_LIVE_WORKLET_NAME, {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          channelCount: 1,
          processorOptions: {
            targetSampleRate: this.inputSampleRate,
            chunkSamples: this.chunkSamples,
          },
        });
        worklet.port.onmessage = (event: MessageEvent) => {
          if (this.disposed) return;
          const payload = event.data as { type?: string; buffer?: ArrayBuffer; rms?: number } | null;
          if (!payload || payload.type !== "pcm" || !(payload.buffer instanceof ArrayBuffer)) return;
          if (this.muted) {
            this.onMicLevel?.(0);
            return;
          }
          const rms = typeof payload.rms === "number" && Number.isFinite(payload.rms) ? payload.rms : 0;
          this.onMicLevel?.(Math.max(0, Math.min(1, rms)));
          this.onPcmChunk?.(payload.buffer);
        };
        source.connect(worklet);
        worklet.connect(silentGain);
        this.workletNode = worklet;
        this.captureMode = "worklet";
        return "worklet";
      } catch {
        if (this.disposed) throw new Error("实时音频引擎已释放。");
        // Fall through to ScriptProcessorNode fallback cleanly.
      }
    }

    if (typeof ctx.createScriptProcessor !== "function") {
      throw new Error("当前运行环境不支持音频采集接口。");
    }

    const processor = ctx.createScriptProcessor(2048, 1, 1);
    this.fallbackPending = [];
    processor.onaudioprocess = (event: AudioProcessingEvent) => {
      if (this.disposed) return;
      if (this.muted) {
        this.fallbackPending = [];
        this.onMicLevel?.(0);
        return;
      }
      const inputData = event.inputBuffer.getChannelData(0);
      const resampled = resampleFloat32Linear(inputData, ctx.sampleRate, this.inputSampleRate);
      for (let i = 0; i < resampled.length; i += 1) {
        this.fallbackPending.push(resampled[i]!);
      }
      while (this.fallbackPending.length >= this.chunkSamples) {
        const frame = new Float32Array(this.fallbackPending.splice(0, this.chunkSamples));
        const rms = computeFloat32Rms(frame);
        this.onMicLevel?.(rms);
        this.onPcmChunk?.(float32ToPcm16Le(frame));
      }
    };
    source.connect(processor);
    processor.connect(silentGain);
    this.scriptProcessorNode = processor;
    this.captureMode = "script-processor";
    return "script-processor";
  }

  /**
   * Decode incoming 24 kHz mono s16le PCM and schedule gapless streaming playback.
   */
  enqueuePlaybackPcm(
    chunk: ArrayBuffer,
    sampleRate = this.outputSampleRate,
    channels = 1,
  ): void {
    if (this.disposed || chunk.byteLength < 2) return;
    const safeChannels = Math.max(1, Math.trunc(channels || 1));
    const safeRate = Number.isFinite(sampleRate) && sampleRate > 0 ? Math.trunc(sampleRate) : this.outputSampleRate;
    const floatSamples = pcm16LeToFloat32(chunk);
    const frameCount = Math.floor(floatSamples.length / safeChannels);
    if (frameCount <= 0) return;

    const ctx = this.ensureAudioContext();
    const audioBuffer = ctx.createBuffer(safeChannels, frameCount, safeRate);
    if (safeChannels === 1) {
      audioBuffer.getChannelData(0).set(floatSamples.subarray(0, frameCount));
    } else {
      for (let ch = 0; ch < safeChannels; ch += 1) {
        const target = audioBuffer.getChannelData(ch);
        for (let i = 0; i < frameCount; i += 1) {
          target[i] = floatSamples[i * safeChannels + ch]!;
        }
      }
    }

    const rms = computeFloat32Rms(floatSamples);
    this.onPlaybackLevel?.(rms);

    const source = ctx.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(ctx.destination);

    const startAt = Math.max(ctx.currentTime + VOICE_LIVE_PLAYBACK_LEAD_SECONDS, this.nextPlaybackTime);
    const duration =
      typeof audioBuffer.duration === "number" && Number.isFinite(audioBuffer.duration) && audioBuffer.duration > 0
        ? audioBuffer.duration
        : frameCount / safeRate;
    this.nextPlaybackTime = startAt + duration;

    this.activeSources.add(source);
    source.onended = () => {
      this.activeSources.delete(source);
      try {
        source.disconnect();
      } catch {}
      if (this.activeSources.size === 0 && !this.disposed) {
        this.onPlaybackLevel?.(0);
        this.onPlaybackIdle?.();
      }
    };
    source.start(startAt);
  }

  /**
   * Immediately silence all queued/playing AI audio buffers (<20 ms barge-in).
   */
  clearPlaybackQueue(): void {
    for (const source of this.activeSources) {
      source.onended = null;
      try {
        source.stop();
      } catch {}
      try {
        source.disconnect();
      } catch {}
    }
    this.activeSources.clear();
    this.nextPlaybackTime = 0;
    this.onPlaybackLevel?.(0);
  }

  /**
   * Gate outgoing mic PCM chunks and zero mic metering immediately while keeping session open.
   */
  setMuted(muted: boolean): void {
    this.muted = muted;
    if (muted) {
      this.fallbackPending = [];
      this.onMicLevel?.(0);
    }
  }

  /**
   * Idempotently tear down mic tracks, AudioWorklet/ScriptProcessor, playback queue, and AudioContext.
   */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearPlaybackQueue();
    this.fallbackPending = [];
    this.captureMode = null;

    if (this.workletNode) {
      try {
        this.workletNode.port.postMessage({ type: "stop" });
      } catch {}
      this.workletNode.port.onmessage = null;
      try {
        this.workletNode.disconnect();
      } catch {}
      this.workletNode = null;
    }

    if (this.scriptProcessorNode) {
      this.scriptProcessorNode.onaudioprocess = null;
      try {
        this.scriptProcessorNode.disconnect();
      } catch {}
      this.scriptProcessorNode = null;
    }

    if (this.sourceNode) {
      try {
        this.sourceNode.disconnect();
      } catch {}
      this.sourceNode = null;
    }

    if (this.silentGainNode) {
      try {
        this.silentGainNode.disconnect();
      } catch {}
      this.silentGainNode = null;
    }

    if (this.mediaStream) {
      for (const track of this.mediaStream.getTracks()) {
        try {
          track.stop();
        } catch {}
      }
      this.mediaStream = null;
    }

    if (this.audioContext) {
      const ctx = this.audioContext;
      this.audioContext = null;
      try {
        if (ctx.state !== "closed") {
          void ctx.close().catch(() => {});
        }
      } catch {}
    }

    this.onMicLevel?.(0);
    this.onPlaybackLevel?.(0);
  }
}
