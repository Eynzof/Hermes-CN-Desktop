import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { stageBundledSkills } from "./stage-bundled-skills.mjs";
import { DEFAULT_CURATED_DIR, syncLocalBundle } from "./vendor-curated-skills.mjs";

const stageScript = fileURLToPath(new URL("./stage-bundled-skills.mjs", import.meta.url));

function writeTree(root, files) {
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(root, ...rel.split("/"));
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content);
  }
}

test("stageBundledSkills overlays curated skills into isolated subdir and keeps Core priority on conflicts", (t) => {
  const tmp = mkdtempSync(join(tmpdir(), "hermes-stage-skills-"));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));

  const coreRoot = join(tmp, "core");
  const coreSkills = join(coreRoot, "skills");
  const curatedRoot = join(tmp, "curated-skills");
  const outDir = join(tmp, "out");

  writeTree(coreSkills, {
    "productivity/core-only/SKILL.md": "---\nname: core-only\ndescription: Core skill.\n---\n# Core\n",
    "software-development/shared-name/SKILL.md":
      "---\nname: shared-name\ndescription: Core wins.\n---\n# Core Shared\n",
  });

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
              hint: "同名冲突测试，应当被 Core 优先级跳过",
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
    outDir,
    quiet: true,
  });

  // Core skills preserved unmodified
  assert.equal(
    readFileSync(join(outDir, "software-development/shared-name/SKILL.md"), "utf8"),
    "---\nname: shared-name\ndescription: Core wins.\n---\n# Core Shared\n",
  );
  assert.equal(existsSync(join(outDir, "productivity/core-only/SKILL.md")), true);

  // Conflicting curated skill skipped, non-conflicting skill staged into curated/
  assert.equal(existsSync(join(outDir, "curated/shared-name")), false);
  assert.equal(existsSync(join(outDir, "curated/fresh-curated/SKILL.md")), true);
  assert.equal(existsSync(join(outDir, "curated/fresh-curated/LICENSE")), true);

  // Filtered manifest.json inside curated/ contains only actually staged curated skills
  const stagedManifest = JSON.parse(readFileSync(join(outDir, "curated/manifest.json"), "utf8"));
  assert.deepEqual(
    stagedManifest.skills.map((s) => s.name),
    ["fresh-curated"],
  );

  // Provenance record documents core, staged curated skills, and skipped conflicts
  const savedProvenance = JSON.parse(readFileSync(join(outDir, "staged-sources.json"), "utf8"));
  assert.equal(savedProvenance.core.skillCount, 2);
  assert.equal(savedProvenance.curated.stagedCount, 1);
  assert.deepEqual(
    savedProvenance.curated.skippedConflicts.map((c) => c.name),
    ["shared-name"],
  );
  assert.equal(savedProvenance.curated.skippedConflicts[0].reason, "core-priority");
  assert.equal(provenance.curated.stagedCount, 1);

  const readme = readFileSync(join(outDir, "README.generated.txt"), "utf8");
  assert.match(readme, /curatedStaged=1/);
  assert.match(readme, /curatedSkippedConflicts=1/);
});

test("stage-bundled-skills CLI stages real curated-skills alongside Core and supports --no-curated", (t) => {
  const tmp = mkdtempSync(join(tmpdir(), "hermes-stage-cli-"));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));

  const coreSkills = join(tmp, "core/skills");
  const outWithCurated = join(tmp, "out-with");
  const outWithoutCurated = join(tmp, "out-without");

  writeTree(coreSkills, {
    "productivity/sample/SKILL.md": "---\nname: sample\ndescription: Sample.\n---\n# Sample\n",
  });

  const resWith = spawnSync(
    process.execPath,
    [
      stageScript,
      "--source",
      join(tmp, "core"),
      "--skills",
      coreSkills,
      "--curated",
      DEFAULT_CURATED_DIR,
      "--out",
      outWithCurated,
    ],
    { encoding: "utf8" },
  );
  assert.equal(resWith.status, 0, resWith.stderr);
  const provWith = JSON.parse(readFileSync(join(outWithCurated, "staged-sources.json"), "utf8"));
  assert.equal(provWith.curated.enabled, true);
  assert.equal(provWith.curated.stagedCount, 26);
  assert.equal(existsSync(join(outWithCurated, "curated/manifest.json")), true);
  assert.equal(existsSync(join(outWithCurated, "curated/evidence-gate/SKILL.md")), true);

  const resWithout = spawnSync(
    process.execPath,
    [
      stageScript,
      "--source",
      join(tmp, "core"),
      "--skills",
      coreSkills,
      "--no-curated",
      "--out",
      outWithoutCurated,
    ],
    { encoding: "utf8" },
  );
  assert.equal(resWithout.status, 0, resWithout.stderr);
  const provWithout = JSON.parse(readFileSync(join(outWithoutCurated, "staged-sources.json"), "utf8"));
  assert.equal(provWithout.curated.enabled, false);
  assert.equal(existsSync(join(outWithoutCurated, "curated")), false);
});

test("stageBundledSkills fails closed if curated vendor files were tampered with", (t) => {
  const tmp = mkdtempSync(join(tmpdir(), "hermes-stage-tamper-"));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));

  const coreSkills = join(tmp, "core/skills");
  const curatedRoot = join(tmp, "curated-skills");
  writeTree(coreSkills, {
    "productivity/sample/SKILL.md": "---\nname: sample\n---\n# Sample\n",
  });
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

  // Corrupt vendored file after manifest generation
  writeFileSync(join(curatedRoot, "vendor/ok-skill/SKILL.md"), "# Corrupted\n");

  assert.throws(
    () =>
      stageBundledSkills({
        sourceRoot: join(tmp, "core"),
        sourceSkills: coreSkills,
        curatedDir: curatedRoot,
        outDir: join(tmp, "out"),
        quiet: true,
      }),
    /failed integrity check/,
  );
});
