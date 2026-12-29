import assert from "node:assert/strict";
import fs, {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { extractFrontmatterName, pathsOverlap, stageBundledSkills } from "./stage-bundled-skills.mjs";
import { contentHash, DEFAULT_CURATED_DIR, sha256, syncLocalBundle } from "./vendor-curated-skills.mjs";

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

  // Calling the CLI without curated options MUST remain Core-only.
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

test("--curated-out publishes a separate verified bundle and filters both kinds of Core name conflicts", (t) => {
  const tmp = mkdtempSync(join(tmpdir(), "hermes-stage-separate-"));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const core = join(tmp, "source/skills");
  const out = join(tmp, "static/bundled-skills");
  const curated = join(tmp, "static/bundled-curated-skills");
  const manifest = JSON.parse(readFileSync(join(DEFAULT_CURATED_DIR, "manifest.json")));
  writeTree(core, { "category/official/SKILL.md": "# Core" });
  writeTree(out, { "curated/stale/SKILL.md": "# previously staged" });
  writeTree(curated, { "retired/SKILL.md": "# retired" });
  const stage = () => {
    const result = spawnSync(process.execPath, [
      stageScript, "--skills", core, "--out", out, "--curated-out", curated,
    ], { encoding: "utf8", env: { ...process.env, HERMES_WITH_CURATED_SKILLS: "1" } });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(readFileSync(join(out, "category/official/SKILL.md"), "utf8"), "# Core");
    assert.equal(existsSync(join(out, "curated")), false);
    assert.equal(existsSync(join(out, "manifest.json")), false);
    assert.equal(existsSync(join(curated, "category")), false);
    return JSON.parse(readFileSync(join(curated, "manifest.json")));
  };

  const first = stage();
  const coreOnly = join(tmp, "core-only");
  stageBundledSkills({ sourceSkills: core, outDir: coreOnly, quiet: true });
  for (const file of ["README.generated.txt", "staged-sources.json"]) {
    assert.deepEqual(readFileSync(join(out, file)), readFileSync(join(coreOnly, file)));
  }
  assert.deepEqual(first, manifest);
  assert.equal(first.skills.length, 26);
  assert.deepEqual(readdirSync(curated).sort(), ["manifest.json", ...first.skills.map((s) => s.name)].sort());
  for (const skill of first.skills) {
    assert.equal(existsSync(join(out, skill.name)), false);
    const files = skill.files.map(({ path, bytes, sha256: digest }) => {
      const data = readFileSync(join(curated, skill.name, path));
      assert.equal(data.length, bytes);
      assert.equal(sha256(data), digest);
      return { path, data };
    });
    for (const path of ["SKILL.md", skill.licenseFile, ...(skill.notice ?? [])]) {
      assert.ok(files.some((file) => file.path === path && file.data.length > 0));
    }
    assert.equal(contentHash(files), skill.hash);
  }

  writeTree(core, {
    "category/other/SKILL.md": "---\nname: Evidence-Gate # alias\n---\n# Core alias",
    "category/MYSQL/SKILL.md": "# Core directory name",
    "architecture/another-skill/SKILL.md": "# Core category",
  });
  const second = stage();
  const conflicts = ["architecture", "evidence-gate", "mysql"];
  assert.deepEqual(second.skills, first.skills.filter((s) => !conflicts.includes(s.name)));
  for (const name of conflicts) assert.equal(existsSync(join(curated, name)), false);
  assert.equal(readFileSync(join(out, "category/MYSQL/SKILL.md"), "utf8"), "# Core directory name");
});

test("independent staging rejects overlapping outputs and preserves both old trees on validation failure", (t) => {
  const tmp = mkdtempSync(join(tmpdir(), "hermes-stage-preserve-"));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const sourceSkills = join(tmp, "skills");
  const curatedDir = join(tmp, "curated");
  const outDir = join(tmp, "out");
  const curatedOutDir = join(tmp, "other-out");
  writeTree(sourceSkills, { "official/SKILL.md": "# Core" });
  writeTree(outDir, { "old": "Core" });
  writeTree(curatedOutDir, { "old": "curated" });
  cpSync(DEFAULT_CURATED_DIR, curatedDir, { recursive: true });
  const options = { sourceSkills, outDir, curatedDir, curatedOutDir, quiet: true };
  for (const dir of [outDir, join(outDir, "nested"), tmp, sourceSkills, curatedDir]) {
    assert.throws(() => stageBundledSkills({ ...options, curatedOutDir: dir }), /overlap/);
  }
  assert.throws(() => stageBundledSkills({ ...options, outDir: undefined, curatedOutDir: undefined }), /Core scans/);
  writeFileSync(join(curatedDir, "vendor/evidence-gate/LICENSE"), "tampered");
  assert.throws(() => stageBundledSkills({ ...options, verifyCurated: false }), /integrity check/);
  assert.equal(readFileSync(join(outDir, "old"), "utf8"), "Core");
  assert.equal(readFileSync(join(curatedOutDir, "old"), "utf8"), "curated");
});

test("a failed second publish rolls back both trees, including the first rename", (t) => {
  const tmp = mkdtempSync(join(tmpdir(), "hermes-stage-rollback-"));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const sourceSkills = join(tmp, "source");
  const outDir = join(tmp, "core");
  const curatedOutDir = join(tmp, "curated");
  writeTree(sourceSkills, { "official/SKILL.md": "# Core" });
  writeTree(outDir, { old: "old Core" });
  writeTree(curatedOutDir, { old: "old curated" });
  const rename = fs.renameSync;
  const mock = t.mock.method(fs, "renameSync", (from, to) => {
    if (to === curatedOutDir && from.endsWith("out")) throw new Error("publish failed");
    return rename(from, to);
  });
  syncBuiltinESMExports();
  try {
    assert.throws(() => stageBundledSkills({ sourceSkills, outDir, curatedOutDir, quiet: true }), /publish failed/);
  } finally {
    mock.mock.restore();
    syncBuiltinESMExports();
  }
  assert.equal(readFileSync(join(outDir, "old"), "utf8"), "old Core");
  assert.equal(readFileSync(join(curatedOutDir, "old"), "utf8"), "old curated");
  assert.deepEqual(readdirSync(tmp).sort(), ["core", "curated", "source"]);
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

test("R3 P0 #1 & P2 #3 regression: detects case-alias/symlink overlap, preserves existing outDir on failure, and ignores indented YAML name", (t) => {
  const tmp = mkdtempSync(join(tmpdir(), "hermes-stage-r3-"));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));

  const coreSkills = join(tmp, "core/skills");
  writeTree(coreSkills, {
    "productivity/nested-meta/SKILL.md":
      "---\nmetadata:\n  name: wrong-nested-name\nname: right-top-name\n---\n# Nested\n",
  });

  // P2 #3: must read zero-indent top-level `name:` only, skipping indented `metadata.name`
  assert.equal(
    extractFrontmatterName(join(coreSkills, "productivity/nested-meta/SKILL.md")),
    "right-top-name",
  );

  // P0 #1: symlinked Core skills source is refused
  const symCore = join(tmp, "sym-core-skills");
  symlinkSync(coreSkills, symCore);
  assert.throws(
    () =>
      stageBundledSkills({
        sourceRoot: join(tmp, "core"),
        sourceSkills: symCore,
        outDir: join(tmp, "out-from-sym"),
        quiet: true,
      }),
    /must not be a symlink/,
  );

  // P0 #1: output path pointing to symlinked ancestor of coreSkills is caught as overlap and never deletes input
  const symParent = join(tmp, "sym-core-parent");
  symlinkSync(join(tmp, "core"), symParent);
  assert.equal(pathsOverlap(coreSkills, join(symParent, "skills")), true);
  assert.throws(
    () =>
      stageBundledSkills({
        sourceRoot: join(tmp, "core"),
        sourceSkills: coreSkills,
        outDir: join(symParent, "skills"),
        quiet: true,
      }),
    /overlap/,
  );
  assert.equal(existsSync(join(coreSkills, "productivity/nested-meta/SKILL.md")), true);

  // P0 #1: case-alias overlap on case-insensitive volumes (macOS APFS / Windows NTFS) never deletes coreSkills
  if (process.platform === "darwin" || process.platform === "win32") {
    const upperOut = join(tmp, "core/SKILLS");
    assert.equal(pathsOverlap(coreSkills, upperOut), true);
    assert.throws(
      () =>
        stageBundledSkills({
          sourceRoot: join(tmp, "core"),
          sourceSkills: coreSkills,
          outDir: upperOut,
          quiet: true,
        }),
      /overlap/,
    );
    assert.equal(existsSync(join(coreSkills, "productivity/nested-meta/SKILL.md")), true);
  }

  // P0 #1: atomic stage-then-swap preserves pre-existing outDir when curated overlay fails mid-build
  const existingOut = join(tmp, "existing-out");
  writeTree(existingOut, { "keep-marker.txt": "previous valid output" });
  const coreWithCollision = join(tmp, "core-collide/skills");
  writeTree(coreWithCollision, {
    "productivity/sample/SKILL.md": "---\nname: sample\n---\n# Sample\n",
    "curated/manifest.json": '{"coreOwned":true}\n',
  });
  assert.throws(
    () =>
      stageBundledSkills({
        sourceRoot: join(tmp, "core-collide"),
        sourceSkills: coreWithCollision,
        curatedDir: DEFAULT_CURATED_DIR,
        includeCurated: true,
        outDir: existingOut,
        quiet: true,
      }),
    /refusing to overwrite existing Core file/,
  );
  assert.equal(
    readFileSync(join(existingOut, "keep-marker.txt"), "utf8"),
    "previous valid output",
  );
});

test("R4 P1 #1 & #2 regression: rejects Core symlinks, exclusive-write collisions, and regular file --out", (t) => {
  const tmp = mkdtempSync(join(tmpdir(), "hermes-stage-r4-"));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));

  const outsideSecret = join(tmp, "outside-secret.txt");
  writeFileSync(outsideSecret, "do-not-overwrite\n");

  // P1 #1a: Core dir containing a symlink at staged-sources.json must fail without touching external target
  const coreWithSymlink = join(tmp, "core-sym/skills");
  writeTree(coreWithSymlink, {
    "productivity/alpha/SKILL.md": "---\nname: alpha\n---\n# Alpha\n",
  });
  symlinkSync(outsideSecret, join(coreWithSymlink, "staged-sources.json"));
  assert.throws(
    () =>
      stageBundledSkills({
        sourceRoot: join(tmp, "core-sym"),
        sourceSkills: coreWithSymlink,
        outDir: join(tmp, "out-sym"),
        quiet: true,
      }),
    /refusing to stage symlink/,
  );
  assert.equal(readFileSync(outsideSecret, "utf8"), "do-not-overwrite\n");

  // P1 #1b: Core dir containing a dangling symlink at curated/manifest.json must fail
  const coreWithDangling = join(tmp, "core-dangling/skills");
  writeTree(coreWithDangling, {
    "productivity/alpha/SKILL.md": "---\nname: alpha\n---\n# Alpha\n",
    "curated/.keep": "",
  });
  symlinkSync(join(tmp, "nonexistent-target.json"), join(coreWithDangling, "curated/manifest.json"));
  assert.throws(
    () =>
      stageBundledSkills({
        sourceRoot: join(tmp, "core-dangling"),
        sourceSkills: coreWithDangling,
        curatedDir: DEFAULT_CURATED_DIR,
        includeCurated: true,
        outDir: join(tmp, "out-dangling"),
        quiet: true,
      }),
    /refusing to stage symlink/,
  );

  // P1 #1c: Core dir containing a regular file at staged-sources.json must fail exclusive write
  const coreWithReserved = join(tmp, "core-reserved/skills");
  writeTree(coreWithReserved, {
    "productivity/alpha/SKILL.md": "---\nname: alpha\n---\n# Alpha\n",
    "staged-sources.json": '{"coreOwned":true}\n',
  });
  assert.throws(
    () =>
      stageBundledSkills({
        sourceRoot: join(tmp, "core-reserved"),
        sourceSkills: coreWithReserved,
        outDir: join(tmp, "out-reserved"),
        quiet: true,
      }),
    /refusing to overwrite existing path/,
  );

  // P1 #2: passing an existing regular file as --out must fail and preserve that file intact
  const cleanCore = join(tmp, "core-clean/skills");
  writeTree(cleanCore, {
    "productivity/alpha/SKILL.md": "---\nname: alpha\n---\n# Alpha\n",
  });
  const regularFileOut = join(tmp, "important-file.txt");
  writeFileSync(regularFileOut, "precious user file\n");
  assert.throws(
    () =>
      stageBundledSkills({
        sourceRoot: join(tmp, "core-clean"),
        sourceSkills: cleanCore,
        outDir: regularFileOut,
        quiet: true,
      }),
    /exists and is not a directory/,
  );
  assert.equal(readFileSync(regularFileOut, "utf8"), "precious user file\n");

  // R5 P1 #1: non-ENOENT lstat error (e.g. ENOTDIR when parent component is a regular file) must throw loudly
  assert.throws(
    () =>
      stageBundledSkills({
        sourceRoot: join(tmp, "core-clean"),
        sourceSkills: cleanCore,
        outDir: join(regularFileOut, "nested-child"),
        quiet: true,
      }),
    /ENOTDIR|not a directory/,
  );
  assert.equal(readFileSync(regularFileOut, "utf8"), "precious user file\n");

  // R7 P1 #1: curated manifest naming a skill `node_modules` is rejected before staging
  const badCurated = join(tmp, "bad-curated-junk-name");
  writeTree(badCurated, {
    "entries/LICENSE": "MIT\n",
    "vendor/node_modules/SKILL.md": "---\nname: node_modules\n---\n# Bad\n",
    "manifest.json": JSON.stringify({
      version: 1,
      skills: [{ name: "node_modules", repo: "hermes-cn", commit: "local", license: "MIT", hash: "0".repeat(64) }],
    }),
  });
  assert.throws(
    () =>
      stageBundledSkills({
        sourceRoot: join(tmp, "core-clean"),
        sourceSkills: cleanCore,
        curatedDir: badCurated,
        includeCurated: true,
        verifyCurated: false,
        outDir: join(tmp, "out-junk-name"),
        quiet: true,
      }),
    /invalid curated skill name/,
  );
});
