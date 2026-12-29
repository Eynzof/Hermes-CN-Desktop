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
 *   - External skills must pin full 40-char commit SHAs, match GitHub blob SHA-1 byte-for-byte, and ship verbatim LICENSE files.
 *   - Per-file cap: 300 KB; total bundle cap: 6 MB; strict portable ASCII path validation (no `..` or illegal characters).
 *   - contentHash() MUST stay byte-identical to src/bundled_skills_ledger.rs::content_hash().
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_CURATED_DIR = resolve(HERE, "..", "curated-skills");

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
      /^[\x20-\x7e]+$/.test(s) &&
      !/[\\:*?"<>|]/.test(s),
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

function listFiles(dir, base = dir) {
  const out = [];
  if (!existsSync(dir)) return out;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.isSymbolicLink()) {
      throw new Error(`symlinks are forbidden in curated skills: ${join(dir, e.name)}`);
    }
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (JUNK_DIRS.has(e.name)) continue;
      out.push(...listFiles(p, base));
    } else if (e.isFile() && !JUNK_FILES.has(e.name)) {
      out.push(relative(base, p).split("\\").join("/"));
    }
  }
  return out;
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

function curlGet(url, headers) {
  const args = ["-fsSL", "--retry", "2", "--connect-timeout", "20", "--max-time", "60"];
  for (const [k, v] of Object.entries(headers)) {
    args.push("-H", `${k}: ${v}`);
  }
  args.push(url);
  return execFileSync("curl", args, {
    maxBuffer: 32 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

async function defaultHttpGet(url, { json = false, auth = "" } = {}) {
  const headers = { "User-Agent": "hermes-cn-vendor-curated-skills" };
  if (auth && url.startsWith("https://api.github.com/")) {
    headers.Authorization = `Bearer ${auth}`;
  }
  // Node 22 built-in fetch does not read https_proxy env automatically; prefer curl when proxy env is set.
  if (hasProxyEnv()) {
    const buf = curlGet(url, headers);
    return json ? JSON.parse(buf.toString("utf8")) : buf;
  }
  try {
    const r = await fetch(url, { headers });
    if (!r.ok) throw new Error(`${url} -> HTTP ${r.status}`);
    return json ? r.json() : Buffer.from(await r.arrayBuffer());
  } catch (err) {
    // Retry via curl as a fallback for TLS/proxy environments where undici fails.
    try {
      const buf = curlGet(url, headers);
      return json ? JSON.parse(buf.toString("utf8")) : buf;
    } catch {
      throw err;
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
  if (!file || typeof file !== "string" || !validRel(file) || file.includes("/")) {
    throw new Error(`${context}: invalid license.file "${file}"`);
  }
}

function entryFiles(k, entriesDir, readEntry = readFileSync) {
  const skillMdPath = join(entriesDir, k.entry);
  const skillMdData = readEntry(skillMdPath);
  if (skillMdData.length > MAX_FILE_BYTES) {
    throw new Error(`${k.name}: entry ${k.entry} exceeds ${MAX_FILE_BYTES} bytes`);
  }
  decodeUtf8Strict(skillMdData, `${k.name}/${k.entry}`);
  const files = [{ path: "SKILL.md", source: k.entry, data: skillMdData }];

  function addAttachment(owner, relPath) {
    if (!validRel(relPath)) throw new Error(`${k.name}: invalid attachment path "${relPath}"`);
    const data = readEntry(join(entriesDir, owner, ...relPath.split("/")));
    if (data.length > MAX_FILE_BYTES) {
      throw new Error(`${k.name}: attachment "${relPath}" exceeds ${MAX_FILE_BYTES} bytes`);
    }
    decodeUtf8Strict(data, `${k.name}/${relPath}`);
    files.push({ path: relPath, source: `${owner}/${relPath}`, data });
  }

  for (const folder of k.extras || []) {
    if (!/^[a-z][a-z0-9_-]*$/.test(folder) || folder === k.into) {
      throw new Error(`${k.name}: invalid extras folder "${folder}"`);
    }
    const dir = join(entriesDir, k.name, folder);
    for (const rel of listFiles(dir).sort()) {
      if (SKIP_FILE_RE.test(rel)) continue;
      addAttachment(k.name, `${folder}/${rel}`);
    }
  }

  for (const source of k.shared || []) {
    const [owner, folder, ...rest] = source.split("/");
    const relPath = [folder, ...rest].join("/");
    if (
      !validRel(source) ||
      !rest.length ||
      !(k.extras || []).includes(folder) ||
      SKIP_FILE_RE.test(relPath) ||
      files.some((f) => f.path === relPath)
    ) {
      throw new Error(`${k.name}: invalid or duplicate shared attachment "${source}"`);
    }
    addAttachment(owner, relPath);
  }

  return files;
}

function resolveLocalLicenseBuffer(k, entriesDir, existingFiles) {
  if (existingFiles.some((f) => f.path === k.license.file)) return null;
  if (typeof k.license.text === "string" && k.license.text.trim()) {
    return Buffer.from(k.license.text, "utf8");
  }
  const sharedEntryLicense = join(entriesDir, k.license.file);
  if (existsSync(sharedEntryLicense)) {
    return readFileSync(sharedEntryLicense);
  }
  throw new Error(
    `${k.name}: local skill requires ${k.license.file} inside its directory, entries/${k.license.file}, or license.text`,
  );
}

export function readSources(options = {}) {
  const { sourcesPath, entriesDir } = resolvePaths(options.curatedDir);
  const src = JSON.parse(readFileSync(sourcesPath, "utf8"));
  const skills = [];
  for (const s of src.sources || []) {
    assertAllowedLicense(s.license, s.repo || "<unknown repo>");
    for (const k of s.skills || []) {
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
          ? { entry: k.entry, into: k.into || "references", extras: k.extras || [], shared: k.shared || [] }
          : {}),
        ...(Array.isArray(s.license?.notice) ? { notice: s.license.notice } : {}),
        ...(s.local ? { local: true } : {}),
        ...(s.local && k.url ? { url: k.url } : {}),
      });
    }
  }

  const names = new Set();
  for (const k of skills) {
    if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(k.name)) {
      throw new Error(`invalid skill name (lowercase alnum . _ -, <=64): ${k.name}`);
    }
    if (names.has(k.name)) throw new Error(`duplicate skill name: ${k.name}`);
    names.add(k.name);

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
      if (!existsSync(join(entriesDir, ...k.dir.split("/"), "SKILL.md"))) {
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
      if (!validRel(k.entry)) throw new Error(`${k.name}: invalid entry path "${k.entry}"`);
      if (!existsSync(join(entriesDir, ...k.entry.split("/")))) {
        throw new Error(`${k.name}: entry "${k.entry}" not found under ${entriesDir}`);
      }
      if (!/^[a-z0-9][a-z0-9._-]*$/.test(k.into)) {
        throw new Error(`${k.name}: into must be a single lowercase directory segment, got "${k.into}"`);
      }
    }
    for (const noticePath of k.notice || []) {
      if (!validRel(noticePath)) throw new Error(`${k.name}: invalid notice path "${noticePath}"`);
    }
  }
  return skills;
}

function buildLocalSkillFiles(k, entriesDir) {
  const base = join(entriesDir, ...k.dir.split("/"));
  const files = listFiles(base)
    .filter((rel) => !SKIP_FILE_RE.test(rel) && !JUNK_FILES.has(rel.split("/").pop()))
    .sort()
    .map((rel) => {
      if (!validRel(rel)) throw new Error(`${k.name}: invalid relative path "${rel}"`);
      const data = readFileSync(join(base, ...rel.split("/")));
      if (data.length > MAX_FILE_BYTES) {
        throw new Error(`${k.name}/${rel} exceeds ${MAX_FILE_BYTES} bytes (${data.length})`);
      }
      decodeUtf8Strict(data, `${k.name}/${rel}`);
      return { path: rel, data };
    });

  const licBuf = resolveLocalLicenseBuffer(k, entriesDir, files);
  if (licBuf) {
    if (licBuf.length > MAX_FILE_BYTES) {
      throw new Error(`${k.name}/${k.license.file} exceeds ${MAX_FILE_BYTES} bytes`);
    }
    decodeUtf8Strict(licBuf, `${k.name}/${k.license.file}`);
    files.push({ path: k.license.file, data: licBuf });
  }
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

export async function vendorBundle(options = {}) {
  const { curatedDir, entriesDir, vendorDir, manifestPath } = resolvePaths(options.curatedDir);
  const httpGet = options.httpGet || defaultHttpGet;
  const maxFileBytes = options.maxFileBytes ?? MAX_FILE_BYTES;
  const maxTotalBytes = options.maxTotalBytes ?? MAX_TOTAL_BYTES;
  const log = options.quiet ? () => {} : (msg) => console.log(msg);

  const skills = readSources({ curatedDir });
  const auth = options.auth ?? githubToken();

  mkdirSync(curatedDir, { recursive: true });
  const stageDir = join(curatedDir, `.vendor-staging-${process.pid}`);
  for (const e of readdirSync(curatedDir, { withFileTypes: true })) {
    if (e.isDirectory() && e.name.startsWith(".vendor-staging-")) {
      rmSync(join(curatedDir, e.name), { recursive: true, force: true });
    }
  }
  mkdirSync(stageDir, { recursive: true });

  const trees = new Map();
  const manifest = { version: 1, skills: [] };
  let total = 0;

  try {
    for (const k of skills) {
      if (k.local) {
        const files = buildLocalSkillFiles(k, entriesDir);
        for (const f of files) {
          if (f.data.length > maxFileBytes) {
            throw new Error(`${k.name}/${f.path} exceeds ${maxFileBytes} bytes`);
          }
          const out = join(stageDir, k.name, ...f.path.split("/"));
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
        const leaf = rel.split("/").pop();
        if (k.include && !k.include.some((p) => (p.endsWith("/") ? rel.startsWith(p) : rel === p))) {
          continue;
        }
        if (SKIP_FILE_RE.test(rel) || JUNK_FILES.has(leaf)) {
          skipped.push(`${rel} (binary/media)`);
          continue;
        }
        if (b.size > maxFileBytes) {
          skipped.push(`${rel} (${b.size} bytes > ${maxFileBytes})`);
          continue;
        }
        if (!validRel(rel)) {
          throw new Error(`${k.name}: invalid upstream relative path "${rel}"`);
        }
        const rawUrl = `https://raw.githubusercontent.com/${k.repo}/${k.commit}/${b.path
          .split("/")
          .map(encodeURIComponent)
          .join("/")}`;
        const data = await httpGet(rawUrl);
        if (data.length > maxFileBytes) {
          throw new Error(`${k.name}/${rel} exceeds ${maxFileBytes} bytes (${data.length})`);
        }
        if (gitBlobSha(data) !== b.sha) {
          throw new Error(`${k.name}/${rel}: fetched bytes do not match pinned commit git blob sha1`);
        }
        decodeUtf8Strict(data, `${k.name}/${rel}`);
        const dst = k.entry ? `${k.into}/${rel}` : rel;
        if (!validRel(dst)) {
          throw new Error(`${k.name}: invalid staged relative path "${dst}"`);
        }
        files.push({ path: dst, data });
      }

      if (k.entry) {
        for (const ef of entryFiles(k, entriesDir)) {
          if (ef.data.length > maxFileBytes) {
            throw new Error(`${k.name}/${ef.path} exceeds ${maxFileBytes} bytes`);
          }
          files.push({ path: ef.path, data: ef.data });
        }
      }

      for (const noticePath of k.notice || []) {
        if (!files.some((f) => f.path === noticePath)) {
          const data = await httpGet(
            `https://raw.githubusercontent.com/${k.repo}/${k.commit}/${noticePath
              .split("/")
              .map(encodeURIComponent)
              .join("/")}`,
          );
          if (data.length > maxFileBytes) {
            throw new Error(`${k.name}/${noticePath} exceeds ${maxFileBytes} bytes`);
          }
          decodeUtf8Strict(data, `${k.name}/${noticePath}`);
          files.push({ path: noticePath, data });
        }
      }

      if (!files.some((f) => f.path === k.license.file)) {
        const lic =
          typeof k.license.text === "string" && k.license.text.trim()
            ? Buffer.from(k.license.text, "utf8")
            : await httpGet(
                `https://raw.githubusercontent.com/${k.repo}/${k.commit}/${encodeURIComponent(
                  k.license.file,
                )}`,
              );
        if (lic.length > maxFileBytes) {
          throw new Error(`${k.name}/${k.license.file} exceeds ${maxFileBytes} bytes`);
        }
        decodeUtf8Strict(lic, `${k.name}/${k.license.file}`);
        files.push({ path: k.license.file, data: lic });
      }

      for (const f of files) {
        const out = join(stageDir, k.name, ...f.path.split("/"));
        mkdirSync(dirname(out), { recursive: true });
        writeFileSync(out, f.data);
        total += f.data.length;
      }

      const url = `https://github.com/${k.repo}/tree/${k.commit}${base ? `/${base}` : ""}`;
      manifest.skills.push(manifestSkillRecord(k, files, url));
      const kb = (files.reduce((n, f) => n + f.data.length, 0) / 1024).toFixed(0);
      log(`✓ ${k.name}  ${files.length} files  ${kb} KB  <- ${k.repo}@${k.commit.slice(0, 7)}`);
      for (const s of skipped) log(`    skipped ${s}`);
    }

    if (total > maxTotalBytes) {
      throw new Error(`total curated bundle size ${total} bytes exceeds ${maxTotalBytes} bytes`);
    }

    manifest.skills.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

    mkdirSync(vendorDir, { recursive: true });
    for (const e of readdirSync(vendorDir, { withFileTypes: true })) {
      rmSync(join(vendorDir, e.name), { recursive: true, force: true });
    }
    for (const e of readdirSync(stageDir, { withFileTypes: true })) {
      renameSync(join(stageDir, e.name), join(vendorDir, e.name));
    }
    rmSync(stageDir, { recursive: true, force: true });
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    log(
      `\nVendored ${manifest.skills.length} skills, ${(total / 1024).toFixed(0)} KB -> ${relative(
        process.cwd(),
        manifestPath,
      )}`,
    );
    return { manifest, totalBytes: total };
  } catch (err) {
    rmSync(stageDir, { recursive: true, force: true });
    throw err;
  }
}

export function checkBundle(options = {}) {
  const { curatedDir, entriesDir, vendorDir, manifestPath } = resolvePaths(options.curatedDir);
  const readEntry = options.readEntry || readFileSync;
  const maxFileBytes = options.maxFileBytes ?? MAX_FILE_BYTES;
  const maxTotalBytes = options.maxTotalBytes ?? MAX_TOTAL_BYTES;
  const problems = [];

  let manifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch (e) {
    return [`manifest.json unreadable: ${e.message}`];
  }

  let wanted = [];
  try {
    wanted = readSources({ curatedDir });
  } catch (e) {
    problems.push(`sources.json invalid: ${e.message}`);
  }

  const byName = new Map((manifest.skills || []).map((s) => [s.name, s]));

  for (const k of wanted) {
    const m = byName.get(k.name);
    if (!m) {
      problems.push(`${k.name}: present in sources.json but missing from manifest.json`);
      continue;
    }
    for (const f of ["repo", "commit", "dir", "category", "hint"]) {
      if (m[f] !== k[f]) {
        problems.push(`${k.name}.${f}: sources.json and manifest.json disagree`);
      }
    }
    if (m.license !== k.license.spdx || m.licenseFile !== k.license.file) {
      problems.push(`${k.name}.license: sources.json and manifest.json disagree`);
    }
    if (k.local && (m.url || "") !== (k.url || "")) {
      problems.push(`${k.name}.url: sources.json and manifest.json disagree`);
    }
    if (JSON.stringify(m.include ?? null) !== JSON.stringify(k.include ?? null)) {
      problems.push(`${k.name}.include: sources.json and manifest.json disagree`);
    }
    if ((m.entry ?? null) !== (k.entry ?? null) || (m.into ?? null) !== (k.entry ? k.into : null)) {
      problems.push(`${k.name}.entry/into: sources.json and manifest.json disagree`);
    }
    if (k.local) {
      const srcDir = join(entriesDir, ...k.dir.split("/"));
      for (const rel of existsSync(srcDir) ? listFiles(srcDir) : []) {
        if (SKIP_FILE_RE.test(rel)) continue;
        const packed = join(vendorDir, k.name, ...rel.split("/"));
        if (!existsSync(packed) || !readFileSync(join(srcDir, ...rel.split("/"))).equals(readFileSync(packed))) {
          problems.push(`${k.name}: entries/${k.dir}/${rel} differs from vendor/${k.name}/${rel} — run --sync-local`);
        }
      }
    }
    if (k.entry) {
      const expected = entryFiles(k, entriesDir, readEntry);
      for (const f of expected) {
        const packed = join(vendorDir, k.name, ...f.path.split("/"));
        if (!existsSync(packed) || !f.data.equals(readFileSync(packed))) {
          problems.push(`${k.name}: entries/${f.source} differs from vendor/${k.name}/${f.path} — run --sync-local`);
        }
      }
      if (
        JSON.stringify(m.extras || []) !== JSON.stringify(k.extras || []) ||
        (m.files || []).some(
          (f) => (k.extras || []).includes(f.path.split("/")[0]) && !expected.some((e) => e.path === f.path),
        )
      ) {
        problems.push(`${k.name}: composite extras list out of sync with manifest`);
      }
    }
  }

  for (const name of byName.keys()) {
    if (!wanted.some((k) => k.name === name)) {
      problems.push(`${name}: present in manifest.json but removed from sources.json`);
    }
  }

  if (!existsSync(vendorDir) || !statSync(vendorDir).isDirectory()) {
    problems.push(`vendor directory missing: ${vendorDir}`);
    return problems;
  }

  const dirs = readdirSync(vendorDir, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name);
  for (const d of dirs) {
    if (!byName.has(d)) problems.push(`vendor/${d}: directory not listed in manifest.json`);
  }

  let totalBytes = 0;
  for (const m of manifest.skills || []) {
    if (!ALLOWED_LICENSES.has(m.license) || BLOCKED_LICENSES.has(m.license)) {
      problems.push(`${m.name}: disallowed license "${m.license}" in manifest.json`);
    }
    if (!m.local && !/^[0-9a-f]{40}$/.test(m.commit || "")) {
      problems.push(`${m.name}: external skill commit is not a 40-char SHA: "${m.commit}"`);
    }

    const base = join(vendorDir, m.name);
    if (!existsSync(base) || !statSync(base).isDirectory()) {
      problems.push(`${m.name}: vendor directory missing`);
      continue;
    }

    let onDisk;
    try {
      onDisk = listFiles(base).sort();
    } catch (e) {
      problems.push(`${m.name}: ${e.message}`);
      continue;
    }

    const listed = (m.files || []).map((f) => f.path).sort();
    for (const p of onDisk) {
      if (!listed.includes(p)) {
        problems.push(`${m.name}/${p}: file on disk is not listed in manifest.json`);
      }
    }

    const files = [];
    for (const f of m.files || []) {
      if (!validRel(f.path)) {
        problems.push(`${m.name}/${f.path}: invalid relative path`);
        continue;
      }
      const p = join(base, ...f.path.split("/"));
      if (!existsSync(p)) {
        problems.push(`${m.name}/${f.path}: listed in manifest.json but missing on disk`);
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

    if (!listed.includes("SKILL.md")) problems.push(`${m.name}: missing SKILL.md`);
    if (!listed.includes(m.licenseFile)) {
      problems.push(`${m.name}: missing license file ${m.licenseFile}`);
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

export function syncLocalBundle(options = {}) {
  const opts = typeof options === "string" ? { only: options } : options;
  const { curatedDir, entriesDir, vendorDir, manifestPath } = resolvePaths(opts.curatedDir);
  const only = opts.only || "";
  const maxFileBytes = opts.maxFileBytes ?? MAX_FILE_BYTES;
  const maxTotalBytes = opts.maxTotalBytes ?? MAX_TOTAL_BYTES;

  const manifest = existsSync(manifestPath)
    ? JSON.parse(readFileSync(manifestPath, "utf8"))
    : { version: 1, skills: [] };
  const byName = new Map((manifest.skills || []).map((s) => [s.name, s]));
  const sources = readSources({ curatedDir });

  if (only && !sources.some((k) => k.name === only && (k.local || k.entry))) {
    throw new Error(`no local or composite entry skill named "${only}"`);
  }

  mkdirSync(vendorDir, { recursive: true });

  for (const k of sources) {
    if (only && k.name !== only) continue;
    if (k.local) {
      const outDir = join(vendorDir, k.name);
      const files = buildLocalSkillFiles(k, entriesDir);
      for (const f of files) {
        if (f.data.length > maxFileBytes) {
          throw new Error(`${k.name}/${f.path} exceeds ${maxFileBytes} bytes`);
        }
      }
      const nextHash = contentHash(files);
      const prevEntry = byName.get(k.name);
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
        rmSync(outDir, { recursive: true, force: true });
        for (const f of files) {
          const dst = join(outDir, ...f.path.split("/"));
          mkdirSync(dirname(dst), { recursive: true });
          writeFileSync(dst, f.data);
        }
      }
      byName.set(k.name, manifestSkillRecord(k, files, k.url || ""));
    } else if (k.entry && byName.has(k.name)) {
      const outDir = join(vendorDir, k.name);
      const m = byName.get(k.name);
      const files = entryFiles(k, entriesDir);
      for (const f of m.files || []) {
        if (!validRel(f.path)) throw new Error(`invalid path in manifest: ${f.path}`);
        const dst = join(outDir, ...f.path.split("/"));
        if (
          (m.extras || []).includes(f.path.split("/")[0]) &&
          !files.some((n) => n.path === f.path)
        ) {
          rmSync(dst, { force: true });
        }
        if (f.path.startsWith(`${k.into}/`) && sha256(readFileSync(dst)) !== f.sha256) {
          throw new Error(`${k.name}/${f.path}: upstream file modified on disk`);
        }
      }
      for (const f of files) {
        if (f.data.length > maxFileBytes) {
          throw new Error(`${k.name}/${f.path} exceeds ${maxFileBytes} bytes`);
        }
        const dst = join(outDir, ...f.path.split("/"));
        mkdirSync(dirname(dst), { recursive: true });
        writeFileSync(dst, f.data);
      }
      if (k.extras.length) m.extras = k.extras;
      else delete m.extras;
      if (k.shared.length) m.shared = k.shared;
      else delete m.shared;
      m.hint = k.hint;
      m.category = k.category;
      const diskFiles = listFiles(outDir)
        .sort()
        .map((rel) => ({ path: rel, data: readFileSync(join(outDir, ...rel.split("/"))) }));
      m.files = diskFiles.map((f) => ({
        path: f.path,
        bytes: f.data.length,
        sha256: sha256(f.data),
      }));
      m.hash = contentHash(diskFiles);
    }
  }

  // Drop local entries removed from sources.json if doing a full --sync-local
  if (!only) {
    const wantedNames = new Set(sources.map((s) => s.name));
    for (const [name, entry] of [...byName.entries()]) {
      if (entry.local && !wantedNames.has(name)) {
        byName.delete(name);
        rmSync(join(vendorDir, name), { recursive: true, force: true });
      }
    }
  }

  manifest.skills = [...byName.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const total = manifest.skills.reduce(
    (sum, s) => sum + (s.files || []).reduce((n, f) => n + f.bytes, 0),
    0,
  );
  if (total > maxTotalBytes) {
    throw new Error(`total curated bundle size ${total} bytes exceeds ${maxTotalBytes}`);
  }
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

  const problems = checkBundle({ curatedDir, maxFileBytes, maxTotalBytes });
  if (problems.length) throw new Error(problems.join("\n"));
  return { manifest, totalBytes: total };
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
    const manifest = JSON.parse(readFileSync(resolvePaths(curatedDir).manifestPath, "utf8"));
    console.log(`✓ Curated skills manifest verified (${manifest.skills.length} skills)`);
  } else if (process.argv.includes("--sync-local")) {
    const only = process.argv.find((a) => a.startsWith("--only="))?.slice(7) || "";
    const { manifest } = syncLocalBundle({ curatedDir, only });
    console.log(`✓ Synced local curated skills (${manifest.skills.length} skills total)`);
  } else {
    vendorBundle({ curatedDir }).catch((e) => {
      console.error(`✗ ${e.message}`);
      process.exit(1);
    });
  }
}
