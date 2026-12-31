import type { BlobLayers, BlobSingleEyeKind } from "@/lib/bots/blob-avatars";

export type BlobMotionState =
  | "idle"
  | "thinking"
  | "tool"
  | "done"
  | "attention"
  | "error"
  | "sleep";

export type BlobMotionTier = "static" | "subtle" | "interactive" | "hero";

export interface BlobSvgGroupRefs {
  body: SVGGElement | null;
  face: SVGGElement | null;
  eyes: SVGGElement | null;
  eyeLeft: SVGGElement | null;
  eyeRight: SVGGElement | null;
  glintLeft: SVGGElement | null;
  glintRight: SVGGElement | null;
}

export interface BlobTrackRegistration {
  chipEl: HTMLElement;
  trackEl: HTMLElement;
  refs: BlobSvgGroupRefs;
  layers: BlobLayers;
  tier: BlobMotionTier;
  state: BlobMotionState;
  enterDelayMs: number;
}

export interface BlobTrackHandle {
  update: (patch: Partial<Pick<BlobTrackRegistration, "layers" | "tier" | "state" | "enterDelayMs">>) => void;
  unregister: () => void;
}

export interface BlobTrackerStats {
  registeredCount: number;
  activeCount: number;
  trackedElementCount: number;
  hasRaf: boolean;
  hasGlobalPointerMove: boolean;
  hasWindowListeners: boolean;
}

interface BlobInstance extends BlobTrackRegistration {
  hovered: boolean;
  pressed: boolean;
  curGazeX: number;
  curGazeY: number;
  curBodyX: number;
  curBodyY: number;
  curRot: number;
  curSx: number;
  curSy: number;
  enterImpulse: number;
  reboundImpulse: number;
  blinkStart: number;
  hasInlineTransforms: boolean;
}

interface TrackBinding {
  instances: Set<BlobInstance>;
  onEnter: (event: PointerEvent) => void;
  onLeave: () => void;
  onDown: (event: PointerEvent) => void;
}

const HOVER_WEIGHT_BY_TIER: Record<BlobMotionTier, number> = {
  static: 0.65,
  subtle: 0.75,
  interactive: 1.0,
  hero: 1.0,
};

const SETTLE_POS_EPS = 0.015;
const SETTLE_SCALE_EPS = 0.002;
const BLINK_CLOSE_MS = 55;
const BLINK_TOTAL_MS = 155;
const ENTER_DURATION_SEC = 0.34;
const REBOUND_DURATION_SEC = 0.42;

function getMotionMultiplier(): number {
  if (typeof window === "undefined" || typeof document === "undefined") return 0;
  if (document.documentElement.dataset.blobMotion === "off") return 0;
  if (
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  ) {
    return 0;
  }
  return document.documentElement.dataset.blobMotion === "lively" ? 1.35 : 1.0;
}

function clearInstanceTransforms(inst: BlobInstance): void {
  if (!inst.hasInlineTransforms) return;
  const { body, face, eyes, eyeLeft, eyeRight, glintLeft, glintRight } = inst.refs;
  body?.removeAttribute("transform");
  face?.removeAttribute("transform");
  eyes?.removeAttribute("transform");
  eyeLeft?.removeAttribute("transform");
  eyeRight?.removeAttribute("transform");
  glintLeft?.removeAttribute("transform");
  glintRight?.removeAttribute("transform");
  inst.hasInlineTransforms = false;
}

function applyEyeTransform(
  eyeG: SVGGElement | null,
  glintG: SVGGElement | null,
  cx: number,
  cy: number,
  kind: BlobSingleEyeKind,
  blinkScale: number,
  gx: number,
  gy: number,
): void {
  if (eyeG) {
    if (Math.abs(blinkScale - 1) > 0.005) {
      if (kind === "open") {
        const stretchX = 1 + (1 - blinkScale) * 0.14;
        eyeG.setAttribute(
          "transform",
          `translate(${cx} ${cy}) scale(${stretchX.toFixed(3)} ${blinkScale.toFixed(3)}) translate(${-cx} ${-cy})`,
        );
      } else {
        const p = 1 - blinkScale;
        const sy = 1 - p * 0.24;
        const sx = 1 + p * 0.06;
        const dy = p * 0.65;
        eyeG.setAttribute(
          "transform",
          `translate(${cx} ${(cy + dy).toFixed(2)}) scale(${sx.toFixed(3)} ${sy.toFixed(3)}) translate(${-cx} ${-cy})`,
        );
      }
    } else {
      eyeG.removeAttribute("transform");
    }
  }

  if (glintG) {
    // 2.5D spherical parallax: face 0.55x + eyes 0.45x = 1.0x; glints add 0.15x = 1.15x total.
    if (Math.abs(gx) > 0.01 || Math.abs(gy) > 0.01) {
      glintG.setAttribute(
        "transform",
        `translate(${(gx * 0.15).toFixed(2)} ${(gy * 0.15).toFixed(2)})`,
      );
    } else {
      glintG.removeAttribute("transform");
    }
  }
}

function applyInstanceTransforms(
  inst: BlobInstance,
  gxSvg: number,
  gySvg: number,
  blinkScale: number,
): void {
  const { body, face, eyes, eyeLeft, eyeRight, glintLeft, glintRight } = inst.refs;
  const { leftEye, rightEye } = inst.layers;
  const bx = inst.curBodyX;
  const by = inst.curBodyY;
  const rot = inst.curRot;
  const sx = inst.curSx;
  const sy = inst.curSy;

  // Anchor body at bottom-center (32, 54) in SVG user space — consistent in WebKit/Blink/Gecko.
  const bodyT =
    `translate(${(32 + bx).toFixed(2)} ${(54 + by).toFixed(2)}) ` +
    `rotate(${rot.toFixed(2)}) ` +
    `scale(${sx.toFixed(4)} ${sy.toFixed(4)}) ` +
    `translate(-32 -54)`;
  body?.setAttribute("transform", bodyT);

  // Face inherits body motion + 0.55x spherical parallax for blush & mouth.
  const faceT = `${bodyT} translate(${(gxSvg * 0.55).toFixed(2)} ${(gySvg * 0.55).toFixed(2)})`;
  face?.setAttribute("transform", faceT);

  // Eyes add remaining 0.45x for 1.0x gaze total.
  eyes?.setAttribute(
    "transform",
    `translate(${(gxSvg * 0.45).toFixed(2)} ${(gySvg * 0.45).toFixed(2)})`,
  );

  applyEyeTransform(
    eyeLeft,
    glintLeft,
    leftEye.cx,
    leftEye.cy,
    leftEye.kind,
    blinkScale,
    gxSvg,
    gySvg,
  );
  applyEyeTransform(
    eyeRight,
    glintRight,
    rightEye.cx,
    rightEye.cy,
    rightEye.kind,
    blinkScale,
    gxSvg,
    gySvg,
  );

  inst.hasInlineTransforms = true;
}

/**
 * Single global pointer + requestAnimationFrame scheduler for all `<BlobAvatar>` instances.
 *
 * Performance invariants:
 * - Zero `pointermove` listeners and zero `requestAnimationFrame` work when no blob is hovered or rebounding.
 * - Multiple blobs sharing a single `trackEl` (e.g. group chat 3-blob row) share one `pointerenter`/`pointerleave`/`pointerdown` binding.
 * - Automatically pauses and clears active motion on window blur, hidden tab, or `prefers-reduced-motion: reduce`.
 */
export class BlobPointerTracker {
  private readonly instances = new Set<BlobInstance>();
  private readonly activeInstances = new Set<BlobInstance>();
  private readonly trackBindings = new Map<HTMLElement, TrackBinding>();
  private readonly visibilityCallbacks = new Map<HTMLElement, (visible: boolean) => void>();
  private intersectionObserver: IntersectionObserver | null = null;
  private rafId: number | null = null;
  private lastFrameTime = 0;
  private pointerX = 0;
  private pointerY = 0;
  private hasPointerCoords = false;
  private globalPointerAttached = false;
  private windowListenersAttached = false;
  private scrollingUntil = 0;

  private readonly handleWindowScroll = (): void => {
    this.scrollingUntil = performance.now() + 140;
  };

  private readonly handlePointerMove = (event: PointerEvent): void => {
    if (!Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) return;
    this.pointerX = event.clientX;
    this.pointerY = event.clientY;
    this.hasPointerCoords = true;
  };

  private readonly handlePointerUp = (): void => {
    const now = performance.now();
    let anyReleased = false;
    for (const inst of this.activeInstances) {
      if (inst.pressed) {
        inst.pressed = false;
        if (getMotionMultiplier() > 0 && inst.state !== "sleep") {
          inst.reboundImpulse = now;
          inst.blinkStart = now + 65;
          anyReleased = true;
        }
      }
    }
    this.syncGlobalPointerListeners();
    if (anyReleased) this.ensureRafRunning();
  };

  private readonly handleWindowBlur = (): void => {
    this.haltAllActive();
  };

  private readonly handleVisibilityChange = (): void => {
    const hidden = typeof document !== "undefined" && document.hidden;
    if (hidden) {
      this.haltAllActive();
    }
    for (const [el, cb] of this.visibilityCallbacks) {
      // Tab visibility overrides intersection state cleanly.
      if (hidden) {
        cb(false);
      } else {
        // Re-evaluate visibility on tab restore; default visible unless observer marks otherwise.
        cb(el.dataset.inViewport !== "false");
      }
    }
  };

  private readonly tick = (now: number): void => {
    this.rafId = null;

    if (typeof document !== "undefined" && document.hidden) {
      this.haltAllActive();
      return;
    }

    const mult = getMotionMultiplier();
    if (mult === 0) {
      this.haltAllActive();
      return;
    }

    const dtMs = this.lastFrameTime > 0 ? Math.min(48, Math.max(4, now - this.lastFrameTime)) : 16.67;
    this.lastFrameTime = now;
    const frameScale = dtMs / 16.6667;

    for (const inst of Array.from(this.activeInstances)) {
      let targetGx = 0;
      let targetGy = 0;
      let targetBx = 0;
      let targetBy = 0;
      let targetRot = 0;
      let targetSx = 1;
      let targetSy = 1;

      const hoverWeight = HOVER_WEIGHT_BY_TIER[inst.tier];

      if (inst.hovered && this.hasPointerCoords && inst.state !== "sleep") {
        const rect = inst.chipEl.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          const cx = rect.left + rect.width * 0.5;
          const cy = rect.top + rect.height * 0.5;
          const radius = Math.max(rect.width * 2.2, 110);
          const dx = (this.pointerX - cx) / radius;
          const dy = (this.pointerY - cy) / radius;
          const dist = Math.hypot(dx, dy);
          const norm = dist > 1 ? 1 / dist : 1;
          const nx = Math.tanh(dx * norm * 1.45);
          const ny = Math.tanh(dy * norm * 1.45);

          targetGx = nx * hoverWeight;
          targetGy = ny * hoverWeight;
          targetBx += nx * 1.15 * mult * hoverWeight;
          targetBy += (ny * 0.65 - 0.7) * mult * hoverWeight;
          targetRot += nx * 2.9 * mult * hoverWeight;
        }
      } else if (inst.hovered && inst.state === "sleep") {
        targetBy -= 0.6 * mult;
      }

      if (inst.pressed) {
        targetSx *= 1 + 0.1 * mult;
        targetSy *= 1 - 0.12 * mult;
        targetBy += 1.45 * mult;
        targetRot *= 0.4;
      }

      if (inst.enterImpulse > 0) {
        const dt = (now - inst.enterImpulse) / 1000;
        if (dt >= 0 && dt < ENTER_DURATION_SEC) {
          const env = Math.exp(-dt * 11) * Math.sin(dt * Math.PI * 6.5);
          targetSx += env * 0.075 * mult * hoverWeight;
          targetSy -= env * 0.075 * mult * hoverWeight;
          targetBy -= Math.max(0, Math.sin(dt * Math.PI * 3.1)) * 1.1 * mult * hoverWeight;
        } else if (dt >= ENTER_DURATION_SEC) {
          inst.enterImpulse = 0;
        }
      }

      if (inst.reboundImpulse > 0) {
        const dt = (now - inst.reboundImpulse) / 1000;
        if (dt >= 0 && dt < REBOUND_DURATION_SEC) {
          const env = Math.exp(-dt * 9.5) * Math.sin(dt * Math.PI * 6.2);
          targetSx -= env * 0.085 * mult;
          targetSy += env * 0.095 * mult;
          targetBy -= Math.exp(-dt * 8) * Math.sin(dt * Math.PI * 4.2) * 2.4 * mult;
        } else if (dt >= REBOUND_DURATION_SEC) {
          inst.reboundImpulse = 0;
        }
      }

      const gazeBase = inst.hovered ? 0.2 : 0.16;
      const bodyBase = inst.pressed ? 0.36 : 0.22;
      const gazeAlpha = Math.min(0.85, 1 - Math.pow(1 - gazeBase, frameScale));
      const bodyAlpha = Math.min(0.85, 1 - Math.pow(1 - bodyBase, frameScale));

      inst.curGazeX += (targetGx - inst.curGazeX) * gazeAlpha;
      inst.curGazeY += (targetGy - inst.curGazeY) * gazeAlpha;
      inst.curBodyX += (targetBx - inst.curBodyX) * bodyAlpha;
      inst.curBodyY += (targetBy - inst.curBodyY) * bodyAlpha;
      inst.curRot += (targetRot - inst.curRot) * bodyAlpha;
      inst.curSx += (targetSx - inst.curSx) * bodyAlpha;
      inst.curSy += (targetSy - inst.curSy) * bodyAlpha;

      let blinkScale = 1;
      if (inst.blinkStart > 0) {
        const bdt = now - inst.blinkStart;
        if (bdt >= 0 && bdt < BLINK_TOTAL_MS) {
          const closeFactor =
            bdt < BLINK_CLOSE_MS
              ? bdt / BLINK_CLOSE_MS
              : 1 - (bdt - BLINK_CLOSE_MS) / (BLINK_TOTAL_MS - BLINK_CLOSE_MS);
          const eased = Math.sin(Math.max(0, Math.min(1, closeFactor)) * Math.PI * 0.5);
          blinkScale = 1 - eased * 0.88;
        } else if (bdt >= BLINK_TOTAL_MS) {
          inst.blinkStart = 0;
        }
      }

      const settled =
        !inst.hovered &&
        !inst.pressed &&
        inst.enterImpulse === 0 &&
        inst.reboundImpulse === 0 &&
        inst.blinkStart === 0 &&
        Math.abs(inst.curGazeX) < SETTLE_POS_EPS &&
        Math.abs(inst.curGazeY) < SETTLE_POS_EPS &&
        Math.abs(inst.curBodyX) < SETTLE_POS_EPS &&
        Math.abs(inst.curBodyY) < SETTLE_POS_EPS &&
        Math.abs(inst.curRot) < SETTLE_POS_EPS &&
        Math.abs(inst.curSx - 1) < SETTLE_SCALE_EPS &&
        Math.abs(inst.curSy - 1) < SETTLE_SCALE_EPS;

      if (settled) {
        inst.curGazeX = 0;
        inst.curGazeY = 0;
        inst.curBodyX = 0;
        inst.curBodyY = 0;
        inst.curRot = 0;
        inst.curSx = 1;
        inst.curSy = 1;
        clearInstanceTransforms(inst);
        this.activeInstances.delete(inst);
      } else {
        const gxSvg = inst.curGazeX * 3.8 * mult;
        const gySvg = inst.curGazeY * 2.6 * mult;
        applyInstanceTransforms(inst, gxSvg, gySvg, blinkScale);
      }
    }

    if (this.activeInstances.size > 0) {
      this.rafId = window.requestAnimationFrame(this.tick);
    } else {
      this.lastFrameTime = 0;
    }
  };

  register(reg: BlobTrackRegistration): BlobTrackHandle {
    const inst: BlobInstance = {
      ...reg,
      hovered: false,
      pressed: false,
      curGazeX: 0,
      curGazeY: 0,
      curBodyX: 0,
      curBodyY: 0,
      curRot: 0,
      curSx: 1,
      curSy: 1,
      enterImpulse: 0,
      reboundImpulse: 0,
      blinkStart: 0,
      hasInlineTransforms: false,
    };

    this.instances.add(inst);
    this.ensureWindowListeners();
    this.attachTrackElement(inst);

    return {
      update: (patch) => {
        if (patch.layers !== undefined) inst.layers = patch.layers;
        if (patch.tier !== undefined) inst.tier = patch.tier;
        if (patch.state !== undefined) inst.state = patch.state;
        if (patch.enterDelayMs !== undefined) inst.enterDelayMs = patch.enterDelayMs;
      },
      unregister: () => {
        this.unregister(inst);
      },
    };
  }

  observeVisibility(el: HTMLElement, onChange: (visible: boolean) => void): () => void {
    this.visibilityCallbacks.set(el, onChange);
    if (typeof document !== "undefined" && document.hidden) {
      onChange(false);
    }
    if (typeof IntersectionObserver !== "undefined") {
      if (!this.intersectionObserver) {
        this.intersectionObserver = new IntersectionObserver(
          (entries) => {
            const hidden = typeof document !== "undefined" && document.hidden;
            for (const entry of entries) {
              const target = entry.target as HTMLElement;
              target.dataset.inViewport = entry.isIntersecting ? "true" : "false";
              const cb = this.visibilityCallbacks.get(target);
              cb?.(entry.isIntersecting && !hidden);
            }
          },
          { threshold: 0 },
        );
      }
      this.intersectionObserver.observe(el);
    }

    return () => {
      this.visibilityCallbacks.delete(el);
      this.intersectionObserver?.unobserve(el);
      if (this.visibilityCallbacks.size === 0 && this.intersectionObserver) {
        this.intersectionObserver.disconnect();
        this.intersectionObserver = null;
      }
    };
  }

  getStats(): BlobTrackerStats {
    return {
      registeredCount: this.instances.size,
      activeCount: this.activeInstances.size,
      trackedElementCount: this.trackBindings.size,
      hasRaf: this.rafId !== null,
      hasGlobalPointerMove: this.globalPointerAttached,
      hasWindowListeners: this.windowListenersAttached,
    };
  }

  reset(): void {
    this.haltAllActive();
    for (const [el, binding] of this.trackBindings) {
      el.removeEventListener("pointerenter", binding.onEnter);
      el.removeEventListener("pointerleave", binding.onLeave);
      el.removeEventListener("pointerdown", binding.onDown);
    }
    this.trackBindings.clear();
    this.instances.clear();
    this.visibilityCallbacks.clear();
    if (this.intersectionObserver) {
      this.intersectionObserver.disconnect();
      this.intersectionObserver = null;
    }
    this.detachGlobalPointerListeners();
    this.detachWindowListeners();
    this.scrollingUntil = 0;
  }

  private unregister(inst: BlobInstance): void {
    inst.hovered = false;
    inst.pressed = false;
    delete inst.chipEl.dataset.hovered;
    clearInstanceTransforms(inst);
    this.activeInstances.delete(inst);
    this.instances.delete(inst);

    const binding = this.trackBindings.get(inst.trackEl);
    if (binding) {
      binding.instances.delete(inst);
      if (binding.instances.size === 0) {
        inst.trackEl.removeEventListener("pointerenter", binding.onEnter);
        inst.trackEl.removeEventListener("pointerleave", binding.onLeave);
        inst.trackEl.removeEventListener("pointerdown", binding.onDown);
        this.trackBindings.delete(inst.trackEl);
      }
    }

    this.syncGlobalPointerListeners();
    if (this.activeInstances.size === 0) {
      this.stopRaf();
    }
    if (this.instances.size === 0) {
      this.detachWindowListeners();
    }
  }

  private attachTrackElement(inst: BlobInstance): void {
    let binding = this.trackBindings.get(inst.trackEl);
    if (!binding) {
      const instances = new Set<BlobInstance>();
      const onEnter = (event: PointerEvent) => {
        if (performance.now() < this.scrollingUntil) return;
        if (Number.isFinite(event.clientX) && Number.isFinite(event.clientY)) {
          this.pointerX = event.clientX;
          this.pointerY = event.clientY;
          this.hasPointerCoords = true;
        }
        const mult = getMotionMultiplier();
        const now = performance.now();
        for (const item of instances) {
          item.hovered = true;
          item.chipEl.dataset.hovered = "true";
          if (mult > 0) {
            item.enterImpulse = now + item.enterDelayMs;
            this.activeInstances.add(item);
          }
        }
        if (mult > 0) {
          this.syncGlobalPointerListeners();
          this.ensureRafRunning();
        }
      };

      const onLeave = () => {
        for (const item of instances) {
          item.hovered = false;
          item.pressed = false;
          delete item.chipEl.dataset.hovered;
        }
        this.syncGlobalPointerListeners();
      };

      const onDown = (event: PointerEvent) => {
        if (typeof event.button === "number" && event.button !== 0) return;
        const mult = getMotionMultiplier();
        if (mult === 0) return;
        if (Number.isFinite(event.clientX) && Number.isFinite(event.clientY)) {
          this.pointerX = event.clientX;
          this.pointerY = event.clientY;
          this.hasPointerCoords = true;
        }
        for (const item of instances) {
          if (item.state !== "sleep") {
            item.pressed = true;
            this.activeInstances.add(item);
          }
        }
        this.syncGlobalPointerListeners();
        this.ensureRafRunning();
      };

      binding = { instances, onEnter, onLeave, onDown };
      this.trackBindings.set(inst.trackEl, binding);
      inst.trackEl.addEventListener("pointerenter", onEnter);
      inst.trackEl.addEventListener("pointerleave", onLeave);
      inst.trackEl.addEventListener("pointerdown", onDown);
    }
    binding.instances.add(inst);
  }

  private haltAllActive(): void {
    for (const inst of this.activeInstances) {
      inst.hovered = false;
      inst.pressed = false;
      inst.curGazeX = 0;
      inst.curGazeY = 0;
      inst.curBodyX = 0;
      inst.curBodyY = 0;
      inst.curRot = 0;
      inst.curSx = 1;
      inst.curSy = 1;
      inst.enterImpulse = 0;
      inst.reboundImpulse = 0;
      inst.blinkStart = 0;
      delete inst.chipEl.dataset.hovered;
      clearInstanceTransforms(inst);
    }
    this.activeInstances.clear();
    this.detachGlobalPointerListeners();
    this.stopRaf();
  }

  private hasActivePointerNeed(): boolean {
    for (const inst of this.activeInstances) {
      if (inst.hovered || inst.pressed) return true;
    }
    return false;
  }

  private syncGlobalPointerListeners(): void {
    if (this.hasActivePointerNeed()) {
      this.attachGlobalPointerListeners();
    } else {
      this.detachGlobalPointerListeners();
    }
  }

  private attachGlobalPointerListeners(): void {
    if (this.globalPointerAttached || typeof window === "undefined") return;
    window.addEventListener("pointermove", this.handlePointerMove, { passive: true });
    window.addEventListener("pointerup", this.handlePointerUp, { passive: true });
    this.globalPointerAttached = true;
  }

  private detachGlobalPointerListeners(): void {
    if (!this.globalPointerAttached || typeof window === "undefined") return;
    window.removeEventListener("pointermove", this.handlePointerMove);
    window.removeEventListener("pointerup", this.handlePointerUp);
    this.globalPointerAttached = false;
  }

  private ensureWindowListeners(): void {
    if (this.windowListenersAttached || typeof window === "undefined") return;
    window.addEventListener("blur", this.handleWindowBlur);
    window.addEventListener("scroll", this.handleWindowScroll, { passive: true, capture: true });
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", this.handleVisibilityChange);
    }
    this.windowListenersAttached = true;
  }

  private detachWindowListeners(): void {
    if (!this.windowListenersAttached || typeof window === "undefined") return;
    window.removeEventListener("blur", this.handleWindowBlur);
    window.removeEventListener("scroll", this.handleWindowScroll, { capture: true });
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", this.handleVisibilityChange);
    }
    this.windowListenersAttached = false;
  }

  private ensureRafRunning(): void {
    if (this.rafId !== null || typeof window === "undefined") return;
    if (this.activeInstances.size === 0) return;
    if (typeof document !== "undefined" && document.hidden) return;
    if (getMotionMultiplier() === 0) return;
    this.lastFrameTime = 0;
    this.rafId = window.requestAnimationFrame(this.tick);
  }

  private stopRaf(): void {
    if (this.rafId !== null && typeof window !== "undefined") {
      window.cancelAnimationFrame(this.rafId);
    }
    this.rafId = null;
    this.lastFrameTime = 0;
  }
}

export const blobPointerTracker = new BlobPointerTracker();

export function getBlobPointerTrackerStats(): BlobTrackerStats {
  return blobPointerTracker.getStats();
}
