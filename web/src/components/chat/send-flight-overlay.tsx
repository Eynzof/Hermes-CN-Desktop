import { useEffect, useLayoutEffect, useRef } from "react";
import {
  HOME_BELOW_LEAVE_MS,
  HOME_HERO_LEAVE_MS,
  buildBubbleFlightKeyframes,
  buildTimelineLiftKeyframes,
} from "./send-motion-model";
import {
  clearActiveHomeExitOverlay,
  finishActiveBubbleFlight,
  prefersReducedMotion,
  useActiveBubbleFlight,
  useActiveHomeExitOverlay,
  type ActiveBubbleFlight,
  type ActiveHomeExitOverlay,
  type DepartingGhostSnapshot,
} from "./send-transition";
import styles from "./send-transition.module.css";

const useIsomorphicLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

function DepartingGhostLayer({ overlay }: { overlay: ActiveHomeExitOverlay }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const heroSlotRef = useRef<HTMLDivElement>(null);
  const belowSlotRef = useRef<HTMLDivElement>(null);

  useIsomorphicLayoutEffect(() => {
    const host = hostRef.current;
    if (!host || prefersReducedMotion()) {
      clearActiveHomeExitOverlay(overlay.overlayId);
      return;
    }

    const hostRect = host.getBoundingClientRect();
    const animations: Animation[] = [];

    const mountGhost = (
      slot: HTMLDivElement | null,
      ghost: DepartingGhostSnapshot | null,
      deltaY: number,
      durationMs: number,
    ) => {
      if (!slot || !ghost) return;
      slot.replaceChildren(ghost.element);
      slot.style.left = `${ghost.rect.left - hostRect.left}px`;
      slot.style.top = `${ghost.rect.top - hostRect.top}px`;
      slot.style.width = `${ghost.rect.width}px`;
      slot.style.height = `${ghost.rect.height}px`;
      if (typeof slot.animate === "function") {
        animations.push(
          slot.animate(
            [
              { opacity: 1, transform: "translate3d(0px, 0px, 0px)" },
              { opacity: 0, transform: `translate3d(0px, ${deltaY}px, 0px)` },
            ],
            {
              duration: durationMs,
              easing: "cubic-bezier(0.4, 0, 1, 1)",
              fill: "forwards",
            },
          ),
        );
      }
    };

    mountGhost(heroSlotRef.current, overlay.heroGhost, -12, HOME_HERO_LEAVE_MS);
    mountGhost(belowSlotRef.current, overlay.belowGhost, 8, HOME_BELOW_LEAVE_MS);

    let finished = false;
    const done = () => {
      if (finished) return;
      finished = true;
      clearActiveHomeExitOverlay(overlay.overlayId);
    };

    const timer = window.setTimeout(done, HOME_HERO_LEAVE_MS + 40);
    if (animations.length > 0) {
      void Promise.allSettled(animations.map((anim) => anim.finished)).then(done);
    }

    return () => {
      finished = true;
      window.clearTimeout(timer);
      for (const anim of animations) {
        try {
          anim.cancel();
        } catch {
          // Ignore already-settled animation.
        }
      }
      heroSlotRef.current?.replaceChildren();
      belowSlotRef.current?.replaceChildren();
    };
  }, [overlay]);

  return (
    <div
      ref={hostRef}
      className={styles.departingOverlayHost}
      data-part="send-departing-overlay"
      aria-hidden="true"
    >
      <div className={styles.departingSceneLayer}>
        {overlay.heroGhost ? <div ref={heroSlotRef} className={styles.departingGhost} /> : null}
        {overlay.belowGhost ? <div ref={belowSlotRef} className={styles.departingGhost} /> : null}
      </div>
    </div>
  );
}

function FlyingBubbleLayer({ flight }: { flight: ActiveBubbleFlight }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const flyerRef = useRef<HTMLDivElement>(null);
  const shellRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const darkLayerRef = useRef<HTMLDivElement>(null);
  const lightLayerRef = useRef<HTMLDivElement>(null);

  useIsomorphicLayoutEffect(() => {
    const host = hostRef.current;
    const flyerEl = flyerRef.current;
    const shellEl = shellRef.current;
    const contentEl = contentRef.current;
    const darkEl = darkLayerRef.current;
    const lightEl = lightLayerRef.current;
    if (!host || !flyerEl || !shellEl || !contentEl || !darkEl || !lightEl) {
      finishActiveBubbleFlight(flight.flightId);
      return;
    }

    const hostRect = host.getBoundingClientRect();
    const plan = buildBubbleFlightKeyframes({
      shell: flight.shellRect,
      shellRadius: flight.shellRadius,
      fromText: flight.fromText,
      target: flight.targetRect,
      toText: flight.toText,
    });

    flyerEl.style.left = `${flight.targetRect.left - hostRect.left}px`;
    flyerEl.style.top = `${flight.targetRect.top - hostRect.top}px`;
    flyerEl.style.width = `${flight.targetRect.width}px`;
    flyerEl.style.height = `${flight.targetRect.height}px`;

    shellEl.style.width = `${plan.shellWidth}px`;
    shellEl.style.height = `${plan.shellHeight}px`;

    const lightClone = flight.clonedContent.cloneNode(true) as HTMLElement;
    lightClone.style.background = "transparent";
    lightClone.style.margin = "0";
    lightClone.style.width = "100%";
    lightClone.style.boxSizing = "border-box";
    lightClone.style.animation = "none";

    const darkClone = flight.clonedContent.cloneNode(true) as HTMLElement;
    darkClone.style.background = "transparent";
    darkClone.style.margin = "0";
    darkClone.style.width = "100%";
    darkClone.style.boxSizing = "border-box";
    darkClone.style.animation = "none";
    // Keep images rendered only once on the primary layer so thumbnails never double-blend.
    darkClone.querySelectorAll("img").forEach((img) => {
      (img as HTMLElement).style.visibility = "hidden";
    });

    lightEl.replaceChildren(lightClone);
    darkEl.replaceChildren(darkClone);

    const chatColumnEl = host.closest<HTMLElement>('[data-part="chat-column"]');
    if (chatColumnEl) {
      chatColumnEl.dataset.sendFlightActive = "true";
    }

    const animations: Animation[] = [];
    const timing: KeyframeAnimationOptions = {
      duration: plan.durationMs,
      easing: "linear",
      fill: "forwards",
    };

    if (typeof flyerEl.animate === "function") {
      animations.push(flyerEl.animate(plan.flyer, timing));
      animations.push(shellEl.animate(plan.shell, timing));
      animations.push(contentEl.animate(plan.content, timing));
      animations.push(darkEl.animate(plan.darkInk, timing));
      animations.push(lightEl.animate(plan.lightInk, timing));

      if (flight.listLiftDelta > 1 && flight.liftItems.length > 0) {
        const flyDist = Math.hypot(
          flight.targetRect.left + flight.targetRect.width - (flight.shellRect.left + flight.shellRect.width),
          flight.targetRect.top + flight.targetRect.height - (flight.shellRect.top + flight.shellRect.height),
        );
        const lift = buildTimelineLiftKeyframes(flight.listLiftDelta, flyDist);
        for (const item of flight.liftItems) {
          if (typeof item.animate === "function") {
            animations.push(
              item.animate(lift.keyframes, {
                duration: lift.durationMs,
                easing: "linear",
                fill: "none",
              }),
            );
          }
        }
      }
    }

    let settled = false;
    const settle = () => {
      if (settled) return;
      settled = true;
      finishActiveBubbleFlight(flight.flightId);
    };

    const handleResize = () => settle();
    window.addEventListener("resize", handleResize, { passive: true });

    const fallbackTimer = window.setTimeout(settle, plan.durationMs + 140);
    if (animations.length > 0) {
      void Promise.allSettled(animations.map((anim) => anim.finished)).then(settle);
    } else {
      settle();
    }

    return () => {
      settled = true;
      window.removeEventListener("resize", handleResize);
      window.clearTimeout(fallbackTimer);
      if (chatColumnEl) {
        delete chatColumnEl.dataset.sendFlightActive;
      }
      for (const anim of animations) {
        try {
          anim.cancel();
        } catch {
          // Ignore already-settled animation.
        }
      }
      lightEl.replaceChildren();
      darkEl.replaceChildren();
    };
  }, [flight]);

  return (
    <div
      ref={hostRef}
      className={styles.flightOverlayHost}
      data-part="send-flight-overlay"
      aria-hidden="true"
    >
      <div
        ref={flyerRef}
        className={styles.flyingBubble}
        data-testid="send-flight-bubble"
        data-flight-origin={flight.origin}
      >
        <div ref={shellRef} className={styles.flyingBubbleShell} />
        <div ref={contentRef} className={styles.flyingBubbleContent}>
          <div ref={lightLayerRef} className={styles.flyingBubbleLightInk} />
          <div ref={darkLayerRef} className={styles.flyingBubbleDarkInk} />
        </div>
      </div>
    </div>
  );
}

/**
 * Unclipped GPU-composited choreography overlay mounted once inside
 * `DetailRoute`'s `.chatColumn`. Hosts:
 *   1. Departing home hero & below-composer ghosts dissolving over the chat (`z-index: 15`).
 *   2. The flying cobalt blue outgoing user bubble arching out of the composer (`z-index: 30`)
 *      and landing pixel-identically onto its resting timeline slot.
 */
export function SendFlightOverlay({ sessionId }: { sessionId: string | undefined }) {
  const homeExit = useActiveHomeExitOverlay();
  const bubbleFlight = useActiveBubbleFlight();

  // If the user switches to a different session mid-flight, settle immediately.
  useEffect(() => {
    const id = sessionId?.trim();
    if (bubbleFlight && id && bubbleFlight.sessionId !== id) {
      finishActiveBubbleFlight(bubbleFlight.flightId);
    }
    if (homeExit && id && homeExit.sessionId !== id) {
      clearActiveHomeExitOverlay(homeExit.overlayId);
    }
  }, [bubbleFlight, homeExit, sessionId]);

  if (!homeExit && !bubbleFlight) return null;

  return (
    <>
      {homeExit ? <DepartingGhostLayer key={homeExit.overlayId} overlay={homeExit} /> : null}
      {bubbleFlight ? <FlyingBubbleLayer key={bubbleFlight.flightId} flight={bubbleFlight} /> : null}
    </>
  );
}
