import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  COME_BACK_K,
  CUT_SOFT_MOST_PX,
  MOVE_EASE_LINEAR_CSS,
  MOVE_END,
  MOVE_K,
  MOVE_K_EXP,
  comeBackPath,
  comeTurned,
  createComeWayPlan,
  cutSoftPx,
  evaluateComeWay,
  foldLookValues,
  moveAt,
  moveMs,
  movePath,
  moveStopPoints,
  quantizeHeightPx,
} from "./monoid-move-motion";

describe("monoid-move-motion analytical spring", () => {
  it("matches exact AFK-surf/invar constants and --h-ease-move token", () => {
    expect(MOVE_K).toBe(7.4);
    expect(MOVE_K_EXP).toBeCloseTo(0.00061125276113, 12);
    expect(MOVE_END).toBeCloseTo(0.994865476807, 10);

    // COME_BACK_K satisfies (1 + k3 + k3^2 / 2) * exp(-k3) = (1 + 7.4) * exp(-7.4)
    const lhs = (1 + COME_BACK_K + (COME_BACK_K * COME_BACK_K) / 2) * Math.exp(-COME_BACK_K);
    const rhs = (1 + MOVE_K) * MOVE_K_EXP;
    expect(lhs).toBeCloseTo(rhs, 12);

    const motionCssPath = path.resolve(
      process.cwd(),
      "../packages/shared-ui/src/tokens/motion.css",
    );
    const motionCss = fs.readFileSync(motionCssPath, "utf8");
    expect(motionCss).toContain(`--h-ease-move: ${MOVE_EASE_LINEAR_CSS};`);
  });

  it("computes symmetric distance-scaled durations snapped to 50ms in [200, 500]", () => {
    expect(moveMs(-10)).toBe(200);
    expect(moveMs(0)).toBe(200);
    expect(moveMs(11)).toBe(200);
    expect(moveMs(12)).toBe(250);
    expect(moveMs(64)).toBe(250);
    expect(moveMs(99)).toBe(250);
    expect(moveMs(100)).toBe(300);
    expect(moveMs(180)).toBe(300);
    expect(moveMs(277)).toBe(300);
    expect(moveMs(278)).toBe(350);
    expect(moveMs(480)).toBe(350);
    expect(moveMs(544)).toBe(350);
    expect(moveMs(545)).toBe(400);
    expect(moveMs(899)).toBe(400);
    expect(moveMs(900)).toBe(450);
    expect(moveMs(1344)).toBe(450);
    expect(moveMs(1345)).toBe(500);
    expect(moveMs(100_000)).toBe(500);
    expect(moveMs(Number.POSITIVE_INFINITY)).toBe(500);
    expect(moveMs(Number.NEGATIVE_INFINITY)).toBe(200);
    expect(moveMs(Number.NaN)).toBe(200);
    expect(moveAt(Number.NaN)).toBe(0);
    expect(moveAt(Number.POSITIVE_INFINITY)).toBe(1);
    expect(moveAt(Number.NEGATIVE_INFINITY)).toBe(0);
  });

  it("evaluates moveAt(t) at canonical Invar checkpoints with monotonicity and zero overshoot", () => {
    const checkpoints: Array<[number, number]> = [
      [0.0, 0.0],
      [0.1, 0.1707],
      [0.2, 0.4377],
      [0.3, 0.6536],
      [0.4, 0.7989],
      [0.5, 0.8884],
      [0.6, 0.9407],
      [0.7, 0.9702],
      [0.8, 0.9865],
      [0.9, 0.9953],
      [1.0, 1.0],
    ];
    for (const [t, expected] of checkpoints) {
      expect(moveAt(t)).toBeCloseTo(expected, 4);
    }

    let prev = -1;
    for (let i = 0; i <= 200; i += 1) {
      const value = moveAt(i / 200);
      expect(value).toBeGreaterThanOrEqual(prev);
      expect(value).toBeLessThanOrEqual(1);
      prev = value;
    }
  });

  it("produces exact 100% symmetric open/close rest trajectories via evaluateComeWay", () => {
    const fullH = 340;
    const openPlan = createComeWayPlan(0, 0, fullH);
    const closePlan = createComeWayPlan(fullH, 0, 0);

    expect(openPlan.durMs).toBe(350);
    expect(closePlan.durMs).toBe(openPlan.durMs);
    expect(openPlan.turn).toBeNull();
    expect(closePlan.turn).toBeNull();

    for (let t = 0; t <= openPlan.durMs; t += 10) {
      const [openH, openV] = evaluateComeWay(openPlan, fullH, t);
      const [closeH, closeV] = evaluateComeWay(closePlan, 0, t);
      expect(openH).toBeGreaterThanOrEqual(0);
      expect(openH).toBeLessThanOrEqual(fullH + 1e-9);
      expect(closeH).toBeGreaterThanOrEqual(0);
      expect(closeH).toBeLessThanOrEqual(fullH + 1e-9);
      expect(openH + closeH).toBeCloseTo(fullH, 9);
      expect(openV + closeV).toBeCloseTo(0, 9);
      expect(openH / fullH).toBeCloseTo(moveAt(t / openPlan.durMs), 9);
    }
  });

  it("preserves C⁰ position, C¹ velocity, and C² acceleration continuity across mid-flight turnaround", () => {
    // Open 0 -> 320px (350ms), interrupt at t = 60ms (near peak upward speed) and reverse to 0px.
    const openPlan = createComeWayPlan(0, 0, 320);
    const [midH, midV] = evaluateComeWay(openPlan, 320, 60);
    expect(midH).toBeGreaterThan(80);
    expect(midH).toBeLessThan(220);
    expect(midV).toBeGreaterThan(0.5);

    const reversePlan = createComeWayPlan(midH, midV, 0);
    expect(reversePlan.turn).not.toBeNull();
    const turn = reversePlan.turn!;
    expect(turn.t1).toBeGreaterThan(0);
    expect(turn.s).toBeGreaterThan(0);
    expect(turn.dur).toBeGreaterThanOrEqual(200);

    // At t = 0+: position and velocity match interrupted state exactly (no 1-frame velocity snap).
    const [h0, v0] = evaluateComeWay(reversePlan, 0, 0);
    expect(h0).toBeCloseTo(midH, 9);
    expect(v0).toBeCloseTo(midV, 9);

    // At turnaround apex t = t1: position = midH + turn.s, velocity = 0 from BOTH sides.
    const eps = 1e-4;
    const [hBefore, vBefore] = evaluateComeWay(reversePlan, 0, turn.t1 - eps);
    const [hApex, vApex] = evaluateComeWay(reversePlan, 0, turn.t1);
    const [hAfter, vAfter] = evaluateComeWay(reversePlan, 0, turn.t1 + eps);

    expect(hApex).toBeCloseTo(midH + turn.s, 7);
    expect(Math.abs(vApex)).toBeLessThan(1e-7);
    expect(hBefore).toBeCloseTo(hApex, 4);
    expect(hAfter).toBeCloseTo(hApex, 4);
    expect(vBefore).toBeGreaterThan(0);
    expect(vAfter).toBeLessThan(0);

    // Acceleration before t1 equals -turn.a; acceleration after t1 matches -turn.a (C² continuity).
    const accBefore = (vApex - vBefore) / eps;
    const accAfter = (vAfter - vApex) / eps;
    expect(accBefore).toBeCloseTo(-turn.a, 4);
    expect(accAfter).toBeCloseTo(-turn.a, 3);

    // Return leg settles cleanly at 0 with zero negative overshoot.
    const [hEnd, vEnd] = evaluateComeWay(reversePlan, 0, reversePlan.durMs);
    expect(hEnd).toBe(0);
    expect(vEnd).toBe(0);

    let prev = hApex;
    for (let dt = 2; dt <= turn.dur; dt += 4) {
      const [h] = evaluateComeWay(reversePlan, 0, turn.t1 + dt);
      expect(h).toBeLessThanOrEqual(prev + 1e-6);
      expect(h).toBeGreaterThanOrEqual(0);
      prev = h;
    }
  });

  it("supports same-direction retargeting with velocity continuity and liveGoal growth mid-flight", () => {
    const plan = createComeWayPlan(0, 0, 140);
    const [h1, v1] = evaluateComeWay(plan, 140, 80);

    // Live goal grows from 140 to 260 mid-flight on the same timeline without restarting.
    const [hGrown] = evaluateComeWay(plan, 260, 80);
    expect(hGrown).toBeGreaterThan(h1);
    const [hEnd, vEnd] = evaluateComeWay(plan, 260, plan.durMs);
    expect(hEnd).toBe(260);
    expect(vEnd).toBe(0);

    // Same-direction movePath preserves initial velocity at t = 0 and converges to 0 at t = dur.
    const retarget = createComeWayPlan(h1, v1, 300);
    expect(retarget.turn).toBeNull();
    const [rh0, rv0] = evaluateComeWay(retarget, 300, 0);
    expect(rh0).toBeCloseTo(h1, 9);
    expect(rv0).toBeCloseTo(v1, 9);
    const [rhEnd, rvEnd] = evaluateComeWay(retarget, 300, retarget.durMs);
    expect(rhEnd).toBe(300);
    expect(rvEnd).toBe(0);
  });

  it("handles movePath, moveStopPoints, comeTurned, and comeBackPath boundary inputs safely", () => {
    expect(movePath(100, 0, 0, 300)).toEqual([100, 0]);
    expect(movePath(100, 0, 300, 300)).toEqual([0, 0]);
    expect(movePath(100, 0, 10, 0)).toEqual([0, 0]);
    expect(moveStopPoints(0)).toBe(0);
    expect(moveStopPoints(1.0)).toBeGreaterThan(25);

    const zeroVelTurn = comeTurned(0, 120);
    expect(zeroVelTurn.t1).toBe(0);
    expect(zeroVelTurn.s).toBe(0);
    expect(zeroVelTurn.dur).toBe(300);

    const zeroFarTurn = comeTurned(0.6, 0);
    expect(zeroFarTurn.t1).toBeGreaterThan(0);
    expect(zeroFarTurn.s).toBeGreaterThan(0);
    expect(zeroFarTurn.dur).toBeGreaterThanOrEqual(200);

    expect(comeBackPath(100, 0.01, 0.5, 0, 300)).toEqual([100, 0]);
    expect(comeBackPath(100, 0.01, 0.5, 300, 300)).toEqual([0, 0]);
    expect(comeBackPath(100, 0.01, 0.5, 10, 0)).toEqual([0, 0]);
  });

  it("quantizes heights directionally on physical pixel grid and computes dynamic 24px soft cut", () => {
    // Opening (ceil) vs closing (floor) at DPR 2
    expect(quantizeHeightPx(10.1, 0, 100, 2)).toBe(10.5);
    expect(quantizeHeightPx(10.4, 100, 0, 2)).toBe(10);
    expect(quantizeHeightPx(100.2, 0, 100, 2)).toBe(100);
    expect(quantizeHeightPx(-2, 100, 0, 2)).toBe(0);

    // Dynamic 24px soft bottom feather: clamp(min(24, H - h, h / 2), 0, 24)
    expect(CUT_SOFT_MOST_PX).toBe(24);
    expect(cutSoftPx(0, 200)).toBe(0);
    expect(cutSoftPx(10, 200)).toBe(5);
    expect(cutSoftPx(48, 200)).toBe(24);
    expect(cutSoftPx(120, 200)).toBe(24);
    expect(cutSoftPx(190, 200)).toBe(10);
    expect(cutSoftPx(200, 200)).toBe(0);
    expect(cutSoftPx(220, 200)).toBe(0);
  });

  it("evaluates optional foldLookValues accurately across [0, 1]", () => {
    expect(foldLookValues(0)).toEqual({ opacity: 0, scale: 0.96, translateY: -10 });
    expect(foldLookValues(1)).toEqual({ opacity: 1, scale: 1, translateY: 0 });
    const mid = foldLookValues(0.48);
    expect(mid.opacity).toBeCloseTo(0.5, 6);
    expect(mid.scale).toBeCloseTo(0.9792, 6);
    expect(mid.translateY).toBeCloseTo(-5.2, 6);
  });
});
