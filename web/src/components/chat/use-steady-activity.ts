import { useEffect, useRef, useState } from "react";
import { prefersReducedMotion } from "@/lib/monoid-move-motion";

/** Minimum dwell beat (ms) before another step replaces the currently shown step. */
export const STEADY_DWELL_MS = 600;

/** Candidate stability window (ms) a routine step must survive before replacing the current step. */
export const STEADY_CANDIDATE_MS = 220;

const MAX_IMPORTANT_QUEUE = 4;

export interface SteadyActivityInput {
  /** Stable identifier for this step (e.g. tool_id). */
  key: string;
  /** Primary summary label for this step. */
  label: string;
  /** Optional cleaned context/target snippet. */
  meta?: string;
  /** Important calls (edits/writes/patches, subagent spawns, background jobs) always get a full dwell beat. */
  important: boolean;
}

export interface SteadyActivityState {
  shown: SteadyActivityInput;
  shownAt: number;
  pendingKey: string | null;
  pendingAt: number;
  importantQueue: Array<{ item: SteadyActivityInput; since: number }>;
}

export interface SteadyStepOptions {
  dwellMs?: number;
  candidateMs?: number;
  reducedMotion?: boolean;
}

export interface SteadyStepResult {
  state: SteadyActivityState;
  /** Timestamp (ms) when `stepSteadyActivity` should be evaluated again, or `null` if settled. */
  nextCheckAt: number | null;
}

function sameDisplayedStep(a: SteadyActivityInput, b: SteadyActivityInput): boolean {
  return a.key === b.key || (a.label === b.label && a.meta === b.meta);
}

export function createSteadyActivityState(
  initial: SteadyActivityInput,
  now: number,
): SteadyActivityState {
  return {
    shown: initial,
    shownAt: now,
    pendingKey: null,
    pendingAt: 0,
    importantQueue: [],
  };
}

/**
 * Pure Monoid `steady_step` state machine:
 * - Routine steps (reads/searches) must survive `candidateMs` and wait until the current
 *   step has been visible for `dwellMs` before taking over (preventing rapid flashing).
 * - Important steps (edits/writes/patches, subagent spawns, background jobs) are queued
 *   so they ALWAYS appear for a full `dwellMs` beat even if they complete or are superseded quickly.
 */
export function stepSteadyActivity(
  prev: SteadyActivityState,
  said: SteadyActivityInput,
  now: number,
  options: SteadyStepOptions = {},
): SteadyStepResult {
  const dwellMs = options.dwellMs ?? STEADY_DWELL_MS;
  const candidateMs = options.candidateMs ?? STEADY_CANDIDATE_MS;
  const reducedMotion = options.reducedMotion ?? false;

  let shown = prev.shown;
  let shownAt = prev.shownAt;
  let pendingKey = prev.pendingKey;
  let pendingAt = prev.pendingAt;
  const importantQueue = prev.importantQueue.slice();

  // Record an incoming important step if it is not already shown or queued.
  if (said.important && !sameDisplayedStep(said, shown)) {
    const existingIdx = importantQueue.findIndex((entry) => entry.item.key === said.key);
    if (existingIdx >= 0) {
      importantQueue[existingIdx] = {
        item: said,
        since: importantQueue[existingIdx]!.since,
      };
    } else {
      importantQueue.push({ item: said, since: now });
      if (importantQueue.length > MAX_IMPORTANT_QUEUE) {
        importantQueue.shift();
      }
    }
  }

  let nextCheckAt: number | null = null;

  if (importantQueue.length > 0) {
    const head = importantQueue[0]!;
    // An important step currently shown must finish its full dwell beat; a routine step can yield sooner.
    const requiredDwell = shown.important ? dwellMs : reducedMotion ? 0 : candidateMs;
    const readyAt = Math.max(shownAt + requiredDwell, head.since);

    if (now < readyAt) {
      nextCheckAt = readyAt;
    } else {
      shown = head.item;
      shownAt = now;
      importantQueue.shift();

      if (importantQueue.length > 0) {
        nextCheckAt = Math.max(shownAt + dwellMs, importantQueue[0]!.since);
        pendingKey = null;
      } else if (!sameDisplayedStep(said, shown)) {
        // The live stream moved past the important step while it waited; give this important
        // step its full dwell beat before transitioning to whatever is active now.
        pendingKey = said.key;
        pendingAt = now;
        nextCheckAt = Math.max(shownAt + dwellMs, now + candidateMs);
      } else {
        pendingKey = null;
      }
    }
  } else if (sameDisplayedStep(said, shown)) {
    pendingKey = null;
    if (
      said.key !== shown.key ||
      said.label !== shown.label ||
      said.meta !== shown.meta ||
      said.important !== shown.important
    ) {
      shown = said;
    }
  } else {
    if (pendingKey !== said.key) {
      pendingKey = said.key;
      pendingAt = now;
    }
    const readyAt = Math.max(shownAt + dwellMs, pendingAt + candidateMs);
    if (now < readyAt) {
      nextCheckAt = readyAt;
    } else {
      shown = said;
      shownAt = now;
      pendingKey = null;
    }
  }

  return {
    state: {
      shown,
      shownAt,
      pendingKey,
      pendingAt,
      importantQueue,
    },
    nextCheckAt,
  };
}

/**
 * React hook wrapping `stepSteadyActivity` for collapsed live tool activity rows.
 * When `active` is false (batch completed/errored), returns `input` immediately without lag.
 */
export function useSteadyActivity(
  input: SteadyActivityInput | null,
  active: boolean,
  options?: SteadyStepOptions,
): SteadyActivityInput | null {
  const dwellMs = options?.dwellMs ?? STEADY_DWELL_MS;
  const candidateMs = options?.candidateMs ?? STEADY_CANDIDATE_MS;
  const explicitReduced = options?.reducedMotion;

  const stateRef = useRef<SteadyActivityState | null>(null);
  const inputRef = useRef<SteadyActivityInput | null>(input);
  inputRef.current = input;

  const [displayed, setDisplayed] = useState<SteadyActivityInput | null>(() => input);

  useEffect(() => {
    if (!active || !input) {
      stateRef.current = null;
      setDisplayed(input);
      return;
    }

    let timer: ReturnType<typeof setTimeout> | null = null;
    const clearTimer = () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    };

    const evaluate = (now: number) => {
      clearTimer();
      const latest = inputRef.current;
      if (!latest) return;

      const reduced = explicitReduced ?? prefersReducedMotion();
      if (!stateRef.current) {
        stateRef.current = createSteadyActivityState(latest, now);
        setDisplayed(stateRef.current.shown);
        return;
      }

      const result = stepSteadyActivity(stateRef.current, latest, now, {
        dwellMs,
        candidateMs,
        reducedMotion: reduced,
      });
      stateRef.current = result.state;
      setDisplayed((prev) =>
        prev &&
        prev.key === result.state.shown.key &&
        prev.label === result.state.shown.label &&
        prev.meta === result.state.shown.meta &&
        prev.important === result.state.shown.important
          ? prev
          : result.state.shown,
      );

      if (result.nextCheckAt !== null) {
        const delay = Math.max(0, Math.ceil(result.nextCheckAt - now));
        timer = setTimeout(() => {
          evaluate(Date.now());
        }, delay);
      }
    };

    evaluate(Date.now());
    return clearTimer;
  }, [active, candidateMs, dwellMs, explicitReduced, input?.important, input?.key, input?.label, input?.meta]);

  return active ? displayed ?? input : input;
}
