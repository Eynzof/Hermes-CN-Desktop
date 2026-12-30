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
  { ...common, id: "any", priority: 1, match: { source: "any", statusCodes: [500] } },
  {
    ...common, id: "err-provider-rate-limit-429", priority: 850,
    match: { source: "provider", statusCodes: [429], substrings: ["rate limit", "too many requests"] },
  },
  {
    ...common, id: "err-provider-billing-402", priority: 880,
    match: {
      source: "provider", statusCodes: [402],
      substrings: ["insufficient_quota", "exceeded your current quota", "余额不足"],
    },
  },
  {
    ...common, id: "err-network-timeout-proxy", priority: 800,
    match: { source: "provider", statusCodes: [502, 503, 504], substrings: ["etimedout", "econnreset"] },
  },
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
    const input = { source: "im", statusCode: 500, now } as const;
    expect(matchRemoteErrorHints(input)).toEqual([]);
    seedVerified();
    expect(matchRemoteErrorHints(input).map((item) => item.id)).toEqual(["any"]);
    __setRemoteConfigIdentityOverrideForTests({ communityFeaturesEnabled: false });
    expect(matchRemoteErrorHints(input)).toEqual([]);
  });

  it.each([
    { statusCode: 503, message: "Service Unavailable" },
    { statusCode: undefined, message: "connect ETIMEDOUT" },
    { statusCode: 502, message: "ECONNRESET" },
  ])("matches the network rule once for $statusCode and $message", ({ statusCode, message }) => {
    seedVerified();
    const matches = matchRemoteErrorHints({ source: "provider", statusCode, message, now });
    expect(matches.map((item) => item.id)).toEqual(["err-network-timeout-proxy"]);
  });

  it("returns no hints when neither the status nor the message matches", () => {
    seedVerified();
    expect(matchRemoteErrorHints({ source: "provider", statusCode: 418, message: "unrelated", now })).toEqual([]);
  });

  it("ranks billing above rate limiting on a 429 quota error without reordering the feed", () => {
    seedVerified();
    const before = entries.map((item) => item.id);
    const result = matchRemoteErrorHints({
      source: "provider", statusCode: 429, message: "You exceeded your current quota", now,
    });
    expect(result.map((item) => item.id)).toEqual([
      "err-provider-billing-402",
      "err-provider-rate-limit-429",
    ]);
    expect(entries.map((item) => item.id)).toEqual(before);
  });

  it("still requires a matching source and an active rule, and only interprets literal text", () => {
    seedVerified();
    expect(matchRemoteErrorHints({ source: "im", statusCode: 429, message: "余额不足", now })).toEqual([]);
    expect(matchRemoteErrorHints({ source: "provider", message: "a".repeat(10000), now })).toEqual([]);
    const literal = matchRemoteErrorHints({ source: "provider", message: "literal (a+)+$", now });
    expect(literal.map((item) => item.id)).toEqual(["literal"]);
  });
});
