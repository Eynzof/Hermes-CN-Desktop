import { describe, expect, it } from "vitest";
import type { ConfigSchemaResponse, EnvVarInfo } from "@hermes/protocol";

import {
  AUTO_LIVE_PROVIDER_ID,
  CANONICAL_VOICE_CHAT_MODES,
  CHAINED_LIVE_PROVIDER_ID,
  DOUBAO_LIVE_DEFAULT_SPEAKER,
  DOUBAO_LIVE_PROVIDER_ID,
  DOUBAO_STT_RESOURCE_OPTIONS,
  DOUBAO_TTS_DEFAULT_RESOURCE_ID,
  DOUBAO_TTS_DEFAULT_SPEAKER,
  DOUBAO_TTS_RESOURCE_OPTIONS,
  ELEVENLABS_LIVE_PROVIDER_ID,
  GEMINI_LIVE_PROVIDER_ID,
  GPT_LIVE_PROVIDER_ID,
  GROK_LIVE_PROVIDER_ID,
  VOLCENGINE_VOICE_ACCESS_TOKEN_ENV_KEY,
  VOLCENGINE_VOICE_API_KEY_ENV_KEY,
  VOLCENGINE_VOICE_APP_ID_ENV_KEY,
  buildVoiceEnvUpdates,
  buildVoiceSaveConfig,
  buildVoiceSavePatch,
  detectVoiceKernelCapabilities,
  doubaoApiKeyConfigured,
  doubaoCredentialsConfigured,
  doubaoLegacyCredentialsConfigured,
  envConfigured,
  formatRedactedVoicePreview,
  hasVoiceCredentialConfigured,
  isRedactedVoiceSecret,
  normalizeLiveProviderId,
  resolveAutoLiveTarget,
  voiceLiveProviderOptions,
  voiceProviderEnvKey,
  voiceProviderLabel,
  voiceProviderOptions,
  voiceProviderShortLabel,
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
    expect(voiceProviderEnvKey("live", DOUBAO_LIVE_PROVIDER_ID)).toBe(VOLCENGINE_VOICE_API_KEY_ENV_KEY);
    expect(voiceProviderEnvKey("stt", "doubao")).toBe(VOLCENGINE_VOICE_API_KEY_ENV_KEY);
    expect(voiceProviderEnvKey("tts", "doubao")).toBe(VOLCENGINE_VOICE_API_KEY_ENV_KEY);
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
    // P1-1: never overwrite independent voice.streaming_stt when toggling stt.streaming
    expect((next.voice as Record<string, unknown>).streaming_stt).toBeUndefined();
    // Neither App ID nor Access Token may be written into config.yaml
    expect(JSON.stringify(next)).not.toContain("real-secret-never-in-config");
    expect(JSON.stringify(next)).not.toContain("2000184920");
  });

  it("P1-1, P1-7 & P2-12: builds sparse patch without clobbering unrelated config, respects untouched voice_chat_mode/doubao_live, syncs stt.language & stt.local.language, keeps instructions with ** or ..., and preserves non-current provider sub-config", () => {
    const fullConfig = {
      model: { default: "claude-sonnet-4" },
      terminal: { backend: "local" },
      stt: { enabled: true, provider: "local", local: { language: "zh", model: "small" } },
      tts: { provider: "openai", edge: { voice: "zh-CN-XiaoxiaoNeural" }, openai: { voice: "nova" } },
      voice: { auto_tts: false, max_recording_seconds: 120 },
    };

    const readDraft = voiceSettingsDraftFromConfig(fullConfig);
    // Unconfigured voice_chat_mode must remain undefined (not silently defaulted to doubao-live)
    expect(readDraft.liveProvider).toBeUndefined();
    // P2-12: non-current TTS provider sub-config (tts.edge.voice) is preserved when reading draft
    expect(readDraft.values["tts.edge.voice"]).toBe("zh-CN-XiaoxiaoNeural");

    // 1. Editing only maxRecordingSeconds must produce a sparse patch with NO model/terminal/voice_chat_mode/doubao_live/streaming_stt
    const sparsePatch = buildVoiceSavePatch(
      fullConfig,
      { ...readDraft, maxRecordingSeconds: 45 },
      { supportsDoubaoLive: false },
    );
    expect(sparsePatch).not.toHaveProperty("model");
    expect(sparsePatch).not.toHaveProperty("terminal");
    expect((sparsePatch.voice as Record<string, unknown>).voice_chat_mode).toBeUndefined();
    expect((sparsePatch.voice as Record<string, unknown>).doubao_live).toBeUndefined();
    expect((sparsePatch.voice as Record<string, unknown>).streaming_stt).toBeUndefined();
    expect((sparsePatch.voice as Record<string, unknown>).max_recording_seconds).toBe(45);

    // 2. Selecting chained or openai live mode must NOT write voice.doubao_live
    const chainedPatch = buildVoiceSavePatch(fullConfig, { ...readDraft, liveProvider: "chained" });
    expect((chainedPatch.voice as Record<string, unknown>).voice_chat_mode).toBe("chained");
    expect((chainedPatch.voice as Record<string, unknown>).doubao_live).toBeUndefined();

    // 3. local -> doubao -> change language to "en" -> local must write BOTH stt.language & stt.local.language as "en"
    const switchedDraft: VoiceSettingsDraft = {
      ...readDraft,
      sttProvider: "local",
      sttLanguage: "en",
      // Simulate stale values["stt.local.language"] from before switching to doubao
      values: { ...readDraft.values, "stt.local.language": "zh" },
    };
    const langPatch = buildVoiceSavePatch(fullConfig, switchedDraft);
    expect((langPatch.stt as Record<string, unknown>).language).toBe("en");
    expect(((langPatch.stt as Record<string, unknown>).local as Record<string, unknown>).language).toBe("en");

    // 4. P1-7: non-secret doubaoLiveInstructions containing ** or ... must NEVER be stripped by REDACTED_MASK_RE
    const instructions = "用 **加粗** 标出重点，省略号用 ... 即可";
    const instDraft = voiceSettingsDraftFromConfig({
      ...fullConfig,
      voice: {
        ...fullConfig.voice,
        voice_chat_mode: "doubao-live",
        doubao_live: { instructions },
      },
    });
    expect(instDraft.doubaoLiveInstructions).toBe(instructions);
    const instPatch = buildVoiceSavePatch(fullConfig, instDraft);
    expect(
      ((instPatch.voice as Record<string, unknown>).doubao_live as Record<string, unknown>).instructions,
    ).toBe(instructions);

    // 5. P1-7: isRedactedVoiceSecret catches Unicode ellipsis and short a***z masks
    expect(isRedactedVoiceSecret("volc…89ab")).toBe(true);
    expect(isRedactedVoiceSecret("a***z")).toBe(true);
    expect(isRedactedVoiceSecret("sk-a…9999")).toBe(true);

    // 6. R2 P1-1: editing a Doubao live field on a new profile (liveProvider undefined) activates voice_chat_mode: "doubao-live"
    const editedDoubaoPatch = buildVoiceSavePatch(
      fullConfig,
      { ...readDraft, doubaoLiveSpeaker: "zh_female_xiaohe_jupiter_bigtts" },
      { supportsDoubaoLive: true },
    );
    expect((editedDoubaoPatch.voice as Record<string, unknown>).voice_chat_mode).toBe("doubao-live");
    expect(
      ((editedDoubaoPatch.voice as Record<string, unknown>).doubao_live as Record<string, unknown>).speaker,
    ).toBe("zh_female_xiaohe_jupiter_bigtts");

    // 7. R2 P2-3: transient 500/loading statusState does NOT mark Doubao STT/TTS as unsupported legacy kernel
    const capsErr = detectVoiceKernelCapabilities(schema, undefined, "error");
    expect(capsErr.supportsDoubaoLive).toBe(true);
    expect(capsErr.supportsDoubaoStt).toBe(true);
    expect(capsErr.supportsDoubaoTts).toBe(true);
    const capsLoading = detectVoiceKernelCapabilities(schema, undefined, "loading");
    expect(capsLoading.supportsDoubaoStt).toBe(true);
    expect(capsLoading.supportsDoubaoTts).toBe(true);
  });

  it("discovers Doubao Live capability from GET /api/audio/voice-live/status engines['doubao-live'] and degrades on legacy cn.18", () => {
    const capsOld = detectVoiceKernelCapabilities(schema, { ok: false, supported: false, engines: {} });
    expect(capsOld.supportsDoubaoLive).toBe(false);
    expect(capsOld.supportsDoubao).toBe(false);

    const liveOptsOld = voiceLiveProviderOptions(schema, "doubao-live", { ok: false, supported: false, engines: {} });
    expect(liveOptsOld.map((item) => item.id)).toEqual([
      DOUBAO_LIVE_PROVIDER_ID,
      GPT_LIVE_PROVIDER_ID,
      ELEVENLABS_LIVE_PROVIDER_ID,
      CHAINED_LIVE_PROVIDER_ID,
    ]);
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

  it("keeps Core default { auto_tts: false, auto_tts_mode: 'all' } off and never writes invalid 'off' to voice.auto_tts_mode", () => {
    const coreDefaultConfig = {
      stt: { enabled: true, provider: "local" },
      tts: { provider: "edge" },
      voice: { auto_tts: false, auto_tts_mode: "all", max_recording_seconds: 120 },
    };
    const defaultDraft = voiceSettingsDraftFromConfig(coreDefaultConfig);
    expect(defaultDraft.autoTts).toBe(false);
    expect(defaultDraft.autoTtsMode).toBe("off");

    // Saving "off" must set auto_tts: false and MUST NOT emit invalid auto_tts_mode: "off".
    const offPatch = buildVoiceSavePatch(coreDefaultConfig, {
      ...defaultDraft,
      autoTts: false,
      autoTtsMode: "off",
    });
    expect((offPatch.voice as Record<string, unknown>).auto_tts).toBe(false);
    expect((offPatch.voice as Record<string, unknown>).auto_tts_mode).toBeUndefined();

    // Healing a legacy desktop config that previously wrote invalid auto_tts_mode: "off".
    const brokenConfig = {
      ...coreDefaultConfig,
      voice: { auto_tts: false, auto_tts_mode: "off", max_recording_seconds: 120 },
    };
    const healedPatch = buildVoiceSavePatch(brokenConfig, {
      ...voiceSettingsDraftFromConfig(brokenConfig),
      autoTts: false,
      autoTtsMode: "off",
    });
    expect((healedPatch.voice as Record<string, unknown>).auto_tts).toBe(false);
    expect((healedPatch.voice as Record<string, unknown>).auto_tts_mode).toBe("all");
  });

  it("H340b: supports single VOLCENGINE_VOICE_API_KEY (mask/save/precedence) and exposes ASR/TTS 2.0 options without clobbering existing 1.0/custom values", () => {
    const apiKeyOnlyEnv: Record<string, EnvVarInfo> = {
      [VOLCENGINE_VOICE_API_KEY_ENV_KEY]: {
        is_set: true,
        redacted_value: "«redacted:volc...key9»",
        description: "",
        url: null,
        category: "voice",
        is_password: true,
        tools: [],
        advanced: false,
      },
    };
    expect(doubaoApiKeyConfigured(apiKeyOnlyEnv)).toBe(true);
    expect(doubaoLegacyCredentialsConfigured(apiKeyOnlyEnv)).toBe(false);
    expect(doubaoCredentialsConfigured(apiKeyOnlyEnv)).toBe(true);
    expect(hasVoiceCredentialConfigured(apiKeyOnlyEnv, "live", "doubao-live")).toBe(true);
    expect(hasVoiceCredentialConfigured(apiKeyOnlyEnv, "stt", "doubao")).toBe(true);
    expect(hasVoiceCredentialConfigured(apiKeyOnlyEnv, "tts", "doubao")).toBe(true);

    // Masked API Key is rejected; real API Key persists to VOLCENGINE_VOICE_API_KEY without touching config.yaml
    expect(
      buildVoiceEnvUpdates(draft({ liveProvider: "doubao-live", doubaoApiKey: "«redacted:volc...key9»" })),
    ).toEqual([]);
    expect(
      buildVoiceEnvUpdates(draft({ liveProvider: "doubao-live", doubaoApiKey: "  volc-single-key-2027  " })),
    ).toEqual([{ key: VOLCENGINE_VOICE_API_KEY_ENV_KEY, value: "volc-single-key-2027" }]);

    const savedCfg = buildVoiceSavePatch(
      { stt: { provider: "doubao", doubao: { resource_id: "volc.custom.billing" } }, tts: { provider: "doubao", doubao: { resource_id: "volc.service_type.10029" } }, voice: {} },
      draft({
        liveProvider: "doubao-live",
        sttProvider: "doubao",
        ttsProvider: "doubao",
        doubaoApiKey: "volc-single-key-2027",
        doubaoSttResourceId: "volc.custom.billing",
        doubaoTtsResourceId: "volc.service_type.10029",
      }),
    );
    expect(JSON.stringify(savedCfg)).not.toContain("volc-single-key-2027");
    expect((savedCfg.stt as Record<string, unknown>).doubao).toEqual({ resource_id: "volc.custom.billing" });
    expect((savedCfg.tts as Record<string, unknown>).doubao).toMatchObject({ resource_id: "volc.service_type.10029" });

    // ASR 2.0 & TTS 2.0 resource options
    expect(DOUBAO_STT_RESOURCE_OPTIONS.map((item) => item.value)).toEqual([
      "volc.seedasr.sauc.duration",
      "volc.seedasr.sauc.concurrent",
      "volc.bigasr.sauc.duration",
    ]);
    expect(DOUBAO_TTS_RESOURCE_OPTIONS.map((item) => item.value)).toEqual([
      "seed-tts-2.0",
      "volc.service_type.10029",
    ]);
  });

  it("canonicalizes all Core live mode aliases, deduplicates real 7-mode schema, and mirrors Core AUTO_ORDER", () => {
    expect(normalizeLiveProviderId("openai")).toBe(GPT_LIVE_PROVIDER_ID);
    expect(normalizeLiveProviderId("gptlive")).toBe(GPT_LIVE_PROVIDER_ID);
    expect(normalizeLiveProviderId("live")).toBe(GPT_LIVE_PROVIDER_ID);
    expect(normalizeLiveProviderId("gpt_live")).toBe(GPT_LIVE_PROVIDER_ID);
    expect(normalizeLiveProviderId("elevenlabs")).toBe(ELEVENLABS_LIVE_PROVIDER_ID);
    expect(normalizeLiveProviderId("elevenlabslive")).toBe(ELEVENLABS_LIVE_PROVIDER_ID);
    expect(normalizeLiveProviderId("eleven-live")).toBe(ELEVENLABS_LIVE_PROVIDER_ID);
    expect(normalizeLiveProviderId("11labs")).toBe(ELEVENLABS_LIVE_PROVIDER_ID);
    expect(normalizeLiveProviderId("grok")).toBe(GROK_LIVE_PROVIDER_ID);
    expect(normalizeLiveProviderId("groklive")).toBe(GROK_LIVE_PROVIDER_ID);
    expect(normalizeLiveProviderId("grok-voice")).toBe(GROK_LIVE_PROVIDER_ID);
    expect(normalizeLiveProviderId("xai")).toBe(GROK_LIVE_PROVIDER_ID);
    expect(normalizeLiveProviderId("gemini")).toBe(GEMINI_LIVE_PROVIDER_ID);
    expect(normalizeLiveProviderId("geminilive")).toBe(GEMINI_LIVE_PROVIDER_ID);
    expect(normalizeLiveProviderId("doubao")).toBe(DOUBAO_LIVE_PROVIDER_ID);
    expect(normalizeLiveProviderId("volcengine")).toBe(DOUBAO_LIVE_PROVIDER_ID);
    expect(normalizeLiveProviderId("volcengine-live")).toBe(DOUBAO_LIVE_PROVIDER_ID);
    expect(normalizeLiveProviderId("auto")).toBe(AUTO_LIVE_PROVIDER_ID);
    expect(normalizeLiveProviderId("chained")).toBe(CHAINED_LIVE_PROVIDER_ID);

    const coreSchema: ConfigSchemaResponse = {
      ...schema,
      fields: {
        ...schema.fields,
        "voice.voice_chat_mode": {
          type: "select",
          description: "Desktop voice conversation engine",
          category: "voice",
          options: [...CANONICAL_VOICE_CHAT_MODES],
        },
      },
    };
    const coreStatus = {
      ok: true,
      supported: true,
      selected: "auto",
      mode: "chained",
      engines: {
        "gpt-live": { available: false },
        "grok-live": { available: false },
        "gemini-live": { available: false },
        "doubao-live": { available: false },
        "elevenlabs-live": { available: false },
      },
    };
    const options = voiceLiveProviderOptions(coreSchema, "auto", coreStatus);
    expect(options.map((item) => item.id)).toEqual([
      "doubao-live",
      "auto",
      "chained",
      "gpt-live",
      "grok-live",
      "gemini-live",
      "elevenlabs-live",
    ]);
    expect(new Set(options.map((item) => item.id)).size).toBe(7);
    for (const item of options) {
      expect(item.label).not.toBe(item.id);
      expect(item.description).not.toContain("桌面端暂时还没有它的说明");
    }

    // Legacy config aliases normalize on read and persist canonical IDs without fabricating doubao_live.
    const legacyOpenAiDraft = voiceSettingsDraftFromConfig({
      stt: { enabled: true, provider: "local" },
      tts: { provider: "edge" },
      voice: { voice_chat_mode: "openai" },
    });
    expect(legacyOpenAiDraft.liveProvider).toBe("gpt-live");
    const openAiPatch = buildVoiceSavePatch(
      { stt: { provider: "local" }, tts: { provider: "edge" }, voice: { voice_chat_mode: "openai" } },
      legacyOpenAiDraft,
    );
    expect((openAiPatch.voice as Record<string, unknown>).voice_chat_mode).toBe("gpt-live");
    expect((openAiPatch.voice as Record<string, unknown>).doubao_live).toBeUndefined();

    const legacyElevenDraft = voiceSettingsDraftFromConfig({
      stt: { enabled: true, provider: "local" },
      tts: { provider: "edge" },
      voice: { voice_chat_mode: "elevenlabs" },
    });
    expect(legacyElevenDraft.liveProvider).toBe("elevenlabs-live");
    expect(voiceProviderEnvKey("live", "openai")).toBe("VOICE_TOOLS_OPENAI_KEY");
    expect(voiceProviderEnvKey("live", "gpt-live")).toBe("VOICE_TOOLS_OPENAI_KEY");
    expect(voiceProviderEnvKey("live", "grok-live")).toBe("XAI_API_KEY");
    expect(voiceProviderEnvKey("live", "gemini-live")).toBe("GEMINI_API_KEY");
    expect(voiceProviderEnvKey("live", "elevenlabs-live")).toBe("ELEVENLABS_API_KEY");
    expect(voiceProviderLabel("live", "auto")).toBe("自动选择");
    expect(voiceProviderShortLabel("live", "auto")).toBe("自动选择");

    // AUTO_ORDER resolution: empty -> chained; Doubao/ElevenLabs only -> still chained;
    // OpenAI / Grok / Gemini ready -> picks in Core order.
    const makeSet = (): EnvVarInfo => ({
      is_set: true,
      redacted_value: "••••",
      description: "",
      url: null,
      category: "voice",
      is_password: true,
      tools: [],
      advanced: false,
    });
    expect(resolveAutoLiveTarget({}, coreStatus)).toBe("chained");
    expect(
      resolveAutoLiveTarget(
        {
          [VOLCENGINE_VOICE_API_KEY_ENV_KEY]: makeSet(),
          ELEVENLABS_API_KEY: makeSet(),
        },
        {
          ...coreStatus,
          engines: {
            ...coreStatus.engines,
            "doubao-live": { available: true },
            "elevenlabs-live": { available: true },
          },
        },
      ),
    ).toBe("chained");
    expect(resolveAutoLiveTarget({ GOOGLE_API_KEY: makeSet() })).toBe("gemini-live");
    expect(resolveAutoLiveTarget({ XAI_API_KEY: makeSet(), GEMINI_API_KEY: makeSet() })).toBe("grok-live");
    expect(resolveAutoLiveTarget({ OPENAI_API_KEY: makeSet(), XAI_API_KEY: makeSet() })).toBe("gpt-live");
    expect(
      resolveAutoLiveTarget(
        {},
        {
          ...coreStatus,
          engines: {
            ...coreStatus.engines,
            "grok-live": { available: true, source: "SuperGrok sign-in" },
          },
        },
      ),
    ).toBe("grok-live");
  });
});
