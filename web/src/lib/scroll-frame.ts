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

let frame: number | null = null;
let wheel: WheelStep | undefined;
const pending = new Set<Measure>();
const wheelObservers = new Set<Measure>();

function flush(timestamp: number) {
  frame = null;
  const step = wheel;
  wheel = undefined;
  const move = step?.(timestamp);

  const writes: Array<() => void> = [];
  for (const read of wheelObservers) {
    const requested = pending.delete(read);
    if (!move && !requested) continue;
    const write = read(move, requested);
    if (write) writes.push(write);
  }
  move?.apply();
  for (const write of writes) write();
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
  wheelObservers.add(measure);
  return {
    request() {
      if (!wheelObservers.has(measure)) return;
      pending.add(measure);
      schedule();
    },
    disconnect() {
      wheelObservers.delete(measure);
      pending.delete(measure);
      cancelIfIdle();
    },
  };
}
