// @vitest-environment jsdom
import { StrictMode, useRef } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  __resetSendTransitionForTests,
  COMPOSER_LANDING_MAX_DURATION_MS,
  COMPOSER_LANDING_MIN_DURATION_MS,
  COMPOSER_SNAPSHOT_TTL_MS,
  USER_BUBBLE_SEND_TTL_MS,
  computeComposerFlipPlan,
  consumeComposerSendSnapshot,
  consumeRecentlySentUserMessage,
  markRecentlySentUserMessage,
  peekRecentlySentUserMessage,
  prefersReducedMotion,
  recordComposerSendSnapshot,
  useComposerSendLanding,
  useUserBubbleSendEnter,
} from "./send-transition";

function mockReducedMotion(reduced: boolean): void {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    configurable: true,
    value: vi.fn((query: string) => ({
      matches: query === "(prefers-reduced-motion: reduce)" ? reduced : false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

function ComposerLandingHarness({
  sessionId,
  toRect,
}: {
  sessionId?: string;
  toRect: { top: number; left: number; width: number; height: number };
}) {
  const ref = useRef<HTMLDivElement>(null);
  useComposerSendLanding(ref, sessionId);
  return (
    <div
      ref={(node) => {
        ref.current = node;
        if (node) {
          node.getBoundingClientRect = () => ({
            ...toRect,
            right: toRect.left + toRect.width,
            bottom: toRect.top + toRect.height,
            x: toRect.left,
            y: toRect.top,
            toJSON: () => ({}),
          });
        }
      }}
      data-testid="composer-box"
    />
  );
}

function BubbleEnterHarness({
  messageId,
  enabled = true,
}: {
  messageId: string;
  enabled?: boolean;
}) {
  const enter = useUserBubbleSendEnter(messageId, enabled);
  return (
    <div data-testid="row" data-send-entered={enter.wasRecentlySent ? "true" : undefined}>
      <div
        ref={enter.bubbleRef}
        data-testid="bubble"
        data-send-enter={enter.origin ?? undefined}
        onAnimationEnd={enter.origin ? enter.onAnimationEnd : undefined}
      >
        <span data-testid="child" />
      </div>
    </div>
  );
}

describe("send-transition", () => {
  beforeEach(() => {
    __resetSendTransitionForTests();
    document.documentElement.removeAttribute("data-reduced-motion");
    mockReducedMotion(false);
  });

  afterEach(() => {
    cleanup();
    __resetSendTransitionForTests();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  describe("composer FLIP snapshot store", () => {
    const sampleRect = { top: 320, left: 260, width: 756, height: 176 };

    it("records and consumes once when sessionId matches within 600ms TTL", () => {
      const t0 = 10_000;
      expect(recordComposerSendSnapshot("sess-1", sampleRect, t0)).toBe(true);

      // Wrong session does not steal the snapshot.
      expect(consumeComposerSendSnapshot("sess-other", t0 + 50)).toBeNull();

      const consumed = consumeComposerSendSnapshot("sess-1", t0 + COMPOSER_SNAPSHOT_TTL_MS - 1);
      expect(consumed).toEqual({
        sessionId: "sess-1",
        rect: sampleRect,
        recordedAt: t0,
      });

      // One-shot: second consume returns null.
      expect(consumeComposerSendSnapshot("sess-1", t0 + COMPOSER_SNAPSHOT_TTL_MS - 1)).toBeNull();
    });

    it("expires snapshot after 600ms TTL", () => {
      const t0 = 20_000;
      expect(recordComposerSendSnapshot("sess-expired", sampleRect, t0)).toBe(true);
      expect(consumeComposerSendSnapshot("sess-expired", t0 + COMPOSER_SNAPSHOT_TTL_MS + 1)).toBeNull();
    });

    it("rejects empty sessionId or invalid zero-size rects", () => {
      expect(recordComposerSendSnapshot("  ", sampleRect, 1000)).toBe(false);
      expect(recordComposerSendSnapshot("sess-1", { top: 0, left: 0, width: 0, height: 100 }, 1000)).toBe(false);
      expect(consumeComposerSendSnapshot("sess-1", 1005)).toBeNull();
    });

    it("degrades cleanly when prefers-reduced-motion is enabled", () => {
      mockReducedMotion(true);
      expect(prefersReducedMotion()).toBe(true);
      expect(recordComposerSendSnapshot("sess-rm", sampleRect, 1000)).toBe(false);
      expect(consumeComposerSendSnapshot("sess-rm", 1010)).toBeNull();

      // Also rejects if reduced motion toggles on between record and consume.
      mockReducedMotion(false);
      expect(recordComposerSendSnapshot("sess-rm-2", sampleRect, 2000)).toBe(true);
      mockReducedMotion(true);
      expect(consumeComposerSendSnapshot("sess-rm-2", 2050)).toBeNull();
    });
  });

  describe("computeComposerFlipPlan", () => {
    it("computes pure transform deltaY, center deltaX, subtle scaleX, and clamped duration", () => {
      const from = { top: 300, left: 262, width: 756, height: 176 };
      const to = { top: 640, left: 278, width: 724, height: 112 };
      const plan = computeComposerFlipPlan(from, to, 820);

      expect(plan).not.toBeNull();
      expect(plan!.deltaX).toBe(0);
      expect(plan!.deltaY).toBe(-340);
      expect(plan!.scaleX).toBeCloseTo(756 / 724, 3);
      expect(plan!.durationMs).toBeGreaterThanOrEqual(COMPOSER_LANDING_MIN_DURATION_MS);
      expect(plan!.durationMs).toBeLessThanOrEqual(COMPOSER_LANDING_MAX_DURATION_MS);
      expect(plan!.initialTransform).toContain("translate3d(0px, -340px, 0px)");
      expect(plan!.initialTransform).toContain("scaleX(");
    });

    it("skips FLIP when displacement and width delta are negligible", () => {
      const from = { top: 600, left: 200, width: 724, height: 112 };
      const to = { top: 602, left: 201, width: 724, height: 112 };
      expect(computeComposerFlipPlan(from, to, 800)).toBeNull();
    });

    it("clamps extreme vertical travel to viewport height and extreme scaleX within bounds", () => {
      const from = { top: -2000, left: 0, width: 1200, height: 100 };
      const to = { top: 700, left: 200, width: 600, height: 100 };
      const plan = computeComposerFlipPlan(from, to, 800);

      expect(plan).not.toBeNull();
      expect(plan!.deltaY).toBe(-800);
      expect(plan!.scaleX).toBe(1.06);
    });
  });

  describe("recently-sent user bubble marker store", () => {
    it("matches by messageId or clientMessageId within 500ms TTL and consumes once", () => {
      const t0 = 50_000;
      expect(
        markRecentlySentUserMessage("live-user-1", { origin: "home", sessionId: "s-1", clientMessageId: "cm-1" }, t0),
      ).toBe(true);

      // Pure peek does not consume.
      expect(peekRecentlySentUserMessage("live-user-1", t0 + 100)).toEqual({
        origin: "home",
        sessionId: "s-1",
      });
      expect(peekRecentlySentUserMessage("live-user-1", t0 + 120)).toEqual({
        origin: "home",
        sessionId: "s-1",
      });

      // Consume once by clientMessageId fallback.
      expect(consumeRecentlySentUserMessage("other", t0 + 200, "cm-1")).toEqual({
        origin: "home",
        sessionId: "s-1",
      });
      expect(consumeRecentlySentUserMessage("live-user-1", t0 + 210)).toBeNull();
    });

    it("expires after 500ms TTL and never matches historical messages", () => {
      const t0 = 60_000;
      markRecentlySentUserMessage("live-user-2", { origin: "detail", sessionId: "s-2" }, t0);

      expect(consumeRecentlySentUserMessage("stored-42", t0 + 20)).toBeNull();
      expect(consumeRecentlySentUserMessage("live-user-2", t0 + USER_BUBBLE_SEND_TTL_MS + 1)).toBeNull();
    });

    it("returns null under prefers-reduced-motion: reduce", () => {
      mockReducedMotion(true);
      expect(markRecentlySentUserMessage("live-user-3", { origin: "detail" }, 1000)).toBe(false);
      expect(consumeRecentlySentUserMessage("live-user-3", 1010)).toBeNull();

      mockReducedMotion(false);
      markRecentlySentUserMessage("live-user-4", { origin: "home" }, 2000);
      document.documentElement.setAttribute("data-reduced-motion", "");
      expect(consumeRecentlySentUserMessage("live-user-4", 2050)).toBeNull();
    });
  });

  describe("React hooks integration", () => {
    it("useComposerSendLanding runs pure-transform FLIP and cleans up on transitionend (StrictMode-safe)", () => {
      const rafQueue: FrameRequestCallback[] = [];
      vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
        rafQueue.push(cb);
        return rafQueue.length;
      });
      vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});

      recordComposerSendSnapshot("s-new", { top: 280, left: 260, width: 756, height: 176 });

      render(
        <StrictMode>
          <ComposerLandingHarness
            sessionId="s-new"
            toRect={{ top: 640, left: 276, width: 724, height: 112 }}
          />
        </StrictMode>,
      );

      const box = screen.getByTestId("composer-box");
      expect(box.dataset.sendTransition).toBe("composer-landing");
      expect(box.style.transform).toContain("translate3d(0px, -360px, 0px)");

      // Advance double-rAF to start the GPU transition to resting position.
      act(() => {
        while (rafQueue.length > 0) {
          const next = rafQueue.shift()!;
          next(performance.now());
        }
      });

      expect(box.style.transform).toBe("translate3d(0px, 0px, 0px)");

      // Simulate transitionend for transform -> cleans up all inline styles and dataset.
      act(() => {
        const event = new Event("transitionend", { bubbles: true }) as TransitionEvent;
        Object.defineProperty(event, "propertyName", { value: "transform" });
        box.dispatchEvent(event);
      });

      expect(box.dataset.sendTransition).toBeUndefined();
      expect(box.style.transform).toBe("");
    });

    it("useComposerSendLanding does not animate when opening a historical session", () => {
      recordComposerSendSnapshot("s-other", { top: 280, left: 260, width: 756, height: 176 });

      render(
        <ComposerLandingHarness
          sessionId="s-history"
          toRect={{ top: 640, left: 276, width: 724, height: 112 }}
        />,
      );

      const box = screen.getByTestId("composer-box");
      expect(box.dataset.sendTransition).toBeUndefined();
      expect(box.style.transform).toBe("");
    });

    it("useUserBubbleSendEnter animates only freshly sent user messages under StrictMode and ignores history", () => {
      markRecentlySentUserMessage("live-user-fresh", { origin: "home", sessionId: "s-new" });

      const { unmount } = render(
        <StrictMode>
          <BubbleEnterHarness messageId="live-user-fresh" />
        </StrictMode>,
      );

      const row = screen.getByTestId("row");
      const bubble = screen.getByTestId("bubble");
      const child = screen.getByTestId("child");
      expect(row.dataset.sendEntered).toBe("true");
      expect(bubble.dataset.sendEnter).toBe("home");

      // Bubbled animationend from a descendant must NOT prematurely clear bubble animation.
      fireEvent.animationEnd(child);
      expect(bubble.dataset.sendEnter).toBe("home");

      // Bubble's own animationend clears data-send-enter while keeping row data-send-entered.
      fireEvent.animationEnd(bubble);
      expect(bubble.dataset.sendEnter).toBeUndefined();
      expect(row.dataset.sendEntered).toBe("true");

      unmount();

      // Re-mounting the same messageId (e.g. switching back to the session) MUST NOT replay.
      render(<BubbleEnterHarness messageId="live-user-fresh" />);
      expect(screen.getByTestId("bubble").dataset.sendEnter).toBeUndefined();
      expect(screen.getByTestId("row").dataset.sendEntered).toBeUndefined();
    });

    it("useUserBubbleSendEnter never animates historical messages or disabled roles", () => {
      markRecentlySentUserMessage("live-user-disabled", { origin: "detail" });

      render(<BubbleEnterHarness messageId="stored-1001" />);
      expect(screen.getByTestId("bubble").dataset.sendEnter).toBeUndefined();
      expect(screen.getByTestId("row").dataset.sendEntered).toBeUndefined();

      cleanup();

      render(<BubbleEnterHarness messageId="live-user-disabled" enabled={false} />);
      expect(screen.getByTestId("bubble").dataset.sendEnter).toBeUndefined();
    });

    it("fallback timers defer teardown while a running animation is still in flight", async () => {
      vi.useFakeTimers();
      let resolveFinished!: () => void;
      const finishedPromise = new Promise<void>((resolve) => {
        resolveFinished = resolve;
      });
      const fakeAnimation = {
        playState: "running",
        finished: finishedPromise,
      } as unknown as Animation;

      markRecentlySentUserMessage("live-user-slow", { origin: "detail" });
      render(<BubbleEnterHarness messageId="live-user-slow" />);

      const bubble = screen.getByTestId("bubble");
      bubble.getAnimations = () => [fakeAnimation];
      expect(bubble.dataset.sendEnter).toBe("detail");

      // Advance past the normal fallback timeout; running animation must stay active.
      act(() => {
        vi.advanceTimersByTime(600);
      });
      expect(bubble.dataset.sendEnter).toBe("detail");

      // Once the running animation finishes, state cleans up promptly.
      await act(async () => {
        resolveFinished();
        await finishedPromise;
      });
      expect(bubble.dataset.sendEnter).toBeUndefined();
    });
  });
});
