// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { __resetSessionProfilesForTests, setExplicitProfileRouting } from "./session-profile";
import type { VoiceLiveSessionResponse } from "./voice-live-protocol";
import {
  VOICE_LIVE_NATIVE_COMMAND_MISSING_NOTICE,
  VoiceLiveNativeCommandMissingError,
  base64ToArrayBuffer,
  bytesToBase64,
  openTauriVoiceLiveSocket,
  resolveTauriVoiceLiveTarget,
  type VoiceLiveTauriListen,
} from "./voice-live-tauri-socket";

const SESSION: VoiceLiveSessionResponse = {
  ok: true,
  engine: "doubao-live",
  sessionId: "sess-123",
  expiresIn: 60,
  transport: {
    type: "websocket",
    url: "/api/audio/transcribe-stream?purpose=doubao-live",
    format: "pcm_s16le",
    inputSampleRate: 16000,
    outputSampleRate: 24000,
    channels: 1,
  },
};

describe("voice-live-tauri-socket", () => {
  afterEach(() => {
    __resetSessionProfilesForTests();
    delete window.__HERMES_RUNTIME__;
  });

  it("encodes and decodes large binary buffers via chunked base64 without call-stack overflow", () => {
    const original = new Uint8Array(128_000);
    for (let i = 0; i < original.length; i += 1) {
      original[i] = (i * 31 + 7) & 0xff;
    }
    const encoded = bytesToBase64(original);
    const decoded = new Uint8Array(base64ToArrayBuffer(encoded));
    expect(decoded.length).toBe(original.length);
    expect(decoded[0]).toBe(original[0]);
    expect(decoded[65535]).toBe(original[65535]);
    expect(decoded[127999]).toBe(original[127999]);
  });

  it("registers all 3 event listeners BEFORE calling voice_live_open, routes text/binary round-trip, filters connectionId, and emits close once", async () => {
    const callOrder: string[] = [];
    const handlers = new Map<string, (event: { payload: any }) => void>();
    const unlisteners = new Map<string, ReturnType<typeof vi.fn>>();

    const listenMock = vi.fn(async (event: string, handler: (event: { payload: any }) => void) => {
      callOrder.push(`listen:${event}`);
      handlers.set(event, handler);
      const unlisten = vi.fn();
      unlisteners.set(event, unlisten);
      return unlisten;
    });
    const listen = listenMock as unknown as VoiceLiveTauriListen;

    const invoke = vi.fn(async (command: string, args?: Record<string, unknown>) => {
      callOrder.push(`invoke:${command}`);
      return { command, args };
    });

    const sock = await openTauriVoiceLiveSocket(SESSION, "work", {
      invoke,
      listen,
      createConnectionId: () => "conn-1",
    });

    // All 3 listeners MUST be registered before voice_live_open is invoked!
    expect(callOrder).toEqual([
      "listen:voice-live-text",
      "listen:voice-live-audio",
      "listen:voice-live-closed",
      "invoke:voice_live_open",
    ]);
    expect(invoke).toHaveBeenCalledWith("voice_live_open", {
      input: {
        connectionId: "conn-1",
        wsPath: "/api/audio/transcribe-stream?purpose=doubao-live&profile=work",
        profile: "work",
      },
    });
    expect(sock.readyState).toBe(1);

    const received: Array<string | ArrayBuffer> = [];
    const closes: Array<{ code: number; reason: string; wasClean: boolean }> = [];
    sock.onmessage = (ev) => {
      received.push(ev.data as string | ArrayBuffer);
    };
    sock.onclose = (ev) => {
      closes.push({ code: ev.code, reason: ev.reason, wasClean: ev.wasClean });
    };

    // Events for another connectionId MUST be ignored.
    handlers.get("voice-live-text")!({
      payload: { connectionId: "other-conn", data: '{"type":"ready"}' },
    });
    handlers.get("voice-live-audio")!({
      payload: { connectionId: "other-conn", pcmBase64: bytesToBase64(new Uint8Array([9, 9])) },
    });
    handlers.get("voice-live-closed")!({
      payload: { connectionId: "other-conn", code: 1000, reason: "other" },
    });
    expect(received).toEqual([]);
    expect(closes).toEqual([]);

    // Matching text & binary events deliver cleanly.
    handlers.get("voice-live-text")!({
      payload: { connectionId: "conn-1", data: '{"type":"listening"}' },
    });
    const incomingPcm = new Uint8Array([0x01, 0x02, 0xfe, 0xff]);
    handlers.get("voice-live-audio")!({
      payload: { connectionId: "conn-1", pcmBase64: bytesToBase64(incomingPcm) },
    });
    expect(received.length).toBe(2);
    expect(received[0]).toBe('{"type":"listening"}');
    expect(received[1]).toBeInstanceOf(ArrayBuffer);
    expect(Array.from(new Uint8Array(received[1] as ArrayBuffer))).toEqual([0x01, 0x02, 0xfe, 0xff]);

    // Outgoing text & binary send invoke the matching Tauri commands wrapped in { input }.
    sock.send('{"type":"interrupt"}');
    expect(invoke).toHaveBeenCalledWith("voice_live_send_text", {
      input: {
        connectionId: "conn-1",
        data: '{"type":"interrupt"}',
      },
    });

    const outPcm = new Uint8Array([10, 20, 30, 40]);
    sock.send(outPcm);
    expect(invoke).toHaveBeenCalledWith("voice_live_send_audio", {
      input: {
        connectionId: "conn-1",
        pcmBase64: bytesToBase64(outPcm),
      },
    });

    // Duplicate voice-live-closed events emit onclose ONCE and unlisten all 3 listeners.
    handlers.get("voice-live-closed")!({
      payload: { connectionId: "conn-1", code: 1000, reason: "done" },
    });
    handlers.get("voice-live-closed")!({
      payload: { connectionId: "conn-1", code: 1006, reason: "duplicate" },
    });
    expect(sock.readyState).toBe(3);
    expect(closes).toEqual([{ code: 1000, reason: "done", wasClean: true }]);
    for (const unlisten of unlisteners.values()) {
      expect(unlisten).toHaveBeenCalledTimes(1);
    }

    // Sends after close are ignored.
    const callsBefore = invoke.mock.calls.length;
    sock.send('{"type":"mute","muted":true}');
    expect(invoke.mock.calls.length).toBe(callsBefore);
  });

  it("cleans up all 3 listeners immediately when voice_live_open rejects and classifies missing command", async () => {
    const unlisteners: Array<ReturnType<typeof vi.fn>> = [];
    const listen = vi.fn(async () => {
      const fn = vi.fn();
      unlisteners.push(fn);
      return fn;
    }) as unknown as VoiceLiveTauriListen;
    const invokeMissing = vi.fn(async () => {
      throw new Error("Command voice_live_open not found");
    });

    await expect(
      openTauriVoiceLiveSocket(SESSION, "default", {
        invoke: invokeMissing,
        listen,
        createConnectionId: () => "conn-missing",
      }),
    ).rejects.toThrow(VoiceLiveNativeCommandMissingError);

    expect(unlisteners).toHaveLength(3);
    for (const fn of unlisteners) {
      expect(fn).toHaveBeenCalledTimes(1);
    }

    const invokeHandshakeErr = vi.fn(async () => {
      throw new Error("gateway rejected 4401");
    });
    await expect(
      openTauriVoiceLiveSocket(SESSION, "default", {
        invoke: invokeHandshakeErr,
        listen,
        createConnectionId: () => "conn-fail",
      }),
    ).rejects.toThrow("无法建立桌面原生实时语音连接");
    expect(VOICE_LIVE_NATIVE_COMMAND_MISSING_NOTICE).toContain("升级桌面端");
  });

  it("local close() unregisters all 3 listeners and invokes voice_live_close idempotently", async () => {
    const unlisteners: Array<ReturnType<typeof vi.fn>> = [];
    const listen = vi.fn(async () => {
      const fn = vi.fn();
      unlisteners.push(fn);
      return fn;
    }) as unknown as VoiceLiveTauriListen;
    const invoke = vi.fn(async (_command: string, _args?: Record<string, unknown>) => undefined);

    const sock = await openTauriVoiceLiveSocket(SESSION, null, {
      invoke,
      listen,
      createConnectionId: () => "conn-close",
    });

    sock.close(1000, "call_ended");
    sock.close(1000, "call_ended");

    expect(sock.readyState).toBe(3);
    expect(invoke).toHaveBeenCalledWith("voice_live_close", {
      input: {
        connectionId: "conn-close",
        code: 1000,
        reason: "call_ended",
      },
    });
    expect(invoke.mock.calls.filter(([cmd]) => cmd === "voice_live_close")).toHaveLength(1);
    for (const fn of unlisteners) {
      expect(fn).toHaveBeenCalledTimes(1);
    }
  });

  it("maps null or missing voice-live-closed code to abnormal close 1006 (wasClean: false) and treats only 1000 as clean", async () => {
    const handlers = new Map<string, (event: { payload: any }) => void>();
    const listen = vi.fn(async (event: string, handler: (event: { payload: any }) => void) => {
      handlers.set(event, handler);
      return vi.fn();
    }) as unknown as VoiceLiveTauriListen;
    const invoke = vi.fn(async () => undefined);

    const sockNull = await openTauriVoiceLiveSocket(SESSION, null, {
      invoke,
      listen,
      createConnectionId: () => "conn-null-code",
    });
    const nullCloses: Array<{ code: number; reason: string; wasClean: boolean }> = [];
    sockNull.onclose = (ev) => {
      nullCloses.push({ code: ev.code, reason: ev.reason, wasClean: ev.wasClean });
    };
    handlers.get("voice-live-closed")!({
      payload: { connectionId: "conn-null-code", code: null, reason: "语音连接异常中断" },
    });
    expect(nullCloses).toEqual([{ code: 1006, reason: "语音连接异常中断", wasClean: false }]);

    const sockMissing = await openTauriVoiceLiveSocket(SESSION, null, {
      invoke,
      listen,
      createConnectionId: () => "conn-missing-code",
    });
    const missingCloses: Array<{ code: number; reason: string; wasClean: boolean }> = [];
    sockMissing.onclose = (ev) => {
      missingCloses.push({ code: ev.code, reason: ev.reason, wasClean: ev.wasClean });
    };
    handlers.get("voice-live-closed")!({
      payload: { connectionId: "conn-missing-code", reason: "语音连接已断开" },
    });
    expect(missingCloses).toEqual([{ code: 1006, reason: "语音连接已断开", wasClean: false }]);

    const sock1005 = await openTauriVoiceLiveSocket(SESSION, null, {
      invoke,
      listen,
      createConnectionId: () => "conn-1005",
    });
    const closes1005: Array<{ code: number; reason: string; wasClean: boolean }> = [];
    sock1005.onclose = (ev) => {
      closes1005.push({ code: ev.code, reason: ev.reason, wasClean: ev.wasClean });
    };
    handlers.get("voice-live-closed")!({
      payload: { connectionId: "conn-1005", code: 1005, reason: "" },
    });
    expect(closes1005).toEqual([{ code: 1005, reason: "", wasClean: false }]);
  });

  it("normalizes profile once and guarantees wsPath profile query param matches input.profile across empty, whitespace, undefined, and nativeGateway modes", async () => {
    const listen = vi.fn(async () => vi.fn()) as unknown as VoiceLiveTauriListen;
    const invoke = vi.fn(async () => undefined);

    // Non-nativeGateway: empty / whitespace / undefined -> profile: null, no profile= query param
    setExplicitProfileRouting(false);
    for (const rawProfile of ["", "   ", undefined, null]) {
      invoke.mockClear();
      await openTauriVoiceLiveSocket(SESSION, rawProfile, {
        invoke,
        listen,
        createConnectionId: () => "conn-empty",
      });
      expect(invoke).toHaveBeenCalledWith("voice_live_open", {
        input: {
          connectionId: "conn-empty",
          wsPath: "/api/audio/transcribe-stream?purpose=doubao-live",
          profile: null,
        },
      });
    }

    // Trimmed non-default profile -> exact match between wsPath and input.profile
    invoke.mockClear();
    await openTauriVoiceLiveSocket(SESSION, "  work  ", {
      invoke,
      listen,
      createConnectionId: () => "conn-work",
    });
    expect(invoke).toHaveBeenCalledWith("voice_live_open", {
      input: {
        connectionId: "conn-work",
        wsPath: "/api/audio/transcribe-stream?purpose=doubao-live&profile=work",
        profile: "work",
      },
    });

    // nativeGateway explicit profile routing: omitted / empty profile resolves to launchProfile ("default")
    // on BOTH wsPath and input.profile so Rust VoiceLiveOpenInput::socket never sees a mismatch.
    setExplicitProfileRouting(null);
    window.__HERMES_RUNTIME__ = {
      platform: "tauri",
      nativeGateway: true,
      currentProfile: "default",
    };
    for (const rawProfile of [undefined, null, "", "   "]) {
      invoke.mockClear();
      await openTauriVoiceLiveSocket(SESSION, rawProfile, {
        invoke,
        listen,
        createConnectionId: () => "conn-native-default",
      });
      expect(invoke).toHaveBeenCalledWith("voice_live_open", {
        input: {
          connectionId: "conn-native-default",
          wsPath: "/api/audio/transcribe-stream?purpose=doubao-live&profile=default",
          profile: "default",
        },
      });
    }

    // Pre-existing profile query param on transport URL is deduplicated and matched cleanly.
    expect(
      resolveTauriVoiceLiveTarget(
        "/api/audio/transcribe-stream?purpose=doubao-live&profile=work",
        "  work  ",
      ),
    ).toEqual({
      wsPath: "/api/audio/transcribe-stream?purpose=doubao-live&profile=work",
      profile: "work",
    });
  });

  it("flushes pre-close buffered server frames when onmessage attaches after immediate remote close, while local close discards them", async () => {
    const handlers = new Map<string, (event: { payload: any }) => void>();
    const listen = vi.fn(async (event: string, handler: (event: { payload: any }) => void) => {
      handlers.set(event, handler);
      return vi.fn();
    }) as unknown as VoiceLiveTauriListen;

    // Server emits an error frame and closes BEFORE voice_live_open resolves & before handlers attach.
    const invoke = vi.fn(async (command: string) => {
      if (command === "voice_live_open") {
        handlers.get("voice-live-text")!({
          payload: {
            connectionId: "conn-early-err",
            data: JSON.stringify({ type: "error", message: "控制台未开通语音资源" }),
          },
        });
        handlers.get("voice-live-closed")!({
          payload: {
            connectionId: "conn-early-err",
            code: null,
            reason: "语音连接异常中断",
          },
        });
      }
      return undefined;
    });

    const sock = await openTauriVoiceLiveSocket(SESSION, "default", {
      invoke,
      listen,
      createConnectionId: () => "conn-early-err",
    });
    expect(sock.readyState).toBe(3);

    const received: string[] = [];
    const closes: Array<{ code: number; wasClean: boolean }> = [];
    sock.onmessage = (ev) => {
      received.push(String(ev.data));
    };
    sock.onclose = (ev) => {
      closes.push({ code: ev.code, wasClean: ev.wasClean });
    };

    expect(received).toEqual([JSON.stringify({ type: "error", message: "控制台未开通语音资源" })]);
    expect(closes).toEqual([{ code: 1006, wasClean: false }]);

    // Local close() clears any pending buffered frames so they are not delivered later.
    const invokeBuffered = vi.fn(async (command: string) => {
      if (command === "voice_live_open") {
        handlers.get("voice-live-text")!({
          payload: { connectionId: "conn-local-close", data: '{"type":"listening"}' },
        });
      }
      return undefined;
    });
    const sockLocal = await openTauriVoiceLiveSocket(SESSION, "default", {
      invoke: invokeBuffered,
      listen,
      createConnectionId: () => "conn-local-close",
    });
    sockLocal.close(1000, "hangup");
    const afterCloseReceived: string[] = [];
    sockLocal.onmessage = (ev) => {
      afterCloseReceived.push(String(ev.data));
    };
    expect(afterCloseReceived).toEqual([]);
  });
});
