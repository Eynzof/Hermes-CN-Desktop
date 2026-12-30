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
  RECOMMENDATION_DISMISS_TTL_MS,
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
import { __resetUiStoreForTests, writeUiValue } from "@/lib/ui-store";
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
  it("does not render '关闭所有社区推荐' and dismisses only the clicked card for 7 days (restoring at 7d or revision bump)", () => {
    const t0 = Date.parse("2026-12-30T08:00:00Z");
    const store = createStore();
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

    const { rerender } = withStore(
      <>
        <PlacementSlot slot="web_search.top" now={t0} />
        <PlacementSlot slot="models.header_banner" variant="compact" now={t0} />
      </>,
      store,
    );

    expect(screen.getByText("AgentKey")).toBeTruthy();
    expect(screen.queryByText("低优先级伙伴")).toBeNull();
    expect(screen.getByTestId("placement-slot-models.header_banner")).toBeTruthy();
    // Global hide-all button MUST NOT be rendered anywhere
    expect(screen.queryByText("关闭所有社区推荐")).toBeNull();
    expect(screen.queryByTestId("placement-hide-all-web_search.top")).toBeNull();
    expect(screen.queryByTestId("placement-hide-all-models.header_banner")).toBeNull();

    const dismissBtn = screen.getByTestId("placement-dismiss-rec-web-agentkey-2026");
    expect(dismissBtn.getAttribute("aria-label")).toBe("7 天内不再显示");
    expect(dismissBtn.getAttribute("title")).toBe("7 天内不再显示");

    // Dismiss top card -> persists 7-day record, hides only this card, leaves other slots untouched
    fireEvent.click(dismissBtn);
    const expectedUntil = t0 + RECOMMENDATION_DISMISS_TTL_MS;
    expect(readDismissedRecommendations()["rec-web-agentkey-2026"]).toEqual({
      revision: 1,
      dismissedUntilMs: expectedUntil,
    });
    expect(JSON.parse(localStorage.getItem(DISMISSED_RECOMMENDATIONS_KEY) || "{}")).toEqual({
      "rec-web-agentkey-2026": {
        revision: 1,
        dismissedUntilMs: expectedUntil,
      },
    });
    expect(screen.queryByText("AgentKey")).toBeNull();
    expect(screen.getByText("低优先级伙伴")).toBeTruthy();
    expect(screen.getByTestId("placement-slot-models.header_banner")).toBeTruthy();

    // Still hidden at 6d 23h 59m 59.999s (now + 7d - 1ms)
    rerender(
      <JotaiProvider store={store}>
        <PlacementSlot slot="web_search.top" now={expectedUntil - 1} />
        <PlacementSlot slot="models.header_banner" variant="compact" now={expectedUntil - 1} />
      </JotaiProvider>,
    );
    expect(screen.queryByText("AgentKey")).toBeNull();
    expect(screen.getByText("低优先级伙伴")).toBeTruthy();

    // Automatically reappears at exact 7d (now + 7d)
    rerender(
      <JotaiProvider store={store}>
        <PlacementSlot slot="web_search.top" now={expectedUntil} />
        <PlacementSlot slot="models.header_banner" variant="compact" now={expectedUntil} />
      </JotaiProvider>,
    );
    expect(screen.getByText("AgentKey")).toBeTruthy();

    // Within 7d, bumping revision also restores the card immediately
    setRemoteConfigState((prev) => ({
      ...prev,
      recommendations: {
        ...prev.recommendations,
        placements: prev.recommendations.placements.map((p) =>
          p.id === "rec-web-agentkey-2026" ? { ...p, revision: 2 } : p,
        ),
      },
    }));
    rerender(
      <JotaiProvider store={store}>
        <PlacementSlot slot="web_search.top" now={t0 + 60_000} />
      </JotaiProvider>,
    );
    expect(screen.getByText("AgentKey")).toBeTruthy();
  });

  it("ignores legacy hide-all flags and legacy plain-number dismiss entries on Community builds", () => {
    const t0 = Date.parse("2026-12-30T08:00:00Z");
    localStorage.setItem(HIDE_COMMUNITY_RECOMMENDATIONS_KEY, "true");
    writeUiValue(HIDE_COMMUNITY_RECOMMENDATIONS_KEY, true);
    localStorage.setItem(
      DISMISSED_RECOMMENDATIONS_KEY,
      JSON.stringify({ "rec-web-agentkey-2026": 1 }),
    );
    writeUiValue(DISMISSED_RECOMMENDATIONS_KEY, { "rec-models-transit-guide-2026": 1 });

    const store = createStore();
    withStore(
      <>
        <PlacementSlot slot="web_search.top" now={t0} />
        <PlacementSlot slot="models.header_banner" variant="compact" now={t0} />
      </>,
      store,
    );

    expect(screen.getByTestId("placement-slot-web_search.top")).toBeTruthy();
    expect(screen.getByTestId("placement-slot-models.header_banner")).toBeTruthy();
    expect(readHideCommunityRecommendations()).toBe(false);
    expect(store.get(hideCommunityRecommendationsAtom)).toBe(false);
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

  it("keeps community recommendations visible on Community builds and hides them on Enterprise / Pure builds", async () => {
    const { areCommunityRecommendationsVisible } = await import("@/lib/recommendations");
    // Community build -> promos remain visible even if a legacy boolean flag is passed
    expect(areCommunityRecommendationsVisible(false)).toBe(true);
    expect(areCommunityRecommendationsVisible(true)).toBe(true);
    // Enterprise / Pure build -> promos ALWAYS hidden
    __setRemoteConfigIdentityOverrideForTests({
      communityFeaturesEnabled: false,
      remoteConfigManifestUrl: "",
      remoteConfigCanaryManifestUrl: "",
    });
    expect(areCommunityRecommendationsVisible(false)).toBe(false);
    expect(areCommunityRecommendationsVisible(true)).toBe(false);
  });

  it("renders all 4 Landing recommendations targeting darwin-arm64/x64/win32-x64/linux-x64 on darwin-arm64, supports OS-only fallback, and isolates mismatched arch (P1-3)", async () => {
    const { detectClientAnnouncementPlatform, matchesTargetPlatform } = await import(
      "@/lib/announcements-feed"
    );
    const landingPlatforms = ["darwin-arm64", "darwin-x64", "win32-x64", "linux-x64"] as const;

    const prevRuntime = window.__HERMES_RUNTIME__;
    window.__HERMES_RUNTIME__ = {
      ...(prevRuntime ?? {}),
      hostPlatform: "darwin",
      hostArch: "arm64",
      platformArch: "darwin-arm64",
    };

    try {
      expect(detectClientAnnouncementPlatform()).toBe("darwin-arm64");
      expect(matchesTargetPlatform(landingPlatforms, "darwin-arm64")).toBe(true);
      expect(matchesTargetPlatform(landingPlatforms, "darwin")).toBe(true);
      expect(matchesTargetPlatform(["darwin-x64"], "darwin-arm64")).toBe(false);
      expect(matchesTargetPlatform(["darwin"], "darwin-arm64")).toBe(true);
      expect(matchesTargetPlatform(["win32-x64"], "darwin")).toBe(false);

      const fourLandingCards: RemotePlacementItem[] = [
        {
          id: "rec-web-agentkey-landing",
          revision: 1,
          slot: "web_search.top",
          capabilityCategory: "web_search",
          vendorId: "agentkey",
          title: "AgentKey Landing",
          summary: "网页搜索伙伴卡片",
          primaryAction: { type: "external_link", label: "前往", url: "https://agentkey.app/@eynzof" },
          conditions: { platforms: [...landingPlatforms] },
          priority: 100,
          dismissible: true,
          publishedAt: "2026-12-30T04:00:00Z",
          expiresAt: "2027-06-30T00:00:00Z",
        },
        {
          id: "rec-models-transit-landing",
          revision: 1,
          slot: "models.header_banner",
          capabilityCategory: "provider_featured",
          vendorId: "transit-guide",
          title: "中转站实测 Landing",
          summary: "服务商对比卡片",
          primaryAction: { type: "external_link", label: "查看", url: "https://hermesagent.org.cn/transit" },
          conditions: { platforms: [...landingPlatforms] },
          priority: 90,
          dismissible: true,
          publishedAt: "2026-12-30T04:00:00Z",
          expiresAt: "2027-06-30T00:00:00Z",
        },
        {
          id: "rec-voice-stt-landing",
          revision: 1,
          slot: "voice.stt",
          capabilityCategory: "voice_stt",
          vendorId: "groq",
          title: "Groq STT Landing",
          summary: "语音识别推荐",
          primaryAction: {
            type: "apply_preset",
            label: "选用 Groq",
            preset: { kind: "voice_stt", provider: "groq" },
          },
          conditions: { platforms: [...landingPlatforms] },
          priority: 90,
          dismissible: true,
          publishedAt: "2026-12-30T04:00:00Z",
          expiresAt: "2027-06-30T00:00:00Z",
        },
        {
          id: "rec-voice-tts-landing",
          revision: 1,
          slot: "voice.tts",
          capabilityCategory: "voice_tts",
          vendorId: "minimax",
          title: "MiniMax TTS Landing",
          summary: "语音合成推荐",
          primaryAction: {
            type: "apply_preset",
            label: "选用 MiniMax",
            preset: { kind: "voice_tts", provider: "minimax" },
          },
          conditions: { platforms: [...landingPlatforms] },
          priority: 90,
          dismissible: true,
          publishedAt: "2026-12-30T04:00:00Z",
          expiresAt: "2027-06-30T00:00:00Z",
        },
        {
          id: "rec-intel-only-slot",
          revision: 1,
          slot: "browser.cloud",
          capabilityCategory: "browser",
          vendorId: "intel-tool",
          title: "仅限 Intel Mac 卡片",
          summary: "darwin-arm64 不应命中",
          primaryAction: { type: "external_link", label: "查看", url: "https://example.com/" },
          conditions: { platforms: ["darwin-x64"] },
          priority: 90,
          dismissible: true,
          publishedAt: "2026-12-30T04:00:00Z",
          expiresAt: "2027-06-30T00:00:00Z",
        },
      ];

      setRemoteConfigState({
        ...getRemoteConfigState(),
        manifestVerified: true,
        recommendationsVerified: true,
        recommendations: {
          schemaVersion: 1,
          updatedAt: "2026-12-30T04:00:00Z",
          placements: fourLandingCards,
        },
      });

      const onApply = vi.fn();
      withStore(
        <>
          <PlacementSlot slot="web_search.top" />
          <PlacementSlot slot="models.header_banner" variant="compact" />
          <PlacementSlot slot="voice.stt" onApplyPreset={onApply} />
          <PlacementSlot slot="voice.tts" onApplyPreset={onApply} />
          <PlacementSlot slot="browser.cloud" />
        </>,
      );

      expect(screen.getByText("AgentKey Landing")).toBeTruthy();
      expect(screen.getByText("中转站实测 Landing")).toBeTruthy();
      expect(screen.getByText("Groq STT Landing")).toBeTruthy();
      expect(screen.getByText("MiniMax TTS Landing")).toBeTruthy();
      // Intel-only card MUST NOT render on darwin-arm64!
      expect(screen.queryByText("仅限 Intel Mac 卡片")).toBeNull();
    } finally {
      if (prevRuntime === undefined) delete window.__HERMES_RUNTIME__;
      else window.__HERMES_RUNTIME__ = prevRuntime;
    }
  });
});
