import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

const requireWeb = createRequire(new URL("../web/package.json", import.meta.url));
const { parse } = requireWeb("yaml");
const workflow = parse(readFileSync(new URL("../.github/workflows/release-desktop.yml", import.meta.url), "utf8"));
const { preflight, build, "prepare-draft": draft, release } = workflow.jobs;
const summary = draft.steps.find(step => step.name === "Record candidate fingerprint");

test("manual mode builds and saves both artifacts without using a release credential", () => {
  const input = workflow.on.workflow_dispatch.inputs.draft_mode;
  assert.equal(input.default, "auto");
  assert.deepEqual(input.options, ["auto", "manual"]);
  assert.equal(build.needs, "preflight");
  assert.deepEqual(draft.needs, ["preflight", "build"]);
  assert.equal(draft.env.GH_TOKEN, undefined);
  const restricted = draft.steps.filter(step => step.if);
  assert.deepEqual(restricted.map(step => step.name), [
    "Create private draft from the pinned source SHA",
    "Re-download every draft asset and verify exact bytes",
  ]);
  assert.deepEqual(draft.steps.filter(step => /\bgh release\b/.test(step.run ?? "")), restricted);
  assert.deepEqual(draft.steps.filter(step => step.env?.GH_TOKEN), restricted);
  for (const step of restricted) {
    assert.equal(step.if, "inputs.draft_mode != 'manual'");
    assert.match(step.env.GH_TOKEN, /secrets\.RELEASE_TOKEN \|\| github\.token/);
  }
  assert.deepEqual(draft.steps.filter(step => step.uses?.startsWith("actions/upload-artifact"))
    .map(step => step.with.name), ["desktop-release-candidate", "desktop-release-fingerprint"]);
});

test("manual publishing, promotion and recovery fail before any release action", () => {
  const guard = preflight.steps[0];
  assert.equal(preflight.if, "inputs.action == 'build' || inputs.draft_mode == 'manual'");
  assert.equal(guard.if, "inputs.draft_mode == 'manual' && (inputs.action != 'build' || inputs.recovery_source_sha != '')");
  assert.match(guard.run, /^ *exit 1$/m);
  assert.match(release.if, /&& inputs\.draft_mode != 'manual'$/);
});

test("both modes report the digest of the same candidate file", () => {
  const root = mkdtempSync(path.join(tmpdir(), "hermes-draft-mode-"));
  try {
    const checksums = "candidate bytes\n";
    mkdirSync(path.join(root, "release-assets"));
    writeFileSync(path.join(root, "release-assets/checksums.txt"), checksums);
    const digest = createHash("sha256").update(checksums).digest("hex");
    for (const mode of ["manual", "auto"]) {
      const log = path.join(root, mode);
      execFileSync("bash", ["-c", summary.run], {
        cwd: root, env: { ...process.env, DRAFT_MODE: mode, GITHUB_STEP_SUMMARY: log },
      });
      const lines = readFileSync(log, "utf8").split("\n");
      assert.ok(lines.includes("candidate_sha256=" + digest));
      assert.match(lines[2], mode === "manual" ? /Artifacts only, no draft created/ : /Draft only/);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("Linux is included by default and can be left out of the candidate", () => {
  const input = workflow.on.workflow_dispatch.inputs.include_linux;
  assert.equal(input.type, "boolean");
  assert.equal(input.default, true);
  const download = draft.steps.find(step => step.uses?.startsWith("actions/download-artifact"));
  assert.equal(download.with.pattern, "${{ inputs.include_linux && 'release-*' || 'release-{win32,darwin}-*' }}");
  const finalize = draft.steps.find(step => step.run?.includes("finalize-release-record.mjs"));
  assert.equal(finalize.env.INCLUDE_LINUX, "${{ inputs.include_linux }}");
  assert.equal(build.strategy.matrix, "${{ fromJSON(needs.preflight.outputs.matrix) }}");
});

test("release build scopes Apple secrets to macOS and verifies runtime zip without redundant debug cargo test", () => {
  for (const step of build.steps) {
    assert.ok(
      !/\bcargo test\b/.test(step.run ?? ""),
      `release build step ${step.name} should not trigger redundant debug cargo test`,
    );
    const hasAppleSecret = Object.values(step.env ?? {}).some(v => /secrets\.APPLE_/.test(String(v)));
    if (hasAppleSecret) {
      assert.equal(step.if, "matrix.runtime_platform == 'darwin'", `Apple secret leaked to non-macOS step ${step.name}`);
    }
  }
  const verifyStep = build.steps.find(step => step.run?.includes("--verify-runtime-zip"));
  assert.ok(verifyStep, "release build must verify runtime zip with compiled release binary");
});

test("release workflow enables pnpm cache only after pnpm/action-setup in jobs that use pnpm", () => {
  for (const [name, job] of Object.entries(workflow.jobs)) {
    const pnpmIdx = job.steps.findIndex(step => step.uses?.startsWith("pnpm/action-setup"));
    const nodeIdx = job.steps.findIndex(step => step.uses?.startsWith("actions/setup-node"));
    const nodeStep = nodeIdx >= 0 ? job.steps[nodeIdx] : undefined;
    const hasPnpmCache = nodeStep?.with?.cache === "pnpm";

    if (hasPnpmCache) {
      assert.ok(
        pnpmIdx >= 0 && pnpmIdx < nodeIdx,
        `job ${name} sets cache: pnpm on setup-node without an earlier pnpm/action-setup step`,
      );
    }

    if (name === "preflight" || name === "build") {
      assert.equal(hasPnpmCache, true, `job ${name} should enable cache: pnpm`);
    } else {
      assert.equal(hasPnpmCache, false, `job ${name} does not use pnpm and must not set cache: pnpm`);
    }
  }
});

test("release workflow validates, renders, and syncs curated release notes without hardcoded placeholders", () => {
  const rawWorkflow = readFileSync(new URL("../.github/workflows/release-desktop.yml", import.meta.url), "utf8");
  assert.doesNotMatch(
    rawWorkflow,
    /固定\s*Desktop\/Core\/Runtime\s*输入构建/,
    "release-desktop.yml must not reintroduce the old one-line placeholder release notes",
  );
  const preflightMeta = preflight.steps.find(step => step.id === "meta");
  assert.match(preflightMeta?.run ?? "", /scripts\/release-notes\.mjs validate/);
  const renderStep = draft.steps.find(step => step.name === "Render release notes for draft");
  assert.ok(renderStep, "prepare-draft must render release notes before draft creation");
  assert.match(renderStep.run ?? "", /scripts\/release-notes\.mjs render/);
  const createDraft = draft.steps.find(step => step.name === "Create private draft from the pinned source SHA");
  assert.match(createDraft?.run ?? "", /--notes-file "\$RUNNER_TEMP\/release-notes\.md"/);
  const verifyStep = release.steps.find(step => step.name === "Verify the exact accepted candidate and immutable source");
  assert.match(verifyStep?.run ?? "", /scripts\/release-notes\.mjs validate-body/);
  const cnbSync = release.steps.find(step => step.id === "cnb_sync");
  assert.match(cnbSync?.run ?? "", /--body-file "\$RUNNER_TEMP\/release-body\.md"/);
});
