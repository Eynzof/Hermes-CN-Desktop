// @vitest-environment jsdom
import { createElement, startTransition, Suspense } from "react";
import { act, cleanup, render, renderHook } from "@testing-library/react";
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
    for (let i = 1; i < snapshots.length; i += 1) {
      expect(snapshots[i]!).toBeGreaterThanOrEqual(snapshots[i - 1]!);
    }
    expect(result.current).toBe(burst);
  });

  it("reveals a grapheme-safe prefix immediately on initial mount with a 150-char first burst and drains smoothly, while snapping >600-char history switches (P1-3)", () => {
    const raf = installManualRaf();
    stubReducedMotion(false);

    const firstBurst = "首块突发中文回复内容测试序列".repeat(12); // 168 chars
    const { result, unmount } = renderHook(
      ({ text, streaming }: { text: string; streaming: boolean }) =>
        useSmoothStreamingText(text, streaming),
      { initialProps: { text: firstBurst, streaming: true } },
    );

    // Frame 0 shows a non-empty grapheme-safe prefix (0ms TTFT) rather than dumping all 168 chars in 1 frame.
    expect(result.current.length).toBeGreaterThan(0);
    expect(result.current.length).toBeLessThan(firstBurst.length);
    expect(raf.pendingCount()).toBe(1);

    let frames = 0;
    while (raf.pendingCount() > 0 && frames < 100) {
      frames += 1;
      act(() => {
        raf.step(16.67);
      });
    }
    expect(frames).toBeGreaterThanOrEqual(4);
    expect(result.current).toBe(firstBurst);
    unmount();

    // Switching into an already-long (>600 chars) active stream snaps immediately without replaying history.
    const longExisting = "已经输出很久的历史流式正文内容".repeat(45); // 675 chars
    const longHook = renderHook(
      ({ text, streaming }: { text: string; streaming: boolean }) =>
        useSmoothStreamingText(text, streaming),
      { initialProps: { text: longExisting, streaming: true } },
    );
    expect(longHook.result.current).toBe(longExisting);
    expect(raf.pendingCount()).toBe(0);
    longHook.unmount();

    // Completed history message of 150 chars snaps immediately with 0ms delay.
    const completedHook = renderHook(
      ({ text, streaming }: { text: string; streaming: boolean }) =>
        useSmoothStreamingText(text, streaming),
      { initialProps: { text: firstBurst, streaming: false } },
    );
    expect(completedHook.result.current).toBe(firstBurst);
    expect(raf.pendingCount()).toBe(0);
  });

  it("never stalls the committed rAF cursor when a concurrent startTransition render suspends and is discarded (P1-1)", () => {
    const raf = installManualRaf();
    stubReducedMotion(false);

    const neverResolving = new Promise<void>(() => {});
    const burst = "并发过渡渲染丢弃场景回归测试文本，确保已提交的流式吐字游标不会被未提交的短文本过渡渲染覆盖而永久卡住。".repeat(3);

    function ConcurrentHarness({
      text,
      suspendAfterHook,
    }: {
      text: string;
      suspendAfterHook: boolean;
    }) {
      const revealed = useSmoothStreamingText(text, true, "msg-concurrent");
      if (suspendAfterHook) {
        throw neverResolving;
      }
      return createElement("div", { "data-testid": "out" }, revealed);
    }

    const { getByTestId, rerender } = render(
      createElement(
        Suspense,
        { fallback: createElement("div", null, "loading") },
        createElement(ConcurrentHarness, { text: burst, suspendAfterHook: false }),
      ),
    );

    // Step 1 frame so cursor advances partway into the 150-char burst.
    act(() => {
      raf.step(16.67);
    });
    const partialLen = getByTestId("out").textContent!.length;
    expect(partialLen).toBeGreaterThan(0);
    expect(partialLen).toBeLessThan(burst.length);
    expect(raf.pendingCount()).toBe(1);

    // Trigger a low-priority concurrent transition with shorter text that suspends
    // right after useSmoothStreamingText executes (never commits).
    act(() => {
      startTransition(() => {
        rerender(
          createElement(
            Suspense,
            { fallback: createElement("div", null, "loading") },
            createElement(ConcurrentHarness, { text: "short", suspendAfterHook: true }),
          ),
        );
      });
    });

    // The committed tree must keep draining all the way to burst.length instead of stalling.
    let frames = 0;
    while (raf.pendingCount() > 0 && frames < 150) {
      frames += 1;
      act(() => {
        raf.step(16.67);
      });
    }
    expect(getByTestId("out").textContent).toBe(burst);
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

    const replaced = "服务端校正后的全新正文内容";
    rerender({ text: replaced, streaming: true, resetKey: "msg-1" });
    expect(result.current).toBe(replaced);
    expect(raf.pendingCount()).toBe(0);

    rerender({ text: `${replaced}继续追加很多字制造新的积压`, streaming: true, resetKey: "msg-1" });
    rerender({ text: "下一条消息的全新文本", streaming: true, resetKey: "msg-2" });
    expect(result.current).toBe("下一条消息的全新文本");
  });

  it("never splits UTF-16 surrogate pairs, Regional Indicator flag runs, or long ZWJ clusters (P1-5)", () => {
    const mixed = "你好👨‍👩‍👧‍👦世界👩‍💻测试🏳️‍🌈完成👍🏽结束";
    let cursor = 0;
    while (cursor < mixed.length) {
      const next = snapRevealBoundary(mixed, cursor, cursor + 1);
      expect(next).toBeGreaterThan(cursor);
      const slice = mixed.slice(0, next);
      expect(hasLoneSurrogate(slice)).toBe(false);
      expect(slice.endsWith("\u200d")).toBe(false);
      expect(slice.endsWith("\ufe0f")).toBe(false);
      cursor = next;
    }

    // Repeated Regional Indicator flags: exact pair parity must hold at offsets 18, 38, etc.
    const flags = "🇨🇳".repeat(50);
    for (const rawTarget of [1, 2, 17, 18, 19, 37, 38, 39, 98, 198]) {
      const snapped = snapRevealBoundary(flags, Math.max(0, rawTarget - 6), rawTarget);
      expect(snapped % 4).toBe(0);
      expect(flags.slice(0, snapped)).toBe("🇨🇳".repeat(snapped / 4));
    }

    // Long ZWJ grapheme chain (`"\u{1F469}\u200d".repeat(60) + "💻!"` = 183 UTF-16 code units).
    // Every single candidate offset 1..182 must snap cleanly to 182 (0 torn ZWJ/surrogate cuts).
    const longZwj60 = `${"\u{1F469}\u200d".repeat(60)}💻!`;
    expect(longZwj60.length).toBe(183);
    for (let target = 1; target <= 182; target += 1) {
      const snapped = snapRevealBoundary(longZwj60, 0, target);
      expect(snapped).toBe(182);
      const slice = longZwj60.slice(0, snapped);
      expect(hasLoneSurrogate(slice)).toBe(false);
      expect(slice.endsWith("\u200d")).toBe(false);
    }
    expect(snapRevealBoundary(longZwj60, 182, 183)).toBe(183);

    // Mounting directly with the 183-unit ZWJ burst must also keep the full cluster intact on frame 0.
    const raf = installManualRaf();
    stubReducedMotion(false);
    const { result } = renderHook(() => useSmoothStreamingText(longZwj60, true));
    expect(result.current).toBe(`${"\u{1F469}\u200d".repeat(60)}💻`);
    expect(hasLoneSurrogate(result.current)).toBe(false);
    expect(result.current.endsWith("\u200d")).toBe(false);
    act(() => {
      raf.step(16.67);
    });
    expect(result.current).toBe(longZwj60);
  });

  it("keeps short Markdown constructs atomic including nested and escaped link parentheses (P2-2)", () => {
    // 1. Code fence header line snapped past newline.
    const fenceText = "说明：\n```typescript\nconst x = 1;\n```";
    const fenceSnap = snapRevealBoundary(fenceText, 4, 9);
    expect(fenceText.slice(0, fenceSnap)).toBe("说明：\n```typescript\n");

    // 2. Table separator line snapped past newline.
    const tableText = "| A | B |\n| --- | --- |\n| 1 | 2 |";
    const tableSnap = snapRevealBoundary(tableText, 10, 14);
    expect(tableText.slice(0, tableSnap)).toBe("| A | B |\n| --- | --- |\n");

    // 3. Short link revealed atomically.
    const linkText = "查看 [官方文档](https://example.com/docs) 获取详情";
    const linkSnap = snapRevealBoundary(linkText, 3, 12);
    expect(linkText.slice(0, linkSnap)).toBe("查看 [官方文档](https://example.com/docs)");

    // 3b. Nested parentheses in link destination (`[t](a(b)c)`) must NOT stop at first `)`.
    const nestedParenLink = "See [t](a(b)c) next";
    const nestedSnap = snapRevealBoundary(nestedParenLink, 3, 10);
    expect(nestedParenLink.slice(0, nestedSnap)).toBe("See [t](a(b)c)");

    // 3c. Escaped parentheses (`[t](a\)b)`) and angle-bracketed destinations (`[t](<a)b>)`).
    const escapedParenLink = "See [t](a\\)b) next";
    expect(escapedParenLink.slice(0, snapRevealBoundary(escapedParenLink, 3, 10))).toBe(
      "See [t](a\\)b)",
    );
    const angleLink = "See [t](<a)b>) next";
    expect(angleLink.slice(0, snapRevealBoundary(angleLink, 3, 10))).toBe("See [t](<a)b>)");

    // 4. Bold delimiter run not split between the two `*`.
    const boldText = "这是**加粗**文本";
    const boldSnap = snapRevealBoundary(boldText, 0, 3);
    expect(boldText.slice(0, boldSnap)).toBe("这是**");

    // 5. Inline math `\(...\)` revealed atomically when closed nearby.
    const mathText = "公式 \\(x_1 + x_2\\) 成立";
    const mathSnap = snapRevealBoundary(mathText, 3, 7);
    expect(mathText.slice(0, mathSnap)).toBe("公式 \\(x_1 + x_2\\)");
  });
});
