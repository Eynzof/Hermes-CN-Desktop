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
  NOTIFICATION_CONTROLS_STORAGE_KEY,
  NOTIFY_DND_UNTIL_UI_KEY,
  NOTIFY_PRIVACY_UI_KEY,
  readNotificationControls,
  redactNotificationCopy,
  setNotificationDndPreset,
  setNotificationPrivacyMode,
  subscribeNotificationControls,
  writeNotificationControls,
} from "./notification-dnd";
import {
  __resetUiStoreForTests,
  enterDemoUiStore,
  exitDemoUiStore,
  initUiStore,
  readUiValue,
} from "./ui-store";
import {
  installDemoStorageSandbox,
  uninstallDemoStorageSandbox,
} from "@/demo/storage-sandbox";

const FIXED_BASE = new Date(2026, 11, 30, 10, 0, 0, 0).getTime();

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(FIXED_BASE);
  localStorage.clear();
  __resetNotificationControlsForTests();
});

afterEach(() => {
  localStorage.clear();
  delete (window as unknown as { hermesDesktop?: unknown }).hermesDesktop;
  __resetUiStoreForTests({}, { initialized: false });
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

  it("BLK-02: syncs DND deadline & privacy mode into ui_store SQLite on write/clear/init and respects Demo Mode sandbox", async () => {
    const uiStoreSetKv = vi.fn().mockResolvedValue(true);
    const uiStoreSnapshot = vi.fn().mockResolvedValue({
      kv: {
        [NOTIFY_DND_UNTIL_UI_KEY]: FIXED_BASE + 45 * 60_000,
        [NOTIFY_PRIVACY_UI_KEY]: true,
      },
      profile: "default",
    });
    (window as unknown as { hermesDesktop?: unknown }).hermesDesktop = {
      uiStoreSnapshot,
      uiStoreSetKv,
    };

    __resetUiStoreForTests({}, { initialized: false });
    await initUiStore();

    // Hydrates cleanly from ui_store SQLite even when localStorage started empty!
    expect(isNotificationDndActive(FIXED_BASE)).toBe(true);
    expect(isNotificationPrivacyMode()).toBe(true);
    expect(readNotificationControls(FIXED_BASE).dndUntil).toBe(FIXED_BASE + 45 * 60_000);

    uiStoreSetKv.mockClear();

    // Setting a new DND preset syncs dedicated & combined keys to ui_store SQLite
    setNotificationDndPreset("30m", FIXED_BASE);
    expect(readUiValue(NOTIFY_DND_UNTIL_UI_KEY, 0)).toBe(FIXED_BASE + 30 * 60_000);
    expect(readUiValue(NOTIFY_PRIVACY_UI_KEY, false)).toBe(true);
    expect(uiStoreSetKv).toHaveBeenCalledWith(
      expect.objectContaining({
        key: NOTIFY_DND_UNTIL_UI_KEY,
        value: FIXED_BASE + 30 * 60_000,
      }),
    );
    expect(uiStoreSetKv).toHaveBeenCalledWith(
      expect.objectContaining({
        key: NOTIFICATION_CONTROLS_STORAGE_KEY,
        value: expect.objectContaining({
          dndUntil: FIXED_BASE + 30 * 60_000,
          dndPreset: "30m",
          privacyMode: true,
        }),
      }),
    );

    // Clearing DND & turning privacy off writes explicit 0 / false to ui_store SQLite
    uiStoreSetKv.mockClear();
    clearNotificationDnd(FIXED_BASE);
    setNotificationPrivacyMode(false, FIXED_BASE);
    expect(readUiValue(NOTIFY_DND_UNTIL_UI_KEY, -1)).toBe(0);
    expect(readUiValue(NOTIFY_PRIVACY_UI_KEY, true)).toBe(false);
    expect(uiStoreSetKv).toHaveBeenCalledWith(
      expect.objectContaining({ key: NOTIFY_DND_UNTIL_UI_KEY, value: 0 }),
    );
    expect(uiStoreSetKv).toHaveBeenCalledWith(
      expect.objectContaining({ key: NOTIFY_PRIVACY_UI_KEY, value: false }),
    );

    // Demo Mode sandbox isolates both localStorage & ui-store so ZERO real uiStoreSetKv IPC calls happen
    uiStoreSetKv.mockClear();
    installDemoStorageSandbox();
    enterDemoUiStore({});
    setNotificationDndPreset("1h", FIXED_BASE);
    setNotificationPrivacyMode(true, FIXED_BASE);
    expect(readUiValue(NOTIFY_DND_UNTIL_UI_KEY, 0)).toBe(FIXED_BASE + 60 * 60_000);
    expect(readUiValue(NOTIFY_PRIVACY_UI_KEY, false)).toBe(true);
    expect(uiStoreSetKv).not.toHaveBeenCalled();

    uninstallDemoStorageSandbox();
    exitDemoUiStore();
    expect(readUiValue(NOTIFY_DND_UNTIL_UI_KEY, -1)).toBe(0);
    expect(readUiValue(NOTIFY_PRIVACY_UI_KEY, true)).toBe(false);
    expect(isNotificationDndActive(FIXED_BASE)).toBe(false);
    expect(isNotificationPrivacyMode()).toBe(false);
    expect(uiStoreSetKv).not.toHaveBeenCalled();
  });
});
