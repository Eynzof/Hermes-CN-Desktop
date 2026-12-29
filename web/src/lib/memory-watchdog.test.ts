import { describe, expect, it } from "vitest";
import {
  decideMemoryAction,
  memoryBudget,
  readWatchdogEnabled,
  recordMemoryAction,
  writeWatchdogEnabled,
  type MemorySample,
  type WatchdogState,
} from "./memory-watchdog";

const GiB = 1024 ** 3;
const minute = 60_000;
const requestLow = { command: "set_low_memory_target", low: true } as const;
const requestNormal = { command: "set_low_memory_target", low: false } as const;
const sample: MemorySample = {
  platform: "macos",
  enabled: true,
  now: 31 * minute,
  ram: 8 * GiB,
  footprint: 2 * GiB,
  awayMs: 5 * minute,
  idleMs: 0,
  streaming: false,
  runningTasks: false,
  unsavedDraft: false,
  dialogOpen: false,
  recording: false,
};
const state: WatchdogState = { low: false, lastReleaseAt: minute, lastAfter: GiB };
const decide = (change: Partial<MemorySample> = {}, previous = state) =>
  decideMemoryAction({ ...sample, ...change }, previous);

describe("WebView memory watchdog", () => {
  it("rounds down between 1 and 1.5 GiB", () => {
    expect(memoryBudget(4 * GiB)).toBe(GiB);
    expect(memoryBudget(12 * GiB + 9)).toBe(Math.floor((12 * GiB + 9) / 10));
    expect(memoryBudget(32 * GiB)).toBe(1.5 * GiB);
  });

  it("requires strict excess over both budget and the measured baseline", () => {
    const first: WatchdogState = { low: false, lastAfter: 0, lastReleaseAt: null };
    expect(decide({ footprint: GiB, now: 0 }, first)).toBe("none");
    expect(decide({ footprint: GiB + 1, now: 0 }, first)).toBe("swap");
    expect(decide({ footprint: 1.5 * GiB })).toBe("none");
    expect(decide({ footprint: 1.5 * GiB + 1 })).toBe("swap");
  });

  it("uses inclusive 5/20 minute absence and 30 minute cooldown", () => {
    expect(decide({ awayMs: 5 * minute - 1, idleMs: 20 * minute - 1 })).toBe("none");
    expect(decide({ awayMs: 0, idleMs: 20 * minute })).toBe("swap");
    expect(decide({ now: sample.now - 1 })).toBe("none");
    expect(decide({ now: 0 })).toBe("none");
    expect(decide()).toBe("swap");
  });

  it.each(["streaming", "runningTasks", "unsavedDraft", "dialogOpen", "recording"] as const)(
    "blocks on %s alone, including an active Low target",
    (flag) => {
      expect(decide({ [flag]: true })).toBe("none");
      expect(decide({ platform: "windows", [flag]: true })).toBe("none");
      expect(decide({ platform: "windows", [flag]: true }, { ...state, low: true }))
        .toEqual(requestNormal);
    },
  );

  it.each([Number.NaN, Infinity, 0, -1])("fails closed for unusable readings (%s)", (bad) => {
    expect(decide({ platform: "windows", footprint: bad })).toBe("none");
    expect(decide({ ram: bad })).toBe("none");
  });

  it("changes Windows targets once and restores immediately even inside cooldown", () => {
    expect(decide({ platform: "windows", footprint: GiB })).toBe("none");
    const action = decide({ platform: "windows" });
    expect(action).toEqual(requestLow);
    const low = recordMemoryAction(state, action, sample.now, 0.75 * GiB);
    expect(low).toEqual({ low: true, lastReleaseAt: sample.now, lastAfter: 0.75 * GiB });
    expect(decide({ platform: "windows" }, low)).toBe("none");
    for (const change of [{ awayMs: 0 }, { returnedToForeground: true, idleMs: 21 * minute },
      { enabled: false }, { streaming: true }]) {
      expect(decide({ platform: "windows", ...change }, low)).toEqual(requestNormal);
    }
    const normal = recordMemoryAction(low, requestNormal, sample.now + 1);
    expect(normal).toEqual({ ...low, low: false });
    expect(decide({ platform: "windows" }, normal)).toBe("none");
    expect(decide({ platform: "windows", now: sample.now + 30 * minute }, normal))
      .toEqual(requestLow);
  });

  it("cancels an in-flight Low request on focus or chat start", () => {
    const pending = { platform: "windows", lowPending: true } as const;
    expect(decide(pending)).toBe("none");
    expect(decide({ ...pending, returnedToForeground: true })).toEqual(requestNormal);
    expect(decide({ ...pending, streaming: true })).toEqual(requestNormal);
  });

  it("holds Low while idle across the budget line and restores on activity", () => {
    const low = { ...state, low: true };
    for (const footprint of [GiB + 1, GiB, GiB - 1, 0.5 * GiB, GiB + 1]) {
      expect(decide({ platform: "windows", footprint }, low)).toBe("none");
    }
    expect(decide({ platform: "windows", footprint: GiB, streaming: true }, low))
      .toEqual(requestNormal);
    expect(decide({ platform: "windows", footprint: NaN, returnedToForeground: true }, low))
      .toEqual(requestNormal);
    expect(decide({ platform: "windows", footprint: GiB, lowPending: true }))
      .toEqual(requestNormal);
  });

  it.each([NaN, Infinity, -Infinity])("does not poison the cooldown with %s", (now) => {
    const low = recordMemoryAction(state, requestLow, now, 0.75 * GiB);
    expect(low.low).toBe(true);
    expect(low.lastReleaseAt).toBe(state.lastReleaseAt);
    const normal = recordMemoryAction(low, requestNormal, now);
    expect(decide({ platform: "windows" }, normal)).toEqual(requestLow);
    expect(recordMemoryAction(state, "swap", now).lastReleaseAt).toBe(state.lastReleaseAt);
  });

  it("uses the measured post-swap footprint, preserving the baseline on a failed reading", () => {
    const next = recordMemoryAction(state, "swap", sample.now, 1.5 * GiB);
    expect(decide({ now: sample.now + 30 * minute }, next)).toBe("none");
    expect(recordMemoryAction(next, "swap", sample.now + 1, NaN).lastAfter).toBe(1.5 * GiB);
    expect(recordMemoryAction(state, "none", sample.now)).toBe(state);
  });

  it("leaves disabled and unsupported clients untouched", () => {
    expect(decide({ enabled: false })).toBe("none");
    expect(decide({ platform: "linux" })).toBe("none");
    expect(decide({ returnedToForeground: true })).toBe("none");
  });

  it("defaults on, persists each choice and tolerates unavailable storage", () => {
    const map = new Map<string, string>();
    const storage = {
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => { map.set(key, value); },
    };
    expect(readWatchdogEnabled(storage)).toBe(true);
    expect(writeWatchdogEnabled(false, storage)).toBe(true);
    expect(readWatchdogEnabled(storage)).toBe(false);
    expect(writeWatchdogEnabled(true, storage)).toBe(true);
    expect(readWatchdogEnabled(storage)).toBe(true);
    const fail = () => { throw new Error("storage unavailable"); };
    expect(readWatchdogEnabled({ getItem: fail })).toBe(true);
    expect(writeWatchdogEnabled(false, { setItem: fail })).toBe(false);
  });
});
