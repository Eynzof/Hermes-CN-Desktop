import { describe, expect, it } from "vitest";
import {
  COMPOSER_LANDING_MAX_DURATION_MS,
  SEND_BUBBLE_SCALE_END_MS,
  SEND_FLIGHT_DURATION_MS,
  SEND_MATERIAL_MS,
  SEND_POS_DELAY_MS,
  SEND_POS_X_END_MS,
  SEND_POS_Y_END_MS,
  SEND_WIDTH_END_MS,
  SEND_Y_LAG_MS,
  analyticSpringState,
  buildBubbleFlightKeyframes,
  buildComposerLandingKeyframes,
  buildTimelineLiftKeyframes,
  composerLandingProgressAt,
  sendBubbleScaleAt,
  sendPosXAt,
  sendPosYAt,
  sendRiseAt,
  sendWidthAt,
  springChannelAt,
} from "./send-motion-model";

describe("send-motion-model", () => {
  describe("analyticSpringState", () => {
    it("starts at (0, v0) and converges cleanly to 1 across damping regimes", () => {
      for (const damping of [0.72, 1.0, 1.25]) {
        const [p0, v0] = analyticSpringState(0.35, damping, 1.5, 0);
        expect(p0).toBe(0);
        expect(v0).toBe(1.5);

        const [pEnd, vEnd] = analyticSpringState(0.35, damping, 1.5, 2.0);
        expect(pEnd).toBeCloseTo(1, 3);
        expect(Math.abs(vEnd)).toBeLessThan(0.01);
      }
    });

    it("has zero overshoot when critically damped with v0=0", () => {
      for (let ms = 0; ms <= 600; ms += 10) {
        const [p] = analyticSpringState(0.3, 1.0, 0, ms / 1000);
        expect(p).toBeGreaterThanOrEqual(0);
        expect(p).toBeLessThanOrEqual(1 + 1e-6);
      }
    });
  });

  describe("outgoing bubble spring channels", () => {
    it("width spring leads position X/Y (pulls shell rightward before lift)", () => {
      const w60 = sendWidthAt(60, -480);
      const x60 = sendPosXAt(60, 220);
      const y60 = sendPosYAt(60, 220);

      expect(w60).toBeGreaterThan(0.25);
      expect(x60).toBeGreaterThan(0);
      expect(y60).toBe(0); // Y lags behind X by SEND_Y_LAG_MS
      expect(sendWidthAt(SEND_WIDTH_END_MS, -480)).toBe(1);
      expect(sendPosXAt(SEND_POS_X_END_MS, 220)).toBe(1);
      expect(sendPosYAt(SEND_POS_Y_END_MS, 220)).toBe(1);
    });

    it("caps overshoot smoothly within maxOvershootPx", () => {
      const dist = 200;
      const maxOver = 8;
      for (let t = 0; t <= 800; t += 15) {
        const p = springChannelAt(0.32, 0.72, 2.0, 0, 800, maxOver, dist, t);
        expect((p - 1) * dist).toBeLessThanOrEqual(maxOver + 1e-6);
      }
    });

    it("sendRiseAt stays at 0 through delay+yLag and reaches 1 at SEND_POS_Y_END_MS", () => {
      expect(sendRiseAt(0, 180)).toBe(0);
      expect(sendRiseAt(SEND_POS_DELAY_MS + SEND_Y_LAG_MS, 180)).toBe(0);
      expect(sendRiseAt(260, 180)).toBeGreaterThan(0.3);
      expect(sendRiseAt(260, 180)).toBeLessThan(1.05);
      expect(sendRiseAt(SEND_POS_Y_END_MS, 180)).toBe(1);
    });

    it("sendBubbleScaleAt dips smoothly to ~0.86 at 95ms and returns to 1.0", () => {
      expect(sendBubbleScaleAt(0)).toBe(1);
      expect(sendBubbleScaleAt(95)).toBeCloseTo(0.86, 2);
      expect(sendBubbleScaleAt(140)).toBeCloseTo(0.86, 2);
      expect(sendBubbleScaleAt(260)).toBeGreaterThan(0.92);
      expect(sendBubbleScaleAt(SEND_BUBBLE_SCALE_END_MS)).toBe(1);
    });

    it("composerLandingProgressAt is strictly monotonic on [0, 1] with zero overshoot", () => {
      let prev = 0;
      for (let t = 0; t <= COMPOSER_LANDING_MAX_DURATION_MS; t += 10) {
        const p = composerLandingProgressAt(t, COMPOSER_LANDING_MAX_DURATION_MS);
        expect(p).toBeGreaterThanOrEqual(prev - 1e-9);
        expect(p).toBeLessThanOrEqual(1);
        prev = p;
      }
      expect(composerLandingProgressAt(0, 340)).toBe(0);
      expect(composerLandingProgressAt(340, 340)).toBe(1);
    });
  });

  describe("keyframe generators", () => {
    it("buildBubbleFlightKeyframes starts at composer shell/text and lands identically at rest", () => {
      const plan = buildBubbleFlightKeyframes({
        shell: { left: 260, top: 680, width: 760, height: 110 },
        shellRadius: 12,
        fromText: { x: 280, y: 695 },
        target: { left: 820, top: 600, width: 200, height: 48 },
        toText: { x: 836, y: 612 },
      });

      expect(plan.durationMs).toBe(SEND_FLIGHT_DURATION_MS);
      expect(plan.shellWidth).toBe(760);
      expect(plan.shellHeight).toBe(110);

      // Frame 0: flyer sits at composer bottom-right (+142px below resting target), transparent blue shell
      expect(plan.flyer[0]?.transform).toBe("translate3d(0px, 142px, 0px) scale(1)");
      expect(plan.shell[0]?.opacity).toBe(0);
      expect(plan.shell[0]?.clipPath).toContain("inset(0px 0px 0px 0px round 12px 12px 12px 12px)");
      expect(plan.content[0]?.transform).toBe("translate3d(-556px, -59px, 0px)");

      // Material alpha reaches 1 by SEND_MATERIAL_MS
      const midShell = plan.shell.find((frame) => Number(frame.offset) * plan.durationMs >= SEND_MATERIAL_MS);
      expect(midShell?.opacity).toBe(1);

      // Dark -> light ink crossfade
      expect(plan.darkInk[0]?.opacity).toBe(1);
      expect(plan.darkInk.at(-1)?.opacity).toBe(0);
      expect(plan.lightInk[0]?.opacity).toBe(0);
      expect(plan.lightInk.at(-1)?.opacity).toBe(1);

      // Final frame: exact identity handoff
      expect(plan.flyer.at(-1)?.transform).toBe("translate3d(0px, 0px, 0px) scale(1)");
      expect(plan.shell.at(-1)?.opacity).toBe(1);
      expect(plan.shell.at(-1)?.clipPath).toBe("inset(62px 0px 0px 560px round 20px 20px 6px 20px)");
      expect(plan.content.at(-1)?.transform).toBe("translate3d(0px, 0px, 0px)");
    });

    it("buildTimelineLiftKeyframes starts at deltaY and settles cleanly to 0px", () => {
      const lift = buildTimelineLiftKeyframes(84, 180);
      expect(lift.durationMs).toBe(SEND_FLIGHT_DURATION_MS);
      expect(lift.keyframes[0]?.transform).toBe("translate3d(0px, 84px, 0px)");
      expect(lift.keyframes.at(-1)?.transform).toBe("translate3d(0px, 0px, 0px)");
    });

    it("buildComposerLandingKeyframes translates 1:1 with zero scale distortion", () => {
      const frames = buildComposerLandingKeyframes(-12, -260, 340);
      expect(frames[0]?.transform).toBe("translate3d(-12px, -260px, 0px)");
      expect(frames.at(-1)?.transform).toBe("translate3d(0px, 0px, 0px)");
      for (const frame of frames) {
        expect(String(frame.transform)).not.toContain("scale");
      }
    });
  });
});
