import { afterEach, describe, expect, it, vi } from "vitest";
import { getDefaultStore } from "jotai";
import * as transport from "@/lib/transport";
import { activeProfileAtom } from "@/stores/ui";
import { __resetSessionProfilesForTests, setExplicitProfileRouting } from "@/lib/session-profile";

import {
  getElevenLabsVoices,
  sanitizeTextForSpeech,
  isVoiceSetupErrorMessage,
  speakText,
  sttEnabledFromConfig,
  transcribeAudioBlob,
  voiceAutoTtsFromConfig,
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

    await getElevenLabsVoices("profile-work");
    expect(fetchSpy.mock.calls[0]?.[0]).toBe("/api/audio/elevenlabs/voices?profile=profile-work");

    vi.unstubAllGlobals();
  });
});
