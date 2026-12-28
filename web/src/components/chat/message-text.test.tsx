// @vitest-environment jsdom
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MessageText } from "./message-text";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("MessageText smooth streaming integration", () => {
  it("paces streaming bursts without wrapping characters in per-char spans and snaps immediately on completion", async () => {
    let now = 1000;
    let nextId = 1;
    const callbacks = new Map<number, FrameRequestCallback>();
    vi.stubGlobal(
      "requestAnimationFrame",
      vi.fn((cb: FrameRequestCallback) => {
        const id = nextId++;
        callbacks.set(id, cb);
        return id;
      }),
    );
    vi.stubGlobal(
      "cancelAnimationFrame",
      vi.fn((id: number) => {
        callbacks.delete(id);
      }),
    );
    vi.stubGlobal(
      "matchMedia",
      vi.fn().mockReturnValue({
        matches: false,
        media: "",
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }),
    );

    const { container, rerender } = render(<MessageText text="起手。" streaming messageId="m-1" />);
    await waitFor(() => {
      expect(container.textContent).toContain("起手。");
    });

    const full =
      "起手。这是一段较长的流式中文回复内容，用来验证界面不会一次性把整个大块拍出来，而是按帧连续推进且不破坏文本选择。";
    rerender(<MessageText text={full} streaming messageId="m-1" />);
    expect(container.textContent).toBe("起手。");

    // Advance one 60Hz frame: partial progress appears with zero per-char animate spans.
    act(() => {
      now += 16.67;
      const batch = Array.from(callbacks.values());
      callbacks.clear();
      batch.forEach((cb) => cb(now));
    });
    expect(container.textContent!.length).toBeGreaterThan("起手。".length);
    expect(container.textContent!.length).toBeLessThan(full.length);
    expect(container.querySelectorAll("[data-sd-animate]").length).toBe(0);

    // Completion snaps to 100% full text immediately with 0ms tail lag.
    rerender(<MessageText text={full} streaming={false} messageId="m-1" />);
    expect(container.textContent).toBe(full);
  });
});
