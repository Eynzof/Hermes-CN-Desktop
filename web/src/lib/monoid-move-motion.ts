/**
 * Exact TypeScript port of AFK-surf/invar's critically damped Move spring,
 * distance-scaled duration (`move_ms`), C² velocity-preserving turnaround
 * (`come_turned` + `come_back_path` + `come_way_by`), and soft-cut feather (`cut_soft`).
 *
 * Source ground truth:
 * - invar/packages/flex/src/00_init_order.pion:243-260
 * - invar/packages/flex/src/move.pion:37-305, 468-503, 1042-1053
 * - invar/packages/ui/src/draw.pion:668-676 & 00_init_order.pion:736
 */

export const MOVE_K = 7.4;
export const MOVE_K_EXP = Math.exp(-MOVE_K);
export const MOVE_END = 1 - (1 + MOVE_K) * MOVE_K_EXP; // 0.994865476807...
export const MOVE_WHOLE_FRAMES_MS = 50;
export const MOVE_LEAST_MS = 200;
export const MOVE_MOST_MS = 500;
export const TURN_JUDGED_FROM = 0.05; // px/ms (~0.83px per 16.67ms frame)
export const MOVE_START_GAIN = 1 + ((1 + MOVE_K) * MOVE_K_EXP) / MOVE_END;
export const COME_TURN_ROUNDS = 12;
export const CUT_SOFT_MOST_PX = 24;
export const FOLD_FAR_PX = 240;

// Precomputed solution to (1 + k3 + k3^2/2) * exp(-k3) = (1 + 7.4) * exp(-7.4)
export const COME_BACK_K = 9.240887628168;

/** Distance-scaled symmetric duration snapped to 50ms whole-frame steps in [200, 500]. */
export function moveMs(distancePx: number): number {
  if (distancePx === Number.POSITIVE_INFINITY) return MOVE_MOST_MS;
  const d = Number.isFinite(distancePx) && distancePx > 0 ? distancePx : 0;
  const snapped =
    Math.round((200 + 7.5 * Math.sqrt(d)) / MOVE_WHOLE_FRAMES_MS) * MOVE_WHOLE_FRAMES_MS;
  return Math.max(MOVE_LEAST_MS, Math.min(MOVE_MOST_MS, snapped));
}

/** Normalized critically damped Move curve f(t) in [0, 1] from rest (zero overshoot). */
export function moveAt(t: number): number {
  if (!Number.isFinite(t)) return t === Number.POSITIVE_INFINITY ? 1 : 0;
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  const x = MOVE_K * t;
  return (1 - (1 + x) * Math.exp(-x)) / MOVE_END;
}

/** 31-stop CSS linear() string for CSS-only consumers (matches --h-ease-move). */
export const MOVE_EASE_LINEAR_CSS = `linear(${Array.from({ length: 31 }, (_, i) =>
  moveAt(i / 30).toFixed(4),
).join(", ")})`;

/** Offset from target & velocity (px/ms) at t ms into dur, starting at offset d with velocity v. */
export function movePath(d: number, v: number, t: number, dur: number): [number, number] {
  if (dur <= 0 || t >= dur) return [0, 0];
  if (t <= 0) return [d, v];
  const w = MOVE_K / dur;
  const b = v + w * d;
  const s = (MOVE_K * t) / dur;
  const e = Math.exp(-s);
  const db = d + b * t;
  const x = db * e;
  const xv = (b - w * db) * e;
  const xt = (d + b * dur) * MOVE_K_EXP;
  const m = (1 - (1 + s) * e) / MOVE_END;
  const mv = (s * e * w) / MOVE_END;
  return [x - xt * m, xv - xt * mv];
}

/** Stopping carry distance (px) for velocity v (px/ms) under Move spring. */
export function moveStopPoints(v: number): number {
  const speed = Math.abs(v);
  if (speed <= 0) return 0;
  let d = speed * MOVE_LEAST_MS;
  for (let i = 0; i < 8; i += 1) {
    d = (speed * moveMs(d)) / MOVE_K;
  }
  return d;
}

function comeTurnWeight(v: number): number {
  const x = v / TURN_JUDGED_FROM;
  const x2 = x * x;
  return 1 / (1 + x2 * x2 * x2);
}

function comeMoveMs(far: number): number {
  return Math.abs(far) < 0.5 ? 0 : moveMs(Math.abs(far));
}

export interface ComeTurn {
  readonly v: number;
  readonly far: number;
  readonly t1: number; // braking duration (ms)
  readonly s: number; // signed carry distance during braking (px)
  readonly a: number; // positive braking deceleration magnitude (px/ms^2)
  readonly dur: number; // return leg duration (ms)
  readonly w: number; // rest-Move blend weight in (0, 1]
}

/** Compute C² braking + return turnaround parameters when v opposes (goal - from). */
export function comeTurned(v: number, far: number): ComeTurn {
  const speed = Math.abs(v);
  if (speed <= 0) {
    return { v: 0, far, t1: 0, s: 0, a: 1, dur: comeMoveMs(far), w: 1 };
  }
  const w = comeTurnWeight(v);
  const stop = moveStopPoints(v);
  const aStop = stop > 0 ? (speed * speed) / (2 * stop) : 1;
  let s = 0;
  let a = aStop;
  let t1 = 0;
  let dur = 0;

  for (let i = 0; i < COME_TURN_ROUNDS; i += 1) {
    const d = Math.abs(far) + s;
    t1 = speed / a;
    dur = comeMoveMs(d);
    const om = dur > 0 ? MOVE_K / dur : 0;
    const aMove = om * om * d * MOVE_START_GAIN;
    if (aMove <= 0) {
      s = (speed * speed) / (2 * a);
      break;
    }
    const prevA = a;
    a = Math.exp(w * Math.log(aMove) + (1 - w) * Math.log(aStop));
    s = (speed * speed) / (2 * a);
    if (Math.abs(a - prevA) <= 1e-12 * a) break;
  }

  t1 = speed / a;
  dur = comeMoveMs(Math.abs(far) + s);
  return { v, far, t1, s: v > 0 ? s : -s, a, dur, w };
}

/** 3rd-order critically damped return path matching turnaround acceleration a at t = 0. */
export function comeBackPath(
  d: number,
  a: number,
  w: number,
  t: number,
  dur: number,
): [number, number] {
  if (dur <= 0 || t >= dur) return [0, 0];
  if (t <= 0) return [d, 0];
  const wm = w * w * (w * w);
  const k = wm * MOVE_K + (1 - wm) * COME_BACK_K;
  const om = k / dur;
  const c1 = om * d;
  const x = (k * t) / dur;
  const e = Math.exp(-x);
  const left = Math.exp(-k);
  const end2 = 1 - (1 + k) * left;
  const end3 = 1 - (1 + k + (k * k) / 2) * left;
  const m =
    (wm * (1 - (1 + x) * e)) / end2 +
    ((1 - wm) * (1 - (1 + x + (x * x) / 2) * e)) / end3;
  const mv =
    (wm * x * e * om) / end2 + (((1 - wm) * (x * x)) / 2) * e * om / end3;
  const mm = (wm * om * om) / end2;
  const aTo = d >= 0 ? a : -a;
  const c2 = (om * om * d - aTo + (d + c1 * dur) * left * mm) / (2 - dur * dur * left * mm);
  const p = d + c1 * t + c2 * t * t;
  const y = p * e;
  const yv = (c1 + 2 * c2 * t - om * p) * e;
  const yt = (d + c1 * dur + c2 * dur * dur) * left;
  return [y - yt * m, yv - yt * mv];
}

export interface ComeWayPlan {
  readonly from: number;
  readonly v: number;
  readonly plan: number;
  readonly durMs: number;
  readonly turn: ComeTurn | null;
}

/** Precompute immutable trajectory plan at toggle instant (mirrors Invar ComeKept). */
export function createComeWayPlan(
  from: number,
  v: number,
  plan: number,
  fixedDurMs?: number,
): ComeWayPlan {
  const far = plan - from;
  if (v * far > 0) {
    return {
      from,
      v,
      plan,
      durMs: fixedDurMs !== undefined ? fixedDurMs : moveMs(Math.abs(far)),
      turn: null,
    };
  }
  if (Math.abs(v) < 1e-6) {
    const baseDur = comeMoveMs(far);
    return {
      from,
      v: 0,
      plan,
      durMs: baseDur > 0 && fixedDurMs !== undefined ? fixedDurMs : baseDur,
      turn: null,
    };
  }
  const turn = comeTurned(v, far);
  return { from, v, plan, durMs: turn.t1 + turn.dur, turn };
}

/** Evaluate (heightPx, velocityPxPerMs) at elapsed t ms, supporting liveGoal changes mid-flight. */
export function evaluateComeWay(
  way: ComeWayPlan,
  liveGoal: number,
  t: number,
): [number, number] {
  const { from, v, plan, durMs, turn } = way;
  if (durMs <= 0 || t >= durMs) return [Math.max(0, liveGoal), 0];
  if (t <= 0) return [Math.max(0, from), v];

  if (v * (plan - from) > 0) {
    const [off, ov] = movePath(from - liveGoal, v, t, durMs);
    return [Math.max(0, liveGoal + off), ov];
  }
  if (!turn) {
    const far = liveGoal - from;
    const [off, ov] = movePath(-far, 0, t, durMs);
    return [Math.max(0, from + far + off), ov];
  }
  if (t <= turn.t1) {
    const g = v > 0 ? -turn.a : turn.a;
    return [Math.max(0, from + v * t + 0.5 * g * t * t), v + g * t];
  }
  const [off, ov] = comeBackPath(
    from + turn.s - liveGoal,
    turn.a,
    turn.w,
    t - turn.t1,
    turn.dur,
  );
  return [Math.max(0, liveGoal + off), ov];
}

/** Directional physical-pixel quantization (ceil opening, floor closing) to prevent subpixel jitter. */
export function quantizeHeightPx(raw: number, from: number, goal: number, dpr: number): number {
  const h = Math.max(0, raw);
  const g = dpr > 0 ? dpr : 1;
  if (goal < from) {
    return Math.max(Math.floor(h * g + 1e-6) / g, goal);
  }
  if (goal > from) {
    return Math.min(Math.ceil(h * g - 1e-6) / g, goal);
  }
  return Math.floor(h * g + 0.5) / g;
}

/** Dynamic soft bottom clip feather in px: clamp(min(24, H - h, h / 2), 0, 24). */
export function cutSoftPx(visibleHeight: number, fullHeight: number): number {
  const overflowBottom = Math.max(0, fullHeight - visibleHeight);
  return Math.max(0, Math.min(CUT_SOFT_MOST_PX, overflowBottom, visibleHeight * 0.5));
}

/**
 * Optional Monoid `sf::fold_look_node` curve (ONLY for non-tool accordion/inspector `mode="fold"`).
 * Source: monoid/pion/ui/packages/sf/src/agent_stats_node.pion:266-273 & 00_init_order.pion:173-186.
 */
export function foldLookValues(progress: number): {
  opacity: number;
  scale: number;
  translateY: number;
} {
  const p = Math.max(0, Math.min(1, progress));
  const shut = 1 - p;
  return {
    opacity: Math.max(0, Math.min(1, (p - 0.08) / 0.8)),
    scale: 1 - 0.04 * shut, // 0.96 -> 1.0 about 50% 0%
    translateY: shut === 0 ? 0 : -10 * shut, // -10px -> 0px
  };
}

/** Shared reduced-motion check honoring both `data-reduced-motion` and OS media preference. */
export function prefersReducedMotion(): boolean {
  if (typeof window === "undefined") return false;
  if (
    typeof document !== "undefined" &&
    document.documentElement?.hasAttribute("data-reduced-motion")
  ) {
    return true;
  }
  if (typeof window.matchMedia !== "function") return false;
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}
