// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { RemotePlacementItem } from "@hermes/protocol";
import {
  BUNDLED_RECOMMENDATIONS_FEED,
  DISMISSED_RECOMMENDATIONS_KEY,
  HIDE_COMMUNITY_RECOMMENDATIONS_KEY,
  RECOMMENDATION_DISMISS_TTL_MS,
  areCommunityRecommendationsVisible,
  dismissRecommendationItem,
  readDismissedRecommendations,
  readHideCommunityRecommendations,
  selectPlacementForSlot,
  writeHideCommunityRecommendations,
} from "./recommendations";
import { __setRemoteConfigIdentityOverrideForTests } from "./remote-config";
import { __resetUiStoreForTests, readUiValue, writeUiValue } from "./ui-store";

const FIXED_NOW = Date.parse("2026-12-30T08:00:00Z");

const samplePlacement: RemotePlacementItem = {
  id: "rec-web-agentkey-2026",
  revision: 1,
  slot: "web_search.top",
  capabilityCategory: "web_search",
  vendorId: "agentkey",
  title: "AgentKey",
  summary: "统一接入网页搜索与正文提取。",
  primaryAction: {
    type: "external_link",
    label: "前往 AgentKey",
    url: "https://agentkey.app/@eynzof",
  },
  priority: 100,
  dismissible: true,
  publishedAt: "2026-12-30T04:00:00Z",
  expiresAt: "2027-06-30T00:00:00Z",
};

beforeEach(() => {
  localStorage.clear();
  __resetUiStoreForTests({});
  __setRemoteConfigIdentityOverrideForTests(null);
});

afterEach(() => {
  __setRemoteConfigIdentityOverrideForTests(null);
  __resetUiStoreForTests({});
  localStorage.clear();
});

describe("recommendations 7-day dismiss TTL & global hide-all removal (H268)", () => {
  it("defines RECOMMENDATION_DISMISS_TTL_MS as exactly 7 days (604,800,000 ms)", () => {
    expect(RECOMMENDATION_DISMISS_TTL_MS).toBe(7 * 24 * 60 * 60 * 1000);
    expect(RECOMMENDATION_DISMISS_TTL_MS).toBe(604_800_000);
  });

  it("persists { revision, dismissedUntilMs } to both ui-store and localStorage and merges using the latest expiry", () => {
    const expectedUntil = FIXED_NOW + RECOMMENDATION_DISMISS_TTL_MS;
    const saved = dismissRecommendationItem(
      samplePlacement.id,
      samplePlacement.revision,
      localStorage,
      FIXED_NOW,
    );

    expect(saved[samplePlacement.id]).toEqual({
      revision: 1,
      dismissedUntilMs: expectedUntil,
    });
    expect(JSON.parse(localStorage.getItem(DISMISSED_RECOMMENDATIONS_KEY) || "{}")).toEqual({
      [samplePlacement.id]: {
        revision: 1,
        dismissedUntilMs: expectedUntil,
      },
    });
    expect(readUiValue(DISMISSED_RECOMMENDATIONS_KEY, {})).toEqual({
      [samplePlacement.id]: {
        revision: 1,
        dismissedUntilMs: expectedUntil,
      },
    });

    // Divergent expiry across storage layers: merge keeps the latest valid dismissedUntilMs
    const laterUntil = expectedUntil + 3_600_000;
    writeUiValue(DISMISSED_RECOMMENDATIONS_KEY, {
      [samplePlacement.id]: { revision: 1, dismissedUntilMs: laterUntil },
    });
    expect(readDismissedRecommendations(localStorage)[samplePlacement.id]).toEqual({
      revision: 1,
      dismissedUntilMs: laterUntil,
    });

    const evenLaterUntil = laterUntil + 7_200_000;
    localStorage.setItem(
      DISMISSED_RECOMMENDATIONS_KEY,
      JSON.stringify({
        [samplePlacement.id]: { revision: 1, dismissedUntilMs: evenLaterUntil },
      }),
    );
    expect(readDismissedRecommendations(localStorage)[samplePlacement.id]).toEqual({
      revision: 1,
      dismissedUntilMs: evenLaterUntil,
    });
  });

  it("hides a dismissed card through 6d 23h 59m 59.999s, restores at exact 7d, restores on revision bump, and supports re-dismiss", () => {
    const dismissed = dismissRecommendationItem(
      samplePlacement.id,
      samplePlacement.revision,
      localStorage,
      FIXED_NOW,
    );

    // Immediately hidden at now
    expect(
      selectPlacementForSlot([samplePlacement], "web_search.top", {
        dismissed,
        now: FIXED_NOW,
      }),
    ).toBeNull();

    // Still hidden at now + 7d - 1ms
    expect(
      selectPlacementForSlot([samplePlacement], "web_search.top", {
        dismissed,
        now: FIXED_NOW + RECOMMENDATION_DISMISS_TTL_MS - 1,
      }),
    ).toBeNull();

    // Automatically reappears at exact now + 7d
    expect(
      selectPlacementForSlot([samplePlacement], "web_search.top", {
        dismissed,
        now: FIXED_NOW + RECOMMENDATION_DISMISS_TTL_MS,
      })?.id,
    ).toBe(samplePlacement.id);

    // Automatically reappears within 7d when remote revision bumps
    expect(
      selectPlacementForSlot([{ ...samplePlacement, revision: 2 }], "web_search.top", {
        dismissed,
        now: FIXED_NOW + 60_000,
      })?.revision,
    ).toBe(2);

    // Re-dismissing the same revision after expiry starts a fresh 7-day window
    const reDismissAt = FIXED_NOW + RECOMMENDATION_DISMISS_TTL_MS + 10_000;
    const reDismissed = dismissRecommendationItem(
      samplePlacement.id,
      samplePlacement.revision,
      localStorage,
      reDismissAt,
    );
    expect(reDismissed[samplePlacement.id]).toEqual({
      revision: 1,
      dismissedUntilMs: reDismissAt + RECOMMENDATION_DISMISS_TTL_MS,
    });
    expect(
      selectPlacementForSlot([samplePlacement], "web_search.top", {
        dismissed: reDismissed,
        now: reDismissAt + RECOMMENDATION_DISMISS_TTL_MS - 1,
      }),
    ).toBeNull();
    expect(
      selectPlacementForSlot([samplePlacement], "web_search.top", {
        dismissed: reDismissed,
        now: reDismissAt + RECOMMENDATION_DISMISS_TTL_MS,
      })?.id,
    ).toBe(samplePlacement.id);
  });

  it("ignores legacy global hide-all storage and legacy plain-number dismiss entries on Community builds", () => {
    localStorage.setItem(HIDE_COMMUNITY_RECOMMENDATIONS_KEY, "true");
    writeUiValue(HIDE_COMMUNITY_RECOMMENDATIONS_KEY, true);
    writeHideCommunityRecommendations(true);

    expect(readHideCommunityRecommendations(localStorage)).toBe(false);
    expect(areCommunityRecommendationsVisible(false)).toBe(true);
    expect(areCommunityRecommendationsVisible(true)).toBe(true);

    // Legacy plain-number dismiss entries and malformed records must not permanently hide cards
    localStorage.setItem(
      DISMISSED_RECOMMENDATIONS_KEY,
      JSON.stringify({
        "rec-web-agentkey-2026": 1,
        "rec-malformed-inf": { revision: 1, dismissedUntilMs: Number.POSITIVE_INFINITY },
        "rec-malformed-zero": { revision: 1, dismissedUntilMs: 0 },
        "rec-malformed-rev": { revision: 0, dismissedUntilMs: FIXED_NOW + 1000 },
      }),
    );
    writeUiValue(DISMISSED_RECOMMENDATIONS_KEY, {
      "rec-web-agentkey-2026": 99,
    });

    expect(readDismissedRecommendations(localStorage)).toEqual({});

    expect(
      selectPlacementForSlot(BUNDLED_RECOMMENDATIONS_FEED.placements, "web_search.top", {
        hideAll: true,
        dismissed: readDismissedRecommendations(localStorage),
        now: FIXED_NOW,
      })?.id,
    ).toBe("rec-web-agentkey-2026");

    // Even if a raw legacy number map is passed straight into selectPlacementForSlot, never hide permanently
    expect(
      selectPlacementForSlot([samplePlacement], "web_search.top", {
        dismissed: { [samplePlacement.id]: 1 } as unknown as Record<string, never>,
        now: FIXED_NOW,
      })?.id,
    ).toBe(samplePlacement.id);
  });

  it("keeps Enterprise / Pure builds 100% hidden regardless of arguments", () => {
    __setRemoteConfigIdentityOverrideForTests({
      communityFeaturesEnabled: false,
      remoteConfigManifestUrl: "",
      remoteConfigCanaryManifestUrl: "",
    });

    expect(areCommunityRecommendationsVisible(false)).toBe(false);
    expect(areCommunityRecommendationsVisible(true)).toBe(false);
    expect(
      selectPlacementForSlot(BUNDLED_RECOMMENDATIONS_FEED.placements, "web_search.top", {
        now: FIXED_NOW,
      }),
    ).toBeNull();
    expect(
      selectPlacementForSlot(BUNDLED_RECOMMENDATIONS_FEED.placements, "web_search.top", {
        communityFeaturesEnabled: false,
        now: FIXED_NOW,
      }),
    ).toBeNull();
  });
});

it.each(["sidebar.footer", "chat.empty_state", "error.recovery"] as const)(
  "only selects an active placement in %s on community builds",
  (slot) => {
    const placement = { ...samplePlacement, slot };
    const context = { now: FIXED_NOW, communityFeaturesEnabled: true };
    expect(selectPlacementForSlot([samplePlacement], slot, context)).toBeNull();
    expect(selectPlacementForSlot([placement], slot, context)).toEqual(placement);
    expect(selectPlacementForSlot([placement], slot, {
      ...context, communityFeaturesEnabled: false,
    })).toBeNull();
    expect(selectPlacementForSlot([placement], slot, {
      ...context, now: Date.parse(placement.expiresAt),
    })).toBeNull();
  },
);
