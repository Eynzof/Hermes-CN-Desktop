import test from "node:test";
import assert from "node:assert/strict";
import {
  checkCssSource,
  checkTsxSource,
  isButtonSelector,
  loadBaseline,
  runButtonCheck,
} from "./check-buttons.mjs";

test("checkTsxSource rejects native <button> without explicit type", () => {
  const bad = checkTsxSource(`<button onClick={fn}>Click</button>`, "a.tsx");
  assert.equal(bad.nativeButtons, 1);
  assert.equal(bad.violations.length, 1);
  assert.match(bad.violations[0], /missing explicit type/);

  const good = checkTsxSource(`<button type="button" onClick={fn}>Click</button>`, "a.tsx");
  assert.equal(good.nativeButtons, 1);
  assert.deepEqual(good.violations, []);
});

test("checkTsxSource checks <Button variant=\"solid\"> tone pairing including paired ternaries", () => {
  assert.equal(
    checkTsxSource(`<Button variant="solid">Save</Button>`, "a.tsx").violations.length,
    1,
  );
  assert.equal(
    checkTsxSource(`<Button variant="solid" tone="neutral">Stop</Button>`, "a.tsx").violations.length,
    1,
  );
  assert.equal(
    checkTsxSource(
      `<Button variant="solid" tone={enabled ? "neutral" : "accent"}>Toggle</Button>`,
      "a.tsx",
    ).violations.length,
    1,
  );
  assert.deepEqual(
    checkTsxSource(
      `<Button variant={primary ? "solid" : "outline"} tone={primary ? "accent" : "neutral"}>Action</Button>`,
      "a.tsx",
    ).violations,
    [],
  );
  assert.deepEqual(
    checkTsxSource(`<Button variant="solid" tone="accent">Save</Button>`, "a.tsx").violations,
    [],
  );
});

test("checkCssSource flags --h-control-height-* on buttons and white text on danger bg", () => {
  assert.equal(isButtonSelector(".btnPrimary"), true);
  assert.equal(isButtonSelector(".dangerButton"), true);
  assert.equal(isButtonSelector(".pinnedTab"), true);
  assert.equal(isButtonSelector(".assistantNameInput"), false);
  assert.equal(isButtonSelector(".buttonRow > .label"), false);

  const badHeight = checkCssSource(`.btn { height: var(--h-control-height-md); }`, "a.module.css");
  assert.equal(badHeight.violations.length, 1);
  assert.match(badHeight.violations[0], /--h-control-height-/);

  const okInput = checkCssSource(`.input { height: var(--h-control-height-md); }`, "a.module.css");
  assert.deepEqual(okInput.violations, []);

  const badContrast = checkCssSource(
    `.confirmDanger { background: var(--h-err); color: white; }`,
    "a.module.css",
  );
  assert.equal(badContrast.violations.length, 1);
  assert.match(badContrast.violations[0], /hardcoded white text/);

  const okContrast = checkCssSource(
    `.confirmDanger { background: var(--h-err); color: var(--h-color-fg-on-accent); }`,
    "a.module.css",
  );
  assert.deepEqual(okContrast.violations, []);

  const hardTrans = checkCssSource(
    `.actionBtn { transition: background-color 0.12s ease, color 120ms; }`,
    "a.module.css",
  );
  assert.equal(hardTrans.hardcodedButtonTransitions, 1);
});

test("repository passes button guard hard gates and ratchet baseline", () => {
  const baseline = loadBaseline();
  const res = runButtonCheck(process.cwd(), baseline);
  assert.deepEqual(res.violations, []);
});
