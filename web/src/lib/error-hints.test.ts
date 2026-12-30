// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import type { RemoteErrorHintEntry } from "@hermes/protocol";
import { matchRemoteErrorHints } from "./error-hints";
import {
  __resetRemoteConfigClientForTests,
  __setRemoteConfigIdentityOverrideForTests,
  setRemoteConfigState,
} from "./remote-config";

const now = Date.parse("2026-12-31T00:00:00Z");
const common = { title: "Retry", steps: ["Wait a moment"] };
const entries: RemoteErrorHintEntry[] = [
  { ...common, id: "any", priority: 1, match: { source: "any", statusCodes: [429, 503] } },
  { ...common, id: "both", priority: 40, match: { source: "provider", statusCodes: [429], substrings: ["Rate LIMIT", "quota"] } },
  { ...common, id: "literal", priority: 50, match: { source: "provider", substrings: ["(a+)+$"] } },
  { ...common, id: "expired", priority: 90, expiresAt: new Date(now).toISOString(),
    match: { source: "any", statusCodes: [429] } },
];

function seedVerified() {
  __setRemoteConfigIdentityOverrideForTests({ communityFeaturesEnabled: true });
  setRemoteConfigState((prev) => ({
    ...prev,
    extensions: {
      scopeKey: "test", revision: "1", verified: true, mcpDirectory: null,
      errorHints: { schemaVersion: 1, version: "1", updatedAt: new Date(now).toISOString(), entries },
    },
  }));
}

afterEach(() => {
  __setRemoteConfigIdentityOverrideForTests(null);
  __resetRemoteConfigClientForTests();
});

describe("remote troubleshooting", () => {
  it("returns nothing when unverified or isolated", () => {
    const input = { source: "im", statusCode: 429, now } as const;
    expect(matchRemoteErrorHints(input)).toEqual([]);
    seedVerified();
    expect(matchRemoteErrorHints(input).map((item) => item.id)).toEqual(["any"]);
    __setRemoteConfigIdentityOverrideForTests({ communityFeaturesEnabled: false });
    expect(matchRemoteErrorHints(input)).toEqual([]);
  });

  it("matches source, status and case-insensitive literals without mutating the feed", () => {
    seedVerified();
    const input = { source: "provider", statusCode: 429, now } as const;
    const ids = (message: string) => matchRemoteErrorHints({ ...input, message }).map((item) => item.id);
    expect(ids("rATE limit exceeded")).toEqual(["both", "any"]);
    expect(ids("QuOTa (a+)+$")).toEqual(["literal", "both", "any"]);
    expect(ids("a".repeat(10000))).toEqual(["any"]);
    expect(matchRemoteErrorHints({ ...input, statusCode: 401, message: "quota" })).toEqual([]);
    expect(matchRemoteErrorHints({ ...input, source: "im", message: "quota" })).toEqual([entries[0]]);
    expect(entries[0]?.id).toBe("any");
  });
});
