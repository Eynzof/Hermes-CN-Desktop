import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { extractFrontmatterName, stageBundledSkills } from "./stage-bundled-skills.mjs";
import { DEFAULT_CURATED_DIR, syncLocalBundle } from "./vendor-curated-skills.mjs";

const stageScript = fileURLToPath(new URL("./stage-bundled-skills.mjs", import.meta.url));

function writeTree(root, files) {
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(root, ...rel.split("/"));
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content);
  }
}

test("P1 #2 regression: default stage-bundled-skills CLI is Core-only; --with-curated opts into curated overlay", (t) => {
  const tmp = mkdtempSync(join(tmpdir(), "hermes-stage-cli-"));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));

  const coreSkills = join(tmp, "core/skills");
  const outDefault = join(tmp, "out-default");
  const outOptIn = join(tmp, "out-opt-in");

  writeTree(coreSkills, {
    "productivity/sample/SKILL.md": "---\nname: sample\ndescription: Sample.\n---\n# Sample\n",
  });

  // Default invocation (as release-desktop.yml calls it) MUST remain Core-only
  const resDefault = spawnSync(
    process.execPath,
    [stageScript, "--source", join(tmp, "core"), "--skills", coreSkills, "--out", outDefault],
    { encoding: "utf8" },
  );
  assert.equal(resDefault.status, 0, resDefault.stderr);
  const provDefault = JSON.parse(readFileSync(join(outDefault, "staged-sources.json"), "utf8"));
  assert.equal(provDefault.curated.enabled, false);
  assert.equal(provDefault.curated.stagedCount, 0);
  assert.equal(existsSync(join(outDefault, "curated")), false);

  // Explicit --with-curated overlays all 26 curated skills into isolated curated/ subdir
  const resOptIn = spawnSync(
    process.execPath,
    [
      stageScript,
      "--source",
      join(tmp, "core"),
      "--skills",
      coreSkills,
      "--with-curated",
      "--curated",
      DEFAULT_CURATED_DIR,
      "--out",
      outOptIn,
    ],
    { encoding: "utf8" },
  );
  assert.equal(resOptIn.status, 0, resOptIn.stderr);
  const provOptIn = JSON.parse(readFileSync(join(outOptIn, "staged-sources.json"), "utf8"));
  assert.equal(provOptIn.curated.enabled, true);
  assert.equal(provOptIn.curated.stagedCount, 26);
  assert.equal(existsSync(join(outOptIn, "curated/manifest.json")), true);
  assert.equal(existsSync(join(outOptIn, "curated/evidence-gate/SKILL.md")), true);
});

test("P1 #13 regression: frontmatter BOM/inline comments and case-insensitive Core conflicts win without overwriting Core manifest.json", (t) => {
  const tmp = mkdtempSync(join(tmpdir(), "hermes-stage-conflicts-"));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));

  const coreRoot = join(tmp, "core");
  const coreSkills = join(coreRoot, "skills");
  const curatedRoot = join(tmp, "curated-skills");
  const outDir = join(tmp, "out");

  // Core skill with UTF-8 BOM, mixed-case frontmatter name, and inline YAML comment
  writeTree(coreSkills, {
    "productivity/core-only/SKILL.md": "---\nname: core-only\ndescription: Core skill.\n---\n# Core\n",
    "software-development/alias-dir/SKILL.md":
      "\uFEFF---\nname: Shared-Name # inline yaml comment\ndescription: Core wins.\n---\n# Core Shared\n",
  });

  assert.equal(
    extractFrontmatterName(join(coreSkills, "software-development/alias-dir/SKILL.md")),
    "Shared-Name",
  );

  writeTree(curatedRoot, {
    "entries/LICENSE": "MIT License\n",
    "entries/shared-name/SKILL.md":
      "---\nname: shared-name\ndescription: Curated duplicate.\n---\n# Curated Shared\n",
    "entries/fresh-curated/SKILL.md":
      "---\nname: fresh-curated\ndescription: Fresh curated skill.\n---\n# Fresh\n",
    "sources.json": JSON.stringify({
      sources: [
        {
          repo: "hermes-cn",
          commit: "local",
          local: true,
          license: { spdx: "MIT", file: "LICENSE" },
          skills: [
            {
              dir: "shared-name",
              name: "shared-name",
              category: "software-development",
              hint: "大小写冲突测试，应当被 Core 优先级跳过",
            },
            {
              dir: "fresh-curated",
              name: "fresh-curated",
              category: "productivity",
              hint: "无冲突精选技能，应当完整落盘",
            },
          ],
        },
      ],
    }),
  });
  syncLocalBundle({ curatedDir: curatedRoot });

  const provenance = stageBundledSkills({
    sourceRoot: coreRoot,
    sourceSkills: coreSkills,
    curatedDir: curatedRoot,
    includeCurated: true,
    outDir,
    quiet: true,
  });

  assert.equal(existsSync(join(outDir, "curated/shared-name")), false);
  assert.equal(existsSync(join(outDir, "curated/fresh-curated/SKILL.md")), true);
  assert.deepEqual(
    provenance.curated.skippedConflicts.map((c) => c.name),
    ["shared-name"],
  );

  const stagedManifest = JSON.parse(readFileSync(join(outDir, "curated/manifest.json"), "utf8"));
  assert.deepEqual(
    stagedManifest.skills.map((s) => s.name),
    ["fresh-curated"],
  );

  // If Core already has a file at curated/manifest.json, staging MUST refuse instead of silently clobbering it
  writeTree(coreSkills, {
    "curated/manifest.json": '{"coreOwned":true}\n',
  });
  assert.throws(
    () =>
      stageBundledSkills({
        sourceRoot: coreRoot,
        sourceSkills: coreSkills,
        curatedDir: curatedRoot,
        includeCurated: true,
        outDir: join(tmp, "out-collision"),
        quiet: true,
      }),
    /refusing to overwrite existing Core file/,
  );
});

test("stageBundledSkills rejects missing explicit --curated dir, overlapping paths, and tampered vendor files", (t) => {
  const tmp = mkdtempSync(join(tmpdir(), "hermes-stage-guards-"));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));

  const coreSkills = join(tmp, "core/skills");
  const curatedRoot = join(tmp, "curated-skills");
  writeTree(coreSkills, {
    "productivity/sample/SKILL.md": "---\nname: sample\n---\n# Sample\n",
  });

  // Explicit --curated pointing to nonexistent dir must fail (not silently degrade to Core-only)
  assert.throws(
    () =>
      stageBundledSkills({
        sourceRoot: join(tmp, "core"),
        sourceSkills: coreSkills,
        curatedDir: join(tmp, "does-not-exist"),
        outDir: join(tmp, "out-missing"),
        quiet: true,
      }),
    /not found or invalid/,
  );

  // Overlapping output inside source directory must fail before rmSync
  assert.throws(
    () =>
      stageBundledSkills({
        sourceRoot: join(tmp, "core"),
        sourceSkills: coreSkills,
        outDir: join(coreSkills, "nested-out"),
        quiet: true,
      }),
    /overlap/,
  );

  // Tampered vendor file fails integrity check before staging
  writeTree(curatedRoot, {
    "entries/LICENSE": "MIT\n",
    "entries/ok-skill/SKILL.md": "---\nname: ok-skill\n---\n# OK\n",
    "sources.json": JSON.stringify({
      sources: [
        {
          repo: "hermes-cn",
          commit: "local",
          local: true,
          license: { spdx: "MIT", file: "LICENSE" },
          skills: [{ dir: "ok-skill", name: "ok-skill", category: "productivity", hint: "ok" }],
        },
      ],
    }),
  });
  syncLocalBundle({ curatedDir: curatedRoot });
  writeFileSync(join(curatedRoot, "vendor/ok-skill/SKILL.md"), "# Corrupted\n");

  assert.throws(
    () =>
      stageBundledSkills({
        sourceRoot: join(tmp, "core"),
        sourceSkills: coreSkills,
        curatedDir: curatedRoot,
        includeCurated: true,
        outDir: join(tmp, "out-tamper"),
        quiet: true,
      }),
    /failed integrity check/,
  );
});
