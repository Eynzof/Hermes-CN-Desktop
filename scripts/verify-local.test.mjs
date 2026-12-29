import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { extractPinnedCoreRef, parseArgs, sanitizeRefName } from "./verify-local.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");

test("extractPinnedCoreRef parses the pinned Core ref from web-e2e.yml", () => {
  const workflow = readFileSync(resolve(ROOT, ".github", "workflows", "web-e2e.yml"), "utf8");
  const ref = extractPinnedCoreRef(workflow);
  assert.ok(ref, "expected web-e2e.yml to pin a Core ref");
  assert.match(ref, /^runtime-v|^release\/|^main$|^[0-9a-f]{7,40}$/);
});

test("extractPinnedCoreRef handles quoted refs and inline comments", () => {
  const sample = `
      - name: Checkout Core backend
        uses: actions/checkout@v4
        with:
          repository: Eynzof/Hermes-CN-Core
          ref: "runtime-v1.0.3-cn.16" # pinned release
          path: Hermes-CN-Core
`;
  assert.equal(extractPinnedCoreRef(sample), "runtime-v1.0.3-cn.16");
});

test("parseArgs supports --e2e-only and --record-status", () => {
  const parsed = parseArgs(["--e2e-only", "--record-status", "--shards", "3"]);
  assert.equal(parsed.e2e, true);
  assert.equal(parsed.skipWeb, true);
  assert.equal(parsed.skipRust, true);
  assert.equal(parsed.recordStatus, true);
  assert.equal(parsed.shards, 3);
});

test("sanitizeRefName replaces slashes with underscores", () => {
  assert.equal(sanitizeRefName("release/v1.0-stable"), "release_v1.0-stable");
});
