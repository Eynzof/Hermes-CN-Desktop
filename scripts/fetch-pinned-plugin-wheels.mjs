#!/usr/bin/env node
import { createHash, randomBytes } from "node:crypto";
import {
  closeSync,
  constants,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const DEFAULT_MANIFEST_PATH = join(REPO_ROOT, "scripts", "pinned-plugin-wheels.json");
export const DEFAULT_TIMEOUT_MS = 30_000;
export const DEFAULT_RETRY_DELAYS_MS = Object.freeze([1_000, 2_000, 4_000]);

const USER_AGENT = "hermes-agent-cn-desktop-pinned-wheel-fetcher";
const MAX_REDIRECTS = 5;
const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const WHEEL_FILENAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*\.whl$/;
const SHA256_RE = /^[a-f0-9]{64}$/;
const MODULE_RE = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/;
const IDENTIFIER_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const COMMIT_RE = /^[a-f0-9]{40}$/;
const LATEST_SEGMENT_RE = /(?:^|\/)latest(?:\/|$)/i;
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const MANAGED_STAMP = ".hermes-managed-plugin.json";

class NonRetryableError extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = "NonRetryableError";
  }
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function assertNonEmptyTrimmedString(value, label) {
  if (typeof value !== "string" || value.length === 0 || value.trim() !== value || CONTROL_CHAR_RE.test(value)) {
    throw new Error(`Invalid ${label}: expected non-empty trimmed string`);
  }
  return value;
}

function validatePinnedUrl(rawUrl, label = "url") {
  const urlString = assertNonEmptyTrimmedString(rawUrl, label);
  let parsed;
  try {
    parsed = new URL(urlString);
  } catch (error) {
    throw new Error(`Invalid ${label}: ${error.message}`);
  }
  if (parsed.protocol !== "https:") {
    throw new Error(`Invalid ${label}: only https:// URLs are allowed`);
  }
  if (parsed.username !== "" || parsed.password !== "") {
    throw new Error(`Invalid ${label}: embedded credentials are forbidden`);
  }
  if (!parsed.hostname) {
    throw new Error(`Invalid ${label}: missing hostname`);
  }
  let decodedPath;
  try {
    decodedPath = decodeURIComponent(parsed.pathname);
  } catch {
    throw new Error(`Invalid ${label}: malformed percent-encoding in URL path`);
  }
  if (LATEST_SEGMENT_RE.test(parsed.pathname) || LATEST_SEGMENT_RE.test(decodedPath)) {
    throw new Error(`Invalid ${label}: dynamic /latest/ URLs are forbidden`);
  }
  return urlString;
}

export function validatePinnedManifest(raw) {
  if (!isPlainObject(raw)) {
    throw new Error("Pinned plugin manifest must be a JSON object");
  }
  if (raw.schemaVersion !== 1) {
    throw new Error(`Unsupported pinned plugin manifest schemaVersion: ${raw.schemaVersion}`);
  }
  if (!Array.isArray(raw.wheels) || raw.wheels.length === 0) {
    throw new Error("Pinned plugin manifest must declare a non-empty wheels array");
  }

  const seenIds = new Set();
  const seenFilenames = new Set();
  const seenPlugins = new Set();
  let bootstrapCount = 0;

  const wheels = raw.wheels.map((entry, index) => {
    const prefix = `wheels[${index}]`;
    if (!isPlainObject(entry)) {
      throw new Error(`${prefix} must be an object`);
    }

    const id = assertNonEmptyTrimmedString(entry.id, `${prefix}.id`);
    if (!PLUGIN_ID_RE.test(id)) {
      throw new Error(`Invalid ${prefix}.id: ${id}`);
    }
    if (seenIds.has(id)) {
      throw new Error(`Duplicate wheel id in manifest: ${id}`);
    }
    seenIds.add(id);

    const version = assertNonEmptyTrimmedString(entry.version, `${prefix}.version`);

    const filename = assertNonEmptyTrimmedString(entry.filename, `${prefix}.filename`);
    if (!WHEEL_FILENAME_RE.test(filename) || filename.includes("..")) {
      throw new Error(`Invalid ${prefix}.filename: ${filename}`);
    }
    const lowerFilename = filename.toLowerCase();
    if (seenFilenames.has(lowerFilename)) {
      throw new Error(`Duplicate wheel filename in manifest: ${filename}`);
    }
    seenFilenames.add(lowerFilename);

    const url = validatePinnedUrl(entry.url, `${prefix}.url`);

    if (!Number.isSafeInteger(entry.size) || entry.size <= 0) {
      throw new Error(`Invalid ${prefix}.size: expected positive integer`);
    }
    const size = entry.size;

    const sha256 = assertNonEmptyTrimmedString(entry.sha256, `${prefix}.sha256`);
    if (!SHA256_RE.test(sha256)) {
      throw new Error(`Invalid ${prefix}.sha256: expected 64 lowercase hex characters`);
    }

    if (!Array.isArray(entry.expectedPlugins) || entry.expectedPlugins.length === 0) {
      throw new Error(`Invalid ${prefix}.expectedPlugins: expected non-empty array`);
    }
    const expectedPlugins = entry.expectedPlugins.map((pluginId, pluginIdx) => {
      const value = assertNonEmptyTrimmedString(pluginId, `${prefix}.expectedPlugins[${pluginIdx}]`);
      if (!PLUGIN_ID_RE.test(value)) {
        throw new Error(`Invalid ${prefix}.expectedPlugins[${pluginIdx}]: ${value}`);
      }
      if (seenPlugins.has(value)) {
        throw new Error(`Duplicate expected plugin id across manifest: ${value}`);
      }
      seenPlugins.add(value);
      return value;
    });

    let expectedBootstrap;
    if (entry.expectedBootstrap !== undefined && entry.expectedBootstrap !== null) {
      if (!isPlainObject(entry.expectedBootstrap)) {
        throw new Error(`Invalid ${prefix}.expectedBootstrap: expected object`);
      }
      bootstrapCount += 1;
      if (bootstrapCount > 1) {
        throw new Error("Pinned plugin manifest must declare at most one expectedBootstrap");
      }
      const mod = assertNonEmptyTrimmedString(entry.expectedBootstrap.module, `${prefix}.expectedBootstrap.module`);
      if (!MODULE_RE.test(mod) || !expectedPlugins.includes(mod.split(".")[0])) {
        throw new Error(`Invalid ${prefix}.expectedBootstrap.module: ${mod}`);
      }
      let callable;
      if (entry.expectedBootstrap.callable !== undefined && entry.expectedBootstrap.callable !== null) {
        callable = assertNonEmptyTrimmedString(
          entry.expectedBootstrap.callable,
          `${prefix}.expectedBootstrap.callable`,
        );
        if (!IDENTIFIER_RE.test(callable)) {
          throw new Error(`Invalid ${prefix}.expectedBootstrap.callable: ${callable}`);
        }
      }
      if (!Array.isArray(entry.expectedBootstrap.args) || entry.expectedBootstrap.args.length === 0) {
        throw new Error(`Invalid ${prefix}.expectedBootstrap.args: expected non-empty string array`);
      }
      const args = entry.expectedBootstrap.args.map((arg, argIdx) =>
        assertNonEmptyTrimmedString(arg, `${prefix}.expectedBootstrap.args[${argIdx}]`),
      );
      expectedBootstrap = callable !== undefined ? { module: mod, callable, args } : { module: mod, args };
    }

    const license = assertNonEmptyTrimmedString(entry.license, `${prefix}.license`);
    const sourceRepo = assertNonEmptyTrimmedString(entry.sourceRepo, `${prefix}.sourceRepo`);
    if (!REPO_RE.test(sourceRepo)) {
      throw new Error(`Invalid ${prefix}.sourceRepo: ${sourceRepo}`);
    }
    const sourceTag = assertNonEmptyTrimmedString(entry.sourceTag, `${prefix}.sourceTag`);
    if (sourceTag.toLowerCase() === "latest") {
      throw new Error(`Invalid ${prefix}.sourceTag: latest is forbidden`);
    }
    let sourceCommit;
    if (entry.sourceCommit !== undefined) {
      sourceCommit = assertNonEmptyTrimmedString(entry.sourceCommit, `${prefix}.sourceCommit`);
      if (!COMMIT_RE.test(sourceCommit)) {
        throw new Error(`Invalid ${prefix}.sourceCommit: expected 40 lowercase hex characters`);
      }
    }

    return {
      id,
      version,
      filename,
      url,
      size,
      sha256,
      expectedPlugins,
      ...(expectedBootstrap ? { expectedBootstrap } : {}),
      license,
      sourceRepo,
      sourceTag,
      ...(sourceCommit ? { sourceCommit } : {}),
    };
  });

  return { schemaVersion: 1, wheels };
}

export function loadPinnedManifest(manifestPath = DEFAULT_MANIFEST_PATH) {
  const fullPath = resolve(manifestPath);
  let stat;
  try {
    stat = lstatSync(fullPath);
  } catch (error) {
    throw new Error(`Failed to stat pinned plugin manifest ${fullPath}: ${error.message}`);
  }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new Error(`Pinned plugin manifest must be a regular file: ${fullPath}`);
  }
  const parsed = JSON.parse(readFileSync(fullPath, "utf8"));
  return validatePinnedManifest(parsed);
}

function lstatOrNull(targetPath) {
  try {
    return lstatSync(targetPath);
  } catch (error) {
    if (error && error.code === "ENOENT") return null;
    throw error;
  }
}

function assertRealDirectory(dirPath, label) {
  const stat = lstatOrNull(dirPath);
  if (!stat) {
    throw new Error(`Missing ${label}: ${dirPath}`);
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error(`${label} must be a real directory (symlinks rejected): ${dirPath}`);
  }
}

function isRealFile(filePath) {
  const stat = lstatOrNull(filePath);
  return Boolean(stat && !stat.isSymbolicLink() && stat.isFile());
}

function assertRealFile(filePath, label) {
  const stat = lstatOrNull(filePath);
  if (!stat) {
    throw new Error(`Missing ${label}: ${filePath}`);
  }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new Error(`${label} must be a regular file (symlinks rejected): ${filePath}`);
  }
}

function ensureSafeOutputDir(outDir) {
  const existing = lstatOrNull(outDir);
  if (existing) {
    if (existing.isSymbolicLink()) {
      throw new NonRetryableError(`Refusing to write into symlink output directory: ${outDir}`);
    }
    if (!existing.isDirectory()) {
      throw new NonRetryableError(`Output path exists and is not a directory: ${outDir}`);
    }
    return;
  }
  mkdirSync(outDir, { recursive: true });
  const created = lstatSync(outDir);
  if (created.isSymbolicLink() || !created.isDirectory()) {
    throw new NonRetryableError(`Output path is not a regular directory: ${outDir}`);
  }
}

function verifyCachedWheel(destPath, expectedSize, expectedSha256) {
  const stat = lstatOrNull(destPath);
  if (!stat) return { exists: false, valid: false };
  if (stat.isSymbolicLink()) {
    throw new NonRetryableError(`Refusing to read or overwrite symlink target: ${destPath}`);
  }
  if (!stat.isFile()) {
    throw new NonRetryableError(`Refusing to overwrite non-regular file: ${destPath}`);
  }
  if (stat.size !== expectedSize) {
    return { exists: true, valid: false, reason: `size ${stat.size} !== expected ${expectedSize}` };
  }

  let fd = null;
  try {
    fd = openSync(destPath, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
    const hash = createHash("sha256");
    const buffer = Buffer.allocUnsafe(64 * 1024);
    let total = 0;
    while (true) {
      const n = readSync(fd, buffer, 0, buffer.length, null);
      if (n === 0) break;
      total += n;
      if (total > expectedSize) {
        return { exists: true, valid: false, reason: `size exceeded ${expectedSize}` };
      }
      hash.update(buffer.subarray(0, n));
    }
    if (total !== expectedSize) {
      return { exists: true, valid: false, reason: `size ${total} !== expected ${expectedSize}` };
    }
    const digest = hash.digest("hex");
    if (digest !== expectedSha256) {
      return { exists: true, valid: false, reason: `sha256 ${digest} !== expected ${expectedSha256}` };
    }
    return { exists: true, valid: true };
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        // ignore close failure
      }
    }
  }
}

function writeAllSync(fd, chunk) {
  let offset = 0;
  while (offset < chunk.length) {
    const written = writeSync(fd, chunk, offset, chunk.length - offset);
    if (written <= 0) {
      throw new Error("Short write while staging downloaded wheel");
    }
    offset += written;
  }
}

async function cancelBody(body) {
  if (!body) return;
  try {
    if (typeof body.cancel === "function") {
      await body.cancel();
    }
  } catch {
    // best-effort cleanup
  }
}

async function downloadWheelOnce(wheel, outDir, destPath, { fetchImpl, timeoutMs }) {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new Error(`Request timed out after ${timeoutMs}ms`));
  }, timeoutMs);

  let fd = null;
  let tmpPath = null;
  let renamed = false;

  try {
    let currentUrl = wheel.url;
    let response = null;

    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      response = await fetchImpl(currentUrl, {
        method: "GET",
        redirect: "manual",
        credentials: "omit",
        headers: {
          "User-Agent": USER_AGENT,
          Accept: "application/octet-stream",
        },
        signal: controller.signal,
      });

      if (REDIRECT_STATUSES.has(response.status)) {
        const location = response.headers?.get?.("location");
        await cancelBody(response.body);
        if (!location) {
          throw new NonRetryableError(`HTTP ${response.status} redirect missing Location header for ${currentUrl}`);
        }
        if (hop === MAX_REDIRECTS) {
          throw new NonRetryableError(`Too many redirects (>${MAX_REDIRECTS}) while fetching ${wheel.url}`);
        }
        let nextUrl;
        try {
          nextUrl = new URL(location, currentUrl);
        } catch (error) {
          throw new NonRetryableError(`Invalid redirect Location "${location}": ${error.message}`);
        }
        if (nextUrl.protocol !== "https:") {
          throw new NonRetryableError(`Refusing non-HTTPS redirect target: ${nextUrl.toString()}`);
        }
        if (nextUrl.username !== "" || nextUrl.password !== "") {
          throw new NonRetryableError(`Refusing redirect target with embedded credentials: ${nextUrl.hostname}`);
        }
        currentUrl = nextUrl.toString();
        continue;
      }
      break;
    }

    if (!response) {
      throw new Error(`No HTTP response received for ${wheel.url}`);
    }

    if (response.status === 408 || response.status === 429 || (response.status >= 500 && response.status <= 599)) {
      await cancelBody(response.body);
      throw new Error(`Transient HTTP ${response.status} while fetching ${wheel.url}`);
    }
    if (response.status !== 200) {
      await cancelBody(response.body);
      throw new NonRetryableError(`Unexpected HTTP ${response.status} while fetching ${wheel.url}`);
    }

    const contentLengthHeader = response.headers?.get?.("content-length");
    if (contentLengthHeader != null && /^\d+$/.test(contentLengthHeader.trim())) {
      const declaredSize = Number(contentLengthHeader.trim());
      if (declaredSize > wheel.size) {
        await cancelBody(response.body);
        throw new NonRetryableError(
          `Content-Length ${declaredSize} exceeds expected size ${wheel.size} for ${wheel.filename}`,
        );
      }
    }

    tmpPath = join(outDir, `.tmp-${wheel.filename}-${process.pid}-${randomBytes(6).toString("hex")}`);
    fd = openSync(
      tmpPath,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW || 0),
      0o644,
    );

    const hash = createHash("sha256");
    let totalBytes = 0;

    if (response.body && typeof response.body.getReader === "function") {
      const reader = response.body.getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value || value.byteLength === 0) continue;
          const chunk = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
          totalBytes += chunk.length;
          if (totalBytes > wheel.size) {
            await reader.cancel().catch(() => {});
            controller.abort();
            throw new NonRetryableError(
              `Downloaded stream exceeded expected size ${wheel.size} for ${wheel.filename}`,
            );
          }
          hash.update(chunk);
          writeAllSync(fd, chunk);
        }
      } finally {
        reader.releaseLock();
      }
    } else if (response.body && Symbol.asyncIterator in response.body) {
      for await (const rawChunk of response.body) {
        const chunk = rawChunk instanceof Uint8Array
          ? Buffer.from(rawChunk.buffer, rawChunk.byteOffset, rawChunk.byteLength)
          : Buffer.from(rawChunk);
        if (chunk.length === 0) continue;
        totalBytes += chunk.length;
        if (totalBytes > wheel.size) {
          await cancelBody(response.body);
          controller.abort();
          throw new NonRetryableError(
            `Downloaded stream exceeded expected size ${wheel.size} for ${wheel.filename}`,
          );
        }
        hash.update(chunk);
        writeAllSync(fd, chunk);
      }
    }

    closeSync(fd);
    fd = null;

    if (totalBytes !== wheel.size) {
      throw new NonRetryableError(
        `Wheel size mismatch for ${wheel.filename}: expected ${wheel.size} bytes, got ${totalBytes}`,
      );
    }

    const digest = hash.digest("hex");
    if (digest !== wheel.sha256) {
      throw new NonRetryableError(
        `Wheel sha256 mismatch for ${wheel.filename}: expected ${wheel.sha256}, got ${digest}`,
      );
    }

    const existingDest = lstatOrNull(destPath);
    if (existingDest && (existingDest.isSymbolicLink() || !existingDest.isFile())) {
      throw new NonRetryableError(`Refusing to overwrite symlink or non-regular file: ${destPath}`);
    }

    renameSync(tmpPath, destPath);
    renamed = true;

    return {
      id: wheel.id,
      version: wheel.version,
      filename: wheel.filename,
      path: destPath,
      size: totalBytes,
      sha256: digest,
      status: "downloaded",
    };
  } catch (error) {
    if (timedOut && !(error instanceof NonRetryableError)) {
      throw new Error(`Timed out after ${timeoutMs}ms while fetching ${wheel.url}`);
    }
    throw error;
  } finally {
    clearTimeout(timer);
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        // ignore close failure
      }
    }
    if (!renamed && tmpPath) {
      try {
        rmSync(tmpPath, { force: true });
      } catch {
        // ignore cleanup failure
      }
    }
  }
}

async function defaultSleep(ms) {
  await new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}

export async function fetchPinnedPluginWheels({
  manifestPath = DEFAULT_MANIFEST_PATH,
  manifest,
  outDir,
  fetchImpl = globalThis.fetch,
  retryDelaysMs = DEFAULT_RETRY_DELAYS_MS,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  sleepImpl = defaultSleep,
  logger = console,
} = {}) {
  if (!outDir) {
    throw new Error("--out <dir> is required");
  }
  if (typeof fetchImpl !== "function") {
    throw new Error("fetch implementation is unavailable");
  }
  const pinned = manifest ? validatePinnedManifest(manifest) : loadPinnedManifest(manifestPath);
  const resolvedOutDir = resolve(outDir);
  ensureSafeOutputDir(resolvedOutDir);

  const expectedFilenames = new Set(pinned.wheels.map((w) => w.filename.toLowerCase()));
  for (const entry of readdirSync(resolvedOutDir)) {
    if (entry.toLowerCase().endsWith(".whl") && !expectedFilenames.has(entry.toLowerCase())) {
      throw new NonRetryableError(
        `Found unexpected wheel file in output directory ${resolvedOutDir}: ${entry}`,
      );
    }
  }

  const results = [];
  for (const wheel of pinned.wheels) {
    const destPath = join(resolvedOutDir, wheel.filename);
    if (dirname(destPath) !== resolvedOutDir || basename(destPath) !== wheel.filename) {
      throw new NonRetryableError(`Wheel destination escapes output directory: ${wheel.filename}`);
    }

    const cached = verifyCachedWheel(destPath, wheel.size, wheel.sha256);
    if (cached.valid) {
      logger.log(`reused verified pinned wheel: ${wheel.filename} (${wheel.size} bytes, ${wheel.sha256})`);
      results.push({
        id: wheel.id,
        version: wheel.version,
        filename: wheel.filename,
        path: destPath,
        size: wheel.size,
        sha256: wheel.sha256,
        status: "cached",
      });
      continue;
    }

    if (cached.exists) {
      logger.warn(`removing unverified cached wheel ${wheel.filename} (${cached.reason}); re-downloading`);
      rmSync(destPath, { force: true });
    }

    let lastError = null;
    let downloaded = null;
    const maxAttempts = retryDelaysMs.length + 1;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        downloaded = await downloadWheelOnce(wheel, resolvedOutDir, destPath, { fetchImpl, timeoutMs });
        break;
      } catch (error) {
        lastError = error;
        if (error instanceof NonRetryableError || attempt >= maxAttempts) {
          throw error;
        }
        const delayMs = retryDelaysMs[attempt - 1];
        logger.warn(
          `pinned wheel download attempt ${attempt}/${maxAttempts} failed for ${wheel.filename}: ${error.message}; retrying in ${delayMs}ms`,
        );
        await sleepImpl(delayMs);
      }
    }

    if (!downloaded) {
      throw lastError ?? new Error(`Failed to fetch pinned wheel ${wheel.filename}`);
    }
    logger.log(`fetched verified pinned wheel: ${wheel.filename} (${downloaded.size} bytes, ${downloaded.sha256})`);
    results.push(downloaded);
  }

  return results;
}

export function computePluginTreeSha256(pluginDir) {
  assertRealDirectory(pluginDir, "staged plugin directory");
  const files = [];

  function walk(currentDir, prefix) {
    for (const entry of readdirSync(currentDir)) {
      const fullPath = join(currentDir, entry);
      const stat = lstatSync(fullPath);
      const rel = prefix ? `${prefix}/${entry}` : entry;
      if (stat.isSymbolicLink()) {
        throw new Error(`Symlink is forbidden inside staged plugin directory: ${fullPath}`);
      }
      if (stat.isDirectory()) {
        walk(fullPath, rel);
      } else if (stat.isFile()) {
        if (entry.toLowerCase() === MANAGED_STAMP) {
          throw new Error(`Unexpected managed plugin stamp in staged payload: ${fullPath}`);
        }
        files.push({ rel, fullPath });
      } else {
        throw new Error(`Unsupported file type inside staged plugin directory: ${fullPath}`);
      }
    }
  }

  walk(pluginDir, "");
  files.sort((a, b) => Buffer.compare(Buffer.from(a.rel, "utf8"), Buffer.from(b.rel, "utf8")));

  const treeHash = createHash("sha256");
  for (const file of files) {
    const data = readFileSync(file.fullPath);
    const fileDigest = createHash("sha256").update(data).digest();
    treeHash.update(Buffer.from(file.rel, "utf8"));
    treeHash.update(Buffer.from([0]));
    treeHash.update(fileDigest);
  }
  return treeHash.digest("hex");
}

export function verifyStagedPlugins({
  manifestPath = DEFAULT_MANIFEST_PATH,
  manifest,
  bundledPluginsDir,
} = {}) {
  if (!bundledPluginsDir) {
    throw new Error("--verify-staged <bundled-plugins-dir> is required");
  }
  const pinned = manifest ? validatePinnedManifest(manifest) : loadPinnedManifest(manifestPath);
  const resolvedBundledDir = resolve(bundledPluginsDir);
  assertRealDirectory(resolvedBundledDir, "bundled plugins directory");

  const stagedDir = join(resolvedBundledDir, "_staged_user_plugins");
  assertRealDirectory(stagedDir, "_staged_user_plugins directory");

  const payloadDir = join(stagedDir, "__payload__");
  assertRealDirectory(payloadDir, "_staged_user_plugins/__payload__ directory");

  const stagedManifestPath = join(stagedDir, "manifest.json");
  assertRealFile(stagedManifestPath, "_staged_user_plugins/manifest.json");

  const stagedManifest = JSON.parse(readFileSync(stagedManifestPath, "utf8"));
  if (!isPlainObject(stagedManifest)) {
    throw new Error("Staged plugin manifest must be a JSON object");
  }
  if (stagedManifest.schemaVersion !== 1) {
    throw new Error(`Unsupported staged plugin manifest schemaVersion: ${stagedManifest.schemaVersion}`);
  }
  if (!Array.isArray(stagedManifest.plugins) || stagedManifest.plugins.length === 0) {
    throw new Error("Staged plugin manifest must contain a non-empty plugins array");
  }

  const stagedById = new Map();
  for (const plugin of stagedManifest.plugins) {
    if (!isPlainObject(plugin)) {
      throw new Error("Staged plugin entry must be an object");
    }
    const id = assertNonEmptyTrimmedString(plugin.id, "staged plugin id");
    if (!PLUGIN_ID_RE.test(id)) {
      throw new Error(`Invalid staged plugin id: ${id}`);
    }
    if (stagedById.has(id)) {
      throw new Error(`Duplicate plugin id in staged manifest: ${id}`);
    }
    assertNonEmptyTrimmedString(plugin.version, `staged plugin ${id} version`);
    if (typeof plugin.sha256 !== "string" || !SHA256_RE.test(plugin.sha256)) {
      throw new Error(`Invalid or empty sha256 for staged plugin ${id}`);
    }
    const expectedSource = `__payload__/${id}`;
    if (plugin.source !== expectedSource) {
      throw new Error(`Invalid source for staged plugin ${id}: expected ${expectedSource}, got ${plugin.source}`);
    }
    const pluginDir = join(payloadDir, id);
    assertRealDirectory(pluginDir, `staged payload directory for ${id}`);
    assertRealFile(join(pluginDir, "__init__.py"), `__init__.py for staged plugin ${id}`);

    if (!isRealFile(join(pluginDir, "plugin.yaml")) && !isRealFile(join(pluginDir, "plugin.yml"))) {
      throw new Error(`Missing plugin.yaml/plugin.yml for staged plugin ${id}`);
    }

    const actualSha256 = computePluginTreeSha256(pluginDir);
    if (actualSha256 !== plugin.sha256) {
      throw new Error(
        `Staged plugin ${id} tree digest mismatch: manifest ${plugin.sha256} !== actual ${actualSha256}`,
      );
    }

    stagedById.set(id, plugin);
  }

  let expectedBootstrap = null;
  for (const wheel of pinned.wheels) {
    for (const expectedPluginId of wheel.expectedPlugins) {
      const stagedPlugin = stagedById.get(expectedPluginId);
      if (!stagedPlugin) {
        throw new Error(`Staged manifest is missing expected plugin ${expectedPluginId} from wheel ${wheel.id}`);
      }
      if (stagedPlugin.version !== wheel.version) {
        throw new Error(
          `Staged plugin ${expectedPluginId} version mismatch: expected ${wheel.version}, got ${stagedPlugin.version}`,
        );
      }
    }
    if (wheel.expectedBootstrap) {
      expectedBootstrap = wheel.expectedBootstrap;
    }
  }

  if (expectedBootstrap) {
    const actualBootstrap = stagedManifest.bootstrap;
    if (!isPlainObject(actualBootstrap)) {
      throw new Error("Staged manifest is missing expected bootstrap declaration");
    }
    if (actualBootstrap.module !== expectedBootstrap.module) {
      throw new Error(
        `Staged bootstrap module mismatch: expected ${expectedBootstrap.module}, got ${actualBootstrap.module}`,
      );
    }
    const expectedCallable = expectedBootstrap.callable ?? undefined;
    const actualCallable = actualBootstrap.callable ?? undefined;
    if (actualCallable !== expectedCallable) {
      throw new Error(
        `Staged bootstrap callable mismatch: expected ${expectedCallable}, got ${actualCallable}`,
      );
    }
    if (
      !Array.isArray(actualBootstrap.args) ||
      actualBootstrap.args.length !== expectedBootstrap.args.length ||
      actualBootstrap.args.some((arg, idx) => arg !== expectedBootstrap.args[idx])
    ) {
      throw new Error(
        `Staged bootstrap args mismatch: expected ${JSON.stringify(expectedBootstrap.args)}, got ${JSON.stringify(actualBootstrap.args)}`,
      );
    }

    const moduleBase = join(payloadDir, ...expectedBootstrap.module.split("."));
    const moduleFile = `${moduleBase}.py`;
    const packageEntry = join(moduleBase, expectedCallable ? "__init__.py" : "__main__.py");
    if (!isRealFile(moduleFile) && !isRealFile(packageEntry)) {
      throw new Error(`Missing bootstrap module file in staged payload for ${expectedBootstrap.module}`);
    }
  }

  return stagedManifest;
}

function usage() {
  console.log(`Usage: node scripts/fetch-pinned-plugin-wheels.mjs [options]

Downloads and verifies immutable pinned plugin wheels using exact byte-length
and SHA-256 checks (fail-closed), or verifies staged output under
<bundled-plugins-dir>/_staged_user_plugins.

Options:
  --manifest <path>            Pinned wheel manifest (default: scripts/pinned-plugin-wheels.json)
  --out <dir>                  Download and verify pinned wheels into <dir>
  --verify-staged <dir>        Verify <dir>/_staged_user_plugins against the pinned manifest
  -h, --help                   Show this help message
`);
}

export function parseCliArgs(argv) {
  const args = {
    manifestPath: DEFAULT_MANIFEST_PATH,
    outDir: null,
    verifyStagedDir: null,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--help" || token === "-h") {
      args.help = true;
    } else if (token === "--manifest") {
      const value = argv[++i];
      if (!value || value.startsWith("--")) throw new Error("--manifest requires a value");
      args.manifestPath = resolve(value);
    } else if (token === "--out") {
      const value = argv[++i];
      if (!value || value.startsWith("--")) throw new Error("--out requires a value");
      args.outDir = resolve(value);
    } else if (token === "--verify-staged") {
      const value = argv[++i];
      if (!value || value.startsWith("--")) throw new Error("--verify-staged requires a value");
      args.verifyStagedDir = resolve(value);
    } else {
      throw new Error(`Unknown argument: ${token}`);
    }
  }
  return args;
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2));
  if (args.help) {
    usage();
    return;
  }
  if (!args.outDir && !args.verifyStagedDir) {
    throw new Error("Specify --out <dir> and/or --verify-staged <bundled-plugins-dir>");
  }
  if (args.outDir) {
    await fetchPinnedPluginWheels({ manifestPath: args.manifestPath, outDir: args.outDir });
  }
  if (args.verifyStagedDir) {
    const staged = verifyStagedPlugins({
      manifestPath: args.manifestPath,
      bundledPluginsDir: args.verifyStagedDir,
    });
    const summary = staged.plugins.map((p) => `${p.id}@${p.version}`).join(", ");
    console.log(`verified staged plugins in ${args.verifyStagedDir}: ${summary}`);
  }
}

function isEntrypoint() {
  if (!process.argv[1]) return false;
  const selfPath = fileURLToPath(import.meta.url);
  const invokedPath = resolve(process.argv[1]);
  if (selfPath === invokedPath) return true;
  try {
    return realpathSync(selfPath) === realpathSync(invokedPath);
  } catch {
    return false;
  }
}

if (isEntrypoint()) {
  main().catch((error) => {
    console.error(`fetch-pinned-plugin-wheels failed: ${error?.message ?? error}`);
    process.exit(1);
  });
}
