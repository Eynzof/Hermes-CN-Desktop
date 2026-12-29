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
  resolveNotificationSlot,
  setNotificationDndPreset,
  setNotificationPrivacyMode,
  setNotificationUrgentDualSlot,
  subscribeNotificationControls,
} from "./notification-dnd";

beforeEach(() => {
  localStorage.clear();
  __resetNotificationControlsForTests();
});

afterEach(() => {
  localStorage.clear();
  __resetNotificationControlsForTests();
});

describe("notification-dnd (Monoid 1.13 controls)", () => {
  it("computes accurate expiry timestamps for 30m, 1h, and until-tomorrow 09:00", () => {
    const base = new Date(2026, 11, 30, 14, 25, 0, 0).getTime();
    expect(computeDndExpiry("30m", base)).toBe(base + 30 * 60_000);
    expect(computeDndExpiry("1h", base)).toBe(base + 60 * 60_000);

    const tomorrowMorning = new Date(2026, 11, 31, 9, 0, 0, 0).getTime();
    expect(computeDndExpiry("until-tomorrow", base)).toBe(tomorrowMorning);
  });

  it("activates, persists, counts down, expires, and clears temporary DND", () => {
    const now = new Date(2026, 11, 30, 10, 0, 0, 0).getTime();
    expect(isNotificationDndActive(now)).toBe(false);
    expect(getNotificationDndRemainingMs(now)).toBe(0);

    const listener = vi.fn();
    const unsub = subscribeNotificationControls(listener);

    setNotificationDndPreset("30m", now);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(isNotificationDndActive(now + 10 * 60_000)).toBe(true);
    expect(getNotificationDndRemainingMs(now + 10 * 60_000)).toBe(20 * 60_000);
    expect(formatDndRemaining(20 * 60_000)).toContain("20 分钟");

    // Auto-expires once current time passes dndUntil
    expect(isNotificationDndActive(now + 31 * 60_000)).toBe(false);
    expect(getNotificationDndRemainingMs(now + 31 * 60_000)).toBe(0);

    // Explicit manual clear
    setNotificationDndPreset("1h", now);
    expect(isNotificationDndActive(now + 1000)).toBe(true);
    clearNotificationDnd();
    expect(isNotificationDndActive(now + 1000)).toBe(false);

    unsub();
  });

  it("redacts sensitive titles and previews when screen-share privacy mode is enabled", () => {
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
  });

  it("routes urgent vs routine notifications into dual slots and survives corrupt storage", () => {
    expect(resolveNotificationSlot("approval")).toBe("urgent");
    expect(resolveNotificationSlot("clarify")).toBe("urgent");
    expect(resolveNotificationSlot("secret")).toBe("urgent");
    expect(resolveNotificationSlot("error")).toBe("urgent");
    expect(resolveNotificationSlot("complete")).toBe("routine");
    expect(resolveNotificationSlot("cron")).toBe("routine");

    setNotificationUrgentDualSlot(false);
    expect(resolveNotificationSlot("approval")).toBe("routine");

    localStorage.setItem("hermes.notification-controls.v1", "{not-valid-json");
    __resetNotificationControlsForTests();
    const recovered = readNotificationControls();
    expect(recovered.dndUntil).toBeNull();
    expect(recovered.privacyMode).toBe(false);
    expect(recovered.urgentDualSlot).toBe(true);
  });
});
