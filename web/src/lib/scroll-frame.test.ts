// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { observeScrollFrames, requestWheelFrame } from "./scroll-frame";

describe("scroll frame observers", () => {
  const frames = new Map<number, FrameRequestCallback>();
  const observers: ReturnType<typeof observeScrollFrames>[] = [];

  function observe(measure: Parameters<typeof observeScrollFrames>[0]) {
    const handle = observeScrollFrames(measure);
    observers.push(handle);
    return handle;
  }

  function flush() {
    expect(frames.size).toBe(1);
    const [id, callback] = [...frames][0];
    frames.delete(id);
    callback(16);
  }

  beforeEach(() => {
    let nextId = 0;
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      frames.set(++nextId, cb);
      return nextId;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
  });

  afterEach(() => {
    for (const observer of observers.splice(0)) observer.disconnect();
    frames.clear();
    vi.unstubAllGlobals();
  });

  it("keeps separate subscriptions and cancellation for the same callback", () => {
    const read = vi.fn(() => undefined);
    const a = observe(read);
    const b = observe(read);
    a.request();
    b.request();
    a.disconnect();
    a.request();
    flush();
    expect(read).toHaveBeenCalledExactlyOnceWith(undefined, true);
    b.request();
    b.disconnect();
    expect(frames.size).toBe(0);
  });

  it("defers observers added or requested during a read until the next frame", () => {
    const added = vi.fn(() => undefined);
    const existing = vi.fn(() => undefined);
    const first = observe(() => {
      observe(added).request();
      second.request();
      return undefined;
    });
    const second = observe(existing);
    first.request();
    flush();
    expect(added).not.toHaveBeenCalled();
    expect(existing).not.toHaveBeenCalled();
    flush();
    expect(added).toHaveBeenCalledExactlyOnceWith(undefined, true);
    expect(existing).toHaveBeenCalledExactlyOnceWith(undefined, true);
    expect(frames.size).toBe(0);
  });

  it("reports read and write errors without dropping the wheel or other observers", async () => {
    const report = vi.fn();
    vi.stubGlobal("reportError", report);
    const readError = new Error("read");
    const writeError = new Error("write");
    observe(() => { throw readError; });
    observe(() => () => { throw writeError; });
    const apply = vi.fn();
    const paint = vi.fn();
    const measure = vi.fn(() => paint);
    observe(measure);
    requestWheelFrame(() => ({ el: document.body, top: 50, apply }));
    flush();
    await Promise.resolve();
    expect(measure).toHaveBeenCalledBefore(apply);
    expect(apply).toHaveBeenCalledBefore(paint);
    expect(paint).toHaveBeenCalledTimes(1);
    expect(report.mock.calls).toEqual([[readError], [writeError]]);
  });

  it("does not commit a write after another reader disconnects its owner", () => {
    const paint = vi.fn();
    const owner = observe(() => paint);
    const other = observe(() => {
      owner.disconnect();
      return undefined;
    });
    owner.request();
    other.request();
    flush();
    expect(paint).not.toHaveBeenCalled();
  });
});
