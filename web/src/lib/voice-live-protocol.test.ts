import { afterEach, describe, expect, it, vi } from "vitest";
import * as transport from "@/lib/transport";
import {
  INITIAL_VOICE_LIVE_CALL_STATE,
  buildVoiceLiveWsPath,
  createVoiceLiveSession,
  encodeVoiceLiveInitFrame,
  encodeVoiceLiveInterruptFrame,
  encodeVoiceLiveMuteFrame,
  encodeVoiceLiveStopFrame,
  getVoiceLiveStatus,
  parseVoiceLiveServerEvent,
  reduceVoiceLiveCallState,
} from "./voice-live-protocol";

describe("H301 voice-live-protocol", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("parses GET /api/audio/voice-live/status engines['doubao-live'] and degrades cleanly on 404", async () => {
    const fetchSpy = vi.spyOn(transport, "fetchJSON").mockResolvedValueOnce({
      ok: true,
      selected: "doubao-live",
      mode: "doubao-live",
      greeting: true,
      engines: {
        "doubao-live": {
          available: true,
          reason: null,
          source: "Volcengine speech",
          auth: "api_key",
          model: "1.2.1.1",
          voice: "zh_female_vv_jupiter_bigtts",
          resource_id: "volc.speech.dialog",
          capabilities: {
            audio: { format: "pcm_s16le", input_sample_rate: 16000, output_sample_rate: 24000, channels: 1 },
            relay: true,
            transcripts: true,
            mute: true,
            interrupt: true,
            barge_in: true,
            tools: false,
          },
        },
      },
    });

    const status = await getVoiceLiveStatus("work");
    expect(fetchSpy.mock.calls[0]?.[0]).toBe("/api/audio/voice-live/status?profile=work");
    expect(status.supported).toBe(true);
    expect(status.engines["doubao-live"]?.available).toBe(true);
    expect(status.engines["doubao-live"]?.capabilities?.tools).toBe(false);

    fetchSpy.mockRejectedValueOnce(new Error("HTTP 404: Not Found"));
    const legacy = await getVoiceLiveStatus("work");
    expect(legacy.supported).toBe(false);
    expect(legacy.engines).toEqual({});
  });

  it("creates one-time voice-live session and appends profile to transport WS URL", async () => {
    const postSpy = vi.spyOn(transport, "postJSON").mockResolvedValueOnce({
      ok: true,
      engine: "doubao-live",
      session_id: "sess-one-time-1",
      expires_in: 60,
      model: "1.2.1.1",
      voice: "zh_female_vv_jupiter_bigtts",
      greeting: "你好",
      transport: {
        type: "websocket",
        url: "/api/audio/transcribe-stream?purpose=doubao-live",
        format: "pcm_s16le",
        input_sample_rate: 16000,
        output_sample_rate: 24000,
        channels: 1,
      },
    });

    const session = await createVoiceLiveSession(
      { engine: "doubao-live", voice: "zh_female_vv_jupiter_bigtts", model: "1.2.1.1" },
      "work",
    );
    expect(postSpy.mock.calls[0]?.[0]).toBe("/api/audio/voice-live/session?profile=work");
    expect(postSpy.mock.calls[0]?.[1]).toEqual({
      engine: "doubao-live",
      voice: "zh_female_vv_jupiter_bigtts",
      model: "1.2.1.1",
    });
    expect(session.sessionId).toBe("sess-one-time-1");
    expect(buildVoiceLiveWsPath(session.transport.url, "work")).toBe(
      "/api/audio/transcribe-stream?purpose=doubao-live&profile=work",
    );
  });

  it("encodes client control frames and reduces server lifecycle events accurately", () => {
    expect(JSON.parse(encodeVoiceLiveInitFrame("sid-1"))).toEqual({ session_id: "sid-1" });
    expect(JSON.parse(encodeVoiceLiveMuteFrame(true))).toEqual({ type: "mute", muted: true });
    expect(JSON.parse(encodeVoiceLiveInterruptFrame())).toEqual({ type: "interrupt" });
    expect(JSON.parse(encodeVoiceLiveStopFrame())).toEqual({ type: "stop" });

    let state = INITIAL_VOICE_LIVE_CALL_STATE;
    const ready = parseVoiceLiveServerEvent(
      JSON.stringify({ type: "ready", format: "pcm_s16le", input_sample_rate: 16000, output_sample_rate: 24000, channels: 1 }),
    )!;
    state = reduceVoiceLiveCallState(state, ready);
    expect(state.status).toBe("active");
    expect(state.phase).toBe("listening");
    expect(state.audioSpec?.outputSampleRate).toBe(24000);

    state = reduceVoiceLiveCallState(
      state,
      parseVoiceLiveServerEvent(JSON.stringify({ type: "transcript", role: "user", text: "你好", final: false }))!,
    );
    expect(state.transcript.userText).toBe("你好");
    expect(state.transcript.userStreaming).toBe(true);

    state = reduceVoiceLiveCallState(state, parseVoiceLiveServerEvent(JSON.stringify({ type: "thinking" }))!);
    expect(state.phase).toBe("thinking");

    state = reduceVoiceLiveCallState(state, { type: "speaking_audio" });
    expect(state.phase).toBe("speaking");

    state = reduceVoiceLiveCallState(
      state,
      parseVoiceLiveServerEvent(JSON.stringify({ type: "transcript", role: "assistant", text: "我在听。", final: true }))!,
    );
    expect(state.transcript.assistantText).toBe("我在听。");
    expect(state.transcript.assistantStreaming).toBe(false);

    state = reduceVoiceLiveCallState(state, parseVoiceLiveServerEvent(JSON.stringify({ type: "interrupted" }))!);
    expect(state.phase).toBe("listening");

    state = reduceVoiceLiveCallState(state, parseVoiceLiveServerEvent(JSON.stringify({ type: "end" }))!);
    expect(state.status).toBe("ended");

    const errState = reduceVoiceLiveCallState(
      state,
      parseVoiceLiveServerEvent(JSON.stringify({ type: "error", message: "上游断线" }))!,
    );
    expect(errState.status).toBe("error");
    expect(errState.statusMessage).toBe("上游断线");
  });

  it("P1-3: clears previous-turn assistantText when a new user transcript arrives directly as final:true", () => {
    let state = INITIAL_VOICE_LIVE_CALL_STATE;
    state = reduceVoiceLiveCallState(state, {
      type: "transcript",
      role: "user",
      text: "第一轮问题",
      final: true,
    });
    state = reduceVoiceLiveCallState(state, {
      type: "transcript",
      role: "assistant",
      text: "第一轮回答",
      final: true,
    });
    expect(state.transcript.assistantText).toBe("第一轮回答");

    // Next turn arrives directly as final:true without an interim final:false
    state = reduceVoiceLiveCallState(state, {
      type: "transcript",
      role: "user",
      text: "第二轮新问题",
      final: true,
    });
    expect(state.transcript.userText).toBe("第二轮新问题");
    expect(state.transcript.userStreaming).toBe(false);
    expect(state.transcript.assistantText).toBeUndefined();
    expect(state.transcript.assistantStreaming).toBe(false);
  });

  it("P1-4: only classifies HTTP 404/405/501 as unsupported kernel, never 502/400 with 'not found'", async () => {
    const fetchSpy = vi
      .spyOn(transport, "fetchJSON")
      .mockRejectedValueOnce(new Error("HTTP 502: speaker not found"))
      .mockRejectedValueOnce(new Error("HTTP 400: profile not found"))
      .mockRejectedValueOnce(new Error("HTTP 501: Not Implemented"));

    await expect(getVoiceLiveStatus("work")).rejects.toThrow("HTTP 502: speaker not found");
    await expect(getVoiceLiveStatus("work")).rejects.toThrow("HTTP 400: profile not found");
    const unsupported = await getVoiceLiveStatus("work");
    expect(unsupported.supported).toBe(false);
    expect(fetchSpy).toHaveBeenCalledTimes(3);
  });
});
