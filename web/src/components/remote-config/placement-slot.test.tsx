// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createStore, Provider as JotaiProvider } from "jotai";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConfigSchemaResponse, RemotePlacementItem } from "@hermes/protocol";
import { PlacementSlot } from "./placement-slot";
import {
  DISMISSED_RECOMMENDATIONS_KEY,
  HIDE_COMMUNITY_RECOMMENDATIONS_KEY,
  hideCommunityRecommendationsAtom,
  readDismissedRecommendations,
  readHideCommunityRecommendations,
} from "@/lib/recommendations";
import {
  __resetRemoteConfigClientForTests,
  __setRemoteConfigIdentityOverrideForTests,
  getRemoteConfigState,
  setRemoteConfigState,
} from "@/lib/remote-config";
import { __resetUiStoreForTests } from "@/lib/ui-store";
import { VoiceSettingsView } from "@/routes/voice-view";
import { voiceProviderOptions, voiceSettingsDraftFromConfig } from "@/lib/voice-config";

const mockOpenExternalUrl = vi.fn();
const mockReportPromoClick = vi.fn();

vi.mock("@/lib/external-links", () => ({
  openExternalUrl: (...args: unknown[]) => mockOpenExternalUrl(...args),
}));

vi.mock("@/lib/telemetry", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/telemetry")>();
  return {
    ...actual,
    reportPromoClick: (...args: unknown[]) => mockReportPromoClick(...args),
  };
});

function withStore(node: ReactNode, store = createStore()) {
  return {
    store,
    ...render(<JotaiProvider store={store}>{node}</JotaiProvider>),
  };
}

const voiceSchema: ConfigSchemaResponse = {
  category_order: ["stt", "tts", "voice"],
  fields: {
    "stt.provider": {
      type: "select",
      description: "STT",
      category: "stt",
      options: ["local", "groq", "openai"],
    },
    "tts.provider": {
      type: "select",
      description: "TTS",
      category: "tts",
      options: ["edge", "minimax", "openai"],
    },
    "stt.groq.model": {
      type: "string",
      description: "Groq model",
      category: "stt",
    },
    "tts.minimax.model": {
      type: "string",
      description: "MiniMax model",
      category: "tts",
    },
  },
};

const groqSttPlacement: RemotePlacementItem = {
  id: "rec-voice-stt-groq-2026",
  revision: 1,
  slot: "voice.stt",
  capabilityCategory: "voice_stt",
  vendorId: "groq",
  title: "推荐语音识别：Groq Whisper",
  domainLabel: "console.groq.com",
  badge: "community_pick",
  badgeLabel: "社区推荐",
  summary: "云端 Whisper 响应快且有免费额度。",
  icon: "groq",
  primaryAction: {
    type: "apply_preset",
    label: "一键选用 Groq",
    preset: {
      kind: "voice_stt",
      provider: "groq",
      fields: { "stt.groq.model": "whisper-large-v3-turbo" },
      focusEnvKey: "GROQ_API_KEY",
    },
  },
  secondaryAction: {
    type: "external_link",
    label: "获取 API Key",
    url: "https://console.groq.com/keys",
  },
  conditions: {
    onlyWhenUnconfigured: true,
  },
  priority: 90,
  dismissible: true,
  publishedAt: "2026-12-30T04:00:00Z",
  expiresAt: "2027-06-30T00:00:00Z",
};

beforeEach(() => {
  localStorage.clear();
  __resetUiStoreForTests({});
  __setRemoteConfigIdentityOverrideForTests(null);
  __resetRemoteConfigClientForTests();
  mockOpenExternalUrl.mockReset();
  mockReportPromoClick.mockReset();
});

afterEach(() => {
  cleanup();
  __setRemoteConfigIdentityOverrideForTests(null);
  __resetRemoteConfigClientForTests();
  localStorage.clear();
});

describe("PlacementSlot & recommendations controls", () => {
  it("renders bundled web_search.top card, enforces max 1 card by priority, and supports single-card dismiss", () => {
    setRemoteConfigState((prev) => ({
      ...prev,
      recommendations: {
        schemaVersion: 1,
        updatedAt: "2026-12-30T04:00:00Z",
        placements: [
          ...prev.recommendations.placements,
          {
            id: "rec-web-lower-priority",
            revision: 1,
            slot: "web_search.top",
            capabilityCategory: "web_search",
            vendorId: "other-partner",
            title: "低优先级伙伴",
            summary: "不应与高优先级同时出现",
            primaryAction: {
              type: "external_link",
              label: "查看",
              url: "https://example.com/",
            },
            priority: 10,
            dismissible: true,
            publishedAt: "2026-12-30T04:00:00Z",
            expiresAt: "2027-06-30T00:00:00Z",
          },
        ],
      },
    }));

    withStore(<PlacementSlot slot="web_search.top" />);
    expect(screen.getByText("AgentKey")).toBeTruthy();
    expect(screen.queryByText("低优先级伙伴")).toBeNull();

    // Dismiss top card -> persists to localStorage + ui-store and surfaces next eligible card
    fireEvent.click(screen.getByLabelText("隐藏这条推荐"));
    expect(readDismissedRecommendations()["rec-web-agentkey-2026"]).toBe(1);
    expect(JSON.parse(localStorage.getItem(DISMISSED_RECOMMENDATIONS_KEY) || "{}")).toEqual({
      "rec-web-agentkey-2026": 1,
    });
    expect(screen.queryByText("AgentKey")).toBeNull();
    expect(screen.getByText("低优先级伙伴")).toBeTruthy();
  });

  it("hides all slots immediately when clicking '关闭所有社区推荐' or toggling global switch", () => {
    const store = createStore();
    withStore(
      <>
        <PlacementSlot slot="web_search.top" />
        <PlacementSlot slot="models.header_banner" variant="compact" />
      </>,
      store,
    );

    expect(screen.getByTestId("placement-slot-web_search.top")).toBeTruthy();
    expect(screen.getByTestId("placement-slot-models.header_banner")).toBeTruthy();

    fireEvent.click(screen.getByTestId("placement-hide-all-web_search.top"));

    expect(screen.queryByTestId("placement-slot-web_search.top")).toBeNull();
    expect(screen.queryByTestId("placement-slot-models.header_banner")).toBeNull();
    expect(readHideCommunityRecommendations()).toBe(true);
    expect(localStorage.getItem(HIDE_COMMUNITY_RECOMMENDATIONS_KEY)).toBe("true");
    expect(store.get(hideCommunityRecommendationsAtom)).toBe(true);
  });

  it("hides everything on Enterprise / Pure builds (communityFeaturesEnabled === false)", () => {
    __setRemoteConfigIdentityOverrideForTests({
      communityFeaturesEnabled: false,
      remoteConfigManifestUrl: "",
      remoteConfigCanaryManifestUrl: "",
    });
    withStore(
      <>
        <PlacementSlot slot="web_search.top" />
        <PlacementSlot slot="models.header_banner" variant="compact" />
      </>,
    );

    expect(screen.queryByTestId("placement-slot-web_search.top")).toBeNull();
    expect(screen.queryByTestId("placement-slot-models.header_banner")).toBeNull();
  });

  it("gates voice.stt apply_preset on verification and applies draft-only changes without auto-saving", async () => {
    const onSave = vi.fn();
    const onDraftChange = vi.fn();
    const initialDraft = voiceSettingsDraftFromConfig({
      stt: { enabled: true, provider: "local" },
      tts: { provider: "edge" },
      voice: { auto_tts: false, max_recording_seconds: 120 },
    });

    // Unverified remote config -> Tier 1 apply_preset MUST stay hidden!
    setRemoteConfigState({
      ...getRemoteConfigState(),
      recommendationsVerified: false,
      recommendations: {
        schemaVersion: 1,
        updatedAt: "2026-12-30T04:00:00Z",
        placements: [groqSttPlacement],
      },
    });

    const { rerender } = withStore(
      <VoiceSettingsView
        draft={initialDraft}
        schema={voiceSchema}
        sttProviders={voiceProviderOptions("stt", voiceSchema, initialDraft.sttProvider)}
        ttsProviders={voiceProviderOptions("tts", voiceSchema, initialDraft.ttsProvider)}
        onDraftChange={onDraftChange}
        onSave={onSave}
      />,
    );
    expect(screen.queryByText("一键选用 Groq")).toBeNull();

    // Verified remote config -> renders card, updates draft only, NEVER invokes onSave!
    setRemoteConfigState({
      ...getRemoteConfigState(),
      recommendationsVerified: true,
    });
    rerender(
      <JotaiProvider store={createStore()}>
        <VoiceSettingsView
          draft={initialDraft}
          schema={voiceSchema}
          sttProviders={voiceProviderOptions("stt", voiceSchema, initialDraft.sttProvider)}
          ttsProviders={voiceProviderOptions("tts", voiceSchema, initialDraft.ttsProvider)}
          onDraftChange={onDraftChange}
          onSave={onSave}
        />
      </JotaiProvider>,
    );

    const applyButton = await screen.findByText("一键选用 Groq");
    fireEvent.click(applyButton);

    expect(onSave).not.toHaveBeenCalled();
    expect(onDraftChange).toHaveBeenCalledWith(
      expect.objectContaining({
        sttProvider: "groq",
        values: expect.objectContaining({
          "stt.groq.model": "whisper-large-v3-turbo",
        }),
      }),
    );
  });

  it("hides community recommendations and promo badges when global switch is OFF or Enterprise build", async () => {
    const { areCommunityRecommendationsVisible } = await import("@/lib/recommendations");
    // Community build + toggle ON -> promos visible
    expect(areCommunityRecommendationsVisible(false)).toBe(true);
    // Community build + toggle OFF -> promos hidden
    expect(areCommunityRecommendationsVisible(true)).toBe(false);
    // Enterprise / Pure build -> promos ALWAYS hidden regardless of user toggle
    __setRemoteConfigIdentityOverrideForTests({
      communityFeaturesEnabled: false,
      remoteConfigManifestUrl: "",
      remoteConfigCanaryManifestUrl: "",
    });
    expect(areCommunityRecommendationsVisible(false)).toBe(false);
  });
});
