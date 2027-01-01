import { afterEach, describe, expect, it, vi } from "vitest";
import { getDefaultStore } from "jotai";
import * as transport from "@/lib/transport";
import { activeProfileAtom } from "@/stores/ui";
import { __resetSessionProfilesForTests, setExplicitProfileRouting } from "@/lib/session-profile";

import {
  DOUBAO_KERNEL_UPGRADE_NOTICE,
  getElevenLabsVoices,
  probeAudioProvider,
  sanitizeTextForSpeech,
  isVoiceSetupErrorMessage,
  speakText,
  sttEnabledFromConfig,
  transcribeAudioBlob,
  voiceAutoTtsFromConfig,
  voiceAutoTtsModeFromConfig,
  voiceErrorMessage,
  voiceMaxRecordingSecondsFromConfig,
} from "./voice";

describe("voice config helpers", () => {
  it("reads voice settings from nested config", () => {
    const config = {
      stt: { enabled: true },
      voice: { auto_tts: true, max_recording_seconds: 42 },
    };

    expect(sttEnabledFromConfig(config)).toBe(true);
    expect(voiceAutoTtsFromConfig(config)).toBe(true);
    expect(voiceMaxRecordingSecondsFromConfig(config)).toBe(42);
  });

  it("defaults STT to enabled and clamps recording length", () => {
    expect(sttEnabledFromConfig({})).toBe(true);
    expect(voiceMaxRecordingSecondsFromConfig({ voice: { max_recording_seconds: 9999 } })).toBe(600);
    expect(voiceMaxRecordingSecondsFromConfig({ voice: { max_recording_seconds: "0" } })).toBe(1);
  });
});

describe("sanitizeTextForSpeech", () => {
  it("removes code, markdown wrappers, links and emoji before TTS", () => {
    const text = sanitizeTextForSpeech([
      "# 标题",
      "请看 [文档](https://example.test/docs) 😄",
      "```ts",
      "const secret = 'do-not-read';",
      "```",
      "行内 `code` 保留为普通词。",
      "图片 ![截图](https://example.test/a.png)",
    ].join("\n"));

    expect(text).toContain("标题");
    expect(text).toContain("文档");
    expect(text).toContain("code");
    expect(text).toContain("截图");
    expect(text).not.toContain("https://example.test");
    expect(text).not.toContain("do-not-read");
    expect(text).not.toContain("😄");
  });
});

describe("voiceErrorMessage", () => {
  it("explains an empty provider response without reporting a missing dependency", () => {
    expect(voiceErrorMessage(new Error("No audio was received. Please verify that your parameters are correct."), "语音失败"))
      .toContain("音色支持当前文本语言");
  });
  it("maps old runtime 404 to an update hint", () => {
    expect(voiceErrorMessage(new Error("HTTP 404: Not Found"), "语音失败"))
      .toBe("当前内核不支持语音功能，请先更新内核。");
  });

  it("maps missing STT provider errors to a setup hint", () => {
    const message = voiceErrorMessage(
      new Error("HTTP 400: {\"detail\":\"No STT provider available. Install faster-whisper or set GROQ_API_KEY\"}"),
      "语音转写失败",
    );

    expect(message).toContain("语音识别还没有可用的服务商");
    expect(isVoiceSetupErrorMessage(message)).toBe(true);
  });
});

describe("voice API profile forwarding (P0-13)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    __resetSessionProfilesForTests();
    getDefaultStore().set(activeProfileAtom, "default");
  });

  it("passes explicit session profile query on transcribeAudioBlob, speakText, and getElevenLabsVoices", async () => {
    getDefaultStore().set(activeProfileAtom, "default");
    setExplicitProfileRouting(false);

    class MockFileReader {
      result: string | null = null;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      readAsDataURL() {
        this.result = "data:audio/webm;base64,AAAA";
        this.onload?.();
      }
    }
    vi.stubGlobal("FileReader", MockFileReader);

    const postSpy = vi
      .spyOn(transport, "postJSON")
      .mockResolvedValueOnce({ ok: true, transcript: "hello" })
      .mockResolvedValueOnce({ ok: true, data_url: "data:audio/mpeg;base64,BBBB", mime_type: "audio/mpeg" });
    const fetchSpy = vi
      .spyOn(transport, "fetchJSON")
      .mockResolvedValueOnce({ available: true, voices: [] });

    await transcribeAudioBlob(new Blob(["a"], { type: "audio/webm" }), "profile-work");
    expect(postSpy.mock.calls[0]?.[0]).toBe("/api/audio/transcribe?profile=profile-work");

    await speakText("你好", "profile-work");
    expect(postSpy.mock.calls[1]?.[0]).toBe("/api/audio/speak?profile=profile-work");
    expect(postSpy.mock.calls[1]?.[1]).toEqual({ text: "你好" });

    await getElevenLabsVoices("profile-work");
    expect(fetchSpy.mock.calls[0]?.[0]).toBe("/api/audio/elevenlabs/voices?profile=profile-work");

    vi.unstubAllGlobals();
  });
});

describe("H301 probeAudioProvider, audition speakText & auto_tts_mode", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    __resetSessionProfilesForTests();
    getDefaultStore().set(activeProfileAtom, "default");
  });

  it("respects Core voice.auto_tts master gate before voice.auto_tts_mode sub-mode", () => {
    expect(voiceAutoTtsModeFromConfig({ voice: { auto_tts: false } })).toBe("off");
    // Core factory default sends auto_tts: false + auto_tts_mode: "all" — must stay off.
    expect(voiceAutoTtsModeFromConfig({ voice: { auto_tts: false, auto_tts_mode: "all" } })).toBe("off");
    expect(voiceAutoTtsFromConfig({ voice: { auto_tts: false, auto_tts_mode: "all" } })).toBe(false);
    expect(voiceAutoTtsModeFromConfig({ voice: { auto_tts: false, auto_tts_mode: "voice_only" } })).toBe("off");
    expect(voiceAutoTtsModeFromConfig({ voice: { auto_tts_mode: "voice_only" } })).toBe("off");
    expect(voiceAutoTtsFromConfig({ voice: { auto_tts_mode: "voice_only" } })).toBe(false);
    // Only active when voice.auto_tts is truthy.
    expect(voiceAutoTtsModeFromConfig({ voice: { auto_tts: true } })).toBe("all");
    expect(voiceAutoTtsModeFromConfig({ voice: { auto_tts: true, auto_tts_mode: "all" } })).toBe("all");
    expect(voiceAutoTtsModeFromConfig({ voice: { auto_tts: true, auto_tts_mode: "voice_only" } })).toBe("voice_only");
    expect(voiceAutoTtsFromConfig({ voice: { auto_tts: true, auto_tts_mode: "voice_only" } })).toBe(true);
    // Defensive compat if a legacy desktop config wrote mode "off" with auto_tts: true.
    expect(voiceAutoTtsFromConfig({ voice: { auto_tts_mode: "off", auto_tts: true } })).toBe(false);
  });

  it("sends strict contract payload to POST /api/audio/probe and maps detail errors cleanly", async () => {
    const postSpy = vi
      .spyOn(transport, "postJSON")
      .mockResolvedValueOnce({
        ok: true,
        provider: "doubao",
        latency_ms: 128,
        detail: "ok",
      })
      .mockResolvedValueOnce({
        ok: false,
        provider: "doubao",
        latency_ms: 42,
        detail: "access_denied",
      });

    const receipt = await probeAudioProvider(
      {
        provider: "doubao-live",
        capability: "live",
        resourceId: "volc.speech.dialog",
        speaker: "zh_female_vv_jupiter_bigtts",
      },
      "profile-work",
    );

    expect(postSpy.mock.calls[0]?.[0]).toBe("/api/audio/probe?profile=profile-work");
    // Strict H301 contract: only provider, capability, resource_id, speaker (no extra keys -> no 422)
    expect(postSpy.mock.calls[0]?.[1]).toEqual({
      provider: "doubao",
      capability: "live",
      resource_id: "volc.speech.dialog",
      speaker: "zh_female_vv_jupiter_bigtts",
    });
    expect(receipt).toMatchObject({
      ok: true,
      supported: true,
      provider: "doubao",
      capability: "live",
      latencyMs: 128,
      detail: "ok",
    });

    const denied = await probeAudioProvider({ provider: "doubao", capability: "live" }, "profile-work");
    expect(denied.ok).toBe(false);
    expect(denied.supported).toBe(true);
    expect(denied.detail).toBe("access_denied");
    expect(denied.message).toContain("凭据鉴权未通过");

    postSpy.mockResolvedValueOnce({
      ok: false,
      provider: "doubao",
      latency_ms: 61,
      detail: "resource_not_granted",
    });
    const notGranted = await probeAudioProvider(
      { provider: "doubao", capability: "live", resourceId: "volc.speech.dialog" },
      "profile-work",
    );
    expect(notGranted.ok).toBe(false);
    expect(notGranted.supported).toBe(true);
    expect(notGranted.detail).toBe("resource_not_granted");
    expect(notGranted.message).toContain("API Key 校验通过");
    expect(notGranted.message).toContain("尚未向该 Key 开通对应语音模型资源");
    expect(notGranted.message).not.toContain("凭据鉴权未通过");
  });

  it("supports separate provider:'doubao-live' (WAV) and provider:'doubao' (MP3) preview payloads on speakText", async () => {
    const postSpy = vi
      .spyOn(transport, "postJSON")
      .mockResolvedValueOnce({ ok: true, provider: "doubao-live", mime_type: "audio/wav", data_url: "data:audio/wav;base64,AA" })
      .mockResolvedValueOnce({ ok: true, provider: "doubao", mime_type: "audio/mpeg", data_url: "data:audio/mpeg;base64,BB" });

    await speakText("你好", "default", {
      provider: "doubao-live",
      speaker: "zh_female_vv_jupiter_bigtts",
      resourceId: "volc.speech.dialog",
    });
    expect(postSpy.mock.calls[0]?.[1]).toEqual({
      text: "你好",
      provider: "doubao-live",
      speaker: "zh_female_vv_jupiter_bigtts",
      resource_id: "volc.speech.dialog",
    });

    await speakText("你好", "default", {
      provider: "doubao",
      speaker: "zh_female_shuangkuaisisi_moon_bigtts",
      resourceId: "volc.service_type.10029",
    });
    expect(postSpy.mock.calls[1]?.[1]).toEqual({
      text: "你好",
      provider: "doubao",
      speaker: "zh_female_shuangkuaisisi_moon_bigtts",
      resource_id: "volc.service_type.10029",
    });
  });

  it("gracefully degrades on legacy cn.18 HTTP 404/405/501 without throwing", async () => {
    vi.spyOn(transport, "postJSON").mockRejectedValueOnce(new Error("HTTP 404: Not Found"));

    const receipt = await probeAudioProvider({ provider: "doubao", capability: "live" }, "default");
    expect(receipt.ok).toBe(false);
    expect(receipt.supported).toBe(false);
    expect(receipt.message).toBe(DOUBAO_KERNEL_UPGRADE_NOTICE);
  });

  it("P1-4 & P1-6: does not misclassify HTTP 502/400 'not found' as legacy kernel and snapshots resourceId/speaker on probe result", async () => {
    const postSpy = vi
      .spyOn(transport, "postJSON")
      .mockRejectedValueOnce(new Error("HTTP 502: speaker not found"))
      .mockResolvedValueOnce({
        ok: true,
        provider: "doubao",
        latency_ms: 95,
        detail: "ok",
      });

    const err502 = await probeAudioProvider(
      {
        provider: "doubao",
        capability: "live",
        resourceId: "volc.speech.dialog",
        speaker: "zh_female_xiaohe_jupiter_bigtts",
      },
      "default",
    );
    expect(err502.supported).toBe(true);
    expect(err502.ok).toBe(false);
    expect(err502.message).not.toBe(DOUBAO_KERNEL_UPGRADE_NOTICE);
    expect(voiceErrorMessage(new Error("HTTP 502: speaker not found"), "语音失败")).not.toContain(
      "当前内核不支持语音功能",
    );
    expect(voiceErrorMessage(new Error("HTTP 400: profile not found"), "语音失败")).not.toContain(
      "当前内核不支持语音功能",
    );

    const okSnap = await probeAudioProvider(
      {
        provider: "doubao",
        capability: "live",
        resourceId: "volc.speech.dialog",
        speaker: "zh_female_xiaohe_jupiter_bigtts",
      },
      "default",
    );
    expect(okSnap.resourceId).toBe("volc.speech.dialog");
    expect(okSnap.speaker).toBe("zh_female_xiaohe_jupiter_bigtts");
    expect(postSpy).toHaveBeenCalledTimes(2);
  });
});
