// One rAF for the window's wheel spring and the UI that tracks scrolling.
// Readers see the spring's destination before any DOM writes. This avoids a
// scrollTop readback and a one-frame lag waiting for a native scroll event.
export interface WheelMove {
  el: HTMLElement;
  top: number;
  apply: () => void;
}

type WheelStep = (time: number) => WheelMove | undefined;
type Measure = (move: WheelMove | undefined, requested: boolean) => (() => void) | undefined;

interface Observer {
  measure: Measure;
}

let frame: number | null = null;
let wheel: WheelStep | undefined;
const pending = new Set<Observer>();
const wheelObservers = new Set<Observer>();

// One failing overlay must not prevent the wheel or other overlays from
// committing. Surface the original error to the host after the frame.
function runIsolated<T>(run: () => T): T | undefined {
  try {
    return run();
  } catch (error) {
    queueMicrotask(() => {
      if (typeof globalThis.reportError === "function") globalThis.reportError(error);
      else throw error;
    });
  }
}

function flush(timestamp: number) {
  frame = null;
  const step = wheel;
  wheel = undefined;

  // Snapshot requests as well as registrations. A read can request another
  // observer (or itself) for the next frame without changing this batch.
  const batch = Array.from(wheelObservers, (observer) => ({
    observer,
    requested: pending.delete(observer),
  }));
  const move = step && runIsolated(() => step(timestamp));
  const writes: Array<{ observer: Observer; write: () => void }> = [];
  for (const { observer, requested } of batch) {
    if ((!move && !requested) || !wheelObservers.has(observer)) continue;
    const write = runIsolated(() => observer.measure(move, requested));
    if (write) writes.push({ observer, write });
  }
  if (move) runIsolated(() => move.apply());
  for (const { observer, write } of writes) {
    if (wheelObservers.has(observer)) runIsolated(write);
  }
}

function schedule() {
  frame ??= window.requestAnimationFrame(flush);
}

function cancelIfIdle() {
  if (frame !== null && !wheel && !pending.size) {
    window.cancelAnimationFrame(frame);
    frame = null;
  }
}

export function requestWheelFrame(step: WheelStep) {
  wheel = step;
  schedule();
}

export function cancelWheelFrame(step: WheelStep) {
  if (wheel === step) wheel = undefined;
  cancelIfIdle();
}

/** Follow wheel writes automatically. Coalesce native scroll, pointer and
 * resize notifications into the same read/commit pair via request(). */
export function observeScrollFrames(measure: Measure) {
  const observer = { measure };
  wheelObservers.add(observer);
  return {
    request() {
      if (!wheelObservers.has(observer)) return;
      pending.add(observer);
      schedule();
    },
    disconnect() {
      wheelObservers.delete(observer);
      pending.delete(observer);
      cancelIfIdle();
    },
  };
}
