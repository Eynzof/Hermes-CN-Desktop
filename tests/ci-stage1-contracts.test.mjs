import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";

const requireWeb = createRequire(new URL("../web/package.json", import.meta.url));
const { parse } = requireWeb("yaml");

function loadWorkflow(name) {
  return parse(
    readFileSync(new URL(`../.github/workflows/${name}`, import.meta.url), "utf8"),
  );
}

test("web-test fans out into 3 read-only shards and converges into one authoritative gate", () => {
  const wf = loadWorkflow("web-test.yml");

  // Top-level permissions remain strictly read-only; only the final gate writes statuses.
  assert.deepEqual(wf.permissions, { contents: "read" });
  assert.equal(wf.concurrency?.["cancel-in-progress"], true);

  const { prepare, shard, test: gate } = wf.jobs;
  assert.ok(prepare && shard && gate, "web-test.yml must define prepare, shard, and test jobs");
  assert.equal(prepare.permissions, undefined);
  assert.equal(shard.permissions, undefined);
  assert.deepEqual(gate.permissions, { contents: "read", statuses: "write" });

  // Tree dedupe runs before fan-out and never skips pull_request runs.
  const dedupeStep = prepare.steps.find(
    (s) => typeof s.run === "string" && s.run.includes("ci-tree-status.mjs check"),
  );
  assert.ok(dedupeStep, "prepare must run ci-tree-status.mjs check");
  assert.match(dedupeStep.run, /github\.event_name.*!=.*push/);

  // 3 disjoint shards cover web Vitest, typecheck, Node scripts/tests, and non-web packages.
  assert.equal(shard.needs, "prepare");
  assert.equal(shard.if, "needs.prepare.outputs.skip != 'true'");
  assert.equal(shard.strategy?.["fail-fast"], false);
  const matrix = shard.strategy?.matrix?.include ?? [];
  assert.deepEqual(
    matrix.map((m) => m.shard),
    ["1", "2", "3"],
  );
  assert.deepEqual(
    matrix.map((m) => m.extra).sort(),
    ["packages", "scripts", "typecheck"],
  );

  const shardRuns = shard.steps.map((s) => s.run ?? "").join("\n");
  assert.match(shardRuns, /pnpm typecheck/);
  assert.match(shardRuns, /node --test scripts\/\*\.test\.mjs tests\/\*\.test\.mjs/);
  assert.match(
    shardRuns,
    /pnpm -r --filter '!@hermes\/web' --filter '!hermes-agent-cn-desktop' run --if-present test:unit/,
  );
  assert.match(
    shardRuns,
    /pnpm --filter @hermes\/web run test:unit --shard=\$\{\{ matrix\.shard \}\}\/3/,
  );

  // Final gate preserves the required check name and blocks status writes on any failure/cancellation.
  assert.equal(gate.name, "web test & typecheck");
  assert.deepEqual(gate.needs, ["prepare", "shard"]);
  assert.equal(gate.if, "always()");
  const verifyStep = gate.steps.find((s) => s.name === "Verify all required shards passed");
  assert.ok(verifyStep, "final gate must verify prepare and shard results");
  assert.match(verifyStep.run, /PREPARE_RESULT.*!=.*success/);
  assert.match(verifyStep.run, /SHARD_RESULT.*!=.*success/);
  assert.match(verifyStep.run, /EVENT_NAME.*=.*push/);

  const recordStep = gate.steps.find((s) => s.name === "Record verified tree status");
  assert.ok(recordStep, "final gate must record hermes/web-tree-pass after verifying all shards");
  assert.match(recordStep.if ?? "", /^success\(\)/);
  assert.match(recordStep.run, /EXPECTED_TREE_SHA/);
  assert.match(recordStep.run, /ci-tree-status\.mjs record/);
});

test("Rust CI test workflows disable debug symbols uniformly before rust-cache and save only on main", () => {
  for (const [file, jobName] of [
    ["rust-test.yml", "test"],
    ["rust-test-windows.yml", "spawn-inputs"],
  ]) {
    const wf = loadWorkflow(file);
    const job = wf.jobs[jobName];
    assert.ok(job, `${file} missing job ${jobName}`);
    assert.equal(
      job.env?.CARGO_PROFILE_DEV_DEBUG,
      "0",
      `${file} must set CARGO_PROFILE_DEV_DEBUG=0 at job level`,
    );
    assert.equal(
      job.env?.CARGO_PROFILE_TEST_DEBUG,
      "0",
      `${file} must set CARGO_PROFILE_TEST_DEBUG=0 at job level`,
    );
    const cacheStep = job.steps.find((s) => s.uses?.startsWith("Swatinem/rust-cache"));
    assert.ok(cacheStep, `${file} missing Swatinem/rust-cache`);
    assert.equal(
      cacheStep.with?.["save-if"],
      "${{ github.ref == 'refs/heads/main' }}",
      `${file} must restrict cache writes to main`,
    );
  }
});

test("QA and release desktop workflows keep distinct Rust caches for main and release branches", () => {
  const qa = loadWorkflow("qa-desktop-candidate.yml");
  const rel = loadWorkflow("release-desktop.yml");
  const qaCache = qa.jobs.build.steps.find((s) => s.uses?.startsWith("Swatinem/rust-cache"));
  const relCache = rel.jobs.build.steps.find((s) => s.uses?.startsWith("Swatinem/rust-cache"));

  assert.ok(qaCache && relCache);
  assert.notEqual(qaCache.with?.["prefix-key"], relCache.with?.["prefix-key"]);
  const saveIf = "${{ github.ref == 'refs/heads/main' || startsWith(github.ref, 'refs/heads/release/') }}";
  assert.equal(qaCache.with?.["save-if"], saveIf);
  assert.equal(relCache.with?.["save-if"], saveIf);
});

test("web-e2e runs fast core smoke on PR/main and full suite on release/dispatch, with read-only permissions and local-e2e dedupe", () => {
  const wf = loadWorkflow("web-e2e.yml");
  const raw = readFileSync(new URL("../.github/workflows/web-e2e.yml", import.meta.url), "utf8");
  assert.deepEqual(wf.permissions, { contents: "read" });
  assert.equal(wf.concurrency?.["cancel-in-progress"], true);
  assert.equal(wf.on?.workflow_dispatch?.inputs?.suite?.default, "full");
  assert.deepEqual(wf.on?.workflow_dispatch?.inputs?.suite?.options, ["full", "smoke"]);

  const { prepare, e2e } = wf.jobs;
  assert.ok(prepare && e2e, "web-e2e.yml must define prepare and e2e jobs");
  assert.equal(prepare.permissions, undefined);
  assert.equal(e2e.permissions, undefined);
  assert.equal(prepare.outputs?.suite, "${{ steps.gate.outputs.suite }}");
  assert.equal(e2e.needs, "prepare");
  assert.equal(e2e.if, "needs.prepare.outputs.run_e2e == 'true'");

  const prepareRuns = prepare.steps.map((s) => s.run ?? "").join("\n");
  assert.match(prepareRuns, /ci-tree-status\.mjs check --context hermes\/local-e2e/);
  assert.match(prepareRuns, /preview-rail\//);
  assert.match(prepareRuns, /use-right-panel-layout/);
  assert.match(prepareRuns, /app-shell\//);
  assert.match(prepareRuns, /suite=smoke/);
  assert.match(prepareRuns, /suite=full/);

  const e2eRuns = e2e.steps.map((s) => s.run ?? "").join("\n");
  assert.match(e2eRuns, /pnpm --filter @hermes\/e2e run test:smoke/);
  assert.match(e2eRuns, /pnpm --filter @hermes\/e2e test/);
  assert.doesNotMatch(raw, /WANDER_MEMORY_E2E|start-memos|runtime-v1\.0\.3-cn\.16/);

  const e2ePkg = JSON.parse(readFileSync(new URL("../e2e/package.json", import.meta.url), "utf8"));
  assert.match(e2ePkg.scripts?.["test:smoke"] ?? "", /chat-loop\.spec\.ts/);
  assert.match(e2ePkg.scripts?.["test:smoke"] ?? "", /server-requests\.spec\.ts/);
});

test("workspace package.json files do not keep unbacked eslint shell scripts", () => {
  for (const rel of [
    "../package.json",
    "../web/package.json",
    "../packages/gateway-client/package.json",
    "../packages/protocol/package.json",
    "../packages/shared-ui/package.json",
  ]) {
    const pkg = JSON.parse(readFileSync(new URL(rel, import.meta.url), "utf8"));
    const lintScript = pkg.scripts?.lint ?? "";
    assert.doesNotMatch(
      lintScript,
      /\beslint\b/,
      `${rel} must not declare an unbacked eslint script`,
    );
  }
});

test("AGENTS.md, CLAUDE.md, docs/agents, and repo skills stay bounded and free of drifted references", () => {
  const agentsMd = readFileSync(new URL("../AGENTS.md", import.meta.url), "utf8");
  const claudeMd = readFileSync(new URL("../CLAUDE.md", import.meta.url), "utf8");

  assert.ok(
    agentsMd.length <= 12000,
    `AGENTS.md must stay <= 12000 chars (got ${agentsMd.length})`,
  );
  assert.ok(
    claudeMd.length <= 2048,
    `CLAUDE.md must stay a thin pointer <= 2048 chars (got ${claudeMd.length})`,
  );
  assert.match(claudeMd, /AGENTS\.md/, "CLAUDE.md must point to AGENTS.md");

  for (const rel of [
    "../AGENTS.md",
    "../CLAUDE.md",
    "../docs/agents/README.md",
    "../docs/agents/git-workflow.md",
    "../.codex/skills/desktop-release-preflight/SKILL.md",
    "../.codex/skills/desktop-release-sync-landing/SKILL.md",
    "../.codex/skills/desktop-dual-repo-test/SKILL.md",
  ]) {
    const text = readFileSync(new URL(rel, import.meta.url), "utf8");
    assert.doesNotMatch(
      text,
      /Eynzof\/hermes-agent-cn-desktop-landing/,
      `${rel} must use Hermes-Agent-CN-Community/hermes-agent-cn-desktop-landing`,
    );
    assert.doesNotMatch(
      text,
      /\bruntime-v0\.\d+|\bv0\.3\.\d+|Version:\s*0\.6\./,
      `${rel} must not hardcode retired 0.x release pins`,
    );
    assert.doesNotMatch(
      text,
      /\b(?:runtime\.rs|release-runtime\.yml|release-desktop\.yml):\d+/,
      `${rel} must cite symbol names instead of brittle line numbers`,
    );
  }
});
