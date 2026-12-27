import assert from "node:assert/strict";
import test from "node:test";
import {
  checkCodeSource,
  checkCssSource,
  isAllowedRadiusValue,
} from "./check-4px-grid.mjs";

test("allows restrained soft-radius tokens and approved literal values", () => {
  const allowed = [
    "0",
    "0px",
    "4px",
    "6px",
    "8px",
    "10px",
    "12px",
    "50%",
    "9999px",
    "var(--h-radius-xs)",
    "var(--h-radius-sm)",
    "var(--h-radius-md)",
    "var(--h-radius-lg)",
    "var(--h-radius-xl)",
    "var(--h-radius-pill)",
    "var(--h-r-sm)",
    "var(--h-button-radius)",
    "var(--h-topbar-control-radius)",
    "var(--h-radius-md) var(--h-radius-md) 0 0",
    "0 0 var(--h-radius-md) var(--h-radius-md)",
    "var(--h-radius-xs) !important",
  ];

  for (const val of allowed) {
    assert.equal(isAllowedRadiusValue(val), true, `Expected ${val} to be allowed`);
  }
});

test("rejects arbitrary or oversized border-radius values", () => {
  const rejected = [
    "2px",
    "3px",
    "5px",
    "7px",
    "14px",
    "16px",
    "20px",
    "24px",
    "999px",
    "1rem",
    "6",
    "var(--custom-foo)",
    "8px 16px",
  ];

  for (const val of rejected) {
    assert.equal(isAllowedRadiusValue(val), false, `Expected ${val} to be rejected`);
  }
});

test("checkCssSource enforces 4px spatial grid alongside soft-radius contract", () => {
  const validCss = `
    :root {
      --h-radius-xs: 4px;
      --h-radius-sm: 6px;
      --h-radius-md: 8px;
      --h-radius-lg: 10px;
      --h-radius-xl: 12px;
      --h-radius-bubble: 20px;
      --h-radius-pill: 9999px;
      --h-card-radius: var(--h-radius-md);
    }
    .card {
      padding: 12px 16px;
      gap: 8px;
      border-radius: var(--h-radius-md);
    }
    .bubble {
      border-radius: var(--h-radius-bubble) var(--h-radius-bubble) var(--h-radius-sm) var(--h-radius-bubble);
    }
    .switch {
      height: 20px;
      border-radius: 9999px;
    }
  `;
  assert.deepEqual(checkCssSource(validCss, "valid.css"), []);

  const invalidCss = `
    .badRadius { border-radius: 16px; }
    .weirdRadius { border-radius: 5px; }
    .badSpacing { padding: 10px; }
  `;
  const violations = checkCssSource(invalidCss, "invalid.css");
  assert.equal(violations.length, 3);
  assert.ok(violations.some((v) => v.includes("border-radius=16px")));
  assert.ok(violations.some((v) => v.includes("border-radius=5px")));
  assert.ok(violations.some((v) => v.includes("padding=10")));
});

test("checkCodeSource validates inline JS style borderRadius", () => {
  assert.deepEqual(
    checkCodeSource(`const s = { padding: 8, borderRadius: "var(--h-radius-sm)" };`, "ok.tsx"),
    [],
  );
  assert.deepEqual(
    checkCodeSource(`const s = { borderRadius: 6 };`, "ok-num.tsx"),
    [],
  );
  const bad = checkCodeSource(`const s = { borderRadius: 20 };`, "bad.tsx");
  assert.equal(bad.length, 1);
  assert.ok(bad[0].includes("borderRadius=20"));

  // SVG rx/ry regex must actively catch oversized SVG radii while allowing tiny <=2 icon glyphs.
  assert.deepEqual(checkCodeSource(`<rect rx="1.5" ry="0.5" />`, "icon.tsx"), []);
  const badSvg = checkCodeSource(`<rect rx="16" ry="20" />`, "bad-svg.tsx");
  assert.equal(badSvg.length, 2);
});
