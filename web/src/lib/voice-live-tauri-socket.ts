import { invokeCommand, safeUnlisten } from "@/lib/tauri-bridge-parts/ipc-helpers";
import {
  buildVoiceLiveWsPath,
  type VoiceLiveSessionResponse,
} from "@/lib/voice-live-protocol";
import type { VoiceLiveSocketLike } from "@/hooks/use-voice-live-session";

export interface VoiceLiveTextEventPayload {
  connectionId: string;
  data: string;
}

export interface VoiceLiveAudioEventPayload {
  connectionId: string;
  pcmBase64: string;
}

export interface VoiceLiveClosedEventPayload {
  connectionId: string;
  code?: number | null;
  reason: string;
}

export type VoiceLiveTauriInvoke = (
  command: string,
  args?: Record<string, unknown>,
) => Promise<unknown>;

export type VoiceLiveTauriListen = <T = any>(
  event: string,
  handler: (event: { payload: T }) => void,
) => Promise<() => void>;

export interface OpenTauriVoiceLiveSocketDeps {
  invoke?: VoiceLiveTauriInvoke;
  listen?: VoiceLiveTauriListen;
  createConnectionId?: () => string;
}

export const VOICE_LIVE_NATIVE_COMMAND_MISSING_NOTICE =
  "当前桌面端版本暂不支持原生实时语音通道，请升级桌面端后重试。";

export class VoiceLiveNativeCommandMissingError extends Error {
  constructor(message = VOICE_LIVE_NATIVE_COMMAND_MISSING_NOTICE) {
    super(message);
    this.name = "VoiceLiveNativeCommandMissingError";
  }
}

const WS_OPEN = 1;
const WS_CLOSED = 3;
const ABNORMAL_CLOSE_CODE = 1006;
const DEFAULT_VOICE_LIVE_WS_PATH = "/api/audio/transcribe-stream?purpose=doubao-live";
const BASE64_CHUNK_BYTES = 0x2000;
let connectionSeq = 0;

function normalizeProfileName(profile?: string | null): string | null {
  if (typeof profile !== "string") return null;
  const trimmed = profile.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Normalize `profile` once and guarantee any `profile=` query param on `wsPath`
 * matches `input.profile` verbatim (required by Rust `VoiceLiveOpenInput::socket`).
 */
export function resolveTauriVoiceLiveTarget(
  transportUrl: string | undefined,
  profile?: string | null,
): { wsPath: string; profile: string | null } {
  const normalizedInput = normalizeProfileName(profile);
  const raw = (transportUrl ?? "").trim() || DEFAULT_VOICE_LIVE_WS_PATH;
  const normalizedRaw = raw.startsWith("/") ? raw : `/${raw}`;
  const queryIndex = normalizedRaw.indexOf("?");
  const pathname = queryIndex >= 0 ? normalizedRaw.slice(0, queryIndex) : normalizedRaw;
  const params = new URLSearchParams(queryIndex >= 0 ? normalizedRaw.slice(queryIndex + 1) : "");
  const existingProfile = normalizeProfileName(params.get("profile"));
  params.delete("profile");

  const baseQuery = params.toString();
  const basePath = baseQuery ? `${pathname}?${baseQuery}` : pathname;
  const wsPath = buildVoiceLiveWsPath(basePath, normalizedInput ?? existingProfile);

  const finalQueryIndex = wsPath.indexOf("?");
  const finalQueryProfile =
    finalQueryIndex >= 0
      ? normalizeProfileName(new URLSearchParams(wsPath.slice(finalQueryIndex + 1)).get("profile"))
      : null;

  return {
    wsPath,
    profile: finalQueryProfile ?? normalizedInput ?? existingProfile,
  };
}

/**
 * Encode arbitrary binary bytes to standard Base64 without spreading large
 * arrays into `String.fromCharCode(...)` (avoids JS call-stack overflow).
 */
export function bytesToBase64(bytes: Uint8Array): string {
  if (bytes.length === 0) return "";
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += BASE64_CHUNK_BYTES) {
    const end = Math.min(offset + BASE64_CHUNK_BYTES, bytes.length);
    let chunk = "";
    for (let i = offset; i < end; i += 1) {
      chunk += String.fromCharCode(bytes[i]!);
    }
    binary += chunk;
  }
  return btoa(binary);
}

/**
 * Decode Base64 audio payload emitted by Tauri `voice-live-audio` into an ArrayBuffer.
 */
export function base64ToArrayBuffer(base64: string): ArrayBuffer {
  if (!base64) return new ArrayBuffer(0);
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

function defaultConnectionId(): string {
  connectionSeq += 1;
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `vl-${crypto.randomUUID()}`;
  }
  return `vl-${Date.now()}-${connectionSeq}`;
}

function isMissingCommandError(error: unknown): boolean {
  const raw = error instanceof Error ? error.message : String(error ?? "");
  const lower = raw.toLowerCase();
  return (
    (lower.includes("command") && lower.includes("not found")) ||
    lower.includes("unknown command") ||
    lower.includes("voice_live_open not found")
  );
}

async function defaultListen<T>(
  event: string,
  handler: (event: { payload: T }) => void,
): Promise<() => void> {
  const { listen } = await import("@tauri-apps/api/event");
  return listen<T>(event, handler);
}

function toUint8Array(data: ArrayBuffer | ArrayBufferView): Uint8Array {
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
}

/**
 * Open a Tauri native real-time voice WebSocket bridge matching Track H340a Rust IPC:
 * - Commands: `voice_live_open`, `voice_live_send_text`, `voice_live_send_audio`, `voice_live_close`
 * - Events: `voice-live-text`, `voice-live-audio`, `voice-live-closed`
 *
 * Registers all three listeners BEFORE calling `voice_live_open` and guarantees
 * complete listener teardown on open failure, remote close, or local `close()`.
 */
export async function openTauriVoiceLiveSocket(
  session: VoiceLiveSessionResponse,
  profile?: string | null,
  deps?: OpenTauriVoiceLiveSocketDeps,
): Promise<VoiceLiveSocketLike> {
  const invokeFn: VoiceLiveTauriInvoke = deps?.invoke ?? invokeCommand;
  const listenFn: VoiceLiveTauriListen = deps?.listen ?? defaultListen;
  const connectionId = deps?.createConnectionId?.() ?? defaultConnectionId();
  const { wsPath, profile: resolvedProfile } = resolveTauriVoiceLiveTarget(
    session.transport.url,
    profile,
  );

  let readyState = WS_OPEN;
  let closedEmitted = false;
  let locallyClosed = false;
  let listenersCleaned = false;
  let pendingMessages: Array<string | ArrayBuffer> = [];
  let pendingCloseEvent: CloseEvent | null = null;
  let onMessageHandler: ((ev: MessageEvent) => void) | null = null;
  let onCloseHandler: ((ev: CloseEvent) => void) | null = null;

  const unlisteners: Array<() => void> = [];
  const cleanupListeners = () => {
    if (listenersCleaned) return;
    listenersCleaned = true;
    while (unlisteners.length > 0) {
      safeUnlisten(unlisteners.pop());
    }
  };

  const deliverMessage = (data: string | ArrayBuffer) => {
    if (readyState === WS_CLOSED) return;
    if (onMessageHandler) {
      onMessageHandler(new MessageEvent("message", { data }));
    } else {
      pendingMessages.push(data);
    }
  };

  const handleRemoteClosed = (payload: VoiceLiveClosedEventPayload) => {
    if (closedEmitted) return;
    closedEmitted = true;
    readyState = WS_CLOSED;
    cleanupListeners();
    const code =
      typeof payload.code === "number" && Number.isFinite(payload.code)
        ? payload.code
        : ABNORMAL_CLOSE_CODE;
    const reason = typeof payload.reason === "string" ? payload.reason : "";
    const closeEvent = new CloseEvent("close", {
      code,
      reason,
      wasClean: code === 1000,
    });
    if (onCloseHandler) {
      onCloseHandler(closeEvent);
    } else {
      pendingCloseEvent = closeEvent;
    }
  };

  try {
    const unlistenText = await listenFn<VoiceLiveTextEventPayload>("voice-live-text", (event) => {
      const payload = event?.payload;
      if (!payload || payload.connectionId !== connectionId) return;
      deliverMessage(payload.data);
    });
    unlisteners.push(unlistenText);

    const unlistenAudio = await listenFn<VoiceLiveAudioEventPayload>("voice-live-audio", (event) => {
      const payload = event?.payload;
      if (!payload || payload.connectionId !== connectionId) return;
      try {
        deliverMessage(base64ToArrayBuffer(payload.pcmBase64));
      } catch {
        // Ignore malformed base64 frames without crashing the live session.
      }
    });
    unlisteners.push(unlistenAudio);

    const unlistenClosed = await listenFn<VoiceLiveClosedEventPayload>("voice-live-closed", (event) => {
      const payload = event?.payload;
      if (!payload || payload.connectionId !== connectionId) return;
      handleRemoteClosed(payload);
    });
    unlisteners.push(unlistenClosed);

    await invokeFn("voice_live_open", {
      input: {
        connectionId,
        wsPath,
        profile: resolvedProfile,
      },
    });
  } catch (error) {
    cleanupListeners();
    readyState = WS_CLOSED;
    if (isMissingCommandError(error)) {
      throw new VoiceLiveNativeCommandMissingError();
    }
    throw new Error("无法建立桌面原生实时语音连接，请检查内核状态后重试。");
  }

  const socket: VoiceLiveSocketLike = {
    get readyState() {
      return readyState;
    },
    set readyState(next: number) {
      readyState = next;
    },
    binaryType: "arraybuffer",
    onopen: null,
    get onmessage() {
      return onMessageHandler;
    },
    set onmessage(handler: ((ev: MessageEvent) => void) | null) {
      onMessageHandler = handler;
      if (handler && pendingMessages.length > 0 && !locallyClosed) {
        const queued = pendingMessages;
        pendingMessages = [];
        for (const item of queued) {
          if (locallyClosed || onMessageHandler !== handler) break;
          handler(new MessageEvent("message", { data: item }));
        }
      }
    },
    onerror: null,
    get onclose() {
      return onCloseHandler;
    },
    set onclose(handler: ((ev: CloseEvent) => void) | null) {
      onCloseHandler = handler;
      if (handler && pendingCloseEvent) {
        const ev = pendingCloseEvent;
        pendingCloseEvent = null;
        handler(ev);
      }
    },
    send(data: string | ArrayBuffer | ArrayBufferView | Blob) {
      if (readyState !== WS_OPEN) return;
      if (typeof data === "string") {
        void invokeFn("voice_live_send_text", {
          input: { connectionId, data },
        }).catch(() => {});
        return;
      }
      if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) {
        const pcmBase64 = bytesToBase64(toUint8Array(data));
        if (!pcmBase64) return;
        void invokeFn("voice_live_send_audio", {
          input: { connectionId, pcmBase64 },
        }).catch(() => {});
        return;
      }
      if (typeof Blob !== "undefined" && data instanceof Blob) {
        void data
          .arrayBuffer()
          .then((buffer) => {
            if (readyState !== WS_OPEN) return;
            const pcmBase64 = bytesToBase64(new Uint8Array(buffer));
            if (!pcmBase64) return;
            return invokeFn("voice_live_send_audio", {
              input: { connectionId, pcmBase64 },
            });
          })
          .catch(() => {});
      }
    },
    close(code = 1000, reason = "") {
      if (readyState === WS_CLOSED) return;
      locallyClosed = true;
      closedEmitted = true;
      readyState = WS_CLOSED;
      pendingMessages = [];
      pendingCloseEvent = null;
      cleanupListeners();
      void invokeFn("voice_live_close", {
        input: { connectionId, code, reason },
      }).catch(() => {});
    },
  };

  return socket;
}
