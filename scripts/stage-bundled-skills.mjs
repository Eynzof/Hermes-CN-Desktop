#!/usr/bin/env node
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { checkBundle, JUNK_DIRS, JUNK_FILES, validSkillName } from "./vendor-curated-skills.mjs";

function usage() {
  console.log(`Usage: node scripts/stage-bundled-skills.mjs [options]

Copies Hermes-CN-Core bundled skills into static/bundled-skills so Tauri
bundles them into the desktop installer. By default this stages Core skills
only; pass --with-curated (or --curated <dir>) to opt in to overlaying
verified curated skills into an isolated subdirectory without overwriting
Core skills on name conflicts.

Options:
  --source <dir>          Hermes-CN-Core checkout (default: ../Hermes-CN-Core, fallback: ../hermes-agent-cn)
  --skills <dir>          Existing Core skills directory to copy
  --with-curated          Opt in to overlaying curated skills from curated-skills/ (default: off)
  --curated <dir>         Explicit curated skills root (implies --with-curated; errors if missing)
  --curated-subdir <name> Target subdirectory inside --out for curated skills (default: curated)
  --no-curated            Explicitly disable curated skills overlay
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

function lstatOrNull(path) {
  try {
    return lstatSync(path);
  } catch (err) {
    if (err && err.code === "ENOENT") return null;
    throw err;
  }
}

function isSymlink(path) {
  const st = lstatOrNull(path);
  return Boolean(st && st.isSymbolicLink());
}

function assertMissingOrRealDirectory(path, label) {
  const st = lstatOrNull(path);
  if (!st) return null;
  if (st.isSymbolicLink()) {
    throw new Error(`${label} must not be a symlink: ${path}`);
  }
  if (!st.isDirectory()) {
    throw new Error(`${label} exists and is not a directory: ${path}`);
  }
  return st;
}

function inodeKey(path) {
  try {
    const st = statSync(path, { bigint: true });
    return `${st.dev}:${st.ino}`;
  } catch {
    return null;
  }
}

/**
 * Resolves the nearest existing ancestor via `realpathSync`, returning both the
 * canonicalized path string and the `(dev, ino)` set of that ancestor and all
 * of its parents so case-insensitive aliases (APFS/NTFS) and symlinks are caught.
 */
function resolvePathIdentity(inputPath) {
  const abs = resolve(inputPath);
  const tail = [];
  let cur = abs;
  while (!existsSync(cur)) {
    const parent = dirname(cur);
    if (parent === cur) break;
    tail.unshift(cur.slice(parent.length).replace(/^[\\/]+/, ""));
    cur = parent;
  }

  let realBase = cur;
  try {
    realBase = realpathSync(cur);
  } catch {
    realBase = cur;
  }
  const canonical = tail.length ? join(realBase, ...tail) : realBase;

  const ancestorIds = new Set();
  let walk = realBase;
  for (;;) {
    const key = inodeKey(walk);
    if (key) ancestorIds.add(key);
    const parent = dirname(walk);
    if (parent === walk) break;
    walk = parent;
  }

  return {
    canonical,
    selfId: tail.length === 0 ? inodeKey(realBase) : null,
    ancestorIds,
  };
}

export function pathsOverlap(a, b) {
  const idA = resolvePathIdentity(a);
  const idB = resolvePathIdentity(b);

  // Exact inode / ancestor overlap catches APFS/NTFS case aliases (`skills` vs `SKILLS`) and symlinks.
  if (idA.selfId && idB.ancestorIds.has(idA.selfId)) return true;
  if (idB.selfId && idA.ancestorIds.has(idB.selfId)) return true;

  const fold = process.platform === "darwin" || process.platform === "win32";
  const normA = fold ? idA.canonical.toLowerCase() : idA.canonical;
  const normB = fold ? idB.canonical.toLowerCase() : idB.canonical;
  return normA === normB || normA.startsWith(normB + sep) || normB.startsWith(normA + sep);
}

/**
 * Extracts top-level (zero-indentation) `name:` from YAML frontmatter of SKILL.md.
 * Strips UTF-8 BOM, ignores indented nested `name:` keys (e.g. under `metadata:`),
 * supports single/double quoted strings, and trims inline `# comments` on unquoted scalars.
 */
export function extractFrontmatterName(skillMdPath) {
  try {
    const raw = readFileSync(skillMdPath, "utf8").replace(/^\uFEFF/, "").slice(0, 8192);
    const fm = raw.match(/^---[ \t]*\r?\n([\s\S]*?)\r?\n---(?:[ \t]*\r?\n|[ \t]*$)/);
    if (!fm) return null;
    const lineMatch = fm[1].match(/^name[ \t]*:[ \t]*(.+?)[ \t]*$/m);
    if (!lineMatch) return null;
    const val = lineMatch[1].trim();
    if (!val) return null;
    if (val.startsWith('"')) {
      const m = val.match(/^"((?:\\.|[^"\\])*)"(?:\s*(?:#.*)?)?$/);
      return m ? m[1].replace(/\\"/g, '"').replace(/\\\\/g, "\\").trim() : null;
    }
    if (val.startsWith("'")) {
      const m = val.match(/^'((?:''|[^'])*)'(?:\s*(?:#.*)?)?$/);
      return m ? m[1].replace(/''/g, "'").trim() : null;
    }
    const stripped = val.replace(/[ \t]+#.*$/, "").trim();
    return stripped || null;
  } catch {
    return null;
  }
}

const SUPPORT_DIRS = new Set(["references", "templates", "assets", "scripts"]);

export function indexSkillsTree(rootDir) {
  const byName = new Map();
  const byLowerName = new Map();
  const discovered = [];

  function register(name, relDir) {
    if (!name) return;
    if (!byName.has(name)) byName.set(name, relDir);
    const lower = name.toLowerCase();
    if (!byLowerName.has(lower)) byLowerName.set(lower, relDir);
  }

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
      register(dirName, relDir);
      register(fmName, relDir);
    }

    for (const entry of entries) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      if (entry.name.startsWith(".") || JUNK_DIRS.has(entry.name)) continue;
      if (hasSkillMd && SUPPORT_DIRS.has(entry.name)) continue;
      walk(join(dir, entry.name));
    }
  }

  walk(rootDir);
  return { byName, byLowerName, discovered };
}

function copyFilteredDir(srcDir, dstDir) {
  cpSync(srcDir, dstDir, {
    recursive: true,
    filter: (src) => {
      const st = lstatSync(src);
      if (st.isSymbolicLink()) {
        throw new Error(`refusing to stage symlink: ${src}`);
      }
      const leaf = src.split(/[\\/]/).pop();
      if (!leaf) return true;
      if (st.isFile() && JUNK_FILES.has(leaf)) return false;
      if (st.isDirectory() && JUNK_DIRS.has(leaf)) return false;
      return true;
    },
  });
}

function copyCoreNoSymlinks(srcDir, dstDir) {
  cpSync(srcDir, dstDir, {
    recursive: true,
    filter: (src) => {
      const st = lstatSync(src);
      if (st.isSymbolicLink()) {
        throw new Error(`refusing to stage symlink in core skills source: ${src}`);
      }
      return true;
    },
  });
}

function writeExclusiveGeneratedFile(path, content, rootDir) {
  if (lstatOrNull(path) !== null) {
    throw new Error(`refusing to overwrite existing path at ${relative(rootDir, path)}`);
  }
  writeFileSync(path, content, { flag: "wx" });
}

function swapDirAtomic(stagedDir, outDir, backupDir) {
  const outStat = assertMissingOrRealDirectory(outDir, "output directory");
  if (outStat !== null) {
    renameSync(outDir, backupDir);
    try {
      renameSync(stagedDir, outDir);
    } catch (swapErr) {
      try {
        renameSync(backupDir, outDir);
      } catch (rollbackErr) {
        throw new Error(
          `failed to swap staged output (${swapErr.message}) AND rollback failed (${rollbackErr.message}); backup preserved at ${backupDir}`,
        );
      }
      throw swapErr;
    }
    rmSync(backupDir, { recursive: true, force: true });
  } else {
    renameSync(stagedDir, outDir);
  }
}

export function stageBundledSkills(options = {}) {
  const sourceRoot = resolve(options.sourceRoot ?? defaultSourceRoot());
  const sourceSkills = resolve(options.sourceSkills ?? join(sourceRoot, "skills"));
  const outDir = resolve(options.outDir ?? join(repoRoot, "static/bundled-skills"));
  const hasExplicitCuratedDir = options.curatedDir !== undefined && options.curatedDir !== null;
  // Explicit opt-in: default false so release builds stay Core-only until Rust ledger wiring lands.
  const includeCurated =
    options.includeCurated ?? (hasExplicitCuratedDir ? true : false);
  const curatedDir = includeCurated
    ? resolve(options.curatedDir ?? join(repoRoot, "curated-skills"))
    : null;
  const curatedSubdir = options.curatedSubdir ?? "curated";
  const verifyCurated = options.verifyCurated ?? true;
  const log = options.quiet ? () => {} : (msg) => console.log(msg);
  const warn = options.quiet ? () => {} : (msg) => console.warn(msg);

  if (isSymlink(sourceSkills)) {
    throw new Error(`core skills source must not be a symlink: ${sourceSkills}`);
  }
  assertMissingOrRealDirectory(outDir, "output directory");
  if (pathsOverlap(sourceSkills, outDir)) {
    throw new Error(`source skills and output directory overlap: ${sourceSkills} vs ${outDir}`);
  }
  const coreIndexCheck = indexSkillsTree(sourceSkills);
  if (coreIndexCheck.discovered.length === 0) {
    throw new Error(`bundled skills source is missing SKILL.md files: ${sourceSkills}`);
  }

  if (includeCurated) {
    if (!validSkillName(curatedSubdir)) {
      throw new Error(`invalid curated subdir name: "${curatedSubdir}"`);
    }
    if (!curatedDir || isSymlink(curatedDir) || !isDirectory(curatedDir)) {
      throw new Error(`curated skills directory not found or invalid: ${curatedDir}`);
    }
    if (pathsOverlap(curatedDir, outDir)) {
      throw new Error(`curated skills and output directory overlap: ${curatedDir} vs ${outDir}`);
    }
    if (pathsOverlap(curatedDir, sourceSkills)) {
      throw new Error(`curated skills and core skills directories overlap: ${curatedDir} vs ${sourceSkills}`);
    }
    const manifestPath = join(curatedDir, "manifest.json");
    const vendorDir = join(curatedDir, "vendor");
    const entriesDir = join(curatedDir, "entries");
    if (!existsSync(manifestPath) || !isDirectory(vendorDir) || !isDirectory(entriesDir)) {
      throw new Error(
        `curated skills directory must contain manifest.json, vendor/, and entries/: ${curatedDir}`,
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
  }

  const outParent = dirname(outDir);
  assertMissingOrRealDirectory(outParent, "output parent directory");
  mkdirSync(outParent, { recursive: true });

  // Build the entire staged tree in a private sibling temp dir and validate all conflicts
  // BEFORE touching any existing outDir, then atomically swap into place.
  const txnDir = mkdtempSync(join(outParent, ".stage-bundled-skills-"));
  const stagedOut = join(txnDir, "out");
  const backupOut = join(txnDir, "out.old");
  let preserveTxn = false;

  try {
    copyCoreNoSymlinks(sourceSkills, stagedOut);

    const coreIndex = indexSkillsTree(stagedOut);
    const stagedCurated = [];
    const skippedConflicts = [];
    let curatedManifestWritten = null;

    if (includeCurated && curatedDir) {
      const manifestPath = join(curatedDir, "manifest.json");
      const vendorDir = join(curatedDir, "vendor");
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
      const curatedOutRoot = join(stagedOut, curatedSubdir);
      assertMissingOrRealDirectory(curatedOutRoot, "curated target directory");
      const outManifestPath = join(curatedOutRoot, "manifest.json");
      if (lstatOrNull(outManifestPath) !== null) {
        throw new Error(
          `refusing to overwrite existing Core file at ${relative(stagedOut, outManifestPath)}`,
        );
      }
      mkdirSync(curatedOutRoot, { recursive: true });

      const stagedLowerNames = new Map();
      const stagedManifestSkills = [];
      for (const skill of manifest.skills || []) {
        if (!validSkillName(skill.name)) {
          throw new Error(`invalid curated skill name in manifest: "${skill.name}"`);
        }
        const srcSkillDir = join(vendorDir, skill.name);
        if (!isDirectory(srcSkillDir) || isSymlink(srcSkillDir)) {
          throw new Error(`curated skill missing or invalid in vendor directory: ${skill.name}`);
        }
        const fmName = extractFrontmatterName(join(srcSkillDir, "SKILL.md"));
        const lowerDir = skill.name.toLowerCase();
        const lowerFm = fmName ? fmName.toLowerCase() : null;
        const conflictByName = coreIndex.byLowerName.get(lowerDir);
        const conflictByFm = lowerFm ? coreIndex.byLowerName.get(lowerFm) : undefined;
        const dstSkillDir = join(curatedOutRoot, skill.name);

        if (conflictByName || conflictByFm || lstatOrNull(dstSkillDir) !== null) {
          const corePath = conflictByName || conflictByFm || relative(stagedOut, dstSkillDir);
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

        if (stagedLowerNames.has(lowerDir) || (lowerFm && stagedLowerNames.has(lowerFm))) {
          const prev = stagedLowerNames.get(lowerDir) || stagedLowerNames.get(lowerFm);
          throw new Error(`case-folding collision among curated skills: "${skill.name}" vs "${prev}"`);
        }
        stagedLowerNames.set(lowerDir, skill.name);
        if (lowerFm) stagedLowerNames.set(lowerFm, skill.name);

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

      writeExclusiveGeneratedFile(
        outManifestPath,
        `${JSON.stringify({ version: manifest.version ?? 1, skills: stagedManifestSkills }, null, 2)}\n`,
        stagedOut,
      );
      // Verify every skill listed in the staged manifest actually exists with non-empty SKILL.md before swap.
      for (const s of stagedManifestSkills) {
        const stagedSkillDir = join(curatedOutRoot, s.name);
        const stagedSkillMd = join(stagedSkillDir, "SKILL.md");
        const dirSt = lstatOrNull(stagedSkillDir);
        const mdSt = lstatOrNull(stagedSkillMd);
        if (
          !dirSt ||
          dirSt.isSymbolicLink() ||
          !dirSt.isDirectory() ||
          !mdSt ||
          mdSt.isSymbolicLink() ||
          !mdSt.isFile() ||
          mdSt.size === 0
        ) {
          throw new Error(`staged curated skill payload missing or invalid for "${s.name}"`);
        }
      }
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
        enabled: includeCurated,
        source: includeCurated ? curatedDir : null,
        subdir: includeCurated ? curatedSubdir : null,
        manifestPath: curatedManifestWritten,
        stagedCount: stagedCurated.length,
        staged: stagedCurated,
        skippedConflicts,
      },
    };

    writeExclusiveGeneratedFile(
      join(stagedOut, "staged-sources.json"),
      `${JSON.stringify(provenance, null, 2)}\n`,
      stagedOut,
    );

    writeExclusiveGeneratedFile(
      join(stagedOut, "README.generated.txt"),
      [
        "Generated by scripts/stage-bundled-skills.mjs.",
        `source=${sourceRoot}`,
        sourceCommit ? `sourceCommit=${sourceCommit}` : null,
        `skills=${sourceSkills}`,
        `coreSkills=${coreIndex.discovered.length}`,
        includeCurated ? `curatedSource=${curatedDir}` : "curatedSource=disabled",
        includeCurated ? `curatedSubdir=${curatedSubdir}` : null,
        includeCurated ? `curatedStaged=${stagedCurated.length}` : null,
        includeCurated ? `curatedSkippedConflicts=${skippedConflicts.length}` : null,
        "",
      ]
        .filter(Boolean)
        .join("\n"),
      stagedOut,
    );

    try {
      swapDirAtomic(stagedOut, outDir, backupOut);
    } catch (err) {
      if (existsSync(backupOut)) preserveTxn = true;
      throw err;
    }

    log(`staged bundled skills at ${outDir}`);
    log(`core source: ${sourceSkills} (${coreIndex.discovered.length} skills)`);
    if (includeCurated) {
      log(
        `curated source: ${curatedDir} -> ${curatedSubdir}/ (${stagedCurated.length} staged, ${skippedConflicts.length} skipped conflicts)`,
      );
    }

    return provenance;
  } finally {
    if (!preserveTxn) {
      rmSync(txnDir, { recursive: true, force: true });
    }
  }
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
  const explicitCuratedArg = argValue(argv, "--curated", null);
  const withCuratedFlag = hasFlag(argv, "--with-curated");
  const noCuratedFlag = hasFlag(argv, "--no-curated");
  const envOptIn = process.env.HERMES_WITH_CURATED_SKILLS === "1";

  const includeCurated = !noCuratedFlag && (withCuratedFlag || explicitCuratedArg !== null || envOptIn);
  const curatedDir = includeCurated
    ? resolve(
        repoRoot,
        explicitCuratedArg ?? process.env.HERMES_CURATED_SKILLS_SOURCE ?? "curated-skills",
      )
    : undefined;
  const curatedSubdir = argValue(argv, "--curated-subdir", "curated");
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
