// All memory values are bytes. The host supplies elapsed durations in milliseconds
// and handles IPC, so focus and activity events can run the same check as a timer.
const GiB = 1024 ** 3;
const minute = 60_000;
const preference = "hermes.memory-watchdog.enabled";

export interface MemorySample {
  platform: "macos" | "windows" | "linux" | "other";
  enabled: boolean;
  now: number;
  ram: number;
  footprint: number;
  awayMs: number;
  idleMs: number;
  /** Set on a focus event, even if the last input timestamp hasn't caught up. */
  returnedToForeground?: boolean;
  /** Keep true while the native Low request is waiting for its own measurement. */
  lowPending?: boolean;
  streaming: boolean;
  runningTasks: boolean;
  unsavedDraft: boolean;
  dialogOpen: boolean;
  recording: boolean;
}

export interface WatchdogState {
  low: boolean;
  lastReleaseAt: number | null;
  lastAfter: number;
}

export type MemoryAction = "none" | "swap" | { command: "set_low_memory_target"; low: boolean };

export function memoryBudget(ram: number): number {
  return Math.min(1.5 * GiB, Math.max(GiB, Math.floor(ram / 10)));
}

export function isIdleForRelease({ awayMs, idleMs }: Pick<MemorySample, "awayMs" | "idleMs">): boolean {
  return (Number.isFinite(awayMs) && awayMs >= 5 * minute)
    || (Number.isFinite(idleMs) && idleMs >= 20 * minute);
}

export function decideMemoryAction(sample: MemorySample, state: WatchdogState): MemoryAction {
  const { platform, now, footprint, ram } = sample;
  const blocked = sample.streaming || sample.runningTasks || sample.unsavedDraft
    || sample.dialogOpen || sample.recording;
  const overBudget = Number.isFinite(ram) && ram > 0
    && Number.isFinite(footprint) && footprint > memoryBudget(ram);
  const idle = sample.enabled && !blocked && isIdleForRelease(sample) && !sample.returnedToForeground;

  // The budget gates entry. Once Low takes effect, keep it for this idle spell:
  // crossing below the line is the intended outcome of reclaiming memory.
  // A pending transition can still be cancelled before it takes effect.
  if (platform === "windows" && (state.low || sample.lowPending)) {
    return idle && (state.low || overBudget) ? "none" : { command: "set_low_memory_target", low: false };
  }
  if (!idle || !overBudget || !Number.isFinite(now) || !(footprint > state.lastAfter * 1.5)) return "none";
  if (state.lastReleaseAt !== null && !(now - state.lastReleaseAt >= 30 * minute)) return "none";
  if (platform === "windows") return { command: "set_low_memory_target", low: true };
  return platform === "macos" ? "swap" : "none";
}

/** Call after successful native completion. A missing post-release sample must
 * never be replaced with the much larger pre-release measurement. */
export function recordMemoryAction(
  state: WatchdogState,
  action: MemoryAction,
  now: number,
  after = 0,
): WatchdogState {
  if (action === "none") return state;
  if (action !== "swap" && !action.low) return { ...state, low: false };
  return {
    low: action !== "swap",
    lastReleaseAt: Number.isFinite(now) ? now : state.lastReleaseAt,
    lastAfter: Number.isFinite(after) && after > 0 ? after : state.lastAfter,
  };
}

export function readWatchdogEnabled(storage?: Pick<Storage, "getItem">): boolean {
  try {
    return (storage ?? globalThis.localStorage).getItem(preference) !== "false";
  } catch {
    return true;
  }
}

export function writeWatchdogEnabled(enabled: boolean, storage?: Pick<Storage, "setItem">): boolean {
  try {
    (storage ?? globalThis.localStorage).setItem(preference, String(enabled));
    return true;
  } catch {
    return false;
  }
}
