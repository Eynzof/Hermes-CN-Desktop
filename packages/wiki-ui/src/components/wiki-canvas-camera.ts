/**
 * Pure camera math & per-frame animation stepping for the Memory Observatory
 * Canvas 2D engine. Keeps `useWikiGraphCanvas.ts` concise and testable.
 */

import { stepGraphPhysics, type SimGraphEdge, type SimGraphNode } from "../notesGraph";
import type { LiveRecallComet } from "./wiki-canvas-draw";

export interface ObservatoryCamera {
  x: number;
  y: number;
  scale: number;
  targetX: number | null;
  targetY: number | null;
  targetScale: number | null;
}

export interface HudInsets {
  readonly top: number;
  readonly bottom: number;
}

export interface ViewportMetrics {
  readonly visW: number;
  readonly cx: number;
  readonly cy: number;
}

export function computeVisibleMetrics(
  w: number,
  h: number,
  hasSelection: boolean,
): ViewportMetrics {
  let openW = 0;
  if (hasSelection) {
    const isNarrow =
      typeof window !== "undefined" && window.innerWidth > 0 && window.innerWidth <= 1080;
    openW =
      isNarrow || w <= 760
        ? w > 460
          ? Math.min(w, Math.max(260, Math.min(368, w * 0.58)))
          : 0
        : Math.min(w, 396);
  }
  const visW = Math.max(180, w - openW);
  return { visW, cx: visW / 2, cy: h / 2 };
}

export function applyFitView(
  cam: ObservatoryCamera,
  nodes: readonly SimGraphNode[],
  w: number,
  h: number,
  hasSelection: boolean,
  animate: boolean,
  reducedMotion: boolean,
  hudInsets?: HudInsets,
): void {
  const { visW, cx: viewCx, cy: viewCy } = computeVisibleMetrics(w, h, hasSelection);
  const topInset = hudInsets ? Math.max(0, hudInsets.top) : 0;
  const bottomInset = hudInsets ? Math.max(0, hudInsets.bottom) : 0;
  const safeTop = topInset + 24;
  const safeBottom = Math.max(safeTop + 80, h - bottomInset - 28);
  const labelSafeBottom = Math.max(safeTop + 60, h - bottomInset - 44);
  if (!nodes.length) {
    const targetY = hudInsets
      ? Math.min(safeBottom - 40, Math.max(safeTop + 40, h * 0.38))
      : h * 0.38;
    if (animate && !reducedMotion) {
      cam.targetX = viewCx;
      cam.targetY = targetY;
      cam.targetScale = 1;
    } else {
      cam.x = viewCx;
      cam.y = targetY;
      cam.scale = 1;
      cam.targetX = cam.targetY = cam.targetScale = null;
    }
    return;
  }
  const xs = [0, ...nodes.map((n) => n.x)].sort((a, b) => a - b);
  const ys = [0, ...nodes.map((n) => n.y)].sort((a, b) => a - b);
  const lo = nodes.length > 24 ? Math.floor(xs.length * 0.04) : 0;
  const hi = nodes.length > 24 ? Math.ceil(xs.length * 0.96) - 1 : xs.length - 1;
  const bw = Math.max(240, xs[hi]! - xs[lo]!);
  const bh = Math.max(240, ys[hi]! - ys[lo]!);
  const availW = Math.max(120, visW - (hudInsets && w <= 520 ? 96 : 150));
  const availH = hudInsets ? Math.max(80, labelSafeBottom - safeTop) : h - 170;
  const targetScale = Math.min(
    1.22,
    Math.max(0.28, Math.min(availW / bw, availH / bh)),
  );
  const effectiveCy = hudInsets ? (safeTop + labelSafeBottom) / 2 : viewCy;
  const targetX = viewCx - ((xs[lo]! + xs[hi]!) / 2) * targetScale;
  const targetY = effectiveCy - ((ys[lo]! + ys[hi]!) / 2) * targetScale;
  if (animate && !reducedMotion) {
    cam.targetScale = targetScale;
    cam.targetX = targetX;
    cam.targetY = targetY;
  } else {
    cam.scale = targetScale;
    cam.x = targetX;
    cam.y = targetY;
    cam.targetX = cam.targetY = cam.targetScale = null;
  }
}

export function applyZoomBy(
  cam: ObservatoryCamera,
  w: number,
  h: number,
  hasSelection: boolean,
  factor: number,
  animate: boolean,
  reducedMotion: boolean,
  px?: number,
  py?: number,
): void {
  const { cx: viewCx, cy: viewCy } = computeVisibleMetrics(w, h, hasSelection);
  const anchorX = px ?? viewCx;
  const anchorY = py ?? viewCy;
  const baseS = cam.targetScale ?? cam.scale;
  const baseX = cam.targetX ?? cam.x;
  const baseY = cam.targetY ?? cam.y;
  const nextS = Math.min(3.5, Math.max(0.22, baseS * factor));
  const nextX = anchorX - ((anchorX - baseX) / baseS) * nextS;
  const nextY = anchorY - ((anchorY - baseY) / baseS) * nextS;
  if (animate && !reducedMotion) {
    cam.targetScale = nextS;
    cam.targetX = nextX;
    cam.targetY = nextY;
  } else {
    cam.scale = nextS;
    cam.x = nextX;
    cam.y = nextY;
    cam.targetX = cam.targetY = cam.targetScale = null;
  }
}

export function applyCenterOnNode(
  cam: ObservatoryCamera,
  node: SimGraphNode,
  w: number,
  h: number,
  hasSelection: boolean,
  animate: boolean,
  reducedMotion: boolean,
): void {
  const { cx: viewCx, cy: viewCy } = computeVisibleMetrics(w, h, hasSelection);
  const nextS = Math.max(cam.scale, 1.02);
  const tx = viewCx - node.x * nextS;
  const ty = viewCy - node.y * nextS;
  if (animate && !reducedMotion) {
    cam.targetScale = nextS;
    cam.targetX = tx;
    cam.targetY = ty;
  } else {
    cam.scale = nextS;
    cam.x = tx;
    cam.y = ty;
    cam.targetX = cam.targetY = cam.targetScale = null;
  }
}

export interface FrameStepContext {
  nodes: SimGraphNode[];
  edges: SimGraphEdge[];
  comets: LiveRecallComet[];
  cam: ObservatoryCamera;
  hoverUid: string | null;
  dragUid: string | null;
  selectedUid: string | null;
  focusMix: number;
  visualFocusUid: string | null;
  reticleAngle: number;
  alpha: number;
  animTime: number;
  breatheUntilMs: number;
  physicsAccum: number;
  dragReleasedAtMs: number | null;
}

export interface FrameStepResult {
  readonly dirtyDraw: boolean;
  readonly needMore: boolean;
}

const PHYSICS_DT = 1 / 60;
const MAX_POST_DRAG_SETTLE_MS = 900;

export function stepObservatoryFrame(
  st: FrameStepContext,
  dt: number,
  reduced: boolean,
  hidden: boolean,
): FrameStepResult {
  let dirtyDraw = false;
  let needMore = false;

  if (!reduced && !hidden) {
    st.animTime += dt;
  }

  const targetFocus = st.hoverUid || st.selectedUid ? 1 : 0;
  if (Math.abs(targetFocus - st.focusMix) > 0.008) {
    st.focusMix = reduced
      ? targetFocus
      : st.focusMix + (targetFocus - st.focusMix) * (1 - Math.exp(-15 * dt));
    dirtyDraw = true;
    needMore = !reduced;
  } else if (st.focusMix !== targetFocus) {
    st.focusMix = targetFocus;
    if (targetFocus === 0) st.visualFocusUid = null;
    dirtyDraw = true;
  }

  if (st.reticleAngle > 0.002) {
    st.reticleAngle = reduced ? 0 : st.reticleAngle * Math.exp(-10 * dt);
    if (st.reticleAngle <= 0.002) st.reticleAngle = 0;
    else needMore = true;
    dirtyDraw = true;
  }

  const cam = st.cam;
  if (cam.targetX !== null && cam.targetY !== null && cam.targetScale !== null) {
    const k = reduced ? 1 : 1 - Math.exp(-13.4 * dt);
    cam.x += (cam.targetX - cam.x) * k;
    cam.y += (cam.targetY - cam.y) * k;
    cam.scale += (cam.targetScale - cam.scale) * k;
    if (
      Math.abs(cam.targetX - cam.x) < 0.4 &&
      Math.abs(cam.targetY - cam.y) < 0.4 &&
      Math.abs(cam.targetScale - cam.scale) < 0.004
    ) {
      cam.x = cam.targetX;
      cam.y = cam.targetY;
      cam.scale = cam.targetScale;
      cam.targetX = cam.targetY = cam.targetScale = null;
    } else {
      needMore = true;
    }
    dirtyDraw = true;
  }

  for (const n of st.nodes) {
    if (n.birthAnim !== undefined && n.birthAnim < 1) {
      n.birthAnim = reduced
        ? 1
        : Math.min(1, n.birthAnim + (1.12 - n.birthAnim) * Math.min(1, dt * 10));
      if (n.birthAnim > 0.995) n.birthAnim = 1;
      else needMore = true;
      dirtyDraw = true;
    }
    if (n.sonarT !== undefined) {
      n.sonarT += dt / 1.2;
      if (n.sonarT >= 1) n.sonarT = undefined;
      else needMore = true;
      dirtyDraw = true;
    }
    if (n.recalledT !== undefined) {
      n.recalledT += dt / 0.95;
      if (n.recalledT >= 1) n.recalledT = undefined;
      else needMore = true;
      dirtyDraw = true;
    }
  }

  for (const e of st.edges) {
    if (e.drawProgress < 1) {
      e.drawProgress = reduced ? 1 : Math.min(1, e.drawProgress + dt * 2.4);
      if (e.drawProgress < 1) needMore = true;
      dirtyDraw = true;
    }
  }

  for (let i = st.comets.length - 1; i >= 0; i -= 1) {
    const c = st.comets[i]!;
    c.p += dt * 1.9;
    if (c.p >= 1) {
      c.target.recalledT = 0;
      st.comets.splice(i, 1);
    }
    needMore = true;
    dirtyDraw = true;
  }

  if (st.alpha > 0.004 || st.dragUid !== null) {
    const isSettling = st.dragUid === null && st.dragReleasedAtMs !== null;
    st.physicsAccum = Math.min(st.physicsAccum + dt, PHYSICS_DT * 3);
    let stepped = false;
    while (st.physicsAccum >= PHYSICS_DT) {
      st.physicsAccum -= PHYSICS_DT;
      stepGraphPhysics(st.nodes, st.edges, st.dragUid, Math.max(st.alpha, st.dragUid ? 0.1 : 0));
      stepped = true;
      if (st.dragUid === null) st.alpha *= isSettling ? 0.86 : 0.9;
    }
    if (st.dragUid === null) {
      let maxSpeedSq = 0;
      if (stepped) {
        for (const node of st.nodes) {
          maxSpeedSq = Math.max(maxSpeedSq, node.vx * node.vx + node.vy * node.vy);
        }
      }
      const settleElapsed = st.dragReleasedAtMs !== null ? performance.now() - st.dragReleasedAtMs : 0;
      if (
        st.alpha <= 0.004 ||
        (stepped && st.alpha < 0.025 && maxSpeedSq < 0.04) ||
        (isSettling && settleElapsed >= MAX_POST_DRAG_SETTLE_MS)
      ) {
        st.alpha = 0;
        st.dragReleasedAtMs = null;
        st.physicsAccum = 0;
        for (const node of st.nodes) {
          node.vx = 0;
          node.vy = 0;
        }
      } else {
        needMore = true;
      }
    } else {
      needMore = true;
    }
    dirtyDraw = true;
  }

  if (!reduced && !hidden && Date.now() < st.breatheUntilMs) {
    dirtyDraw = true;
    needMore = true;
  }

  return { dirtyDraw, needMore };
}
