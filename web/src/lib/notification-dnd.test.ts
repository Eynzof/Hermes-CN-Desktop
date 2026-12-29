// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  __resetNotificationControlsForTests,
  clearNotificationDnd,
  computeDndExpiry,
  formatDndRemaining,
  getNotificationDndRemainingMs,
  isNotificationDndActive,
  isNotificationPrivacyMode,
  readNotificationControls,
  redactNotificationCopy,
  setNotificationDndPreset,
  setNotificationPrivacyMode,
  subscribeNotificationControls,
  writeNotificationControls,
} from "./notification-dnd";

const FIXED_BASE = new Date(2026, 11, 30, 10, 0, 0, 0).getTime();

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(FIXED_BASE);
  localStorage.clear();
  __resetNotificationControlsForTests();
});

afterEach(() => {
  localStorage.clear();
  __resetNotificationControlsForTests();
  vi.useRealTimers();
});

describe("notification-dnd (Monoid 1.13 controls)", () => {
  it("computes accurate expiry timestamps for 30m, 1h, and until-tomorrow 09:00", () => {
    const base = new Date(2026, 11, 30, 14, 25, 0, 0).getTime();
    expect(computeDndExpiry("30m", base)).toBe(base + 30 * 60_000);
    expect(computeDndExpiry("1h", base)).toBe(base + 60 * 60_000);

    const tomorrowMorning = new Date(2026, 11, 31, 9, 0, 0, 0).getTime();
    expect(computeDndExpiry("until-tomorrow", base)).toBe(tomorrowMorning);
  });

  it("propagates explicit `now` through setNotificationDndPreset and writeNotificationControls even when wall clock is far later (P0-1)", () => {
    // Advance wall clock 12 hours past the explicit timestamp passed to setNotificationDndPreset.
    const explicitNow = new Date(2026, 5, 1, 10, 0, 0, 0).getTime();
    vi.setSystemTime(explicitNow + 12 * 60 * 60_000);

    const written = setNotificationDndPreset("30m", explicitNow);
    expect(written.dndUntil).toBe(explicitNow + 30 * 60_000);
    expect(written.dndPreset).toBe("30m");
    expect(isNotificationDndActive(explicitNow + 10 * 60_000)).toBe(true);
    expect(getNotificationDndRemainingMs(explicitNow + 10 * 60_000)).toBe(20 * 60_000);

    // Direct writeNotificationControls also honors its explicit `now` argument
    const manual = writeNotificationControls(
      { dndUntil: explicitNow + 60 * 60_000, dndPreset: "1h", privacyMode: true },
      undefined,
      explicitNow,
    );
    expect(manual.dndUntil).toBe(explicitNow + 60 * 60_000);
    expect(manual.privacyMode).toBe(true);
  });

  it("activates, persists, counts down, expires, and clears temporary DND", () => {
    expect(isNotificationDndActive()).toBe(false);
    expect(getNotificationDndRemainingMs()).toBe(0);

    const listener = vi.fn();
    const unsub = subscribeNotificationControls(listener);

    setNotificationDndPreset("30m");
    expect(listener).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(10 * 60_000);
    expect(isNotificationDndActive()).toBe(true);
    expect(getNotificationDndRemainingMs()).toBe(20 * 60_000);
    expect(formatDndRemaining(20 * 60_000)).toContain("20 分钟");

    // Auto-expires once time passes dndUntil
    vi.advanceTimersByTime(21 * 60_000);
    expect(isNotificationDndActive()).toBe(false);
    expect(getNotificationDndRemainingMs()).toBe(0);

    // Explicit manual clear
    setNotificationDndPreset("1h");
    expect(isNotificationDndActive()).toBe(true);
    clearNotificationDnd();
    expect(isNotificationDndActive()).toBe(false);

    unsub();
  });

  it("formats cross-midnight DND countdown as 至今天 09:00 vs 至明天 09:00 (P2-4)", () => {
    const pastMidnight = new Date(2026, 11, 31, 1, 0, 0, 0).getTime();
    const sameDayMorning = new Date(2026, 11, 31, 9, 0, 0, 0).getTime();
    expect(formatDndRemaining(sameDayMorning - pastMidnight, sameDayMorning, pastMidnight)).toBe(
      "免打扰中 · 至今天 09:00",
    );

    const evening = new Date(2026, 11, 30, 21, 0, 0, 0).getTime();
    expect(formatDndRemaining(sameDayMorning - evening, sameDayMorning, evening)).toBe(
      "免打扰中 · 至明天 09:00",
    );
  });

  it("redacts sensitive titles and previews when screen-share privacy mode is enabled and survives corrupt storage", () => {
    expect(isNotificationPrivacyMode()).toBe(false);
    const rawApproval = {
      kind: "approval" as const,
      title: "生产数据库迁移 · prod",
      body: "请求执行：rm -rf /var/data/cache && psql -f drop.sql",
    };
    const visible = redactNotificationCopy(rawApproval);
    expect(visible).toEqual({
      title: rawApproval.title,
      body: rawApproval.body,
      redacted: false,
    });

    setNotificationPrivacyMode(true);
    expect(isNotificationPrivacyMode()).toBe(true);

    const redactedUrgent = redactNotificationCopy(rawApproval);
    expect(redactedUrgent.redacted).toBe(true);
    expect(redactedUrgent.title).toBe("有待处理操作");
    expect(redactedUrgent.body).not.toContain("psql");
    expect(redactedUrgent.body).not.toContain("生产数据库");

    const redactedRoutine = redactNotificationCopy({
      kind: "complete",
      title: "融资 BP 草稿",
      body: "已完成 A 轮估值模型整理",
    });
    expect(redactedRoutine.redacted).toBe(true);
    expect(redactedRoutine.title).toBe("收到一条新消息");
    expect(redactedRoutine.body).not.toContain("估值");

    localStorage.setItem("hermes.notification-controls.v1", "{not-valid-json");
    __resetNotificationControlsForTests();
    const recovered = readNotificationControls();
    expect(recovered.dndUntil).toBeNull();
    expect(recovered.privacyMode).toBe(false);
  });
});
