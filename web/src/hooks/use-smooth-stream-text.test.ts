// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  computeRevealStep,
  snapRevealBoundary,
  useSmoothStreamingText,
} from "./use-smooth-stream-text";

interface RafController {
  step: (dtMs: number) => void;
  drainAll: (dtMs?: number, maxFrames?: number) => number;
  pendingCount: () => number;
}

function installManualRaf(): RafController {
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

  const step = (dtMs: number) => {
    now += dtMs;
    const batch = Array.from(callbacks.entries());
    callbacks.clear();
    for (const [, cb] of batch) {
      cb(now);
    }
  };

  const drainAll = (dtMs = 16.67, maxFrames = 300) => {
    let frames = 0;
    while (callbacks.size > 0 && frames < maxFrames) {
      frames += 1;
      step(dtMs);
    }
    return frames;
  };

  return {
    step,
    drainAll,
    pendingCount: () => callbacks.size,
  };
}

function stubReducedMotion(matches: boolean): void {
  vi.stubGlobal(
    "matchMedia",
    vi.fn().mockImplementation((query: string) => ({
      matches: query === "(prefers-reduced-motion: reduce)" ? matches : false,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  );
}

function setDocumentHidden(hidden: boolean): void {
  Object.defineProperty(document, "hidden", {
    configurable: true,
    get: () => hidden,
  });
}

function hasLoneSurrogate(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      i += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

afterEach(() => {
  cleanup();
  setDocumentHidden(false);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("useSmoothStreamingText", () => {
  it("drains a large burst smoothly across multiple rAF frames instead of jumping in 1 frame", () => {
    const raf = installManualRaf();
    stubReducedMotion(false);

    const { result, rerender } = renderHook(
      ({ text, streaming, resetKey }: { text: string; streaming: boolean; resetKey?: string }) =>
        useSmoothStreamingText(text, streaming, resetKey),
      { initialProps: { text: "", streaming: true } },
    );
    expect(result.current).toBe("");

    const burst =
      "这是一段来自上游模型的突发大块中文输出内容，用于验证平滑吐字引擎能否在多帧内连续释放，而不是在单帧内整块弹出造成视觉顿挫感。";
    rerender({ text: burst, streaming: true });

    // Frame 0 right after burst arrival holds at previous cursor until rAF advances.
    expect(result.current).toBe("");
    expect(raf.pendingCount()).toBe(1);

    const snapshots: number[] = [];
    let frames = 0;
    while (raf.pendingCount() > 0 && frames < 100) {
      frames += 1;
      act(() => {
        raf.step(16.67);
      });
      snapshots.push(result.current.length);
    }

    expect(frames).toBeGreaterThanOrEqual(4);
    expect(snapshots[0]!).toBeGreaterThan(0);
    expect(snapshots[0]!).toBeLessThan(burst.length);
    // Strictly monotonic non-decreasing progression.
    for (let i = 1; i < snapshots.length; i += 1) {
      expect(snapshots[i]!).toBeGreaterThanOrEqual(snapshots[i - 1]!);
    }
    expect(result.current).toBe(burst);
  });

  it("stays smooth and frame-rate consistent across both 60Hz and 120Hz", () => {
    const burst = "字".repeat(120);

    const runAtRefresh = (dtMs: number) => {
      const raf = installManualRaf();
      stubReducedMotion(false);
      const { result, rerender, unmount } = renderHook(
        ({ text, streaming }: { text: string; streaming: boolean }) =>
          useSmoothStreamingText(text, streaming),
        { initialProps: { text: "", streaming: true } },
      );
      rerender({ text: burst, streaming: true });

      let elapsedMs = 0;
      let frames = 0;
      while (raf.pendingCount() > 0 && frames < 300) {
        frames += 1;
        elapsedMs += dtMs;
        act(() => {
          raf.step(dtMs);
        });
      }
      const finalLen = result.current.length;
      unmount();
      return { frames, elapsedMs, finalLen };
    };

    const at60 = runAtRefresh(16.67);
    const at120 = runAtRefresh(8.33);

    expect(at60.finalLen).toBe(burst.length);
    expect(at120.finalLen).toBe(burst.length);
    // 120Hz renders roughly 2x as many frames over a comparable wall-clock duration.
    expect(at120.frames).toBeGreaterThan(at60.frames);
    expect(Math.abs(at120.elapsedMs - at60.elapsedMs)).toBeLessThan(120);
  });

  it("accelerates catch-up when backlog exceeds the 400-char threshold", () => {
    const normal = computeRevealStep(180, 16.67, 180, 0);
    const large = computeRevealStep(900, 16.67, 180, 0);
    expect(large.step).toBeGreaterThan(normal.step * 4);
  });

  it("snaps instantaneously with 0ms tail latency when streaming becomes false", () => {
    const raf = installManualRaf();
    stubReducedMotion(false);

    const { result, rerender } = renderHook(
      ({ text, streaming }: { text: string; streaming: boolean }) =>
        useSmoothStreamingText(text, streaming),
      { initialProps: { text: "", streaming: true } },
    );
    const full = "完整的最终回复内容，在 message.complete 到达时必须零延迟全部展示。";
    rerender({ text: full, streaming: true });

    act(() => {
      raf.step(16.67);
    });
    expect(result.current.length).toBeLessThan(full.length);

    // Flip streaming to false -> must snap synchronously on the same render.
    rerender({ text: full, streaming: false });
    expect(result.current).toBe(full);
    expect(raf.pendingCount()).toBe(0);
  });

  it("snaps immediately under prefers-reduced-motion: reduce", () => {
    const raf = installManualRaf();
    stubReducedMotion(true);

    const { result, rerender } = renderHook(
      ({ text, streaming }: { text: string; streaming: boolean }) =>
        useSmoothStreamingText(text, streaming),
      { initialProps: { text: "初始", streaming: true } },
    );
    const next = "初始，随后开启减少动态效果模式时必须立即对齐完整文本。";
    rerender({ text: next, streaming: true });

    expect(result.current).toBe(next);
    expect(raf.pendingCount()).toBe(0);
  });

  it("snaps immediately when document is hidden or transitions to hidden mid-drain", () => {
    const raf = installManualRaf();
    stubReducedMotion(false);

    const { result, rerender } = renderHook(
      ({ text, streaming }: { text: string; streaming: boolean }) =>
        useSmoothStreamingText(text, streaming),
      { initialProps: { text: "", streaming: true } },
    );
    const full = "切到后台或收进托盘时不应继续排队动画，应立即对齐到最新正文。";
    rerender({ text: full, streaming: true });

    act(() => {
      raf.step(16.67);
    });
    expect(result.current.length).toBeLessThan(full.length);

    setDocumentHidden(true);
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(result.current).toBe(full);
    expect(raf.pendingCount()).toBe(0);
  });

  it("snaps immediately on non-prefix text replacement or resetKey change", () => {
    const raf = installManualRaf();
    stubReducedMotion(false);

    const { result, rerender } = renderHook(
      ({ text, streaming, resetKey }: { text: string; streaming: boolean; resetKey?: string }) =>
        useSmoothStreamingText(text, streaming, resetKey),
      { initialProps: { text: "开头", streaming: true, resetKey: "msg-1" } },
    );
    rerender({
      text: "开头加上一段很长的流式增量正文用于制造积压缓冲",
      streaming: true,
      resetKey: "msg-1",
    });
    expect(result.current).toBe("开头");

    // Non-prefix reconcile (e.g. message.interim rewrite) snaps immediately.
    const replaced = "服务端校正后的全新正文内容";
    rerender({ text: replaced, streaming: true, resetKey: "msg-1" });
    expect(result.current).toBe(replaced);
    expect(raf.pendingCount()).toBe(0);

    // Changing resetKey also snaps immediately to the new message's text.
    rerender({ text: `${replaced}继续追加很多字制造新的积压`, streaming: true, resetKey: "msg-1" });
    rerender({ text: "下一条消息的全新文本", streaming: true, resetKey: "msg-2" });
    expect(result.current).toBe("下一条消息的全新文本");
  });

  it("never splits UTF-16 surrogate pairs or ZWJ emoji clusters across intermediate frames", () => {
    const text = "你好👨‍👩‍👧‍👦世界👩‍💻测试🏳️‍🌈完成👍🏽结束";
    let cursor = 0;
    const steps: string[] = [];
    while (cursor < text.length) {
      const next = snapRevealBoundary(text, cursor, cursor + 1);
      expect(next).toBeGreaterThan(cursor);
      const slice = text.slice(0, next);
      expect(hasLoneSurrogate(slice)).toBe(false);
      // Never end on a bare ZWJ (U+200D) or variation selector (U+FE0F).
      expect(slice.endsWith("\u200d")).toBe(false);
      expect(slice.endsWith("\ufe0f")).toBe(false);
      steps.push(slice);
      cursor = next;
    }
    expect(steps.at(-1)).toBe(text);
  });

  it("keeps short Markdown constructs atomic to prevent half-delimiter flicker", () => {
    // 1. Code fence header line snapped past newline.
    const fenceText = "说明：\n```typescript\nconst x = 1;\n```";
    const fenceSnap = snapRevealBoundary(fenceText, 4, 9); // lands inside "```ty"
    expect(fenceText.slice(0, fenceSnap)).toBe("说明：\n```typescript\n");

    // 2. Table separator line snapped past newline.
    const tableText = "| A | B |\n| --- | --- |\n| 1 | 2 |";
    const tableSnap = snapRevealBoundary(tableText, 10, 14); // lands inside "| ---"
    expect(tableText.slice(0, tableSnap)).toBe("| A | B |\n| --- | --- |\n");

    // 3. Short link revealed atomically.
    const linkText = "查看 [官方文档](https://example.com/docs) 获取详情";
    const linkSnap = snapRevealBoundary(linkText, 3, 12); // lands inside "[官方文档](ht"
    expect(linkText.slice(0, linkSnap)).toBe("查看 [官方文档](https://example.com/docs)");

    // 4. Bold delimiter run not split between the two `*`.
    const boldText = "这是**加粗**文本";
    const boldSnap = snapRevealBoundary(boldText, 0, 3); // lands after first `*`
    expect(boldText.slice(0, boldSnap)).toBe("这是**");

    // 5. Inline math `\(...\)` revealed atomically when closed nearby.
    const mathText = "公式 \\(x_1 + x_2\\) 成立";
    const mathSnap = snapRevealBoundary(mathText, 3, 7); // lands inside "\(x_"
    expect(mathText.slice(0, mathSnap)).toBe("公式 \\(x_1 + x_2\\)");
  });
});
