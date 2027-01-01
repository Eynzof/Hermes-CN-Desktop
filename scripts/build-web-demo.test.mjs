import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  extractTourAnchorsFromSource,
  validateTourAnchorsManifest,
  writeTourAnchorsManifest,
} from "./build-web-demo.mjs";

const repoRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));

test("extractTourAnchorsFromSource extracts unique non-empty anchors from web/src/demo/tour-anchors.ts", () => {
  const src = readFileSync(join(repoRoot, "web", "src", "demo", "tour-anchors.ts"), "utf8");
  const anchors = extractTourAnchorsFromSource(src);
  assert.ok(anchors.length >= 35 && anchors.length <= 45, `unexpected anchor count: ${anchors.length}`);
  assert.equal(new Set(anchors).size, anchors.length);
  assert.ok(anchors.includes("knowledge-star-map"));
  assert.ok(anchors.includes("voice-doubao-live"));
  assert.ok(anchors.includes("mcp-tools-drawer"));
  assert.ok(anchors.includes("im-platform-tabs"));
  assert.ok(anchors.includes("health-doctor-panel"));
});

test("extractTourAnchorsFromSource strips comments before matching and supports optional type annotations", () => {
  const commentedAndTyped = `
    // export const TOUR_ANCHORS = ["commented-out"] as const;
    /*
     * export const TOUR_ANCHORS = ["block-commented"] as const;
     */
    export const TOUR_ANCHORS: readonly string[] = [
      "alpha-anchor", // inline comment with ] as const
      /* block comment with "fake-anchor" */
      "beta-anchor",
    ] as const;
  `;
  assert.deepEqual(extractTourAnchorsFromSource(commentedAndTyped), [
    "alpha-anchor",
    "beta-anchor",
  ]);
});

test("extractTourAnchorsFromSource rejects duplicates, empty arrays, and malformed sources", () => {
  assert.throws(
    () => extractTourAnchorsFromSource('export const TOUR_ANCHORS = ["a", "a"] as const;'),
    /重复锚点/,
  );
  assert.throws(
    () => extractTourAnchorsFromSource("export const TOUR_ANCHORS = [] as const;"),
    /不能为空/,
  );
  assert.throws(
    () => extractTourAnchorsFromSource("export const OTHER = [];"),
    /TOUR_ANCHORS/,
  );
});

test("validateTourAnchorsManifest enforces schemaVersion, desktopVersion, uniqueness, and exact match", () => {
  const valid = { schemaVersion: 1, desktopVersion: "1.1.1", anchors: ["a", "b"] };
  assert.deepEqual(validateTourAnchorsManifest(valid, ["a", "b"]), valid);
  assert.throws(
    () => validateTourAnchorsManifest({ schemaVersion: 2, desktopVersion: "1.1.1", anchors: ["a"] }),
    /schemaVersion/,
  );
  assert.throws(
    () => validateTourAnchorsManifest({ schemaVersion: 1, desktopVersion: "", anchors: ["a"] }),
    /desktopVersion/,
  );
  assert.throws(
    () => validateTourAnchorsManifest({ schemaVersion: 1, desktopVersion: "1.1.1", anchors: ["a", "a"] }),
    /重复锚点/,
  );
  assert.throws(
    () => validateTourAnchorsManifest(valid, ["a", "c"]),
    /不一致/,
  );
});

test("writeTourAnchorsManifest emits and validates tour-anchors.json in outDir", () => {
  const dir = mkdtempSync(join(tmpdir(), "hermes-tour-anchors-test-"));
  try {
    const { manifestPath, manifest } = writeTourAnchorsManifest({
      outDir: dir,
      desktopVersion: "1.1.1",
      repoRoot,
    });
    assert.equal(manifestPath, join(dir, "tour-anchors.json"));
    assert.ok(existsSync(manifestPath));
    const disk = JSON.parse(readFileSync(manifestPath, "utf8"));
    assert.equal(disk.schemaVersion, 1);
    assert.equal(disk.desktopVersion, "1.1.1");
    assert.deepEqual(disk.anchors, manifest.anchors);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
