import test from "node:test";
import assert from "node:assert/strict";
import {
  apcaContrast,
  compositeOver,
  evaluateContrast,
  parseColor,
  parseThemeTokens,
  runContrastCheck,
  wcagContrastRatio,
} from "./check-token-contrast.mjs";

test("parseColor parses hex, legacy rgba, CSS4 slash rgb, and transparent", () => {
  assert.deepEqual(parseColor("#fff"), [1, 1, 1, 1]);
  assert.deepEqual(parseColor("#000000"), [0, 0, 0, 1]);
  assert.deepEqual(parseColor("transparent"), [0, 0, 0, 0]);
  const legacy = parseColor("rgba(24, 24, 27, 0.5)");
  assert.ok(Math.abs(legacy[0] - 24 / 255) < 1e-6);
  assert.ok(Math.abs(legacy[3] - 0.5) < 1e-6);
  const css4 = parseColor("rgb(34 197 94 / 10%)");
  assert.ok(Math.abs(css4[0] - 34 / 255) < 1e-6);
  assert.ok(Math.abs(css4[1] - 197 / 255) < 1e-6);
  assert.ok(Math.abs(css4[2] - 94 / 255) < 1e-6);
  assert.ok(Math.abs(css4[3] - 0.1) < 1e-6);
});

test("WCAG 2.1 and APCA-W3 reference vectors match expected values and polarities", () => {
  const black = parseColor("#000000");
  const white = parseColor("#ffffff");
  assert.ok(Math.abs(wcagContrastRatio(black, white) - 21) < 1e-6);
  assert.ok(Math.abs(wcagContrastRatio(parseColor("#767676"), white) - 4.54) < 0.02);

  const darkOnLight = apcaContrast(black, white);
  const lightOnDark = apcaContrast(white, black);
  assert.ok(darkOnLight > 105 && darkOnLight < 107, `unexpected darkOnLight Lc: ${darkOnLight}`);
  assert.ok(lightOnDark < -107 && lightOnDark > -109, `unexpected lightOnDark Lc: ${lightOnDark}`);

  const tinted = compositeOver(parseColor("rgb(34 197 94 / 10%)"), white);
  assert.equal(tinted[3], 1);
  assert.ok(tinted[0] < 1 && tinted[1] > tinted[0]);
});

test("parseThemeTokens resolves cascade and detects low-contrast regressions", () => {
  const brokenCss = `
    :root, [data-theme="light-modern"] {
      --h-bg-app: #f5f5f6;
      --h-bg-pane: #ffffff;
      --h-text-4: #8b8b95;
    }
    [data-theme="dark-modern"] {
      --h-bg-app: #111111;
      --h-bg-pane: #222222;
      --h-text-4: #858581;
    }
  `;
  const light = parseThemeTokens([brokenCss], "light-modern");
  assert.equal(light["--h-text-4"], "#8b8b95");

  const { failures } = evaluateContrast(
    [brokenCss],
    [{ kind: "words", ink: "--h-text-4", ground: "--h-bg-pane" }],
  );
  assert.equal(failures.length, 2);
  assert.equal(failures[0].theme, "light-modern");
  assert.equal(failures[1].theme, "dark-modern");
});

test("repository design tokens pass WCAG 2.1 and APCA-W3 contrast gate across light & dark", () => {
  const { rows, failures } = runContrastCheck();
  assert.ok(rows.length >= 100, `expected comprehensive contrast matrix, got ${rows.length} pairs`);
  for (const ground of ["--h-color-danger-fg", "--h-color-success-fg", "--h-color-warning-fg"]) {
    const matched = rows.filter((r) => r.ink === "--h-color-fg-on-accent" && r.ground === ground);
    assert.equal(matched.length, 2, `expected light & dark solid button contrast check for ${ground}`);
    assert.ok(matched.every((r) => r.ok), `expected ${ground} solid button contrast to pass`);
  }
  assert.deepEqual(
    failures,
    [],
    `unexpected contrast failures: ${failures.map((f) => `${f.theme} ${f.ink} on ${f.ground} (${f.wcag.toFixed(2)}:1 / Lc ${f.apca.toFixed(1)})`).join("; ")}`,
  );
});
