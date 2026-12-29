#!/usr/bin/env node
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { checkBundle, JUNK_DIRS, JUNK_FILES } from "./vendor-curated-skills.mjs";

function usage() {
  console.log(`Usage: node scripts/stage-bundled-skills.mjs [options]

Copies Hermes-CN-Core bundled skills into static/bundled-skills and overlays
verified curated skills from curated-skills/vendor (plus manifest.json) into an
isolated subdirectory without overwriting Core skills on name conflicts.

Options:
  --source <dir>          Hermes-CN-Core checkout (default: ../Hermes-CN-Core, fallback: ../hermes-agent-cn)
  --skills <dir>          Existing Core skills directory to copy
  --curated <dir>         Curated skills root containing sources.json, vendor/, manifest.json (default: curated-skills)
  --curated-subdir <name> Target subdirectory inside --out for curated skills (default: curated)
  --no-curated            Skip overlaying curated skills
  --out <dir>             Output dir (default: static/bundled-skills)
`);
}

function argValue(argv, flag, fallback = null) {
  const index = argv.indexOf(flag);
  if (index === -1) return fallback;
  const value = argv[index + 1];
  if (!value || value.startsWith("--")) {
    throw new Error(`${flag} requires a value`);
  }
  return value;
}

function hasFlag(argv, flag) {
  return argv.includes(flag);
}

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function defaultSourceRoot() {
  const preferred = resolve(repoRoot, "../Hermes-CN-Core");
  if (existsSync(preferred)) return preferred;
  return resolve(repoRoot, "../hermes-agent-cn");
}

function capture(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    shell: false,
    ...options,
  });
  if (result.status !== 0) return "";
  return result.stdout.trim();
}

function isDirectory(path) {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function extractFrontmatterName(skillMdPath) {
  try {
    const text = readFileSync(skillMdPath, "utf8").slice(0, 4096);
    const fm = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
    if (!fm) return null;
    const m = fm[1].match(/^\s*name\s*:\s*["']?([^"'\r\n#]+?)["']?\s*$/m);
    return m ? m[1].trim() : null;
  } catch {
    return null;
  }
}

const SUPPORT_DIRS = new Set(["references", "templates", "assets", "scripts"]);

export function indexSkillsTree(rootDir) {
  const byName = new Map();
  const discovered = [];

  function walk(dir) {
    if (!isDirectory(dir)) return;
    const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    );
    const skillMdEntry = entries.find(
      (e) => e.isFile() && e.name.toLowerCase() === "skill.md",
    );
    const hasSkillMd = Boolean(skillMdEntry);
    if (skillMdEntry) {
      const skillMdPath = join(dir, skillMdEntry.name);
      const relDir = relative(rootDir, dir).split("\\").join("/") || ".";
      const dirName = dir === rootDir ? "" : relDir.split("/").pop();
      const fmName = extractFrontmatterName(skillMdPath);
      discovered.push({ relDir, dirName, fmName });
      if (dirName && !byName.has(dirName)) byName.set(dirName, relDir);
      if (fmName && !byName.has(fmName)) byName.set(fmName, relDir);
    }

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (entry.name.startsWith(".") || JUNK_DIRS.has(entry.name)) continue;
      if (hasSkillMd && SUPPORT_DIRS.has(entry.name)) continue;
      walk(join(dir, entry.name));
    }
  }

  walk(rootDir);
  return { byName, discovered };
}

function copyFilteredDir(srcDir, dstDir) {
  cpSync(srcDir, dstDir, {
    recursive: true,
    filter: (src) => {
      const leaf = src.split(/[\\/]/).pop();
      if (!leaf) return true;
      if (JUNK_FILES.has(leaf) || JUNK_DIRS.has(leaf)) return false;
      return true;
    },
  });
}

export function stageBundledSkills(options = {}) {
  const sourceRoot = resolve(options.sourceRoot ?? defaultSourceRoot());
  const sourceSkills = resolve(options.sourceSkills ?? join(sourceRoot, "skills"));
  const outDir = resolve(options.outDir ?? join(repoRoot, "static/bundled-skills"));
  const curatedDir =
    options.curatedDir === null
      ? null
      : resolve(options.curatedDir ?? join(repoRoot, "curated-skills"));
  const curatedSubdir = options.curatedSubdir ?? "curated";
  const includeCurated = options.includeCurated ?? true;
  const verifyCurated = options.verifyCurated ?? true;
  const log = options.quiet ? () => {} : (msg) => console.log(msg);
  const warn = options.quiet ? () => {} : (msg) => console.warn(msg);

  const coreIndexCheck = indexSkillsTree(sourceSkills);
  if (coreIndexCheck.discovered.length === 0) {
    throw new Error(`bundled skills source is missing SKILL.md files: ${sourceSkills}`);
  }
  if (resolve(sourceSkills) === resolve(outDir)) {
    throw new Error("source skills and output directory are the same path");
  }
  if (includeCurated && !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(curatedSubdir)) {
    throw new Error(`invalid curated subdir name: "${curatedSubdir}"`);
  }

  mkdirSync(dirname(outDir), { recursive: true });
  rmSync(outDir, { recursive: true, force: true });
  cpSync(sourceSkills, outDir, { recursive: true });

  const coreIndex = indexSkillsTree(outDir);
  const stagedCurated = [];
  const skippedConflicts = [];
  let curatedManifestWritten = null;
  let curatedEnabled = false;

  if (includeCurated && curatedDir && isDirectory(curatedDir)) {
    const manifestPath = join(curatedDir, "manifest.json");
    const vendorDir = join(curatedDir, "vendor");
    if (!existsSync(manifestPath) || !isDirectory(vendorDir)) {
      throw new Error(
        `curated skills directory is missing manifest.json or vendor/: ${curatedDir}`,
      );
    }
    if (verifyCurated) {
      const problems = checkBundle({ curatedDir });
      if (problems.length > 0) {
        throw new Error(
          `curated skills failed integrity check before staging:\n${problems.join("\n")}`,
        );
      }
    }

    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    const curatedOutRoot = join(outDir, curatedSubdir);
    mkdirSync(curatedOutRoot, { recursive: true });
    curatedEnabled = true;

    const stagedManifestSkills = [];
    for (const skill of manifest.skills || []) {
      const srcSkillDir = join(vendorDir, skill.name);
      if (!isDirectory(srcSkillDir)) {
        throw new Error(`curated skill missing from vendor directory: ${skill.name}`);
      }
      const fmName = extractFrontmatterName(join(srcSkillDir, "SKILL.md"));
      const conflictByName = coreIndex.byName.get(skill.name);
      const conflictByFm = fmName ? coreIndex.byName.get(fmName) : undefined;
      const dstSkillDir = join(curatedOutRoot, skill.name);

      if (conflictByName || conflictByFm || existsSync(dstSkillDir)) {
        const corePath = conflictByName || conflictByFm || relative(outDir, dstSkillDir);
        skippedConflicts.push({
          name: skill.name,
          reason: "core-priority",
          corePath,
        });
        warn(
          `[stage-bundled-skills] skipping curated skill "${skill.name}" (core-priority conflict at ${corePath})`,
        );
        continue;
      }

      copyFilteredDir(srcSkillDir, dstSkillDir);
      stagedManifestSkills.push(skill);
      stagedCurated.push({
        name: skill.name,
        repo: skill.repo,
        commit: skill.commit,
        license: skill.license,
        category: skill.category,
        hash: skill.hash,
        stagedPath: `${curatedSubdir}/${skill.name}`,
      });
    }

    const outManifestPath = join(curatedOutRoot, "manifest.json");
    writeFileSync(
      outManifestPath,
      `${JSON.stringify({ version: manifest.version ?? 1, skills: stagedManifestSkills }, null, 2)}\n`,
    );
    curatedManifestWritten = `${curatedSubdir}/manifest.json`;
  }

  const sourceCommit = isDirectory(join(sourceRoot, ".git"))
    ? capture("git", ["rev-parse", "HEAD"], { cwd: sourceRoot })
    : "";

  const provenance = {
    schemaVersion: 1,
    core: {
      source: sourceRoot,
      sourceCommit: sourceCommit || null,
      skillsDir: sourceSkills,
      skillCount: coreIndex.discovered.length,
    },
    curated: {
      enabled: curatedEnabled,
      source: curatedEnabled ? curatedDir : null,
      subdir: curatedEnabled ? curatedSubdir : null,
      manifestPath: curatedManifestWritten,
      stagedCount: stagedCurated.length,
      staged: stagedCurated,
      skippedConflicts,
    },
  };

  writeFileSync(
    join(outDir, "staged-sources.json"),
    `${JSON.stringify(provenance, null, 2)}\n`,
  );

  writeFileSync(
    join(outDir, "README.generated.txt"),
    [
      "Generated by scripts/stage-bundled-skills.mjs.",
      `source=${sourceRoot}`,
      sourceCommit ? `sourceCommit=${sourceCommit}` : null,
      `skills=${sourceSkills}`,
      `coreSkills=${coreIndex.discovered.length}`,
      curatedEnabled ? `curatedSource=${curatedDir}` : "curatedSource=disabled",
      curatedEnabled ? `curatedSubdir=${curatedSubdir}` : null,
      curatedEnabled ? `curatedStaged=${stagedCurated.length}` : null,
      curatedEnabled ? `curatedSkippedConflicts=${skippedConflicts.length}` : null,
      "",
    ]
      .filter(Boolean)
      .join("\n"),
  );

  log(`staged bundled skills at ${outDir}`);
  log(`core source: ${sourceSkills} (${coreIndex.discovered.length} skills)`);
  if (curatedEnabled) {
    log(
      `curated source: ${curatedDir} -> ${curatedSubdir}/ (${stagedCurated.length} staged, ${skippedConflicts.length} skipped conflicts)`,
    );
  }

  return provenance;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const argv = process.argv.slice(2);
  if (hasFlag(argv, "--help") || hasFlag(argv, "-h")) {
    usage();
    process.exit(0);
  }
  const sourceRoot = resolve(
    repoRoot,
    argValue(argv, "--source", process.env.HERMES_AGENT_CN_SOURCE ?? defaultSourceRoot()),
  );
  const sourceSkills = resolve(
    repoRoot,
    argValue(argv, "--skills", process.env.HERMES_BUNDLED_SKILLS_SOURCE ?? join(sourceRoot, "skills")),
  );
  const curatedDir = resolve(
    repoRoot,
    argValue(argv, "--curated", process.env.HERMES_CURATED_SKILLS_SOURCE ?? "curated-skills"),
  );
  const curatedSubdir = argValue(argv, "--curated-subdir", "curated");
  const includeCurated = !hasFlag(argv, "--no-curated");
  const outDir = resolve(repoRoot, argValue(argv, "--out", "static/bundled-skills"));

  stageBundledSkills({
    sourceRoot,
    sourceSkills,
    curatedDir,
    curatedSubdir,
    includeCurated,
    outDir,
  });
}
