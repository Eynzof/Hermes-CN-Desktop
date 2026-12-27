/**
 * Analytic spring & curved J-path motion model for outgoing user message bubble
 * flights and home-to-detail composer landing transitions.
 *
 * Pure math + WAAPI keyframe generators (zero DOM reads/writes) so every curve
 * is deterministic, 100% unit-testable, and runs strictly on the GPU compositor
 * without per-frame layout reflow.
 */

// ── Outgoing bubble flight constants (1:1 spring timing) ────────────────────
export const SEND_WIDTH_END_MS = 475;
export const SEND_POS_X_END_MS = 620;
export const SEND_POS_Y_END_MS = 675;
export const SEND_BUBBLE_SCALE_END_MS = 795;
export const SEND_FLIGHT_DURATION_MS = 680;
export const SEND_MATERIAL_MS = 150;
export const SEND_COLOR_SWAP_START_MS = 85;
export const SEND_COLOR_SWAP_END_MS = 150;
export const SEND_POS_DELAY_MS = 20;
export const SEND_Y_LAG_MS = 55;
export const SEND_ARC_BOW = 0.24;

// ── Home -> Detail choreography constants ───────────────────────────────────
export const HOME_HERO_LEAVE_MS = 140;
export const HOME_BELOW_LEAVE_MS = 110;
export const COMPOSER_LANDING_MIN_DURATION_MS = 280;
export const COMPOSER_LANDING_MAX_DURATION_MS = 380;
export const COMPOSER_LANDING_SPRING_STIFFNESS = 560;
export const COMPOSER_LANDING_SPRING_RATIO = 1.0;

export const BUBBLE_REST_RADIUS_PX = 20;
export const BUBBLE_TAIL_RADIUS_PX = 6;

const KEYFRAME_SAMPLES = 44;

export interface RectBox {
  top: number;
  left: number;
  width: number;
  height: number;
}

export interface Point2D {
  x: number;
  y: number;
}

export interface BubbleFlightGeometry {
  /** Departing shell box in viewport coordinates. */
  shell: RectBox;
  /** Departing shell corner radius in px. */
  shellRadius: number;
  /** Departing text top-left in viewport coordinates. */
  fromText: Point2D;
  /** Resting bubble box in viewport coordinates. */
  target: RectBox;
  /** Resting bubble text top-left in viewport coordinates. */
  toText: Point2D;
}

export interface BubbleFlightKeyframes {
  durationMs: number;
  shellWidth: number;
  shellHeight: number;
  flyer: Keyframe[];
  shell: Keyframe[];
  content: Keyframe[];
  darkInk: Keyframe[];
  lightInk: Keyframe[];
}

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

/**
 * Analytic unit-mass spring state `(position, velocity)` from `0 -> 1` at `timeS`.
 */
export function analyticSpringState(
  response: number,
  damping: number,
  v0: number,
  timeS: number,
): [number, number] {
  if (timeS <= 0) return [0, v0];
  const omega = (2 * Math.PI) / response;
  if (Math.abs(damping - 1) < 1e-5) {
    const b = omega - v0;
    const decay = Math.exp(-omega * timeS);
    return [
      1 - (1 + b * timeS) * decay,
      (omega * (1 + b * timeS) - b) * decay,
    ];
  }
  if (damping < 1) {
    const a = damping * omega;
    const b = omega * Math.sqrt(1 - damping * damping);
    const c = (a - v0) / b;
    const decay = Math.exp(-a * timeS);
    const cs = Math.cos(b * timeS);
    const sn = Math.sin(b * timeS);
    return [
      1 - decay * (cs + c * sn),
      decay * (a * (cs + c * sn) + b * (sn - c * cs)),
    ];
  }
  const root = Math.sqrt(damping * damping - 1);
  const r1 = -omega * (damping - root);
  const r2 = -omega * (damping + root);
  const c1 = (-v0 - r2) / (r1 - r2);
  const c2 = 1 - c1;
  const e1 = Math.exp(r1 * timeS);
  const e2 = Math.exp(r2 * timeS);
  return [
    1 - c1 * e1 - c2 * e2,
    -c1 * r1 * e1 - c2 * r2 * e2,
  ];
}

/**
 * Spring channel progress with smooth hyperbolic pixel overshoot ceiling.
 */
export function springChannelAt(
  response: number,
  damping: number,
  v0: number,
  delayMs: number,
  endMs: number,
  maxOvershootPx: number,
  distance: number,
  timeMs: number,
): number {
  if (timeMs <= delayMs) return 0;
  if (timeMs >= endMs) return 1;
  const [progress] = analyticSpringState(response, damping, v0, (timeMs - delayMs) / 1000);
  if (progress <= 1) return progress;
  const limit = maxOvershootPx / Math.max(1, Math.abs(distance));
  const over = progress - 1;
  return limit === 0 ? 1 : 1 + (limit * over) / (limit + over);
}

export function sendWidthAt(timeMs: number, widthDelta: number): number {
  return springChannelAt(0.32, 0.88, 2.8, 0, SEND_WIDTH_END_MS, 0, widthDelta, timeMs);
}

export function sendPosXAt(timeMs: number, distance: number): number {
  return springChannelAt(
    0.44,
    0.96,
    0,
    SEND_POS_DELAY_MS,
    SEND_POS_X_END_MS,
    8,
    distance,
    timeMs,
  );
}

export function sendPosYAt(timeMs: number, distance: number): number {
  return springChannelAt(
    0.44,
    0.96,
    0,
    SEND_POS_DELAY_MS + SEND_Y_LAG_MS,
    SEND_POS_Y_END_MS,
    8,
    distance,
    timeMs,
  );
}

/**
 * Shared Y-lagged rise progress (0 -> 1) used by the flying bubble height,
 * vertical trajectory, and preceding timeline row lift so all elements stay in lockstep.
 */
export function sendRiseAt(timeMs: number, distance: number): number {
  if (timeMs <= SEND_POS_DELAY_MS + SEND_Y_LAG_MS) return 0;
  if (timeMs >= SEND_POS_Y_END_MS) return 1;
  const px = sendPosXAt(timeMs, distance);
  const py = sendPosYAt(timeMs, distance);
  const u = clamp(0.5 * (px + py), 0, 1);
  return py * (1 - u * SEND_ARC_BOW * 4 * u * (1 - u));
}

/**
 * Staged bubble scale about bottom-right: ease-out dip `1.0 -> 0.86` over 95ms,
 * then spring expansion from 145ms (`response=0.38, damping=0.72`).
 */
export function sendBubbleScaleAt(timeMs: number): number {
  if (timeMs <= 0 || timeMs >= SEND_BUBBLE_SCALE_END_MS) return 1;
  const dip = 1 - 0.86;
  const uShrink = Math.min(1, timeMs / 95);
  const rem = Math.max(0, 1 - uShrink);
  const shrinkEase = rem <= 0 ? 1 : 1 - Math.pow(rem, 2.2);
  let scale = 1 - dip * shrinkEase;
  if (timeMs > 145) {
    const [p] = analyticSpringState(0.38, 0.72, 0, (timeMs - 145) / 1000);
    scale += dip * p;
  }
  return scale;
}

/**
 * Critically damped spring progress for spatial landing (`stiffness=560, ratio=1.0`),
 * normalized cleanly onto `[0, 1]` across `durationMs` with zero overshoot.
 */
export function composerLandingProgressAt(timeMs: number, durationMs: number): number {
  if (timeMs <= 0) return 0;
  if (timeMs >= durationMs) return 1;
  const response = (2 * Math.PI) / Math.sqrt(COMPOSER_LANDING_SPRING_STIFFNESS);
  const [raw] = analyticSpringState(response, COMPOSER_LANDING_SPRING_RATIO, 0, timeMs / 1000);
  const [endRaw] = analyticSpringState(
    response,
    COMPOSER_LANDING_SPRING_RATIO,
    0,
    durationMs / 1000,
  );
  return endRaw > 0 ? clamp(raw / endRaw, 0, 1) : timeMs / durationMs;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

/**
 * Build synchronized WAAPI keyframe tracks for the outgoing blue user bubble.
 * Every track uses pure compositor properties (`transform`, `opacity`, `clipPath`)
 * on an isolated fixed-size overlay assembly — zero layout reflows.
 */
export function buildBubbleFlightKeyframes(geom: BubbleFlightGeometry): BubbleFlightKeyframes {
  const { shell, shellRadius, fromText, target, toText } = geom;
  const sw = Math.max(1, shell.width);
  const sh = Math.max(1, shell.height);
  const tw = Math.max(1, target.width);
  const th = Math.max(1, target.height);

  const shellWidth = Math.max(sw, tw);
  const shellHeight = Math.max(sh, th);

  const sRight = shell.left + sw;
  const sBottom = shell.top + sh;
  const tRight = target.left + tw;
  const tBottom = target.top + th;

  const flyDx = tRight - sRight;
  const flyDy = tBottom - sBottom;
  const dist = Math.hypot(flyDx, flyDy);
  const widthDelta = tw - sw;

  // Inner text offset so frame 0 places text at the exact textarea origin and
  // lands cleanly at the resting bubble's inner text origin.
  const rawTextDx = fromText.x - (toText.x - flyDx);
  const rawTextDy = fromText.y - (toText.y - flyDy);
  const minTextDx = shell.left - (target.left - flyDx);
  const maxTextDx = sRight - (target.left - flyDx) - Math.min(tw, 24);
  const minTextDy = shell.top - (target.top - flyDy);
  const maxTextDy = sBottom - (target.top - flyDy) - Math.min(th, 20);
  const textDx = clamp(rawTextDx, Math.min(minTextDx, 0), Math.max(maxTextDx, 0));
  const textDy = clamp(rawTextDy, Math.min(minTextDy, 0), Math.max(maxTextDy, 0));

  const durationMs = SEND_FLIGHT_DURATION_MS;
  const flyer: Keyframe[] = [];
  const shellFrames: Keyframe[] = [];
  const content: Keyframe[] = [];

  for (let i = 0; i <= KEYFRAME_SAMPLES; i += 1) {
    const offset = i / KEYFRAME_SAMPLES;
    const t = offset * durationMs;
    const isLast = i === KEYFRAME_SAMPLES;

    const wp = isLast ? 1 : sendWidthAt(t, widthDelta);
    const px = isLast ? 1 : sendPosXAt(t, dist);
    const py = isLast ? 1 : sendPosYAt(t, dist);
    const rise = isLast ? 1 : sendRiseAt(t, dist);
    const sc = isLast ? 1 : sendBubbleScaleAt(t);

    const u = clamp(0.5 * (px + py), 0, 1);
    const bowX = isLast ? 0 : flyDx * (1 - u) * SEND_ARC_BOW * 4 * u * (1 - u);

    const offsetX = isLast ? 0 : flyDx * (px - 1) + bowX;
    const offsetY = isLast ? 0 : flyDy * (rise - 1);

    const pw = isLast ? tw : Math.max(1, tw + (sw - tw) * (1 - wp));
    const ph = isLast ? th : Math.max(1, th + (sh - th) * (1 - rise));
    const insetTop = Math.max(0, shellHeight - ph);
    const insetLeft = Math.max(0, shellWidth - pw);

    const rp = isLast ? 1 : clamp(Math.min(wp, rise), 0, 1);
    const halfMin = Math.min(pw, ph) / 2;
    const rMain = Math.min(shellRadius + (BUBBLE_REST_RADIUS_PX - shellRadius) * rp, halfMin);
    const rTail = Math.min(shellRadius + (BUBBLE_TAIL_RADIUS_PX - shellRadius) * rp, halfMin);

    const materialAlpha = isLast ? 1 : clamp(t / SEND_MATERIAL_MS, 0, 1);

    const curTextDx = isLast ? 0 : textDx * (1 - wp);
    const curTextDy = isLast ? 0 : textDy * (1 - rise);

    flyer.push({
      offset,
      transform: `translate3d(${round2(offsetX)}px, ${round2(offsetY)}px, 0px) scale(${round4(sc)})`,
    });

    shellFrames.push({
      offset,
      opacity: round4(materialAlpha),
      clipPath: `inset(${round2(insetTop)}px 0px 0px ${round2(insetLeft)}px round ${round2(rMain)}px ${round2(rMain)}px ${round2(rTail)}px ${round2(rMain)}px)`,
    });

    content.push({
      offset,
      transform: `translate3d(${round2(curTextDx)}px, ${round2(curTextDy)}px, 0px)`,
    });
  }

  const swapStart = SEND_COLOR_SWAP_START_MS / durationMs;
  const swapEnd = SEND_COLOR_SWAP_END_MS / durationMs;
  const darkInk: Keyframe[] = [
    { offset: 0, opacity: 1 },
    { offset: round4(swapStart), opacity: 1 },
    { offset: round4(swapEnd), opacity: 0 },
    { offset: 1, opacity: 0 },
  ];
  const lightInk: Keyframe[] = [
    { offset: 0, opacity: 0 },
    { offset: round4(swapStart), opacity: 0 },
    { offset: round4(swapEnd), opacity: 1 },
    { offset: 1, opacity: 1 },
  ];

  return {
    durationMs,
    shellWidth,
    shellHeight,
    flyer,
    shell: shellFrames,
    content,
    darkInk,
    lightInk,
  };
}

/**
 * Build synchronized WAAPI keyframes lifting the preceding timeline messages
 * on the exact same `sendRiseAt` curve as the rising blue bubble.
 */
export function buildTimelineLiftKeyframes(
  deltaY: number,
  flightDistance: number,
): { durationMs: number; keyframes: Keyframe[] } {
  const durationMs = SEND_FLIGHT_DURATION_MS;
  const keyframes: Keyframe[] = [];
  const dist = Math.max(1, flightDistance);

  for (let i = 0; i <= KEYFRAME_SAMPLES; i += 1) {
    const offset = i / KEYFRAME_SAMPLES;
    const t = offset * durationMs;
    const rise = i === KEYFRAME_SAMPLES ? 1 : sendRiseAt(t, dist);
    const curY = i === KEYFRAME_SAMPLES ? 0 : deltaY * (1 - rise);
    keyframes.push({
      offset,
      transform: `translate3d(0px, ${round2(curY)}px, 0px)`,
    });
  }

  return { durationMs, keyframes };
}

/**
 * Build pure-GPU, 1:1 non-scaled critically-damped spring keyframes for the
 * home -> detail composer descent (`scale = 1`, zero horizontal text stretching).
 */
export function buildComposerLandingKeyframes(
  deltaX: number,
  deltaY: number,
  durationMs: number,
): Keyframe[] {
  const steps = 32;
  const keyframes: Keyframe[] = [];
  for (let i = 0; i <= steps; i += 1) {
    const offset = i / steps;
    const t = offset * durationMs;
    const p = i === steps ? 1 : composerLandingProgressAt(t, durationMs);
    const curX = i === steps ? 0 : deltaX * (1 - p);
    const curY = i === steps ? 0 : deltaY * (1 - p);
    keyframes.push({
      offset,
      transform: `translate3d(${round2(curX)}px, ${round2(curY)}px, 0px)`,
    });
  }
  return keyframes;
}
