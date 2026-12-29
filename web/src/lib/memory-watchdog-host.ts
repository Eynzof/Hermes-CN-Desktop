import { atom, getDefaultStore } from "jotai";
import { previewEditorDirtyAtom } from "@/stores/preview-rail";
import { activeCliDelegationCount, cliDelegationsBySessionAtom } from "@/stores/cli-delegations";
import { hasNonSerializableQueuedAttachments } from "@/stores/composer-queue";
import { activeSubagentCount, subagentsBySessionAtom } from "@/stores/subagents";
import { isDemoMode } from "@/demo/flag";
import { isAppVisible, subscribeAppVisibility } from "./app-visibility";
import { flushPageState, pageHasPendingWrites } from "./exit-flush-host";
import {
  decideMemoryAction, isIdleForRelease, readWatchdogEnabled, recordMemoryAction,
  type MemorySample, type WatchdogState,
} from "./memory-watchdog";
import { queryClient } from "./query-client";
import { detectHostOS, runtime, type WebMemory } from "./runtime";
import { isRuntimeTransitionActive, subscribeRuntimeTransition } from "./runtime-transition";
import { chatSessionSummaryMapAtom } from "./session-activity";
import { isProfileAuthorityLocked } from "./ui-store";

const SAMPLE_INTERVAL = 60_000;
const HISTORY = "hermes.memory-watchdog.release.v1";
const initial: WatchdogState = { low: false, lastReleaseAt: null, lastAfter: 0 };

type TargetRequest = "idle" | "low" | "normal" | "retry-normal" | "unsupported";

function isUnsupportedTarget(error: unknown): boolean {
  // windows-rs includes the HRESULT even when the OS message is localized.
  const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";
  const detail = `${code} ${String(error)}`;
  return /E_NOINTERFACE|E_NOTIMPL|0x8000400[12]|no such interface/i.test(detail)
    || /unsupported|not supported|unknown command|command set_low_memory_target not found/i.test(detail);
}

const streamingAtom = atom((get) => Object.values(get(chatSessionSummaryMapAtom)).some(
  (session) => session.running || session.hasRunningTool || session.pendingApprovalCount > 0,
));
const tasksAtom = atom((get) =>
  Object.values(get(subagentsBySessionAtom)).some((items) => activeSubagentCount(items) > 0)
  || Object.values(get(cliDelegationsBySessionAtom)).some((items) => activeCliDelegationCount(items) > 0),
);

function loadHistory(): { state: WatchdogState; awaitingAfter: boolean } {
  try {
    const saved = JSON.parse(localStorage.getItem(HISTORY) ?? "null");
    if (Number.isFinite(saved?.lastReleaseAt) && saved.lastReleaseAt >= 0
        && Number.isFinite(saved.lastAfter) && saved.lastAfter >= 0) {
      return {
        state: { low: false, lastReleaseAt: saved.lastReleaseAt, lastAfter: saved.lastAfter },
        awaitingAfter: saved.awaitingAfter === true,
      };
    }
  } catch {
    // A write must still succeed before any WebContent replacement.
  }
  return { state: initial, awaitingAfter: false };
}

function saveHistory({ lastReleaseAt, lastAfter }: WatchdogState, awaitingAfter: boolean): boolean {
  try {
    if (lastReleaseAt === null) localStorage.removeItem(HISTORY);
    else localStorage.setItem(HISTORY, JSON.stringify({ lastReleaseAt, lastAfter, awaitingAfter }));
    return true;
  } catch {
    return false;
  }
}

function hasEditorContent(): boolean {
  if (document.querySelector('[data-part="composer-box"] [data-kind][data-status], [data-testid="group-attachment-tray"]')) return true;
  return Array.from(document.querySelectorAll("textarea")).some((element) => element.value.length > 0)
    || Boolean(document.querySelector('[contenteditable="true"]:not(:empty)'));
}

export function installMemoryWatchdogHost(): () => void {
  const platform = detectHostOS();
  const bridge = typeof window !== "undefined" ? window.hermesDesktop : undefined;
  const target = bridge?.setLowMemoryTarget;
  const swap = bridge?.swapWebProcess;
  if (runtime.platform !== "tauri" || !bridge?.webMemoryStatus || (platform !== "macos" && platform !== "windows")
      || (platform === "macos" ? !swap : !target)) return () => {};

  const measure = bridge.webMemoryStatus;
  const hostPlatform = platform;
  const store = getDefaultStore();
  let { state, awaitingAfter } = platform === "macos" ? loadHistory() : { state: initial, awaitingAfter: false };
  let lastInput = Date.now();
  let awaySince = isAppVisible() && document.hasFocus() ? null : lastInput;
  let disposed = false;
  let sampling = false;
  let swapping = false;
  let request: TargetRequest = "idle";
  let lastMemory: WebMemory = { ram: 0, footprint: 0 };

  function idleTimes(now: number) {
    return { idleMs: now - lastInput, awayMs: awaySince === null ? 0 : now - awaySince };
  }

  function sample(returnedToForeground = false, nativeBusy = false): MemorySample {
    const now = Date.now();
    return {
      ...lastMemory, platform: hostPlatform,
      enabled: readWatchdogEnabled(), now, lowPending: request === "low", returnedToForeground,
      ...idleTimes(now),
      streaming: store.get(streamingAtom),
      // WebContent replacement skips both terminal unmount and beforeunload.
      runningTasks: nativeBusy || store.get(tasksAtom) || queryClient.isMutating() > 0
        || isRuntimeTransitionActive() || Boolean(document.querySelector(".xterm")),
      unsavedDraft: pageHasPendingWrites() || isProfileAuthorityLocked() || store.get(previewEditorDirtyAtom)
        || hasNonSerializableQueuedAttachments() || hasEditorContent(),
      dialogOpen: !!document.querySelector('[role="dialog"], [role="alertdialog"], dialog[open]'),
      recording: !!document.querySelector('[data-update-blocked="true"], [data-status="recording"]'),
    };
  }

  // Normal must reach WebView2 even while Low's independent memory probe is
  // outstanding. The native epoch cancels it and a late Low reply is ignored.
  async function normal() {
    if (isDemoMode() || !target || request === "normal" || request === "unsupported") return;
    request = "normal";
    try {
      if (await target(false)) {
        state = { ...state, low: false };
        awaitingAfter = false;
      }
    } catch (error) {
      if (isUnsupportedTarget(error)) {
        request = "unsupported";
        return;
      }
    }
    // Cancelling an unconfirmed Low is best effort. Only retry a confirmed
    // Low on the next timer tick, never on every pointer or focus event.
    request = state.low ? "retry-normal" : "idle";
  }

  async function nativeWorkActive(): Promise<boolean> {
    if (!bridge?.backgroundStatus) return false;
    try {
      const status = await bridge.backgroundStatus();
      return !!status.activeTurnsUnknown || status.activeTurns > 0 || status.activities.length > 0
        || status.sleepGuard.activeWorkLeases > 0 || status.sleepGuard.externalActiveTasks > 0;
    } catch {
      return true;
    }
  }

  async function evaluate() {
    if (isDemoMode() || disposed || sampling || request !== "idle" || swapping) return;
    if (!awaitingAfter && !state.low && !isIdleForRelease(idleTimes(Date.now()))) return;
    if (!readWatchdogEnabled() && !state.low) return;
    sampling = true;
    try {
      const memory = await measure();
      if (disposed || request !== "idle" || !memory || !(memory.footprint > 0) || !Number.isFinite(memory.footprint)) return;
      lastMemory = memory;
      if (awaitingAfter && (platform === "macos" || state.low)) {
        // Never substitute the pre-release measurement. The macOS caller is
        // already gone, so only the new page may consume this marker.
        state = { ...state, lastAfter: memory.footprint };
        awaitingAfter = platform === "macos" && !saveHistory(state, false);
        return;
      }
      const proposed = decideMemoryAction(sample(), state);
      if (proposed === "none" && !state.low) return;
      const busy = await nativeWorkActive();
      if (disposed || request !== "idle") return;
      const action = decideMemoryAction(sample(false, busy), state);
      if (action === "none") return;
      if (action === "swap" && swap) {
        await flushPageState();
        if (disposed || decideMemoryAction(sample(), state) !== "swap") return;

        // WebKit can destroy this JS context inside the IPC call. Persist
        // the cooldown and a pending baseline in one synchronous write.
        const next = recordMemoryAction(state, action, Date.now());
        if (!saveHistory(next, true)) return;
        swapping = true;
        if (await swap()) return;
        // Native remeasurement refused the operation. No release took place.
        swapping = false;
        saveHistory(state, false);
      } else if (typeof action === "object" && target) {
        if (!action.low) return await normal();
        request = "low";
        try {
          const applied = await target(true);
          if (applied && request === "low" && !disposed) {
            state = recordMemoryAction(state, action, Date.now());
            awaitingAfter = true;
          }
        } catch (error) {
          if (request !== "low") return;
          if (isUnsupportedTarget(error)) request = "unsupported";
          else await normal();
        } finally {
          if (request === "low") request = "idle";
        }
      }
    } catch {
      // Sampling, flushing or IPC failed. Never force a release on uncertain state.
      if (swapping) {
        swapping = false;
        saveHistory(state, false);
      }
    } finally {
      sampling = false;
    }
  }

  function check(returned = false) {
    if (isDemoMode() || disposed || (request !== "idle" && request !== "low")) return;
    if (state.low || request === "low") {
      const action = decideMemoryAction(sample(returned), state);
      if (typeof action === "object" && !action.low) return void normal();
    }
    void evaluate();
  }
  function focus() {
    lastInput = Date.now();
    awaySince = null;
    check(true);
  }
  function blur() {
    awaySince ??= Date.now();
    check();
  }
  function input() {
    lastInput = Date.now();
    if (awaySince !== null) awaySince = lastInput;
    if (state.low || request === "low") check(true);
  }
  const activityChanged = () => check();
  const unsubscribers = [
    subscribeAppVisibility((visible) => visible ? focus() : blur()),
    store.sub(streamingAtom, activityChanged),
    store.sub(tasksAtom, activityChanged),
    store.sub(previewEditorDirtyAtom, activityChanged),
    subscribeRuntimeTransition(activityChanged),
  ];
  const inputs = ["pointerdown", "pointermove", "wheel", "keydown", "input"];
  for (const event of inputs) window.addEventListener(event, input, { capture: true, passive: true });
  window.addEventListener("focus", focus);
  window.addEventListener("blur", blur);
  window.addEventListener("storage", activityChanged);
  const timer = window.setInterval(() => {
    if (request === "retry-normal") void normal();
    else check();
  }, SAMPLE_INTERVAL);
  check();
  return () => {
    disposed = true;
    window.clearInterval(timer);
    for (const unsubscribe of unsubscribers) unsubscribe();
    for (const event of inputs) window.removeEventListener(event, input, true);
    window.removeEventListener("focus", focus);
    window.removeEventListener("blur", blur);
    window.removeEventListener("storage", activityChanged);
    if (state.low || request === "low") void normal();
  };
}
