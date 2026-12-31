import { describe, expect, it } from "vitest";
import type { ConfigSchemaResponse, EnvVarInfo } from "@hermes/protocol";

import {
  DOUBAO_LIVE_DEFAULT_SPEAKER,
  DOUBAO_LIVE_PROVIDER_ID,
  DOUBAO_TTS_DEFAULT_RESOURCE_ID,
  DOUBAO_TTS_DEFAULT_SPEAKER,
  VOLCENGINE_VOICE_ACCESS_TOKEN_ENV_KEY,
  VOLCENGINE_VOICE_APP_ID_ENV_KEY,
  buildVoiceEnvUpdates,
  buildVoiceSaveConfig,
  detectVoiceKernelCapabilities,
  doubaoCredentialsConfigured,
  envConfigured,
  formatRedactedVoicePreview,
  isRedactedVoiceSecret,
  voiceLiveProviderOptions,
  voiceProviderEnvKey,
  voiceProviderOptions,
  voiceSectionProviderOptions,
  voiceSettingsDraftFromConfig,
  type VoiceSettingsDraft,
} from "./voice-config";

const schema: ConfigSchemaResponse = {
  category_order: ["stt", "tts", "voice"],
  fields: {
    "stt.provider": {
      type: "select",
      description: "Speech-to-text provider",
      category: "stt",
      options: ["local", "groq", "openai", "mistral", "xai", "elevenlabs"],
    },
    "tts.provider": {
      type: "select",
      description: "Text-to-speech provider",
      category: "tts",
      options: ["edge", "openai", "elevenlabs", "neutts"],
    },
  },
};

function draft(overrides: Partial<VoiceSettingsDraft> = {}): VoiceSettingsDraft {
  return {
    sttEnabled: true,
    sttProvider: "openai",
    ttsProvider: "elevenlabs",
    autoTts: false,
    maxRecordingSeconds: 120,
    values: {
      "stt.openai.model": "gpt-4o-mini-transcribe",
      "tts.elevenlabs.model_id": "eleven_multilingual_v2",
      "tts.elevenlabs.voice_id": "voice-1",
    },
    sttApiKey: "",
    ttsApiKey: "",
    ...overrides,
  };
}

describe("voice provider helpers", () => {
  it("maps provider API keys", () => {
    expect(voiceProviderEnvKey("stt", "groq")).toBe("GROQ_API_KEY");
    expect(voiceProviderEnvKey("stt", "openai")).toBe("VOICE_TOOLS_OPENAI_KEY");
    expect(voiceProviderEnvKey("tts", "elevenlabs")).toBe("ELEVENLABS_API_KEY");
    expect(voiceProviderEnvKey("tts", "edge")).toBeUndefined();
    expect(voiceProviderEnvKey("live", DOUBAO_LIVE_PROVIDER_ID)).toBe(VOLCENGINE_VOICE_ACCESS_TOKEN_ENV_KEY);
  });

  it("surfaces all schema-declared STT providers (no desktop allowlist)", () => {
    const providers = voiceProviderOptions("stt", schema, "local").map((item) => item.id);

    expect(providers).toEqual(["local", "groq", "openai", "mistral", "xai", "elevenlabs"]);
    expect(providers).toContain("mistral");
  });

  it("keeps unsupported current providers visible as compatibility entries", () => {
    const providers = voiceProviderOptions("stt", schema, "custom-voice");
    const current = providers.find((item) => item.id === "custom-voice");

    expect(current?.unsupported).toBe(true);
    expect(current?.label).toContain("当前配置");
  });
});

describe("voice save helpers", () => {
  it("builds nested config updates for selected STT and TTS providers", () => {
    const next = buildVoiceSaveConfig(
      { stt: { provider: "local" }, tts: { provider: "edge" }, voice: {} },
      draft({ autoTts: true, maxRecordingSeconds: 42 }),
    );

    expect(next).toMatchObject({
      stt: {
        enabled: true,
        provider: "openai",
        openai: { model: "gpt-4o-mini-transcribe" },
      },
      tts: {
        provider: "elevenlabs",
        elevenlabs: {
          model_id: "eleven_multilingual_v2",
          voice_id: "voice-1",
        },
      },
      voice: { auto_tts: true, max_recording_seconds: 42 },
    });
  });

  it("does not write empty API key inputs", () => {
    expect(buildVoiceEnvUpdates(draft())).toEqual([]);
  });

  it("deduplicates shared OpenAI voice API key updates", () => {
    const updates = buildVoiceEnvUpdates(draft({
      ttsProvider: "openai",
      sttApiKey: "sk-stt",
      ttsApiKey: "sk-tts",
    }));

    expect(updates).toEqual([{ key: "VOICE_TOOLS_OPENAI_KEY", value: "sk-tts" }]);
  });

  it("reads draft state from nested config including H301 voice_chat_mode and doubao_live", () => {
    const value = voiceSettingsDraftFromConfig({
      stt: { enabled: false, provider: "doubao", streaming: true, doubao: { resource_id: "volc.bigasr.sauc.duration" } },
      tts: {
        provider: "doubao",
        doubao: { resource_id: "volc.service_type.10029", speaker: "zh_female_wenroutaozi_moon_bigtts" },
      },
      voice: {
        voice_chat_mode: "doubao-live",
        greeting: false,
        barge_in: true,
        auto_tts: true,
        auto_tts_mode: "voice_only",
        max_recording_seconds: "30",
        doubao_live: {
          resource_id: "volc.speech.dialog",
          speaker: "zh_female_xiaohe_jupiter_bigtts",
          model: "1.2.1.1",
          instructions: "简短回答",
        },
      },
    });

    expect(value).toMatchObject({
      sttEnabled: false,
      sttProvider: "doubao",
      ttsProvider: "doubao",
      liveProvider: "doubao-live",
      autoTts: true,
      autoTtsMode: "voice_only",
      maxRecordingSeconds: 30,
      liveGreeting: false,
      liveBargeIn: true,
      doubaoLiveResourceId: "volc.speech.dialog",
      doubaoLiveSpeaker: "zh_female_xiaohe_jupiter_bigtts",
      doubaoLiveModel: "1.2.1.1",
      doubaoLiveInstructions: "简短回答",
      doubaoSttResourceId: "volc.bigasr.sauc.duration",
      doubaoTtsResourceId: "volc.service_type.10029",
      doubaoTtsSpeaker: "zh_female_wenroutaozi_moon_bigtts",
      doubaoAppId: "",
      doubaoAccessToken: "",
    });
  });

  it("reports existing env keys as configured", () => {
    const envVars: Record<string, EnvVarInfo> = {
      ELEVENLABS_API_KEY: {
        is_set: true,
        redacted_value: "••••",
        description: "",
        url: null,
        category: "provider",
        is_password: true,
        tools: [],
        advanced: false,
      },
      [VOLCENGINE_VOICE_APP_ID_ENV_KEY]: {
        is_set: true,
        redacted_value: "«redacted:2000...4920»",
        description: "",
        url: null,
        category: "provider",
        is_password: true,
        tools: [],
        advanced: false,
      },
    };

    expect(envConfigured(envVars, "ELEVENLABS_API_KEY")).toBe(true);
    expect(envConfigured(envVars, "GROQ_API_KEY")).toBe(false);
    expect(envConfigured(envVars, undefined)).toBe(true);
    // Doubao requires BOTH App ID and Access Token
    expect(doubaoCredentialsConfigured(envVars)).toBe(false);
  });
});

describe("H301 Doubao live voice contract & redacted secret guards", () => {
  it("recognizes «redacted:***» sentinels and never writes masked App ID or Access Token back to /api/env", () => {
    expect(isRedactedVoiceSecret("«redacted:***»")).toBe(true);
    expect(isRedactedVoiceSecret("«redacted:volc...89ab»")).toBe(true);
    expect(isRedactedVoiceSecret("***")).toBe(true);
    expect(isRedactedVoiceSecret("••••")).toBe(true);
    expect(isRedactedVoiceSecret("volc_real_token_123456")).toBe(false);
    expect(formatRedactedVoicePreview("«redacted:volc...89ab»", "已配置")).toBe("volc...89ab");
    expect(formatRedactedVoicePreview("«redacted:***»", "已配置")).toBe("已配置");

    const updates = buildVoiceEnvUpdates(draft({
      liveProvider: "doubao-live",
      sttProvider: "openai",
      ttsProvider: "elevenlabs",
      doubaoAppId: "«redacted:2000...4920»",
      doubaoAccessToken: "«redacted:***»",
      sttApiKey: "«redacted:sk-1...9999»",
      ttsApiKey: "***",
    }));
    expect(updates).toEqual([]);

    const realUpdates = buildVoiceEnvUpdates(draft({
      liveProvider: "doubao-live",
      doubaoAppId: "  2000184920  ",
      doubaoAccessToken: "  real-doubao-token-xyz  ",
    }));
    expect(realUpdates).toEqual([
      { key: VOLCENGINE_VOICE_APP_ID_ENV_KEY, value: "2000184920" },
      { key: VOLCENGINE_VOICE_ACCESS_TOKEN_ENV_KEY, value: "real-doubao-token-xyz" },
    ]);
  });

  it("persists exact H301 config contract keys with separate Live (VV) and TTS (爽快思思) speaker catalogs", () => {
    const next = buildVoiceSaveConfig(
      { stt: { provider: "local" }, tts: { provider: "edge" }, voice: {} },
      draft({
        liveProvider: "doubao-live",
        sttProvider: "doubao",
        ttsProvider: "doubao",
        doubaoAppId: "2000184920",
        doubaoAccessToken: "real-secret-never-in-config",
        doubaoLiveResourceId: "volc.speech.dialog",
        doubaoLiveSpeaker: DOUBAO_LIVE_DEFAULT_SPEAKER,
        doubaoLiveModel: "1.2.1.1",
        doubaoLiveInstructions: "口语简洁",
        doubaoSttResourceId: "volc.bigasr.sauc.duration",
        doubaoTtsResourceId: DOUBAO_TTS_DEFAULT_RESOURCE_ID,
        doubaoTtsSpeaker: DOUBAO_TTS_DEFAULT_SPEAKER,
        liveBargeIn: true,
        liveGreeting: false,
        sttStreaming: true,
        autoTtsMode: "voice_only",
        autoTts: true,
      }),
    );

    expect(next).toMatchObject({
      stt: {
        enabled: true,
        provider: "doubao",
        streaming: true,
        doubao: { resource_id: "volc.bigasr.sauc.duration" },
      },
      tts: {
        provider: "doubao",
        doubao: {
          resource_id: "volc.service_type.10029",
          speaker: "zh_female_shuangkuaisisi_moon_bigtts",
        },
      },
      voice: {
        voice_chat_mode: "doubao-live",
        greeting: false,
        barge_in: true,
        streaming_stt: "auto",
        auto_tts: true,
        auto_tts_mode: "voice_only",
        doubao_live: {
          resource_id: "volc.speech.dialog",
          speaker: "zh_female_vv_jupiter_bigtts",
          model: "1.2.1.1",
          instructions: "口语简洁",
        },
      },
    });
    // Neither App ID nor Access Token may be written into config.yaml
    expect(JSON.stringify(next)).not.toContain("real-secret-never-in-config");
    expect(JSON.stringify(next)).not.toContain("2000184920");
  });

  it("discovers Doubao Live capability from GET /api/audio/voice-live/status engines['doubao-live'] and degrades on legacy cn.18", () => {
    const capsOld = detectVoiceKernelCapabilities(schema, { ok: false, supported: false, engines: {} });
    expect(capsOld.supportsDoubaoLive).toBe(false);
    expect(capsOld.supportsDoubao).toBe(false);

    const liveOptsOld = voiceLiveProviderOptions(schema, "doubao-live", { ok: false, supported: false, engines: {} });
    expect(liveOptsOld.map((item) => item.id)).toEqual(["doubao-live", "openai", "elevenlabs", "chained"]);
    expect(liveOptsOld.find((item) => item.id === "doubao-live")?.kernelUnsupported).toBe(true);

    const sttSectionOld = voiceSectionProviderOptions("stt", schema, "local", { ok: false, supported: false, engines: {} });
    expect(sttSectionOld[0]?.id).toBe("doubao");
    expect(sttSectionOld[0]?.kernelUnsupported).toBe(true);

    const liveStatusSupported = {
      ok: true,
      supported: true,
      engines: {
        "doubao-live": {
          available: false,
          reason: "missing credentials",
        },
      },
    };
    const capsNew = detectVoiceKernelCapabilities(schema, liveStatusSupported);
    expect(capsNew.supportsDoubaoLive).toBe(true);
    expect(capsNew.doubaoLiveAvailable).toBe(false);
    expect(
      voiceLiveProviderOptions(schema, "doubao-live", liveStatusSupported).find((item) => item.id === "doubao-live")
        ?.kernelUnsupported,
    ).toBeFalsy();
  });
});
