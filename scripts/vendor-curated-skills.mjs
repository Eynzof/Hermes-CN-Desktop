#!/usr/bin/env node
/*
 * Offline-verifiable vendoring pipeline for Hermes Agent CN curated skills.
 *
 *   node scripts/vendor-curated-skills.mjs          Fetch external skills at pinned SHAs, sync local skills, write manifest.json
 *   node scripts/vendor-curated-skills.mjs --sync-local [--only=<name>]
 *                                                   Offline refresh of local: true and composite entry skills, then self-check
 *   node scripts/vendor-curated-skills.mjs --check  Offline byte-exact integrity, fingerprint, and license gate check
 *
 * Compliance & Integrity Invariants:
 *   - External skills must use MIT / Apache-2.0 / BSD-3-Clause only (proprietary licenses rejected hard).
 *   - External skills must pin full 40-char commit SHAs, verify every fetched file (including fallback LICENSE and NOTICE)
 *     against the pinned commit's git blob SHA-1, and ship standalone verbatim LICENSE files (never SKILL.md).
 *   - Per-file cap: 300 KB; total bundle cap: 6 MB; strict portable ASCII path validation (no `..`, no Windows reserved
 *     device names, no trailing dots/spaces, no reserved `.hermes-bundled-skill.json`, no junk/cache path components,
 *     no case-folding collisions).
 *   - All writes/deletes validate skill names, refuse symlinks on roots and components, use exclusive temp files/dirs,
 *     keep backups intact until BOTH vendor/ and manifest.json commit cleanly, and preserve backups if rollback fails.
 *   - contentHash() MUST stay byte-identical to src/bundled_skills_ledger.rs::content_hash().
 */
import { createHash, randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_CURATED_DIR = resolve(HERE, "..", "curated-skills");
export const MANIFEST_VERSION = 1;
export const RESERVED_META_FILE = ".hermes-bundled-skill.json";

export const ALLOWED_LICENSES = new Set(["MIT", "Apache-2.0", "BSD-3-Clause"]);
export const BLOCKED_LICENSES = new Set([
  "LicenseRef-Anthropic-Proprietary",
  "LicenseRef-Remotion",
]);

// Skip non-text media/archive/binary assets; instructions for models must be UTF-8 text.
export const SKIP_FILE_RE =
  /\.(png|jpe?g|gif|webp|svgz?|ico|zip|gz|tgz|7z|rar|pdf|woff2?|ttf|otf|eot|mp4|mp3|wav|bin|exe|dll|dylib|so|jar|pyc|wasm|node)$/i;
export const MAX_FILE_BYTES = 300_000;
export const MAX_TOTAL_BYTES = 6_000_000;
export const JUNK_FILES = new Set([".DS_Store", "Thumbs.db", "desktop.ini"]);
export const JUNK_DIRS = new Set([
  "__pycache__",
  "node_modules",
  ".venv",
  ".pytest_cache",
  ".mypy_cache",
  ".ruff_cache",
]);

const JUNK_FILES_LOWER = new Set([...JUNK_FILES].map((s) => s.toLowerCase()));
const JUNK_DIRS_LOWER = new Set([...JUNK_DIRS].map((s) => s.toLowerCase()));
const WINDOWS_RESERVED_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const VALID_LICENSE_FILE_RE = /^(?:LICENSE|COPYING)(?:[.-][A-Za-z0-9._-]+)?$/i;

function isWindowsReservedSegment(seg) {
  const stem = seg.split(".")[0];
  return WINDOWS_RESERVED_RE.test(stem);
}

export function hasJunkComponent(rel) {
  if (typeof rel !== "string" || !rel) return false;
  const segs = rel.split("/");
  const leaf = segs[segs.length - 1];
  if (JUNK_FILES_LOWER.has(leaf.toLowerCase())) return true;
  return segs.some((seg) => JUNK_DIRS_LOWER.has(seg.toLowerCase()));
}

export function isValidLicenseFile(file) {
  if (typeof file !== "string" || !validRel(file) || file.includes("/")) return false;
  if (file.toLowerCase() === "skill.md") return false;
  return VALID_LICENSE_FILE_RE.test(file);
}

export function resolvePaths(curatedDir = DEFAULT_CURATED_DIR) {
  const root = resolve(curatedDir);
  return {
    curatedDir: root,
    sourcesPath: join(root, "sources.json"),
    entriesDir: join(root, "entries"),
    vendorDir: join(root, "vendor"),
    manifestPath: join(root, "manifest.json"),
  };
}

/**
 * Deterministic content fingerprint for a skill directory.
 * MUST stay byte-for-byte identical to `src/bundled_skills_ledger.rs::content_hash`.
 */
export function contentHash(files) {
  const h = createHash("sha256");
  for (const f of [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))) {
    const buf = Buffer.isBuffer(f.data) ? f.data : Buffer.from(f.data);
    h.update(f.path);
    h.update("\0");
    h.update(String(buf.length));
    h.update("\0");
    h.update(buf);
  }
  return h.digest("hex");
}

/**
 * Validates a skill directory name (`^[a-z0-9][a-z0-9._-]{0,63}$`, no trailing dot/space,
 * no Windows reserved device name, not the reserved metadata file).
 */
export function validSkillName(name) {
  if (typeof name !== "string") return false;
  if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(name)) return false;
  if (name.endsWith(".") || name.endsWith(" ")) return false;
  const lower = name.toLowerCase();
  if (lower === RESERVED_META_FILE) return false;
  if (JUNK_DIRS_LOWER.has(lower) || JUNK_FILES_LOWER.has(lower)) return false;
  if (isWindowsReservedSegment(name)) return false;
  return true;
}

/**
 * Portable relative path validation matching Rust `bundled_skills_ledger::valid_rel_path`.
 * Restricts to printable ASCII so JS UTF-16 sorting and Rust UTF-8 byte sorting are identical.
 */
export function validRel(rel) {
  if (typeof rel !== "string" || !rel || rel.startsWith("/") || rel.endsWith("/")) return false;
  const segs = rel.split("/");
  if (!segs.length || segs.length > 16) return false;
  return segs.every(
    (s) =>
      s &&
      s !== "." &&
      s !== ".." &&
      s.length <= 64 &&
      !s.endsWith(".") &&
      !s.endsWith(" ") &&
      /^[\x20-\x7e]+$/.test(s) &&
      !/[\\:*?"<>|]/.test(s) &&
      s.toLowerCase() !== RESERVED_META_FILE &&
      !isWindowsReservedSegment(s),
  );
}

export const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");
export const gitBlobSha = (buf) =>
  createHash("sha1").update(`blob ${buf.length}\0`).update(buf).digest("hex");

function decodeUtf8Strict(buf, label) {
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(buf);
  } catch (err) {
    throw new Error(`${label} is not valid UTF-8: ${err.message}`);
  }
}

function lstatOrNull(p) {
  try {
    return lstatSync(p);
  } catch (err) {
    if (err && err.code === "ENOENT") return null;
    throw err;
  }
}

function assertNotSymlink(p, label = p) {
  const st = lstatOrNull(p);
  if (st && st.isSymbolicLink()) {
    throw new Error(`refusing to traverse or mutate symlink: ${label}`);
  }
  return st;
}

function assertStrictChild(baseDir, targetPath, label) {
  const baseResolved = resolve(baseDir);
  const targetResolved = resolve(targetPath);
  if (targetResolved === baseResolved || !targetResolved.startsWith(baseResolved + sep)) {
    throw new Error(`path escaped boundary ${baseResolved}: ${label}`);
  }
}

function assertNoSymlinkPath(baseDir, relSegments = []) {
  const rootStat = assertNotSymlink(baseDir, baseDir);
  if (rootStat && !rootStat.isDirectory()) {
    throw new Error(`expected directory, got non-directory: ${baseDir}`);
  }
  let cur = resolve(baseDir);
  for (const seg of relSegments) {
    cur = join(cur, seg);
    assertStrictChild(baseDir, cur, relSegments.join("/"));
    assertNotSymlink(cur, cur);
  }
  return cur;
}

function writeFileAtomicExclusive(targetPath, data) {
  const dir = dirname(targetPath);
  assertNoSymlinkPath(dir);
  assertNotSymlink(targetPath, targetPath);
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const suffix = `${process.pid}-${Date.now()}-${randomBytes(4).toString("hex")}`;
    const tmpPath = join(dir, `.tmp-${suffix}`);
    try {
      writeFileSync(tmpPath, data, { flag: "wx" });
      try {
        renameSync(tmpPath, targetPath);
        return;
      } catch (err) {
        rmSync(tmpPath, { force: true });
        throw err;
      }
    } catch (err) {
      if (err && err.code === "EEXIST") continue;
      throw err;
    }
  }
  throw new Error(`failed to allocate exclusive temp file for ${targetPath}`);
}

function listFiles(dir, base = dir) {
  const out = [];
  const rootStat = assertNotSymlink(dir, dir);
  if (!rootStat) return out;
  if (!rootStat.isDirectory()) {
    throw new Error(`expected directory while scanning: ${dir}`);
  }
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isSymbolicLink()) {
      throw new Error(`symlinks are forbidden in curated skills: ${p}`);
    }
    if (e.isDirectory()) {
      if (JUNK_DIRS.has(e.name)) continue;
      out.push(...listFiles(p, base));
    } else if (e.isFile()) {
      if (JUNK_FILES.has(e.name)) continue;
      out.push(relative(base, p).split("\\").join("/"));
    } else {
      throw new Error(`unsupported special file in curated skills: ${p}`);
    }
  }
  return out;
}

function assertNoCaseFoldDuplicates(paths, context) {
  const seen = new Map();
  for (const p of paths) {
    const lower = p.toLowerCase();
    const prev = seen.get(lower);
    if (prev !== undefined) {
      throw new Error(`${context}: duplicate or case-colliding path "${p}" vs "${prev}"`);
    }
    seen.set(lower, p);
  }
}

function expectedRemoteUrl(k) {
  const base = k.dir.replace(/^\/+|\/+$/g, "");
  return `https://github.com/${k.repo}/tree/${k.commit}${base ? `/${base}` : ""}`;
}

function githubToken() {
  const env = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  if (env) return env.trim();
  try {
    return execFileSync("gh", ["auth", "token"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "";
  }
}

function hasProxyEnv() {
  return Boolean(
    process.env.https_proxy ||
      process.env.HTTPS_PROXY ||
      process.env.http_proxy ||
      process.env.HTTP_PROXY ||
      process.env.all_proxy ||
      process.env.ALL_PROXY,
  );
}

/**
 * Formats HTTP headers into a curl `-K -` stdin config so Authorization tokens
 * are never exposed in process argv or `execFileSync` error summaries.
 */
export function buildCurlConfig(headers) {
  const lines = [];
  for (const [k, v] of Object.entries(headers || {})) {
    if (/[\r\n]/.test(k) || /[\r\n]/.test(String(v))) {
      throw new Error(`invalid header containing newline: ${k}`);
    }
    const escaped = `${k}: ${String(v)}`.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
    lines.push(`header = "${escaped}"`);
  }
  return `${lines.join("\n")}\n`;
}

export function sanitizeSecretText(text) {
  return String(text || "")
    .replace(/Bearer\s+[A-Za-z0-9._\-+/=]+/gi, "Bearer [REDACTED]")
    .replace(/(Authorization\s*[:=]\s*)[^\r\n"']+/gi, "$1[REDACTED]");
}

function curlGet(url, headers) {
  const args = ["-fsSL", "--retry", "2", "--connect-timeout", "20", "--max-time", "60", "-K", "-", url];
  const input = buildCurlConfig(headers);
  try {
    return execFileSync("curl", args, {
      input,
      maxBuffer: 32 * 1024 * 1024,
      stdio: ["pipe", "pipe", "pipe"],
    });
  } catch (err) {
    const status = err && typeof err.status === "number" ? err.status : "unknown";
    const detail = err?.stderr ? sanitizeSecretText(err.stderr.toString("utf8").trim()) : "";
    throw new Error(
      `curl request failed for ${url} (exit ${status})${detail ? `: ${detail.slice(0, 300)}` : ""}`,
    );
  }
}

async function defaultHttpGet(url, { json = false, auth = "" } = {}) {
  const headers = { "User-Agent": "hermes-cn-vendor-curated-skills" };
  if (auth && url.startsWith("https://api.github.com/")) {
    headers.Authorization = `Bearer ${auth}`;
  }
  if (hasProxyEnv()) {
    const buf = curlGet(url, headers);
    return json ? JSON.parse(buf.toString("utf8")) : buf;
  }
  try {
    const r = await fetch(url, { headers });
    if (!r.ok) throw new Error(`${url} -> HTTP ${r.status}`);
    return json ? r.json() : Buffer.from(await r.arrayBuffer());
  } catch (err) {
    try {
      const buf = curlGet(url, headers);
      return json ? JSON.parse(buf.toString("utf8")) : buf;
    } catch {
      throw new Error(sanitizeSecretText(err?.message || String(err)));
    }
  }
}

function assertAllowedLicense(license, context) {
  if (!license || typeof license !== "object") {
    throw new Error(`${context}: missing license block`);
  }
  const { spdx, file } = license;
  if (!spdx || typeof spdx !== "string") {
    throw new Error(`${context}: missing license.spdx`);
  }
  if (BLOCKED_LICENSES.has(spdx)) {
    throw new Error(`${context}: forbidden proprietary license "${spdx}"`);
  }
  if (!ALLOWED_LICENSES.has(spdx)) {
    throw new Error(
      `${context}: license "${spdx}" is not in allowed SPDX list (${[...ALLOWED_LICENSES].join(", ")})`,
    );
  }
  if (!isValidLicenseFile(file)) {
    throw new Error(
      `${context}: invalid standalone license.file "${String(file)}" (must be LICENSE* or COPYING*, never SKILL.md)`,
    );
  }
}

function entryFiles(k, entriesDir, readEntry = readFileSync, maxFileBytes = MAX_FILE_BYTES) {
  assertNoSymlinkPath(entriesDir, k.entry.split("/"));
  const skillMdPath = join(entriesDir, ...k.entry.split("/"));
  const skillMdData = readEntry(skillMdPath);
  if (skillMdData.length === 0) {
    throw new Error(`${k.name}: entry ${k.entry} must not be empty`);
  }
  if (skillMdData.length > maxFileBytes) {
    throw new Error(`${k.name}: entry ${k.entry} exceeds ${maxFileBytes} bytes`);
  }
  decodeUtf8Strict(skillMdData, `${k.name}/${k.entry}`);
  const files = [{ path: "SKILL.md", source: k.entry, data: skillMdData }];

  function addAttachment(owner, relPath) {
    if (!validSkillName(owner)) throw new Error(`${k.name}: invalid attachment owner "${owner}"`);
    if (!validRel(relPath) || hasJunkComponent(relPath)) {
      throw new Error(`${k.name}: invalid attachment path "${relPath}"`);
    }
    assertNoSymlinkPath(entriesDir, [owner, ...relPath.split("/")]);
    const data = readEntry(join(entriesDir, owner, ...relPath.split("/")));
    if (data.length > maxFileBytes) {
      throw new Error(`${k.name}: attachment "${relPath}" exceeds ${maxFileBytes} bytes`);
    }
    decodeUtf8Strict(data, `${k.name}/${relPath}`);
    files.push({ path: relPath, source: `${owner}/${relPath}`, data });
  }

  for (const folder of k.extras || []) {
    if (!/^[a-z][a-z0-9_-]*$/.test(folder) || folder === k.into || JUNK_DIRS_LOWER.has(folder)) {
      throw new Error(`${k.name}: invalid extras folder "${folder}"`);
    }
    const dir = assertNoSymlinkPath(entriesDir, [k.name, folder]);
    for (const rel of listFiles(dir).sort()) {
      if (SKIP_FILE_RE.test(rel) || hasJunkComponent(rel)) continue;
      addAttachment(k.name, `${folder}/${rel}`);
    }
  }

  for (const source of k.shared || []) {
    const [owner, folder, ...rest] = source.split("/");
    const relPath = [folder, ...rest].join("/");
    if (
      !validRel(source) ||
      hasJunkComponent(source) ||
      !rest.length ||
      !(k.extras || []).includes(folder) ||
      SKIP_FILE_RE.test(relPath) ||
      files.some((f) => f.path.toLowerCase() === relPath.toLowerCase())
    ) {
      throw new Error(`${k.name}: invalid or duplicate shared attachment "${source}"`);
    }
    addAttachment(owner, relPath);
  }

  assertNoCaseFoldDuplicates(
    files.map((f) => f.path),
    `${k.name} composite entries`,
  );
  return files;
}

function resolveLocalLicenseBuffer(k, entriesDir, existingFiles) {
  if (existingFiles.some((f) => f.path === k.license.file)) return null;
  if (typeof k.license.text === "string" && k.license.text.trim()) {
    return Buffer.from(k.license.text, "utf8");
  }
  const sharedEntryLicense = assertNoSymlinkPath(entriesDir, [k.license.file]);
  if (existsSync(sharedEntryLicense)) {
    return readFileSync(sharedEntryLicense);
  }
  throw new Error(
    `${k.name}: local skill requires ${k.license.file} inside its directory, entries/${k.license.file}, or license.text`,
  );
}

function parseOptionalBool(val, context) {
  if (val === undefined) return false;
  if (typeof val === "boolean") return val;
  throw new Error(`${context}: expected boolean for "local", got ${JSON.stringify(val)}`);
}

function parseManifestStrict(manifestPath) {
  assertNotSymlink(manifestPath, manifestPath);
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
    throw new Error("manifest.json must be a JSON object");
  }
  if (manifest.version !== MANIFEST_VERSION) {
    throw new Error(
      `unsupported manifest.json version "${String(manifest.version)}" (expected ${MANIFEST_VERSION})`,
    );
  }
  if (!Array.isArray(manifest.skills)) {
    throw new Error("manifest.json skills must be an array");
  }
  const seenLower = new Map();
  for (const s of manifest.skills) {
    if (!s || typeof s !== "object" || !validSkillName(s.name)) {
      throw new Error(`manifest.json contains invalid skill name "${String(s?.name)}"`);
    }
    parseOptionalBool(s.local, `manifest.json skill "${s.name}"`);
    const lower = s.name.toLowerCase();
    if (seenLower.has(lower)) {
      throw new Error(`manifest.json contains duplicate skill name "${s.name}"`);
    }
    seenLower.set(lower, s.name);
  }
  return manifest;
}

export function readSources(options = {}) {
  const { curatedDir, sourcesPath, entriesDir } = resolvePaths(options.curatedDir);
  assertNoSymlinkPath(curatedDir);
  assertNotSymlink(sourcesPath, sourcesPath);
  const src = JSON.parse(readFileSync(sourcesPath, "utf8"));
  if (!src || typeof src !== "object" || !Array.isArray(src.sources)) {
    throw new Error("sources.json must contain a sources array");
  }
  const skills = [];
  for (const s of src.sources) {
    assertAllowedLicense(s.license, s.repo || "<unknown repo>");
    const isLocalSource = parseOptionalBool(s.local, `sources.json source "${s.repo || "<unknown>"}"`);
    for (const k of s.skills || []) {
      if (k.local !== undefined) {
        const isLocalSkill = parseOptionalBool(k.local, `sources.json skill "${k.name || "<unknown>"}"`);
        if (isLocalSkill !== isLocalSource) {
          throw new Error(
            `sources.json skill "${k.name || "<unknown>"}": skill.local (${isLocalSkill}) disagrees with source.local (${isLocalSource})`,
          );
        }
      }
      skills.push({
        repo: s.repo,
        commit: s.commit,
        license: s.license,
        dir: k.dir,
        name: k.name,
        category: k.category,
        hint: k.hint,
        ...(Array.isArray(k.include) ? { include: k.include } : {}),
        ...(k.entry
          ? {
              entry: k.entry,
              into: k.into || "references",
              extras: k.extras || [],
              shared: k.shared || [],
            }
          : {}),
        ...(Array.isArray(s.license?.notice) ? { notice: s.license.notice } : {}),
        ...(isLocalSource ? { local: true } : {}),
        ...(isLocalSource && k.url ? { url: k.url } : {}),
      });
    }
  }

  const seenLower = new Map();
  for (const k of skills) {
    if (!validSkillName(k.name)) {
      throw new Error(`invalid skill name (portable lowercase alnum . _ -, <=64): ${k.name}`);
    }
    const lower = k.name.toLowerCase();
    if (seenLower.has(lower)) {
      throw new Error(`duplicate or case-colliding skill name: ${k.name} vs ${seenLower.get(lower)}`);
    }
    seenLower.set(lower, k.name);

    if (!k.category || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(k.category)) {
      throw new Error(`${k.name}: invalid or missing category "${k.category}"`);
    }
    if (!k.hint || typeof k.hint !== "string" || [...k.hint].length > 120) {
      throw new Error(
        `${k.name}: hint is required and must be <= 120 chars (got ${[...String(k.hint || "")].length})`,
      );
    }

    if (k.local) {
      if (k.repo !== "hermes-cn") {
        throw new Error(`${k.name}: local skill repo must be "hermes-cn" (got "${k.repo}")`);
      }
      if (k.commit !== "local") {
        throw new Error(`${k.name}: local skill commit must be "local" (got "${k.commit}")`);
      }
      if (!validRel(k.dir)) throw new Error(`${k.name}: invalid local dir "${k.dir}"`);
      const skillMd = assertNoSymlinkPath(entriesDir, [...k.dir.split("/"), "SKILL.md"]);
      if (!existsSync(skillMd)) {
        throw new Error(`${k.name}: local dir entries/${k.dir}/ is missing SKILL.md`);
      }
    } else {
      if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(k.repo)) {
        throw new Error(`${k.name}: invalid GitHub repo "${k.repo}"`);
      }
      if (!/^[0-9a-f]{40}$/.test(k.commit)) {
        throw new Error(`${k.repo} (${k.name}): commit must be full 40-char SHA, got "${k.commit}"`);
      }
      if (k.dir && !validRel(k.dir.replace(/^\/+|\/+$/g, ""))) {
        throw new Error(`${k.name}: invalid dir "${k.dir}"`);
      }
    }

    if (k.entry) {
      if (!validRel(k.entry) || hasJunkComponent(k.entry)) {
        throw new Error(`${k.name}: invalid entry path "${k.entry}"`);
      }
      const entryFile = assertNoSymlinkPath(entriesDir, k.entry.split("/"));
      if (!existsSync(entryFile)) {
        throw new Error(`${k.name}: entry "${k.entry}" not found under ${entriesDir}`);
      }
      if (!/^[a-z0-9][a-z0-9._-]*$/.test(k.into) || !validRel(k.into) || JUNK_DIRS_LOWER.has(k.into)) {
        throw new Error(`${k.name}: into must be a single lowercase directory segment, got "${k.into}"`);
      }
    }

    const seenNotice = new Set();
    for (const noticePath of k.notice || []) {
      if (!validRel(noticePath) || hasJunkComponent(noticePath)) {
        throw new Error(`${k.name}: invalid notice path "${noticePath}"`);
      }
      const nl = noticePath.toLowerCase();
      if (nl === "skill.md" || nl === k.license.file.toLowerCase()) {
        throw new Error(`${k.name}: notice path "${noticePath}" must not overlap SKILL.md or ${k.license.file}`);
      }
      if (seenNotice.has(nl)) throw new Error(`${k.name}: duplicate notice path "${noticePath}"`);
      seenNotice.add(nl);
    }
  }
  return skills;
}

function assertCompleteSkillFiles(k, files) {
  const byPath = new Map(files.map((f) => [f.path, f.data]));
  const skillMd = byPath.get("SKILL.md");
  if (!skillMd || skillMd.length === 0) {
    throw new Error(`${k.name}: candidate skill is missing non-empty SKILL.md`);
  }
  const lic = byPath.get(k.license.file);
  if (!lic || lic.length === 0) {
    throw new Error(`${k.name}: candidate skill is missing non-empty license file ${k.license.file}`);
  }
  for (const noticePath of k.notice || []) {
    const notice = byPath.get(noticePath);
    if (!notice || notice.length === 0) {
      throw new Error(`${k.name}: candidate skill is missing non-empty notice file ${noticePath}`);
    }
  }
  for (const f of files) {
    if (!validRel(f.path) || hasJunkComponent(f.path)) {
      throw new Error(`${k.name}: disallowed file path in candidate skill: "${f.path}"`);
    }
  }
  assertNoCaseFoldDuplicates(
    files.map((f) => f.path),
    k.name,
  );
}

function buildLocalSkillFiles(k, entriesDir, maxFileBytes = MAX_FILE_BYTES) {
  const base = assertNoSymlinkPath(entriesDir, k.dir.split("/"));
  const files = listFiles(base)
    .filter((rel) => !SKIP_FILE_RE.test(rel) && !hasJunkComponent(rel))
    .sort()
    .map((rel) => {
      if (!validRel(rel)) throw new Error(`${k.name}: invalid relative path "${rel}"`);
      const data = readFileSync(join(base, ...rel.split("/")));
      if (data.length > maxFileBytes) {
        throw new Error(`${k.name}/${rel} exceeds ${maxFileBytes} bytes (${data.length})`);
      }
      decodeUtf8Strict(data, `${k.name}/${rel}`);
      return { path: rel, data };
    });

  const licBuf = resolveLocalLicenseBuffer(k, entriesDir, files);
  if (licBuf) {
    if (licBuf.length > maxFileBytes) {
      throw new Error(`${k.name}/${k.license.file} exceeds ${maxFileBytes} bytes`);
    }
    decodeUtf8Strict(licBuf, `${k.name}/${k.license.file}`);
    files.push({ path: k.license.file, data: licBuf });
  }
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  assertCompleteSkillFiles(k, files);
  return files;
}

function manifestSkillRecord(k, files, url) {
  return {
    name: k.name,
    repo: k.repo,
    commit: k.commit,
    dir: k.dir,
    category: k.category,
    url,
    license: k.license.spdx,
    licenseFile: k.license.file,
    hint: k.hint,
    ...(k.local ? { local: true } : {}),
    ...(k.include ? { include: k.include } : {}),
    ...(k.entry ? { entry: k.entry, into: k.into } : {}),
    ...(k.extras?.length ? { extras: k.extras } : {}),
    ...(k.shared?.length ? { shared: k.shared } : {}),
    ...(k.notice ? { notice: k.notice } : {}),
    files: files
      .map((f) => ({ path: f.path, bytes: f.data.length, sha256: sha256(f.data) }))
      .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)),
    hash: contentHash(files),
  };
}

async function fetchVerifiedTreeBlob({ tree, repo, commit, repoPath, label, httpGet, maxFileBytes }) {
  const blob = (tree.tree || []).find((t) => t.type === "blob" && t.path === repoPath);
  if (!blob) {
    throw new Error(`${label}: ${repo}@${commit} is missing pinned blob "${repoPath}"`);
  }
  if (typeof blob.size === "number" && blob.size > maxFileBytes) {
    throw new Error(`${label}: pinned blob "${repoPath}" (${blob.size} bytes) exceeds ${maxFileBytes}`);
  }
  const rawUrl = `https://raw.githubusercontent.com/${repo}/${commit}/${repoPath
    .split("/")
    .map(encodeURIComponent)
    .join("/")}`;
  const data = await httpGet(rawUrl);
  if (data.length > maxFileBytes) {
    throw new Error(`${label}: fetched "${repoPath}" exceeds ${maxFileBytes} bytes (${data.length})`);
  }
  if (gitBlobSha(data) !== blob.sha) {
    throw new Error(`${label}: fetched "${repoPath}" does not match pinned commit git blob sha1`);
  }
  decodeUtf8Strict(data, label);
  return data;
}

/**
 * Atomically swaps `stageDir` into `targetDir`, optionally keeping `backupDir` alive so the
 * caller can roll back if a subsequent commit step (e.g. writing manifest.json) fails.
 * Returns `{ hadBackup: boolean }`.
 */
function swapDirStage(stageDir, targetDir, backupDir, { keepBackup = false } = {}) {
  const targetStat = lstatOrNull(targetDir);
  if (targetStat && targetStat.isSymbolicLink()) {
    throw new Error(`refusing to replace symlink target: ${targetDir}`);
  }
  if (targetStat) {
    renameSync(targetDir, backupDir);
    try {
      renameSync(stageDir, targetDir);
    } catch (swapErr) {
      try {
        renameSync(backupDir, targetDir);
      } catch (rollbackErr) {
        const e = new Error(
          `swap failed (${swapErr.message}) AND rollback failed (${rollbackErr.message}); backup preserved at ${backupDir}`,
        );
        e.rollbackFailed = true;
        throw e;
      }
      throw swapErr;
    }
    if (!keepBackup) {
      rmSync(backupDir, { recursive: true, force: true });
      return { hadBackup: false };
    }
    return { hadBackup: true };
  }
  renameSync(stageDir, targetDir);
  return { hadBackup: false };
}

const CURATED_LOCK_FILE = ".curated-skills.lock";

function lstatBigIntOrNull(p) {
  try {
    return lstatSync(p, { bigint: true });
  } catch (err) {
    if (err && err.code === "ENOENT") return null;
    throw err;
  }
}

function acquireCuratedLock(curatedDir) {
  mkdirSync(curatedDir, { recursive: true });
  const lockPath = join(curatedDir, CURATED_LOCK_FILE);
  assertNotSymlink(lockPath, lockPath);
  const lockToken = `${process.pid}-${Date.now()}-${randomBytes(8).toString("hex")}\n`;

  let fd;
  try {
    fd = openSync(lockPath, "wx");
  } catch (err) {
    if (err && err.code === "EEXIST") {
      throw new Error(
        `another vendor/sync transaction holds lock ${lockPath}; refusing concurrent mutation`,
      );
    }
    throw err;
  }

  let createdStat;
  try {
    createdStat = fstatSync(fd, { bigint: true });
    const buf = Buffer.from(lockToken, "utf8");
    let offset = 0;
    while (offset < buf.length) {
      offset += writeSync(fd, buf, offset, buf.length - offset);
    }
  } catch (writeErr) {
    try {
      closeSync(fd);
    } catch {
      // Ignore close error while handling write failure.
    }
    if (createdStat) {
      try {
        const st = lstatBigIntOrNull(lockPath);
        if (
          st &&
          !st.isSymbolicLink() &&
          st.isFile() &&
          st.dev === createdStat.dev &&
          st.ino === createdStat.ino
        ) {
          unlinkSync(lockPath);
        }
      } catch {
        // Leave original writeErr as primary error.
      }
    }
    throw writeErr;
  }
  closeSync(fd);

  return () => {
    const st = lstatBigIntOrNull(lockPath);
    if (!st) return;
    if (
      !st.isSymbolicLink() &&
      st.isFile() &&
      st.dev === createdStat.dev &&
      st.ino === createdStat.ino &&
      readFileSync(lockPath, "utf8") === lockToken
    ) {
      unlinkSync(lockPath);
    }
  };
}

/**
 * Unfiltered full-tree hash of EVERY file and directory under `dir` (never skips `JUNK_DIRS`
 * or `JUNK_FILES`), so rollback detects any concurrent additions such as `.venv/notes.md`.
 */
function hashDirOnDisk(dir) {
  const rootStat = lstatOrNull(dir);
  if (!rootStat || rootStat.isSymbolicLink() || !rootStat.isDirectory()) return null;
  const entries = [];
  function walk(cur) {
    for (const e of readdirSync(cur, { withFileTypes: true })) {
      const p = join(cur, e.name);
      const rel = relative(dir, p).split("\\").join("/");
      if (e.isSymbolicLink()) {
        throw new Error(`refusing to hash symlink during rollback verification: ${p}`);
      }
      if (e.isDirectory()) {
        entries.push({ path: `${rel}/`, data: Buffer.alloc(0) });
        walk(p);
      } else if (e.isFile()) {
        entries.push({ path: rel, data: readFileSync(p) });
      } else {
        throw new Error(`refusing to hash special file during rollback verification: ${p}`);
      }
    }
  }
  walk(dir);
  return contentHash(entries);
}

function rollbackSwappedDir(
  targetDir,
  backupDir,
  revertStagingDir,
  hadBackup,
  expectedCommittedHash,
) {
  if (expectedCommittedHash === null) {
    if (lstatOrNull(targetDir) !== null) {
      throw new Error(
        `refusing to rollback removed directory ${targetDir}: path was recreated concurrently`,
      );
    }
    if (hadBackup) {
      renameSync(backupDir, targetDir);
    }
    return;
  }

  if (typeof expectedCommittedHash === "string") {
    const actualHash = hashDirOnDisk(targetDir);
    if (actualHash !== expectedCommittedHash) {
      throw new Error(
        `refusing to rollback ${targetDir}: on-disk hash changed since commit (concurrent writer?)`,
      );
    }
  }

  if (hadBackup) {
    if (lstatOrNull(targetDir) !== null) {
      renameSync(targetDir, revertStagingDir);
    }
    renameSync(backupDir, targetDir);
    rmSync(revertStagingDir, { recursive: true, force: true });
  } else if (lstatOrNull(targetDir) !== null) {
    rmSync(targetDir, { recursive: true, force: true });
  }
}

export async function vendorBundle(options = {}) {
  const { curatedDir, entriesDir, vendorDir, manifestPath } = resolvePaths(options.curatedDir);
  const httpGet = options.httpGet || defaultHttpGet;
  const maxFileBytes = options.maxFileBytes ?? MAX_FILE_BYTES;
  const maxTotalBytes = options.maxTotalBytes ?? MAX_TOTAL_BYTES;
  const writeManifestFn = options.writeManifest || writeFileAtomicExclusive;
  const log = options.quiet ? () => {} : (msg) => console.log(msg);

  assertNoSymlinkPath(curatedDir);
  assertNoSymlinkPath(vendorDir);
  const releaseLock = acquireCuratedLock(curatedDir);
  let txnRoot = null;
  let preserveTxnRoot = false;

  try {
    try {
      const skills = readSources({ curatedDir });
    const auth = options.auth ?? githubToken();

    txnRoot = mkdtempSync(join(curatedDir, ".vendor-txn-"));
    const stagedVendor = join(txnRoot, "vendor");
    const backupVendor = join(txnRoot, "vendor.old");
    const revertVendor = join(txnRoot, "vendor.reverted");
    mkdirSync(stagedVendor, { recursive: true });

    const trees = new Map();
    const manifest = { version: MANIFEST_VERSION, skills: [] };
    let total = 0;
    for (const k of skills) {
      if (k.local) {
        const files = buildLocalSkillFiles(k, entriesDir, maxFileBytes);
        for (const f of files) {
          const out = join(stagedVendor, k.name, ...f.path.split("/"));
          assertStrictChild(stagedVendor, out, `${k.name}/${f.path}`);
          mkdirSync(dirname(out), { recursive: true });
          writeFileSync(out, f.data);
          total += f.data.length;
        }
        manifest.skills.push(manifestSkillRecord(k, files, k.url || ""));
        log(`✓ ${k.name}  ${files.length} files (local)`);
        continue;
      }

      const key = `${k.repo}@${k.commit}`;
      if (!trees.has(key)) {
        trees.set(
          key,
          await httpGet(`https://api.github.com/repos/${k.repo}/git/trees/${k.commit}?recursive=1`, {
            json: true,
            auth,
          }),
        );
      }
      const tree = trees.get(key);
      if (tree.truncated) {
        throw new Error(`${k.repo}@${k.commit}: GitHub tree truncated; cannot guarantee completeness`);
      }

      const base = k.dir.replace(/^\/+|\/+$/g, "");
      const prefix = base ? `${base}/` : "";
      const blobs = (tree.tree || []).filter((t) => t.type === "blob" && t.path.startsWith(prefix));
      if (!k.entry && !blobs.some((t) => t.path === `${prefix}SKILL.md`)) {
        throw new Error(`${k.repo}/${k.dir} is missing SKILL.md`);
      }

      const files = [];
      const skipped = [];
      for (const b of blobs) {
        const rel = b.path.slice(prefix.length);
        if (k.include && !k.include.some((p) => (p.endsWith("/") ? rel.startsWith(p) : rel === p))) {
          continue;
        }
        if (SKIP_FILE_RE.test(rel) || hasJunkComponent(rel)) {
          skipped.push(`${rel} (binary/media/junk)`);
          continue;
        }
        if (b.size > maxFileBytes) {
          if (!k.entry && rel === "SKILL.md") {
            throw new Error(`${k.name}/SKILL.md (${b.size} bytes) exceeds ${maxFileBytes} bytes`);
          }
          skipped.push(`${rel} (${b.size} bytes > ${maxFileBytes})`);
          continue;
        }
        if (!validRel(rel)) {
          throw new Error(`${k.name}: invalid upstream relative path "${rel}"`);
        }
        const data = await fetchVerifiedTreeBlob({
          tree,
          repo: k.repo,
          commit: k.commit,
          repoPath: b.path,
          label: `${k.name}/${rel}`,
          httpGet,
          maxFileBytes,
        });
        const dst = k.entry ? `${k.into}/${rel}` : rel;
        if (!validRel(dst) || hasJunkComponent(dst)) {
          throw new Error(`${k.name}: invalid staged relative path "${dst}"`);
        }
        files.push({ path: dst, data });
      }

      if (k.entry) {
        for (const ef of entryFiles(k, entriesDir, readFileSync, maxFileBytes)) {
          files.push({ path: ef.path, data: ef.data });
        }
      }

      for (const noticePath of k.notice || []) {
        if (!files.some((f) => f.path === noticePath)) {
          const data = await fetchVerifiedTreeBlob({
            tree,
            repo: k.repo,
            commit: k.commit,
            repoPath: noticePath,
            label: `${k.name}/${noticePath}`,
            httpGet,
            maxFileBytes,
          });
          files.push({ path: noticePath, data });
        }
      }

      if (!files.some((f) => f.path === k.license.file)) {
        const lic =
          typeof k.license.text === "string" && k.license.text.trim()
            ? Buffer.from(k.license.text, "utf8")
            : await fetchVerifiedTreeBlob({
                tree,
                repo: k.repo,
                commit: k.commit,
                repoPath: k.license.file,
                label: `${k.name}/${k.license.file}`,
                httpGet,
                maxFileBytes,
              });
        if (lic.length > maxFileBytes) {
          throw new Error(`${k.name}/${k.license.file} exceeds ${maxFileBytes} bytes`);
        }
        decodeUtf8Strict(lic, `${k.name}/${k.license.file}`);
        files.push({ path: k.license.file, data: lic });
      }

      assertCompleteSkillFiles(k, files);

      for (const f of files) {
        const out = join(stagedVendor, k.name, ...f.path.split("/"));
        assertStrictChild(stagedVendor, out, `${k.name}/${f.path}`);
        mkdirSync(dirname(out), { recursive: true });
        writeFileSync(out, f.data);
        total += f.data.length;
      }

      manifest.skills.push(manifestSkillRecord(k, files, expectedRemoteUrl(k)));
      const kb = (files.reduce((n, f) => n + f.data.length, 0) / 1024).toFixed(0);
      log(`✓ ${k.name}  ${files.length} files  ${kb} KB  <- ${k.repo}@${k.commit.slice(0, 7)}`);
      for (const s of skipped) log(`    skipped ${s}`);
    }

    if (total > maxTotalBytes) {
      throw new Error(`total curated bundle size ${total} bytes exceeds ${maxTotalBytes} bytes`);
    }

    manifest.skills.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    const manifestJson = `${JSON.stringify(manifest, null, 2)}\n`;
    const stagedVendorHash = hashDirOnDisk(stagedVendor);

    // Swap vendorDir keeping backupVendor alive until manifest.json is ALSO committed.
    let hadBackup = false;
    try {
      ({ hadBackup } = swapDirStage(stagedVendor, vendorDir, backupVendor, { keepBackup: true }));
    } catch (swapErr) {
      if (swapErr.rollbackFailed || existsSync(backupVendor)) preserveTxnRoot = true;
      throw swapErr;
    }

    try {
      writeManifestFn(manifestPath, manifestJson);
    } catch (manifestErr) {
      try {
        rollbackSwappedDir(vendorDir, backupVendor, revertVendor, hadBackup, stagedVendorHash);
      } catch (rollbackErr) {
        preserveTxnRoot = true;
        throw new Error(
          `manifest write failed (${manifestErr.message}) AND vendor rollback failed (${rollbackErr.message}); backup preserved at ${backupVendor}`,
        );
      }
      throw manifestErr;
    }

    if (hadBackup) {
      rmSync(backupVendor, { recursive: true, force: true });
    }
    log(
      `\nVendored ${manifest.skills.length} skills, ${(total / 1024).toFixed(0)} KB -> ${relative(
        process.cwd(),
        manifestPath,
      )}`,
    );
    return { manifest, totalBytes: total };
    } finally {
      if (txnRoot && !preserveTxnRoot) {
        rmSync(txnRoot, { recursive: true, force: true });
      }
    }
  } finally {
    releaseLock();
  }
}

export function checkBundle(options = {}) {
  const { curatedDir, entriesDir, vendorDir, manifestPath } = resolvePaths(options.curatedDir);
  const readEntry = options.readEntry || readFileSync;
  const maxFileBytes = options.maxFileBytes ?? MAX_FILE_BYTES;
  const maxTotalBytes = options.maxTotalBytes ?? MAX_TOTAL_BYTES;
  const problems = [];

  try {
    assertNoSymlinkPath(curatedDir);
    assertNoSymlinkPath(entriesDir);
    assertNoSymlinkPath(vendorDir);
  } catch (e) {
    return [e.message];
  }

  let manifest;
  try {
    manifest = parseManifestStrict(manifestPath);
  } catch (e) {
    return [`manifest.json invalid: ${e.message}`];
  }

  let wanted = [];
  try {
    wanted = readSources({ curatedDir });
  } catch (e) {
    problems.push(`sources.json invalid: ${e.message}`);
  }

  const byName = new Map(manifest.skills.map((s) => [s.name, s]));

  for (const k of wanted) {
    const m = byName.get(k.name);
    if (!m) {
      problems.push(`${k.name}: present in sources.json but missing from manifest.json`);
      continue;
    }
    if (parseOptionalBool(m.local, `${k.name}.local`) !== parseOptionalBool(k.local, `${k.name}.local`)) {
      problems.push(`${k.name}.local: sources.json and manifest.json disagree`);
    }
    for (const f of ["repo", "commit", "dir", "category", "hint"]) {
      if (m[f] !== k[f]) {
        problems.push(`${k.name}.${f}: sources.json and manifest.json disagree`);
      }
    }
    if (m.license !== k.license.spdx || m.licenseFile !== k.license.file) {
      problems.push(`${k.name}.license: sources.json and manifest.json disagree`);
    }
    if (k.local) {
      if ((m.url || "") !== (k.url || "")) {
        problems.push(`${k.name}.url: sources.json and manifest.json disagree`);
      }
    } else if (m.url !== expectedRemoteUrl(k)) {
      problems.push(`${k.name}.url: manifest URL "${m.url}" does not match expected pinned URL`);
    }
    if (JSON.stringify(m.include ?? null) !== JSON.stringify(k.include ?? null)) {
      problems.push(`${k.name}.include: sources.json and manifest.json disagree`);
    }
    if ((m.entry ?? null) !== (k.entry ?? null) || (m.into ?? null) !== (k.entry ? k.into : null)) {
      problems.push(`${k.name}.entry/into: sources.json and manifest.json disagree`);
    }
    if (JSON.stringify(m.notice ?? null) !== JSON.stringify(k.notice ?? null)) {
      problems.push(`${k.name}.notice: sources.json and manifest.json disagree`);
    }

    if (k.local) {
      try {
        const expectedLocal = buildLocalSkillFiles(k, entriesDir, maxFileBytes);
        const expectedPaths = expectedLocal.map((f) => f.path).sort();
        const manifestPaths = (m.files || []).map((f) => f.path).sort();
        if (JSON.stringify(expectedPaths) !== JSON.stringify(manifestPaths)) {
          problems.push(`${k.name}: local file set differs between entries/ and manifest.json — run --sync-local`);
        }
        for (const f of expectedLocal) {
          const packed = join(vendorDir, k.name, ...f.path.split("/"));
          if (!existsSync(packed) || !f.data.equals(readFileSync(packed))) {
            problems.push(
              `${k.name}: local source for ${f.path} differs from vendor/${k.name}/${f.path} — run --sync-local`,
            );
          }
        }
      } catch (e) {
        problems.push(`${k.name}: ${e.message}`);
      }
    } else if (typeof k.license.text === "string" && k.license.text.trim()) {
      const packedLic = join(vendorDir, k.name, k.license.file);
      const expectedLic = Buffer.from(k.license.text, "utf8");
      if (!existsSync(packedLic) || !expectedLic.equals(readFileSync(packedLic))) {
        problems.push(
          `${k.name}: vendor/${k.name}/${k.license.file} differs from sources.json license.text`,
        );
      }
    }

    if (k.entry) {
      try {
        const expected = entryFiles(k, entriesDir, readEntry, maxFileBytes);
        for (const f of expected) {
          const packed = join(vendorDir, k.name, ...f.path.split("/"));
          if (!existsSync(packed) || !f.data.equals(readFileSync(packed))) {
            problems.push(
              `${k.name}: entries/${f.source} differs from vendor/${k.name}/${f.path} — run --sync-local`,
            );
          }
        }
        if (
          JSON.stringify(m.extras || []) !== JSON.stringify(k.extras || []) ||
          JSON.stringify(m.shared || []) !== JSON.stringify(k.shared || []) ||
          (m.files || []).some(
            (f) => (k.extras || []).includes(f.path.split("/")[0]) && !expected.some((e) => e.path === f.path),
          )
        ) {
          problems.push(`${k.name}: composite extras/shared list out of sync with manifest`);
        }
      } catch (e) {
        problems.push(`${k.name}: ${e.message}`);
      }
    }

    for (const noticePath of k.notice || []) {
      const listedPaths = (m.files || []).map((f) => f.path);
      if (!listedPaths.includes(noticePath)) {
        problems.push(`${k.name}: declared notice file ${noticePath} missing from manifest`);
      }
      const absNotice = join(vendorDir, k.name, ...noticePath.split("/"));
      const st = lstatOrNull(absNotice);
      if (!st || !st.isFile() || st.isSymbolicLink() || st.size === 0) {
        problems.push(`${k.name}: declared notice file ${noticePath} missing or empty on disk`);
      }
    }
  }

  for (const name of byName.keys()) {
    if (!wanted.some((k) => k.name === name)) {
      problems.push(`${name}: present in manifest.json but removed from sources.json`);
    }
  }

  const vendorStat = lstatOrNull(vendorDir);
  if (!vendorStat || !vendorStat.isDirectory() || vendorStat.isSymbolicLink()) {
    problems.push(`vendor directory missing or invalid: ${vendorDir}`);
    return problems;
  }

  for (const e of readdirSync(vendorDir, { withFileTypes: true })) {
    if (e.isSymbolicLink()) {
      problems.push(`vendor/${e.name}: symlinks are forbidden inside vendor/`);
    } else if (e.isDirectory()) {
      if (!byName.has(e.name)) problems.push(`vendor/${e.name}: directory not listed in manifest.json`);
    } else {
      problems.push(`vendor/${e.name}: unexpected non-directory entry in vendor/`);
    }
  }

  let totalBytes = 0;
  for (const m of manifest.skills) {
    if (!ALLOWED_LICENSES.has(m.license) || BLOCKED_LICENSES.has(m.license)) {
      problems.push(`${m.name}: disallowed license "${m.license}" in manifest.json`);
    }
    if (!m.local && !/^[0-9a-f]{40}$/.test(m.commit || "")) {
      problems.push(`${m.name}: external skill commit is not a 40-char SHA: "${m.commit}"`);
    }
    if (!isValidLicenseFile(m.licenseFile)) {
      problems.push(`${m.name}: invalid standalone licenseFile "${m.licenseFile}"`);
    }

    const base = join(vendorDir, m.name);
    const baseStat = lstatOrNull(base);
    if (!baseStat || !baseStat.isDirectory() || baseStat.isSymbolicLink()) {
      problems.push(`${m.name}: vendor directory missing or invalid`);
      continue;
    }

    let onDisk;
    try {
      onDisk = listFiles(base).sort();
    } catch (e) {
      problems.push(`${m.name}: ${e.message}`);
      continue;
    }

    const listed = (m.files || []).map((f) => f.path);
    try {
      assertNoCaseFoldDuplicates(listed, `${m.name} manifest.files`);
    } catch (e) {
      problems.push(e.message);
    }

    const listedSet = new Set(listed);
    for (const p of onDisk) {
      if (!listedSet.has(p)) {
        problems.push(`${m.name}/${p}: file on disk is not listed in manifest.json`);
      }
    }

    const files = [];
    for (const f of m.files || []) {
      if (!validRel(f.path) || hasJunkComponent(f.path)) {
        problems.push(`${m.name}/${f.path}: invalid or junk relative path`);
        continue;
      }
      const p = join(base, ...f.path.split("/"));
      assertStrictChild(base, p, `${m.name}/${f.path}`);
      const st = lstatOrNull(p);
      if (!st || !st.isFile() || st.isSymbolicLink()) {
        problems.push(`${m.name}/${f.path}: listed in manifest.json but missing or not a regular file`);
        continue;
      }
      const data = readFileSync(p);
      totalBytes += data.length;
      if (data.length > maxFileBytes) {
        problems.push(`${m.name}/${f.path}: ${data.length} bytes exceeds limit ${maxFileBytes}`);
      }
      if (data.length !== f.bytes) {
        problems.push(`${m.name}/${f.path}: byte length mismatch (${data.length} vs ${f.bytes})`);
      }
      try {
        decodeUtf8Strict(data, `${m.name}/${f.path}`);
      } catch (e) {
        problems.push(e.message);
      }
      if (sha256(data) !== f.sha256) {
        problems.push(`${m.name}/${f.path}: sha256 mismatch (file modified?)`);
      }
      files.push({ path: f.path, data });
    }

    try {
      assertCompleteSkillFiles(
        {
          name: m.name,
          license: { file: m.licenseFile },
          notice: Array.isArray(m.notice) ? m.notice : [],
        },
        files,
      );
    } catch (e) {
      problems.push(e.message);
    }
    if (contentHash(files) !== m.hash) {
      problems.push(`${m.name}: contentHash mismatch`);
    }
  }

  if (totalBytes > maxTotalBytes) {
    problems.push(`total bundle size ${totalBytes} bytes exceeds limit ${maxTotalBytes}`);
  }

  return problems;
}

function assertUpstreamPinUnchanged(k, m) {
  if (parseOptionalBool(m.local, `${k.name}.local`) !== parseOptionalBool(k.local, `${k.name}.local`)) {
    throw new Error(`${k.name}: local flag changed; run full vendor instead of --sync-local`);
  }
  const checks = [
    ["repo", m.repo, k.repo],
    ["commit", m.commit, k.commit],
    ["dir", m.dir, k.dir],
    ["url", m.url, expectedRemoteUrl(k)],
    ["license", m.license, k.license.spdx],
    ["licenseFile", m.licenseFile, k.license.file],
    ["into", m.into ?? null, k.entry ? k.into : null],
    ["include", JSON.stringify(m.include ?? null), JSON.stringify(k.include ?? null)],
    ["notice", JSON.stringify(m.notice ?? null), JSON.stringify(k.notice ?? null)],
  ];
  for (const [field, prev, next] of checks) {
    if (prev !== next) {
      throw new Error(
        `${k.name}: upstream field "${field}" changed (${String(prev)} -> ${String(next)}); run full 'node scripts/vendor-curated-skills.mjs' instead of --sync-local`,
      );
    }
  }
}

export function syncLocalBundle(options = {}) {
  const opts = typeof options === "string" ? { only: options } : options;
  const { curatedDir, entriesDir, vendorDir, manifestPath } = resolvePaths(opts.curatedDir);
  const only = opts.only || "";
  const maxFileBytes = opts.maxFileBytes ?? MAX_FILE_BYTES;
  const maxTotalBytes = opts.maxTotalBytes ?? MAX_TOTAL_BYTES;
  const writeManifestFn = opts.writeManifest || writeFileAtomicExclusive;

  assertNoSymlinkPath(curatedDir);
  assertNoSymlinkPath(entriesDir);
  assertNoSymlinkPath(vendorDir);

  const releaseLock = acquireCuratedLock(curatedDir);
  let txnRoot = null;
  let preserveTxnRoot = false;
  let manifestExistedBefore = false;
  let prevManifestRaw = null;
  let createdManifestThisTxn = false;
  let wroteManifestRaw = null;
  const appliedSwaps = [];

  try {
    try {
      const manifestStat = assertNotSymlink(manifestPath, manifestPath);
    if (manifestStat && !manifestStat.isFile()) {
      throw new Error(`manifest.json exists and is not a regular file: ${manifestPath}`);
    }
    manifestExistedBefore = manifestStat !== null;
    prevManifestRaw = manifestExistedBefore ? readFileSync(manifestPath, "utf8") : null;
    const manifest = manifestExistedBefore
      ? parseManifestStrict(manifestPath)
      : { version: MANIFEST_VERSION, skills: [] };
    const byName = new Map(manifest.skills.map((s) => [s.name, s]));
    const sources = readSources({ curatedDir });

    if (only && !sources.some((k) => k.name === only && (k.local || k.entry))) {
      throw new Error(`no local or composite entry skill named "${only}"`);
    }

    // Pre-check that every non-local skill already exists in manifest.json before touching disk.
    for (const k of sources) {
      if (!k.local && (!only || k.name === only)) {
        if (!byName.has(k.name)) {
          throw new Error(
            `${k.name}: remote skill not yet vendored; run full 'node scripts/vendor-curated-skills.mjs' before --sync-local`,
          );
        }
        assertUpstreamPinUnchanged(k, byName.get(k.name));
      }
    }

    for (const name of byName.keys()) {
      if (!validSkillName(name)) {
        throw new Error(`refusing to sync with invalid skill name in existing manifest: "${name}"`);
      }
      assertNoSymlinkPath(vendorDir, [name]);
    }

    mkdirSync(vendorDir, { recursive: true });
    txnRoot = mkdtempSync(join(curatedDir, ".vendor-sync-"));
    for (const k of sources) {
      if (only && k.name !== only) continue;
      if (k.local) {
        const prevEntry = byName.get(k.name);
        if (prevEntry && !prevEntry.local) {
          throw new Error(`${k.name}: switched from external to local; run full vendor instead of --sync-local`);
        }
        const outDir = assertNoSymlinkPath(vendorDir, [k.name]);
        const files = buildLocalSkillFiles(k, entriesDir, maxFileBytes);
        const nextHash = contentHash(files);
        const diskMatches =
          existsSync(outDir) &&
          (() => {
            const onDisk = listFiles(outDir).sort();
            if (onDisk.length !== files.length) return false;
            return files.every(
              (f, idx) =>
                onDisk[idx] === f.path &&
                readFileSync(join(outDir, ...f.path.split("/"))).equals(f.data),
            );
          })();
        if (!prevEntry || prevEntry.hash !== nextHash || !diskMatches) {
          const stageDir = join(txnRoot, `stage-${k.name}`);
          const backupDir = join(txnRoot, `backup-${k.name}`);
          const revertDir = join(txnRoot, `revert-${k.name}`);
          mkdirSync(stageDir, { recursive: true });
          for (const f of files) {
            const dst = join(stageDir, ...f.path.split("/"));
            assertStrictChild(stageDir, dst, `${k.name}/${f.path}`);
            mkdirSync(dirname(dst), { recursive: true });
            writeFileSync(dst, f.data);
          }
          const stagedExactHash = hashDirOnDisk(stageDir);
          const { hadBackup } = swapDirStage(stageDir, outDir, backupDir, { keepBackup: true });
          appliedSwaps.push({
            targetDir: outDir,
            backupDir,
            revertDir,
            hadBackup,
            expectedCommittedHash: stagedExactHash,
          });
        }
        byName.set(k.name, manifestSkillRecord(k, files, k.url || ""));
      } else if (k.entry) {
        const m = byName.get(k.name);
        if (!m) {
          throw new Error(`${k.name}: composite skill not yet vendored; run full vendor instead of --sync-local`);
        }
        // Refuse silent pin/upstream metadata rewrite under --sync-local.
        assertUpstreamPinUnchanged(k, m);

        const outDir = assertNoSymlinkPath(vendorDir, [k.name]);
        const localEntries = entryFiles(k, entriesDir, readFileSync, maxFileBytes);
        const managedExtras = new Set(m.extras || []);

        const preservedUpstream = [];
        for (const f of m.files || []) {
          if (!validRel(f.path) || hasJunkComponent(f.path)) {
            throw new Error(`invalid path in manifest: ${f.path}`);
          }
          const isManagedLocal =
            f.path === "SKILL.md" || managedExtras.has(f.path.split("/")[0]);
          if (isManagedLocal) continue;
          const abs = assertNoSymlinkPath(outDir, f.path.split("/"));
          const st = lstatOrNull(abs);
          if (!st || !st.isFile()) {
            throw new Error(`${k.name}/${f.path}: upstream file missing on disk`);
          }
          const data = readFileSync(abs);
          if (sha256(data) !== f.sha256) {
            throw new Error(`${k.name}/${f.path}: upstream file modified on disk`);
          }
          preservedUpstream.push({ path: f.path, data });
        }

        const combined = [
          ...preservedUpstream,
          ...localEntries.map((f) => ({ path: f.path, data: f.data })),
        ].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
        assertCompleteSkillFiles(k, combined);
        const nextHash = contentHash(combined);

        const diskMatches =
          existsSync(outDir) &&
          (() => {
            const onDisk = listFiles(outDir).sort();
            if (onDisk.length !== combined.length) return false;
            return combined.every(
              (f, idx) =>
                onDisk[idx] === f.path &&
                readFileSync(join(outDir, ...f.path.split("/"))).equals(f.data),
            );
          })();

        if (m.hash !== nextHash || !diskMatches) {
          const stageDir = join(txnRoot, `stage-${k.name}`);
          const backupDir = join(txnRoot, `backup-${k.name}`);
          const revertDir = join(txnRoot, `revert-${k.name}`);
          mkdirSync(stageDir, { recursive: true });
          for (const f of combined) {
            const dst = join(stageDir, ...f.path.split("/"));
            assertStrictChild(stageDir, dst, `${k.name}/${f.path}`);
            mkdirSync(dirname(dst), { recursive: true });
            writeFileSync(dst, f.data);
          }
          const stagedExactHash = hashDirOnDisk(stageDir);
          const { hadBackup } = swapDirStage(stageDir, outDir, backupDir, { keepBackup: true });
          appliedSwaps.push({
            targetDir: outDir,
            backupDir,
            revertDir,
            hadBackup,
            expectedCommittedHash: stagedExactHash,
          });
        }

        byName.set(k.name, manifestSkillRecord(k, combined, expectedRemoteUrl(k)));
      } else if (byName.has(k.name)) {
        // Non-local non-composite skill: ensure no upstream pin silently drifted while running --sync-local.
        assertUpstreamPinUnchanged(k, byName.get(k.name));
      }
    }

    if (!only) {
      const wantedNames = new Set(sources.map((s) => s.name));
      for (const [name, entry] of [...byName.entries()]) {
        if (entry.local && !wantedNames.has(name)) {
          if (!validSkillName(name)) {
            throw new Error(`refusing to remove invalid skill directory "${name}"`);
          }
          const victim = assertNoSymlinkPath(vendorDir, [name]);
          assertStrictChild(vendorDir, victim, name);
          const backupDir = join(txnRoot, `removed-${name}`);
          const revertDir = join(txnRoot, `revert-removed-${name}`);
          if (existsSync(victim)) {
            renameSync(victim, backupDir);
            appliedSwaps.push({
              targetDir: victim,
              backupDir,
              revertDir,
              hadBackup: true,
              expectedCommittedHash: null,
            });
          }
          byName.delete(name);
        }
      }
    }

    manifest.version = MANIFEST_VERSION;
    manifest.skills = [...byName.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    const total = manifest.skills.reduce(
      (sum, s) => sum + (s.files || []).reduce((n, f) => n + f.bytes, 0),
      0,
    );
    if (total > maxTotalBytes) {
      throw new Error(`total curated bundle size ${total} bytes exceeds ${maxTotalBytes}`);
    }

    const nextManifestRaw = `${JSON.stringify(manifest, null, 2)}\n`;
    if (prevManifestRaw !== nextManifestRaw) {
      writeManifestFn(manifestPath, nextManifestRaw);
      wroteManifestRaw = nextManifestRaw;
      if (!manifestExistedBefore) {
        createdManifestThisTxn = true;
      }
    }

    const problems = checkBundle({ curatedDir, maxFileBytes, maxTotalBytes });
    if (problems.length) throw new Error(problems.join("\n"));

    return { manifest, totalBytes: total };
  } catch (err) {
    if (err.rollbackFailed) preserveTxnRoot = true;
    const rollbackErrors = [];
    for (const swap of [...appliedSwaps].reverse()) {
      try {
        rollbackSwappedDir(
          swap.targetDir,
          swap.backupDir,
          swap.revertDir,
          swap.hadBackup,
          swap.expectedCommittedHash,
        );
      } catch (rbErr) {
        preserveTxnRoot = true;
        rollbackErrors.push(rbErr.message);
      }
    }
    if (manifestExistedBefore) {
      if (wroteManifestRaw !== null) {
        try {
          const curStat = lstatOrNull(manifestPath);
          if (
            curStat &&
            !curStat.isSymbolicLink() &&
            curStat.isFile() &&
            readFileSync(manifestPath, "utf8") === wroteManifestRaw
          ) {
            writeFileAtomicExclusive(manifestPath, prevManifestRaw);
          } else if (curStat && !curStat.isSymbolicLink() && curStat.isFile()) {
            preserveTxnRoot = true;
            rollbackErrors.push(`refusing to restore manifest.json: modified concurrently`);
          }
        } catch (rbErr) {
          preserveTxnRoot = true;
          rollbackErrors.push(rbErr.message);
        }
      }
    } else if (createdManifestThisTxn && wroteManifestRaw !== null) {
      try {
        const curStat = lstatOrNull(manifestPath);
        if (
          curStat &&
          !curStat.isSymbolicLink() &&
          curStat.isFile() &&
          readFileSync(manifestPath, "utf8") === wroteManifestRaw
        ) {
          rmSync(manifestPath, { force: true });
        } else if (curStat) {
          preserveTxnRoot = true;
          rollbackErrors.push(`refusing to remove manifest.json: modified concurrently`);
        }
      } catch (rbErr) {
        preserveTxnRoot = true;
        rollbackErrors.push(rbErr.message);
      }
    }
    if (rollbackErrors.length > 0) {
      throw new Error(`${err.message} (rollback warnings: ${rollbackErrors.join("; ")})`);
    }
    throw err;
    } finally {
      if (txnRoot && !preserveTxnRoot) {
        rmSync(txnRoot, { recursive: true, force: true });
      }
    }
  } finally {
    releaseLock();
  }
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const dirArgIdx = process.argv.indexOf("--dir");
  const curatedDir =
    dirArgIdx !== -1 && process.argv[dirArgIdx + 1]
      ? resolve(process.argv[dirArgIdx + 1])
      : DEFAULT_CURATED_DIR;

  if (process.argv.includes("--check")) {
    const problems = checkBundle({ curatedDir });
    if (problems.length) {
      console.error(problems.map((p) => `✗ ${p}`).join("\n"));
      process.exit(1);
    }
    const manifest = parseManifestStrict(resolvePaths(curatedDir).manifestPath);
    console.log(`✓ Curated skills manifest verified (${manifest.skills.length} skills)`);
  } else if (process.argv.includes("--sync-local")) {
    const only = process.argv.find((a) => a.startsWith("--only="))?.slice(7) || "";
    const { manifest } = syncLocalBundle({ curatedDir, only });
    console.log(`✓ Synced local curated skills (${manifest.skills.length} skills total)`);
  } else {
    vendorBundle({ curatedDir }).catch((e) => {
      console.error(`✗ ${sanitizeSecretText(e?.message || String(e))}`);
      process.exit(1);
    });
  }
}
