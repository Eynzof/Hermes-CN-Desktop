import { beforeEach, describe, expect, it } from "vitest";
import { __resetUiStoreForTests } from "@/lib/ui-store";
import {
  ensureSessionSeenBaseline,
  isSessionUnread,
  markSessionSeen,
  readSessionSeenState,
} from "./session-read-state";

describe("session read state", () => {
  beforeEach(() => {
    __resetUiStoreForTests();
  });

  it("treats everything as read until a baseline exists", () => {
    const state = readSessionSeenState();
    expect(isSessionUnread("a", Date.now(), state)).toBe(false);
  });

  it("marks activity after the baseline as unread, older activity as read", () => {
    const state = ensureSessionSeenBaseline(10_000);
    expect(isSessionUnread("a", 5_000, state)).toBe(false);
    expect(isSessionUnread("a", 20_000, state)).toBe(true);
  });

  it("keeps the first baseline", () => {
    ensureSessionSeenBaseline(10_000);
    expect(ensureSessionSeenBaseline(99_000).baseline).toBe(10_000);
  });

  it("clears unread once the session is seen, until it changes again", () => {
    ensureSessionSeenBaseline(10_000);
    const seen = markSessionSeen("a", 20_000);
    expect(isSessionUnread("a", 20_000, seen)).toBe(false);
    expect(isSessionUnread("a", 30_000, readSessionSeenState())).toBe(true);
    expect(isSessionUnread("b", 30_000, readSessionSeenState())).toBe(true);
  });

  it("never moves a seen time backwards", () => {
    markSessionSeen("a", 50_000);
    expect(markSessionSeen("a", 40_000).seen.a).toBe(50_000);
  });
});
