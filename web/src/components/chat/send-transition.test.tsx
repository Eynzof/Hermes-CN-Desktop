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
  computeComposerLandingPlan,
  consumeBubbleDepartureSnapshot,
  consumeCompanionAssistantMessage,
  consumeComposerSendSnapshot,
  consumeRecentlySentUserMessage,
  finishActiveBubbleFlight,
  getActiveBubbleFlight,
  getActiveHomeExitOverlay,
  markRecentlySentUserMessage,
  peekCompanionAssistantMessage,
  peekRecentlySentUserMessage,
  prefersReducedMotion,
  recordComposerSendSnapshot,
  recordDetailComposerDeparture,
  useCompanionAssistantSendEnter,
  useComposerSendLanding,
  useHomeSendChromeEnter,
  useUserBubbleSendEnter,
} from "./send-transition";
import { SendFlightOverlay } from "./send-flight-overlay";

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

function makeRect(rect: { top: number; left: number; width: number; height: number }): DOMRect {
  return {
    ...rect,
    right: rect.left + rect.width,
    bottom: rect.top + rect.height,
    x: rect.left,
    y: rect.top,
    toJSON: () => ({}),
  };
}

interface MockAnimHandle {
  animation: Animation;
  finish: () => void;
  cancelSpy: ReturnType<typeof vi.fn>;
}

function createMockAnimation(): MockAnimHandle {
  let resolveFinished!: () => void;
  const finished = new Promise<void>((resolve) => {
    resolveFinished = resolve;
  });
  const cancelSpy = vi.fn();
  const anim: Partial<Animation> = {
    playState: "running",
    finished: finished as unknown as Promise<Animation>,
    onfinish: null,
    oncancel: null,
    cancel: () => {
      cancelSpy();
      (anim as { playState: AnimationPlayState }).playState = "idle";
      anim.oncancel?.call(anim as Animation, new Event("cancel") as AnimationPlaybackEvent);
    },
  };
  return {
    animation: anim as Animation,
    cancelSpy,
    finish: () => {
      (anim as { playState: AnimationPlayState }).playState = "finished";
      anim.onfinish?.call(anim as Animation, new Event("finish") as AnimationPlaybackEvent);
      resolveFinished();
    },
  };
}

function ComposerLandingHarness({
  sessionId,
  toRect,
  animateMock,
}: {
  sessionId?: string;
  toRect: { top: number; left: number; width: number; height: number };
  animateMock?: (keyframes: Keyframe[], options?: KeyframeAnimationOptions) => Animation;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useComposerSendLanding(ref, sessionId);
  return (
    <div
      ref={(node) => {
        ref.current = node;
        if (node) {
          node.getBoundingClientRect = () => makeRect(toRect);
          if (animateMock) {
            node.animate = animateMock as HTMLElement["animate"];
          }
        }
      }}
      data-testid="composer-box"
    />
  );
}

function BubbleEnterHarness({
  messageId,
  enabled = true,
  bubbleRect,
  sessionId = "s-test",
  withOverlay = false,
}: {
  messageId: string;
  enabled?: boolean;
  bubbleRect?: { top: number; left: number; width: number; height: number };
  sessionId?: string;
  withOverlay?: boolean;
}) {
  const enter = useUserBubbleSendEnter(messageId, enabled);
  return (
    <div data-part="chat-column">
      <div data-part="timeline-scroll">
        <div data-part="timeline-messages">
          <div
            data-testid="row"
            data-send-entered={enter.wasRecentlySent ? "true" : undefined}
            data-send-flying={enter.hiddenForFlight ? "true" : undefined}
          >
            <div
              ref={(node) => {
                enter.bubbleRef.current = node;
                if (node && bubbleRect) {
                  node.getBoundingClientRect = () => makeRect(bubbleRect);
                }
              }}
              data-testid="bubble"
              data-send-enter={enter.origin ?? undefined}
              data-fallback={enter.useFallbackCss ? "true" : undefined}
              onAnimationEnd={enter.origin ? enter.onAnimationEnd : undefined}
            >
              <span data-testid="child">你好世界</span>
            </div>
          </div>
        </div>
      </div>
      {withOverlay ? <SendFlightOverlay sessionId={sessionId} /> : null}
    </div>
  );
}

function CompanionAssistantHarness({ messageId }: { messageId: string }) {
  const enter = useCompanionAssistantSendEnter(messageId, true);
  return (
    <div
      data-testid="assistant-row"
      data-send-stagger={enter.staggerOrigin ?? undefined}
      onAnimationEnd={enter.staggerOrigin ? enter.onAnimationEnd : undefined}
    />
  );
}

function HomeChromeHarness({ sessionId }: { sessionId: string }) {
  const chrome = useHomeSendChromeEnter(sessionId);
  return (
    <div
      data-testid="home-chrome"
      data-active={chrome.active ? "true" : "false"}
      data-title={chrome.optimisticTitle ?? ""}
    />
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

  describe("home composer snapshot & ghost capture", () => {
    const sampleRect = { top: 320, left: 260, width: 756, height: 176 };

    it("records and consumes once when sessionId matches within TTL", () => {
      const t0 = 10_000;
      expect(
        recordComposerSendSnapshot("sess-1", sampleRect, t0, { optimisticTitle: "写一个快排" }),
      ).toBe(true);

      // Wrong session does not steal the snapshot.
      expect(consumeComposerSendSnapshot("sess-other", t0 + 50)).toBeNull();

      const consumed = consumeComposerSendSnapshot("sess-1", t0 + COMPOSER_SNAPSHOT_TTL_MS - 1);
      expect(consumed?.sessionId).toBe("sess-1");
      expect(consumed?.rect).toEqual(sampleRect);
      expect(consumed?.optimisticTitle).toBe("写一个快排");
      expect(consumed?.recordedAt).toBe(t0);

      // One-shot: second consume returns null.
      expect(consumeComposerSendSnapshot("sess-1", t0 + COMPOSER_SNAPSHOT_TTL_MS - 1)).toBeNull();
    });

    it("captures departing hero & below ghosts and publishes home exit overlay", () => {
      const hero = document.createElement("div");
      hero.id = "hero-title";
      hero.textContent = "Hermes";
      hero.getBoundingClientRect = () => makeRect({ top: 120, left: 260, width: 756, height: 96 });

      const below = document.createElement("div");
      below.textContent = "Checklist";
      below.getBoundingClientRect = () => makeRect({ top: 520, left: 260, width: 756, height: 64 });

      expect(
        recordComposerSendSnapshot("sess-ghost", sampleRect, 5000, {
          heroEl: hero,
          belowEl: below,
          optimisticTitle: "首个对话标题",
        }),
      ).toBe(true);

      const overlay = getActiveHomeExitOverlay();
      expect(overlay?.sessionId).toBe("sess-ghost");
      expect(overlay?.heroGhost?.rect.height).toBe(96);
      expect(overlay?.heroGhost?.element.id).toBe("");
      expect(overlay?.belowGhost?.rect.height).toBe(64);

      const bubbleDep = consumeBubbleDepartureSnapshot("home", ["sess-ghost"], 5020);
      expect(bubbleDep?.sessionId).toBe("sess-ghost");
    });

    it("expires snapshot after TTL and rejects invalid inputs", () => {
      const t0 = 20_000;
      expect(recordComposerSendSnapshot("sess-expired", sampleRect, t0)).toBe(true);
      expect(consumeComposerSendSnapshot("sess-expired", t0 + COMPOSER_SNAPSHOT_TTL_MS + 1)).toBeNull();

      expect(recordComposerSendSnapshot("  ", sampleRect, 1000)).toBe(false);
      expect(recordComposerSendSnapshot("sess-1", { top: 0, left: 0, width: 0, height: 100 }, 1000)).toBe(false);
    });

    it("degrades cleanly when prefers-reduced-motion is enabled", () => {
      mockReducedMotion(true);
      expect(prefersReducedMotion()).toBe(true);
      expect(recordComposerSendSnapshot("sess-rm", sampleRect, 1000)).toBe(false);
      expect(consumeComposerSendSnapshot("sess-rm", 1010)).toBeNull();

      mockReducedMotion(false);
      expect(recordComposerSendSnapshot("sess-rm-2", sampleRect, 2000)).toBe(true);
      mockReducedMotion(true);
      expect(consumeComposerSendSnapshot("sess-rm-2", 2050)).toBeNull();
    });
  });

  describe("detail composer departure capture (Scenario A)", () => {
    it("captures composer shell, textarea origin, and preceding timeline item", () => {
      const column = document.createElement("div");
      column.setAttribute("data-part", "chat-column");
      const scroll = document.createElement("div");
      scroll.setAttribute("data-part", "timeline-scroll");
      const item = document.createElement("div");
      item.setAttribute("data-part", "timeline-item");
      item.getBoundingClientRect = () => makeRect({ top: 480, left: 260, width: 740, height: 96 });
      const row = document.createElement("div");
      row.setAttribute("data-message-id", "msg-prev-1");
      item.appendChild(row);
      scroll.appendChild(item);

      const box = document.createElement("div");
      box.getBoundingClientRect = () => makeRect({ top: 680, left: 260, width: 760, height: 112 });
      const textarea = document.createElement("textarea");
      textarea.getBoundingClientRect = () => makeRect({ top: 696, left: 276, width: 728, height: 40 });
      box.appendChild(textarea);

      column.appendChild(scroll);
      column.appendChild(box);
      document.body.appendChild(column);

      try {
        expect(
          recordDetailComposerDeparture({
            sessionId: "sess-detail-1",
            boxEl: box,
            textareaEl: textarea,
            now: 30_000,
          }),
        ).toBe(true);

        const consumed = consumeBubbleDepartureSnapshot("detail", ["sess-detail-1"], 30_040);
        expect(consumed).not.toBeNull();
        expect(consumed?.shellRect.width).toBe(744);
        expect(consumed?.shellRect.height).toBe(62);
        expect(consumed?.prevTimelineItemId).toBe("msg-prev-1");
        expect(consumed?.prevTimelineItemBottom).toBe(576);
      } finally {
        column.remove();
      }
    });
  });

  describe("computeComposerLandingPlan", () => {
    it("aligns by bottom-center with zero horizontal scale distortion", () => {
      const from = { top: 300, left: 262, width: 756, height: 176 };
      const to = { top: 640, left: 278, width: 724, height: 112 };
      const plan = computeComposerLandingPlan(from, to, 820);

      expect(plan).not.toBeNull();
      expect(plan!.deltaX).toBe(0);
      // fromBottom (476) - toBottom (752) = -276
      expect(plan!.deltaY).toBe(-276);
      expect(plan!.durationMs).toBeGreaterThanOrEqual(COMPOSER_LANDING_MIN_DURATION_MS);
      expect(plan!.durationMs).toBeLessThanOrEqual(COMPOSER_LANDING_MAX_DURATION_MS);
      expect(plan!.keyframes[0]?.transform).toBe("translate3d(0px, -276px, 0px)");
      expect(plan!.keyframes.at(-1)?.transform).toBe("translate3d(0px, 0px, 0px)");
    });

    it("skips landing when displacement is negligible", () => {
      const from = { top: 600, left: 200, width: 724, height: 112 };
      const to = { top: 602, left: 201, width: 724, height: 112 };
      expect(computeComposerLandingPlan(from, to, 800)).toBeNull();
    });
  });

  describe("recently-sent user bubble & companion assistant markers", () => {
    it("matches user bubble and companion assistant within TTL and consumes once", () => {
      const t0 = 50_000;
      expect(
        markRecentlySentUserMessage(
          "live-user-1",
          {
            origin: "home",
            sessionId: "s-1",
            routeSessionId: "s-route-1",
            clientMessageId: "cm-1",
            assistantMessageId: "live-assistant-1",
          },
          t0,
        ),
      ).toBe(true);

      expect(peekRecentlySentUserMessage("live-user-1", t0 + 100)).toEqual({
        origin: "home",
        sessionId: "s-1",
        routeSessionId: "s-route-1",
      });
      expect(peekCompanionAssistantMessage("live-assistant-1", t0 + 100)).toEqual({
        origin: "home",
        sessionId: "s-1",
        routeSessionId: "s-route-1",
      });

      expect(consumeRecentlySentUserMessage("other", t0 + 200, "cm-1")?.origin).toBe("home");
      expect(consumeRecentlySentUserMessage("live-user-1", t0 + 210)).toBeNull();

      expect(consumeCompanionAssistantMessage("live-assistant-1", t0 + 220)?.origin).toBe("home");
      expect(consumeCompanionAssistantMessage("live-assistant-1", t0 + 230)).toBeNull();
    });

    it("expires after TTL and respects reduced motion", () => {
      const t0 = 60_000;
      markRecentlySentUserMessage("live-user-2", { origin: "detail", sessionId: "s-2" }, t0);
      expect(consumeRecentlySentUserMessage("stored-42", t0 + 20)).toBeNull();
      expect(consumeRecentlySentUserMessage("live-user-2", t0 + USER_BUBBLE_SEND_TTL_MS + 1)).toBeNull();

      mockReducedMotion(true);
      expect(markRecentlySentUserMessage("live-user-3", { origin: "detail" }, 1000)).toBe(false);
    });
  });

  describe("React hooks & overlay integration", () => {
    it("useComposerSendLanding starts frame-0 WAAPI animation immediately and survives StrictMode", () => {
      const handles: MockAnimHandle[] = [];
      const animateMock = vi.fn(() => {
        const handle = createMockAnimation();
        handles.push(handle);
        return handle.animation;
      });

      recordComposerSendSnapshot("s-new", { top: 280, left: 260, width: 756, height: 176 });

      render(
        <StrictMode>
          <ComposerLandingHarness
            sessionId="s-new"
            toRect={{ top: 640, left: 276, width: 724, height: 112 }}
            animateMock={animateMock}
          />
        </StrictMode>,
      );

      const box = screen.getByTestId("composer-box");
      // StrictMode ran mount 1 -> cleanup (cancelling mount 1 without clearing snapshot) -> mount 2
      expect(handles.length).toBeGreaterThanOrEqual(2);
      expect(box.dataset.sendTransition).toBe("composer-landing");

      act(() => {
        handles.at(-1)!.finish();
      });

      expect(box.dataset.sendTransition).toBeUndefined();
      expect(box.style.transform).toBe("");
    });

    it("useHomeSendChromeEnter supplies optimistic title from frame 0", () => {
      recordComposerSendSnapshot(
        "s-title",
        { top: 280, left: 260, width: 756, height: 176 },
        Date.now(),
        { optimisticTitle: "检查 WebKit 动效" },
      );

      render(<HomeChromeHarness sessionId="s-title" />);
      const el = screen.getByTestId("home-chrome");
      expect(el.dataset.active).toBe("true");
      expect(el.dataset.title).toBe("检查 WebKit 动效");
    });

    it("launches GPU overlay bubble flight when composer departure exists (StrictMode-safe) and hands off cleanly", () => {
      const box = document.createElement("div");
      box.getBoundingClientRect = () => makeRect({ top: 680, left: 260, width: 760, height: 112 });
      const textarea = document.createElement("textarea");
      textarea.getBoundingClientRect = () => makeRect({ top: 696, left: 276, width: 728, height: 40 });
      box.appendChild(textarea);

      recordDetailComposerDeparture({
        sessionId: "s-detail",
        boxEl: box,
        textareaEl: textarea,
      });
      markRecentlySentUserMessage("live-user-flight", {
        origin: "detail",
        sessionId: "s-detail",
      });

      render(
        <StrictMode>
          <BubbleEnterHarness
            messageId="live-user-flight"
            sessionId="s-detail"
            bubbleRect={{ top: 580, left: 820, width: 200, height: 48 }}
          />
        </StrictMode>,
      );

      const row = screen.getByTestId("row");
      const bubble = screen.getByTestId("bubble");
      expect(row.dataset.sendEntered).toBe("true");
      expect(row.dataset.sendFlying).toBe("true");
      expect(bubble.style.visibility).toBe("hidden");
      expect(bubble.dataset.fallback).toBeUndefined();
      expect(getActiveBubbleFlight()?.messageId).toBe("live-user-flight");

      // Completing the flight reveals the resting DOM bubble pixel-identically
      act(() => {
        finishActiveBubbleFlight();
      });

      expect(getActiveBubbleFlight()).toBeNull();
      expect(bubble.style.visibility).toBe("");
      expect(row.dataset.sendFlying).toBeUndefined();
      expect(bubble.dataset.sendEnter).toBeUndefined();
      expect(row.dataset.sendEntered).toBe("true");
    });

    it("falls back cleanly to CSS entrance when no departure snapshot exists and cleans up on animationend", () => {
      markRecentlySentUserMessage("live-user-fallback", { origin: "home", sessionId: "s-new" });

      const { unmount } = render(
        <StrictMode>
          <BubbleEnterHarness messageId="live-user-fallback" />
        </StrictMode>,
      );

      const row = screen.getByTestId("row");
      const bubble = screen.getByTestId("bubble");
      const child = screen.getByTestId("child");
      expect(row.dataset.sendEntered).toBe("true");
      expect(bubble.dataset.sendEnter).toBe("home");
      expect(bubble.dataset.fallback).toBe("true");

      // Bubbled animationend from a descendant must NOT prematurely clear bubble animation.
      fireEvent.animationEnd(child);
      expect(bubble.dataset.sendEnter).toBe("home");

      fireEvent.animationEnd(bubble);
      expect(bubble.dataset.sendEnter).toBeUndefined();
      expect(row.dataset.sendEntered).toBe("true");

      unmount();

      // Re-mounting same messageId MUST NOT replay.
      render(<BubbleEnterHarness messageId="live-user-fallback" />);
      expect(screen.getByTestId("bubble").dataset.sendEnter).toBeUndefined();
      expect(screen.getByTestId("row").dataset.sendEntered).toBeUndefined();
    });

    it("staggers companion optimistic assistant row and clears after animationend", () => {
      markRecentlySentUserMessage("live-user-a", {
        origin: "detail",
        sessionId: "s-1",
        assistantMessageId: "live-assistant-a",
      });

      render(<CompanionAssistantHarness messageId="live-assistant-a" />);
      const row = screen.getByTestId("assistant-row");
      expect(row.dataset.sendStagger).toBe("detail");

      fireEvent.animationEnd(row);
      expect(row.dataset.sendStagger).toBeUndefined();
    });

    it("SendFlightOverlay mounts WAAPI bubble & departing ghost layers on first render without premature teardown", () => {
      const handles: MockAnimHandle[] = [];
      const protoAnimate = vi.fn(() => {
        const handle = createMockAnimation();
        handles.push(handle);
        return handle.animation;
      });
      const origAnimate = HTMLElement.prototype.animate;
      HTMLElement.prototype.animate = protoAnimate as unknown as typeof HTMLElement.prototype.animate;

      try {
        const hero = document.createElement("div");
        hero.textContent = "Hermes";
        hero.getBoundingClientRect = () => makeRect({ top: 120, left: 260, width: 756, height: 96 });
        recordComposerSendSnapshot(
          "s-home-waapi",
          { top: 320, left: 260, width: 756, height: 176 },
          Date.now(),
          { heroEl: hero, optimisticTitle: "首条对话" },
        );
        markRecentlySentUserMessage("live-user-waapi", {
          origin: "home",
          sessionId: "s-home-waapi",
        });

        render(
          <BubbleEnterHarness
            messageId="live-user-waapi"
            sessionId="s-home-waapi"
            bubbleRect={{ top: 120, left: 820, width: 200, height: 48 }}
            withOverlay
          />,
        );

        // Both overlay layers must stay mounted while WAAPI animations are running!
        expect(screen.getByTestId("send-flight-bubble")).toBeTruthy();
        expect(document.querySelector('[data-part="send-departing-overlay"]')).toBeTruthy();
        expect(getActiveBubbleFlight()?.messageId).toBe("live-user-waapi");
        expect(getActiveHomeExitOverlay()?.sessionId).toBe("s-home-waapi");
        expect(handles.length).toBeGreaterThanOrEqual(6);

        act(() => {
          for (const handle of handles) handle.finish();
        });
      } finally {
        HTMLElement.prototype.animate = origAnimate;
      }
    });

    it("SendFlightOverlay settles immediately if sessionId switches mid-flight", () => {
      const box = document.createElement("div");
      box.getBoundingClientRect = () => makeRect({ top: 680, left: 260, width: 760, height: 112 });
      recordDetailComposerDeparture({ sessionId: "s-one", boxEl: box, textareaEl: null });
      markRecentlySentUserMessage("live-user-switch", { origin: "detail", sessionId: "s-one" });

      const { rerender } = render(
        <BubbleEnterHarness
          messageId="live-user-switch"
          sessionId="s-one"
          bubbleRect={{ top: 580, left: 820, width: 200, height: 48 }}
          withOverlay
        />,
      );

      // In jsdom without WAAPI, overlay settles synchronously on mount or on switch
      rerender(
        <BubbleEnterHarness
          messageId="live-user-switch"
          sessionId="s-two"
          bubbleRect={{ top: 580, left: 820, width: 200, height: 48 }}
          withOverlay
        />,
      );
      expect(getActiveBubbleFlight()).toBeNull();
    });

    it("recordDetailComposerDeparture reads last item from the active TimelinePool slot, not an earlier hidden slot", () => {
      const chatColumn = document.createElement("div");
      chatColumn.dataset.part = "chat-column";

      const hiddenSlot = document.createElement("div");
      hiddenSlot.dataset.poolActive = "false";
      hiddenSlot.innerHTML =
        '<div data-part="timeline-scroll"><div data-part="timeline-item"><div data-message-id="hidden-msg"></div></div></div>';
      const hiddenItem = hiddenSlot.querySelector<HTMLElement>('[data-part="timeline-item"]')!;
      hiddenItem.getBoundingClientRect = () => makeRect({ top: 100, left: 40, width: 500, height: 40 });

      const activeSlot = document.createElement("div");
      activeSlot.dataset.poolActive = "true";
      activeSlot.innerHTML =
        '<div data-part="timeline-scroll"><div data-part="timeline-item"><div data-message-id="active-msg"></div></div></div>';
      const activeItem = activeSlot.querySelector<HTMLElement>('[data-part="timeline-item"]')!;
      activeItem.getBoundingClientRect = () => makeRect({ top: 420, left: 40, width: 500, height: 60 });

      const box = document.createElement("div");
      box.getBoundingClientRect = () => makeRect({ top: 680, left: 260, width: 760, height: 112 });

      chatColumn.append(hiddenSlot, activeSlot, box);
      document.body.appendChild(chatColumn);
      try {
        expect(recordDetailComposerDeparture({ sessionId: "s-active-pool", boxEl: box, textareaEl: null })).toBe(true);
        const snap = consumeBubbleDepartureSnapshot("detail", ["s-active-pool"]);
        expect(snap?.prevTimelineItemId).toBe("active-msg");
        expect(snap?.prevTimelineItemBottom).toBe(480);
      } finally {
        chatColumn.remove();
      }
    });
  });
});
