import ReactDOMServer from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ConfigSchemaResponse, EnvVarInfo } from "@hermes/protocol";

import {
  DOUBAO_LIVE_PROVIDER_ID,
  VOLCENGINE_VOICE_ACCESS_TOKEN_ENV_KEY,
  VOLCENGINE_VOICE_API_KEY_ENV_KEY,
  VOLCENGINE_VOICE_APP_ID_ENV_KEY,
  detectVoiceKernelCapabilities,
  voiceLiveProviderOptions,
  voiceProviderOptions,
  voiceSectionProviderOptions,
  voiceSettingsDraftFromConfig,
} from "@/lib/voice-config";
import { DOUBAO_KERNEL_UPGRADE_NOTICE } from "@/lib/voice";
import { VoiceSettingsView } from "./voice";

const legacySchema: ConfigSchemaResponse = {
  category_order: ["stt", "tts", "voice"],
  fields: {
    "stt.provider": {
      type: "select",
      description: "Speech-to-text provider",
      category: "stt",
      options: ["local", "groq", "openai", "xai", "elevenlabs"],
    },
    "tts.provider": {
      type: "select",
      description: "Text-to-speech provider",
      category: "tts",
      options: ["edge", "openai", "elevenlabs", "neutts"],
    },
    "stt.openai.model": {
      type: "string",
      description: "OpenAI STT model",
      category: "stt",
    },
    "tts.elevenlabs.voice_id": {
      type: "string",
      description: "ElevenLabs voice",
      category: "tts",
    },
    "tts.elevenlabs.model_id": {
      type: "string",
      description: "ElevenLabs model",
      category: "tts",
    },
  },
};

const doubaoStatus = {
  ok: true,
  supported: true,
  selected: "doubao-live",
  mode: "doubao-live",
  greeting: true,
  engines: {
    "doubao-live": {
      available: true,
      model: "1.2.1.1",
      voice: "zh_female_vv_jupiter_bigtts",
      resourceId: "volc.speech.dialog",
    },
  },
};

const doubaoSchema: ConfigSchemaResponse = {
  ...legacySchema,
  fields: {
    ...legacySchema.fields,
    "voice.voice_chat_mode": {
      type: "select",
      description: "Live voice mode",
      category: "voice",
      options: ["doubao-live", "openai", "elevenlabs", "chained"],
    },
    "stt.provider": {
      ...legacySchema.fields["stt.provider"]!,
      options: ["doubao", "local", "groq", "openai", "xai", "elevenlabs"],
    },
    "tts.provider": {
      ...legacySchema.fields["tts.provider"]!,
      options: ["doubao", "edge", "openai", "elevenlabs", "neutts"],
    },
  },
};

const envVars: Record<string, EnvVarInfo> = {
  VOICE_TOOLS_OPENAI_KEY: {
    is_set: true,
    redacted_value: "sk-***",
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
  [VOLCENGINE_VOICE_ACCESS_TOKEN_ENV_KEY]: {
    is_set: true,
    redacted_value: "«redacted:volc...89ab»",
    description: "",
    url: null,
    category: "provider",
    is_password: true,
    tools: [],
    advanced: false,
  },
};

describe("VoiceSettingsView (H301 live voice & Doubao redesign)", () => {
  it("renders top 3-capability overview strip and 3 independent provider sections", () => {
    const draft = voiceSettingsDraftFromConfig({
      stt: { enabled: true, provider: "openai", openai: { model: "whisper-1" } },
      tts: { provider: "elevenlabs", elevenlabs: { voice_id: "voice-1" } },
      voice: { auto_tts: false, auto_tts_mode: "voice_only", max_recording_seconds: 120, voice_chat_mode: "doubao-live" },
    });
    const html = ReactDOMServer.renderToStaticMarkup(
      <VoiceSettingsView
        draft={draft}
        schema={doubaoSchema}
        envVars={envVars}
        liveProviders={voiceLiveProviderOptions(doubaoSchema, draft.liveProvider ?? DOUBAO_LIVE_PROVIDER_ID, doubaoStatus)}
        sttProviders={voiceSectionProviderOptions("stt", doubaoSchema, draft.sttProvider, doubaoStatus)}
        ttsProviders={voiceSectionProviderOptions("tts", doubaoSchema, draft.ttsProvider, doubaoStatus)}
        kernelCapabilities={detectVoiceKernelCapabilities(doubaoSchema, doubaoStatus)}
        elevenLabsVoices={{
          available: true,
          voices: [{ voice_id: "voice-1", name: "Rachel", label: "Rachel (premade)" }],
        }}
      />,
    );

    expect(html).toContain("语音能力总览");
    expect(html).toContain("实时语音通话");
    expect(html).toContain("语音识别");
    expect(html).toContain("回复朗读");
    expect(html).toContain("火山引擎 · 豆包语音");
    expect(html).toContain("推荐 · 国内低延迟");
    expect(html).toContain("分段串联模式");
    expect(html).toContain("Rachel (premade)");
    expect(html).toContain("保存配置");
    expect(html).toContain('data-testid="voice-clear-stt-key"');
    expect(html).not.toContain('data-testid="voice-clear-tts-key"');
    expect(html).toContain("仅语音提问后");
    // Must never leak raw «redacted:» wrapper into rendered DOM
    expect(html).not.toContain("«redacted:");
  });

  it("renders expanded Doubao drawer with separate Live (VV) and TTS (爽快思思) catalogs, env credential guards, and latency receipt", () => {
    const draft = voiceSettingsDraftFromConfig({
      stt: { enabled: true, provider: "doubao", streaming: true, doubao: { resource_id: "volc.bigasr.sauc.duration" } },
      tts: {
        provider: "doubao",
        doubao: { resource_id: "volc.service_type.10029", speaker: "zh_female_shuangkuaisisi_moon_bigtts" },
      },
      voice: {
        voice_chat_mode: "doubao-live",
        barge_in: true,
        greeting: true,
        auto_tts: true,
        auto_tts_mode: "voice_only",
        max_recording_seconds: 120,
        doubao_live: {
          resource_id: "volc.speech.dialog",
          speaker: "zh_female_vv_jupiter_bigtts",
          model: "1.2.1.1",
          instructions: "",
        },
      },
    });
    const html = ReactDOMServer.renderToStaticMarkup(
      <VoiceSettingsView
        draft={draft}
        schema={doubaoSchema}
        envVars={envVars}
        liveProviders={voiceLiveProviderOptions(doubaoSchema, "doubao-live", doubaoStatus)}
        sttProviders={voiceSectionProviderOptions("stt", doubaoSchema, "doubao", doubaoStatus)}
        ttsProviders={voiceSectionProviderOptions("tts", doubaoSchema, "doubao", doubaoStatus)}
        kernelCapabilities={detectVoiceKernelCapabilities(doubaoSchema, doubaoStatus)}
        doubaoExpanded
        probeResult={{
          ok: true,
          supported: true,
          provider: "doubao",
          capability: "live",
          latencyMs: 128,
          detail: "ok",
          checkedAt: Date.now(),
        }}
      />,
    );

    expect(html).toContain("火山引擎 · 豆包实时语音配置");
    expect(html).toContain("volc.speech.dialog");
    expect(html).toContain("zh_female_vv_jupiter_bigtts");
    expect(html).toContain("zh_female_shuangkuaisisi_moon_bigtts");
    expect(html).toContain("volc.service_type.10029");
    expect(html).toContain("同步用于语音识别与回复朗读");
    expect(html).toContain("说话时随时打断");
    expect(html).toContain("128 ms");
    expect(html).toContain('data-testid="voice-clear-doubao-app-id"');
    expect(html).toContain('data-testid="voice-clear-doubao-key"');
    // Neither App ID nor Access Token input may be prefilled with redacted sentinels
    expect(html).not.toContain('value="«redacted:');
    expect(html).not.toContain("«redacted:");
  });

  it("renders a gentle kernel downgrade notice on legacy cn.18 kernels without engines['doubao-live']", () => {
    const legacyStatus = { ok: false, supported: false, engines: {} };
    const draft = voiceSettingsDraftFromConfig({
      stt: { enabled: true, provider: "local" },
      tts: { provider: "edge" },
      voice: { auto_tts: false, max_recording_seconds: 120 },
    });
    const html = ReactDOMServer.renderToStaticMarkup(
      <VoiceSettingsView
        draft={draft}
        schema={legacySchema}
        envVars={envVars}
        liveProviders={voiceLiveProviderOptions(legacySchema, "doubao-live", legacyStatus)}
        sttProviders={voiceSectionProviderOptions("stt", legacySchema, draft.sttProvider, legacyStatus)}
        ttsProviders={voiceSectionProviderOptions("tts", legacySchema, draft.ttsProvider, legacyStatus)}
        kernelCapabilities={detectVoiceKernelCapabilities(legacySchema, legacyStatus)}
        doubaoExpanded
      />,
    );

    expect(html).toContain(DOUBAO_KERNEL_UPGRADE_NOTICE);
    expect(html).toContain('data-testid="doubao-kernel-downgrade-notice"');
    // P2-11: legacy cn.18 disables the unified Doubao STT/TTS sync toggle
    expect(html).toMatch(/aria-label="同步用于语音识别与回复朗读"[^>]*disabled/);
  });

  it("prefers schema-declared options over the hardcoded snapshot", () => {
    const schemaWithOptions: ConfigSchemaResponse = {
      category_order: ["stt", "tts", "voice"],
      fields: {
        ...legacySchema.fields,
        "stt.openai.model": {
          type: "select",
          description: "OpenAI transcription model",
          category: "stt",
          options: ["whisper-1", "gpt-4o-mini-transcribe", "gpt-4o-transcribe", "gpt-transcribe"],
        },
      },
    };
    const draft = voiceSettingsDraftFromConfig({
      stt: { enabled: true, provider: "openai", openai: { model: "gpt-transcribe" } },
      tts: { provider: "edge", edge: { voice: "en-US-AriaNeural" } },
      voice: { auto_tts: false, max_recording_seconds: 120 },
    });
    const html = ReactDOMServer.renderToStaticMarkup(
      <VoiceSettingsView
        draft={draft}
        schema={schemaWithOptions}
        envVars={envVars}
        sttProviders={voiceProviderOptions("stt", schemaWithOptions, draft.sttProvider)}
        ttsProviders={voiceProviderOptions("tts", schemaWithOptions, draft.ttsProvider)}
      />,
    );

    expect(html).toContain('value="gpt-transcribe"');
    expect(html).toContain('value="gpt-4o-transcribe"');
  });

  it("renders a macOS dependency note for Edge TTS", () => {
    const draft = voiceSettingsDraftFromConfig({
      stt: { enabled: true, provider: "local" },
      tts: { provider: "edge", edge: { voice: "en-US-AriaNeural" } },
      voice: { auto_tts: false, max_recording_seconds: 120 },
    });
    const html = ReactDOMServer.renderToStaticMarkup(
      <VoiceSettingsView
        draft={draft}
        schema={legacySchema}
        envVars={envVars}
        sttProviders={voiceProviderOptions("stt", legacySchema, draft.sttProvider)}
        ttsProviders={voiceProviderOptions("tts", legacySchema, draft.ttsProvider)}
      />,
    );

    expect(html).toContain("Edge TTS 不是 macOS");
    expect(html).toContain("edge-tts");
  });

  it("H340b: defaults to single VOLCENGINE_VOICE_API_KEY with legacy pair collapsed, shows priority note when both exist, and renders distinct resource_not_granted warning receipt", () => {
    const draft = voiceSettingsDraftFromConfig({
      stt: { enabled: true, provider: "doubao", doubao: { resource_id: "volc.seedasr.sauc.duration" } },
      tts: { provider: "doubao", doubao: { resource_id: "seed-tts-2.0" } },
      voice: { voice_chat_mode: "doubao-live", auto_tts: false, max_recording_seconds: 120 },
    });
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

    const htmlSingle = ReactDOMServer.renderToStaticMarkup(
      <VoiceSettingsView
        draft={draft}
        schema={doubaoSchema}
        envVars={apiKeyOnlyEnv}
        liveProviders={voiceLiveProviderOptions(doubaoSchema, "doubao-live", doubaoStatus)}
        sttProviders={voiceSectionProviderOptions("stt", doubaoSchema, "doubao", doubaoStatus)}
        ttsProviders={voiceSectionProviderOptions("tts", doubaoSchema, "doubao", doubaoStatus)}
        kernelCapabilities={detectVoiceKernelCapabilities(doubaoSchema, doubaoStatus)}
        doubaoExpanded
        probeResult={{
          ok: false,
          supported: true,
          provider: "doubao",
          capability: "live",
          latencyMs: 64,
          detail: "resource_not_granted",
          message: "API Key 校验通过，但火山引擎控制台尚未向该 Key 开通对应语音模型资源；请在控制台同一项目下开通对应服务后重试。",
          resourceId: "volc.speech.dialog",
          checkedAt: Date.now(),
        }}
      />,
    );

    expect(htmlSingle).toContain("新版 API Key（推荐，免 App ID）");
    expect(htmlSingle).toContain('data-testid="voice-clear-doubao-api-key"');
    // Legacy pair is collapsed by default when single API Key is configured
    expect(htmlSingle).not.toContain('data-testid="doubao-legacy-creds-body"');
    expect(htmlSingle).not.toContain('data-testid="doubao-api-key-priority-note"');
    // Distinct warning receipt for resource_not_granted
    expect(htmlSingle).toContain('data-state="warning"');
    expect(htmlSingle).toContain('data-detail="resource_not_granted"');
    expect(htmlSingle).toContain("资源未开通");
    expect(htmlSingle).toContain("尚未向该 Key 开通对应语音模型资源");
    // ASR 2.0 & TTS 2.0 options present
    expect(htmlSingle).toContain("volc.seedasr.sauc.duration");
    expect(htmlSingle).toContain("volc.seedasr.sauc.concurrent");
    expect(htmlSingle).toContain("seed-tts-2.0");

    // When BOTH single API Key and legacy credentials exist, priority note renders and legacy stays collapsed
    const htmlBoth = ReactDOMServer.renderToStaticMarkup(
      <VoiceSettingsView
        draft={draft}
        schema={doubaoSchema}
        envVars={{ ...envVars, ...apiKeyOnlyEnv }}
        liveProviders={voiceLiveProviderOptions(doubaoSchema, "doubao-live", doubaoStatus)}
        sttProviders={voiceSectionProviderOptions("stt", doubaoSchema, "doubao", doubaoStatus)}
        ttsProviders={voiceSectionProviderOptions("tts", doubaoSchema, "doubao", doubaoStatus)}
        kernelCapabilities={detectVoiceKernelCapabilities(doubaoSchema, doubaoStatus)}
        doubaoExpanded
      />,
    );
    expect(htmlBoth).toContain('data-testid="doubao-api-key-priority-note"');
    expect(htmlBoth).toContain("优先使用新版 API Key");
    expect(htmlBoth).not.toContain('data-testid="doubao-legacy-creds-body"');
  });
});
