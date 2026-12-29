// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ESC_DISCARD_WINDOW_MS, useEscDiscard } from "./use-esc-discard";

function makeEscEvent(overrides: {
  key?: string;
  isComposing?: boolean;
  keyCode?: number;
} = {}) {
  const preventDefault = vi.fn();
  const key = overrides.key ?? "Escape";
  const isComposing = overrides.isComposing ?? false;
  const keyCode = overrides.keyCode ?? (key === "Escape" ? 27 : 0);
  return {
    key,
    keyCode,
    isComposing,
    nativeEvent: { isComposing, keyCode },
    preventDefault,
  };
}

describe("useEscDiscard", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("uses a 2.5s double-Esc confirmation window", () => {
    expect(ESC_DISCARD_WINDOW_MS).toBe(2500);
  });

  it("discards immediately on first Esc when there are no unsaved edits", () => {
    const onDiscard = vi.fn();
    const { result } = renderHook(() =>
      useEscDiscard({ isDirty: false, onDiscard }),
    );

    const event = makeEscEvent();
    act(() => {
      result.current.handleEscapeKeyDown(event);
    });

    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    expect(onDiscard).toHaveBeenCalledTimes(1);
    expect(result.current.armed).toBe(false);
    expect(result.current.hintText).toBeNull();
  });

  it("requires a second Esc within 2.5s when dirty, and resets after timeout", () => {
    const onDiscard = vi.fn();
    const { result } = renderHook(() =>
      useEscDiscard({ isDirty: true, onDiscard }),
    );

    // 1st Esc arms inline warning without discarding
    const first = makeEscEvent();
    act(() => {
      result.current.handleEscapeKeyDown(first);
    });
    expect(first.preventDefault).toHaveBeenCalledTimes(1);
    expect(onDiscard).not.toHaveBeenCalled();
    expect(result.current.armed).toBe(true);
    expect(result.current.hintText).toBe("再次按 Esc 放弃修改");

    // Timeout elapses (>2.5s) -> disarms automatically
    act(() => {
      vi.advanceTimersByTime(ESC_DISCARD_WINDOW_MS);
    });
    expect(result.current.armed).toBe(false);
    expect(result.current.hintText).toBeNull();

    // Esc after timeout re-arms instead of discarding
    act(() => {
      result.current.handleEscapeKeyDown(makeEscEvent());
    });
    expect(onDiscard).not.toHaveBeenCalled();
    expect(result.current.armed).toBe(true);

    // 2nd Esc within 2.5s discards cleanly
    act(() => {
      vi.advanceTimersByTime(1200);
    });
    act(() => {
      result.current.handleEscapeKeyDown(makeEscEvent());
    });
    expect(onDiscard).toHaveBeenCalledTimes(1);
    expect(result.current.armed).toBe(false);
  });

  it("ignores IME composition Escape events (isComposing or keyCode === 229)", () => {
    const onDiscard = vi.fn();
    const { result } = renderHook(() =>
      useEscDiscard({ isDirty: true, onDiscard }),
    );

    const ime1 = makeEscEvent({ isComposing: true });
    const ime2 = makeEscEvent({ keyCode: 229 });

    act(() => {
      result.current.handleEscapeKeyDown(ime1);
      result.current.handleEscapeKeyDown(ime2);
    });

    expect(ime1.preventDefault).not.toHaveBeenCalled();
    expect(ime2.preventDefault).not.toHaveBeenCalled();
    expect(result.current.armed).toBe(false);
    expect(onDiscard).not.toHaveBeenCalled();
  });

  it("also ignores IME Esc when clean and disarms when reset() is called", () => {
    const onDiscard = vi.fn();
    const { result, rerender } = renderHook(
      ({ isDirty }) => useEscDiscard({ isDirty, onDiscard }),
      { initialProps: { isDirty: false } },
    );

    act(() => {
      result.current.handleEscapeKeyDown(makeEscEvent({ keyCode: 229 }));
    });
    expect(onDiscard).not.toHaveBeenCalled();

    rerender({ isDirty: true });
    act(() => {
      result.current.handleEscapeKeyDown(makeEscEvent());
    });
    expect(result.current.armed).toBe(true);

    act(() => {
      result.current.reset();
    });
    expect(result.current.armed).toBe(false);
  });
});


describe("useEscDiscard R2 key-repeat & propagation guard (P1-7)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("swallows held-key Esc repeats (repeat=true) without confirming discard and stops propagation", () => {
    const onDiscard = vi.fn();
    const { result } = renderHook(() => useEscDiscard({ isDirty: true, onDiscard }));

    const stopPropagation1 = vi.fn();
    const first = { ...makeEscEvent(), repeat: false, stopPropagation: stopPropagation1 };
    act(() => {
      result.current.handleEscapeKeyDown(first);
    });
    expect(result.current.armed).toBe(true);
    expect(stopPropagation1).toHaveBeenCalledTimes(1);
    expect(onDiscard).not.toHaveBeenCalled();

    const stopPropagationRepeat = vi.fn();
    const repeated = { ...makeEscEvent(), repeat: true, stopPropagation: stopPropagationRepeat };
    act(() => {
      result.current.handleEscapeKeyDown(repeated);
    });
    expect(repeated.preventDefault).toHaveBeenCalledTimes(1);
    expect(stopPropagationRepeat).toHaveBeenCalledTimes(1);
    expect(onDiscard).not.toHaveBeenCalled();
    expect(result.current.armed).toBe(true);
  });
});
