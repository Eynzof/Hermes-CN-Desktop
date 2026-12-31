import { withProfileQuery } from "@/lib/session-profile";
import { fetchJSON, postJSON } from "@/lib/transport";
import type {
  LiveVoiceCallPhase,
  LiveVoiceCallStatus,
  LiveVoiceTranscriptEntry,
} from "@/components/voice/live-voice-call-bar";

export interface VoiceLiveAudioSpec {
  format: string;
  inputSampleRate: number;
  outputSampleRate: number;
  channels: number;
}

export interface VoiceLiveEngineCapabilities {
  audio?: VoiceLiveAudioSpec;
  relay?: boolean;
  transcripts?: boolean;
  mute?: boolean;
  interrupt?: boolean;
  bargeIn?: boolean;
  tools?: boolean;
}

export interface VoiceLiveEngineStatus {
  available: boolean;
  reason?: string | null;
  source?: string | null;
  auth?: string | null;
  model?: string | null;
  voice?: string | null;
  resourceId?: string | null;
  capabilities?: VoiceLiveEngineCapabilities;
}

export interface VoiceLiveStatusResponse {
  ok: boolean;
  supported: boolean;
  selected?: string | null;
  mode?: string | null;
  greeting?: boolean;
  engines: Record<string, VoiceLiveEngineStatus>;
}

export interface VoiceLiveSessionRequest {
  engine: string;
  voice?: string;
  model?: string;
  history?: Array<{ role: string; content: string }>;
}

export interface VoiceLiveSessionTransport {
  type: "websocket";
  url: string;
  format: string;
  inputSampleRate: number;
  outputSampleRate: number;
  channels: number;
}

export interface VoiceLiveSessionResponse {
  ok: boolean;
  engine: string;
  sessionId: string;
  expiresIn: number;
  model?: string | null;
  voice?: string | null;
  greeting?: string | null;
  transport: VoiceLiveSessionTransport;
}

export type VoiceLiveServerEvent =
  | { type: "ready"; audio: VoiceLiveAudioSpec }
  | { type: "listening" }
  | { type: "thinking" }
  | { type: "speaking_audio" }
  | { type: "transcript"; role: "user" | "assistant"; text: string; final: boolean }
  | { type: "interrupted" }
  | { type: "mute"; muted: boolean }
  | { type: "end" }
  | { type: "error"; message: string };

export interface VoiceLiveCallMachineState {
  status: LiveVoiceCallStatus;
  phase: LiveVoiceCallPhase;
  muted: boolean;
  audioSpec: VoiceLiveAudioSpec | null;
  transcript: LiveVoiceTranscriptEntry;
  statusMessage?: string;
}

export const INITIAL_VOICE_LIVE_CALL_STATE: VoiceLiveCallMachineState = {
  status: "idle",
  phase: "listening",
  muted: false,
  audioSpec: null,
  transcript: {},
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function asNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function asOptionalString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function parseAudioSpec(raw: unknown): VoiceLiveAudioSpec {
  const rec = asRecord(raw);
  return {
    format: asOptionalString(rec?.format) ?? "pcm_s16le",
    inputSampleRate: asNumber(rec?.input_sample_rate ?? rec?.inputSampleRate, 16000),
    outputSampleRate: asNumber(rec?.output_sample_rate ?? rec?.outputSampleRate, 24000),
    channels: asNumber(rec?.channels, 1),
  };
}

function parseEngineStatus(raw: unknown): VoiceLiveEngineStatus | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  const capRec = asRecord(rec.capabilities);
  return {
    available: rec.available === true,
    reason: asOptionalString(rec.reason),
    source: asOptionalString(rec.source),
    auth: asOptionalString(rec.auth),
    model: asOptionalString(rec.model),
    voice: asOptionalString(rec.voice),
    resourceId: asOptionalString(rec.resource_id ?? rec.resourceId),
    capabilities: capRec
      ? {
          audio: capRec.audio ? parseAudioSpec(capRec.audio) : undefined,
          relay: typeof capRec.relay === "boolean" ? capRec.relay : undefined,
          transcripts: typeof capRec.transcripts === "boolean" ? capRec.transcripts : undefined,
          mute: typeof capRec.mute === "boolean" ? capRec.mute : undefined,
          interrupt: typeof capRec.interrupt === "boolean" ? capRec.interrupt : undefined,
          bargeIn: typeof capRec.barge_in === "boolean"
            ? capRec.barge_in
            : typeof capRec.bargeIn === "boolean"
              ? capRec.bargeIn
              : undefined,
          tools: typeof capRec.tools === "boolean" ? capRec.tools : undefined,
        }
      : undefined,
  };
}

export function extractVoiceLiveHttpStatus(error: unknown): number | null {
  if (error && typeof error === "object" && "status" in error) {
    const status = (error as { status?: unknown }).status;
    if (typeof status === "number" && Number.isFinite(status)) return status;
  }
  const raw = error instanceof Error ? error.message : String(error || "");
  const match = /\bhttp\s+(\d{3})\b/i.exec(raw);
  if (!match) return null;
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) ? parsed : null;
}

export function isUnsupportedVoiceLiveError(error: unknown): boolean {
  const status = extractVoiceLiveHttpStatus(error);
  if (status !== null) {
    return status === 404 || status === 405 || status === 501;
  }
  const raw = error instanceof Error ? error.message : String(error || "");
  const lower = raw.toLowerCase();
  return lower.includes("not implemented") || lower.includes("method not allowed");
}

export async function getVoiceLiveStatus(
  profile?: string | null,
): Promise<VoiceLiveStatusResponse> {
  const path = withProfileQuery("/api/audio/voice-live/status", profile || undefined);
  try {
    const raw = await fetchJSON<unknown>(path);
    const rec = asRecord(raw);
    const enginesRaw = asRecord(rec?.engines);
    const engines: Record<string, VoiceLiveEngineStatus> = {};
    if (enginesRaw) {
      for (const [id, value] of Object.entries(enginesRaw)) {
        const parsed = parseEngineStatus(value);
        if (parsed) engines[id] = parsed;
      }
    }
    return {
      ok: rec?.ok !== false,
      supported: true,
      selected: asOptionalString(rec?.selected),
      mode: asOptionalString(rec?.mode),
      greeting: typeof rec?.greeting === "boolean" ? rec.greeting : undefined,
      engines,
    };
  } catch (error) {
    if (isUnsupportedVoiceLiveError(error)) {
      return { ok: false, supported: false, engines: {} };
    }
    throw error;
  }
}

export async function createVoiceLiveSession(
  request: VoiceLiveSessionRequest,
  profile?: string | null,
): Promise<VoiceLiveSessionResponse> {
  const path = withProfileQuery("/api/audio/voice-live/session", profile || undefined);
  const body: Record<string, unknown> = { engine: request.engine };
  if (request.voice?.trim()) body.voice = request.voice.trim();
  if (request.model?.trim()) body.model = request.model.trim();
  if (request.history && request.history.length > 0) body.history = request.history;

  const raw = await postJSON<unknown>(path, body);
  const rec = asRecord(raw);
  const sessionId = asOptionalString(rec?.session_id ?? rec?.sessionId);
  const transportRec = asRecord(rec?.transport);
  const transportUrl =
    asOptionalString(transportRec?.url) ?? "/api/audio/transcribe-stream?purpose=doubao-live";
  if (!sessionId) {
    throw new Error("内核未返回有效的实时语音 session_id");
  }
  const audio = parseAudioSpec(transportRec);
  return {
    ok: rec?.ok !== false,
    engine: asOptionalString(rec?.engine) ?? request.engine,
    sessionId,
    expiresIn: asNumber(rec?.expires_in ?? rec?.expiresIn, 60),
    model: asOptionalString(rec?.model),
    voice: asOptionalString(rec?.voice),
    greeting: typeof rec?.greeting === "string" ? rec.greeting : null,
    transport: {
      type: "websocket",
      url: transportUrl,
      ...audio,
    },
  };
}

export function buildVoiceLiveWsPath(
  transportUrl = "/api/audio/transcribe-stream?purpose=doubao-live",
  profile?: string | null,
): string {
  const trimmed = transportUrl.trim() || "/api/audio/transcribe-stream?purpose=doubao-live";
  const normalized = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  return withProfileQuery(normalized, profile || undefined);
}

export function encodeVoiceLiveInitFrame(sessionId: string): string {
  return JSON.stringify({ session_id: sessionId });
}

export function encodeVoiceLiveMuteFrame(muted: boolean): string {
  return JSON.stringify({ type: "mute", muted });
}

export function encodeVoiceLiveInterruptFrame(): string {
  return JSON.stringify({ type: "interrupt" });
}

export function encodeVoiceLiveStopFrame(): string {
  return JSON.stringify({ type: "stop" });
}

export function parseVoiceLiveServerEvent(raw: string): VoiceLiveServerEvent | null {
  try {
    const parsed = asRecord(JSON.parse(raw));
    const type = parsed?.type;
    if (type === "ready") {
      return { type: "ready", audio: parseAudioSpec(parsed) };
    }
    if (type === "listening") return { type: "listening" };
    if (type === "thinking") return { type: "thinking" };
    if (type === "interrupted") return { type: "interrupted" };
    if (type === "end") return { type: "end" };
    if (type === "mute") return { type: "mute", muted: parsed?.muted === true };
    if (type === "transcript") {
      const role = parsed?.role === "assistant" ? "assistant" : "user";
      const text = typeof parsed?.text === "string" ? parsed.text : "";
      return { type: "transcript", role, text, final: parsed?.final === true };
    }
    if (type === "error") {
      return {
        type: "error",
        message: asOptionalString(parsed?.message) ?? "实时语音连接发生错误",
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function reduceVoiceLiveCallState(
  state: VoiceLiveCallMachineState,
  event: VoiceLiveServerEvent,
): VoiceLiveCallMachineState {
  switch (event.type) {
    case "ready":
      return {
        ...state,
        status: "active",
        phase: "listening",
        audioSpec: event.audio,
        statusMessage: undefined,
      };
    case "listening":
      return { ...state, status: "active", phase: "listening" };
    case "thinking":
      return { ...state, status: "active", phase: "thinking" };
    case "speaking_audio":
      return { ...state, status: "active", phase: "speaking" };
    case "transcript":
      if (event.role === "user") {
        return {
          ...state,
          transcript: {
            ...state.transcript,
            userText: event.text,
            userStreaming: !event.final,
            assistantText: undefined,
            assistantStreaming: false,
          },
        };
      }
      return {
        ...state,
        transcript: {
          ...state.transcript,
          assistantText: event.text,
          assistantStreaming: !event.final,
        },
      };
    case "interrupted":
      return {
        ...state,
        phase: "listening",
        transcript: {
          ...state.transcript,
          assistantStreaming: false,
        },
      };
    case "mute":
      return { ...state, muted: event.muted };
    case "end":
      return { ...state, status: "ended", muted: false };
    case "error":
      return { ...state, status: "error", statusMessage: event.message };
    default:
      return state;
  }
}
