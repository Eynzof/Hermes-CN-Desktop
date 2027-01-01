#!/usr/bin/env node
import { createHash, createPublicKey, verify } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveAppIdentity } from "./app-identity.mjs";

function usage() {
  console.log(`Usage: node scripts/stage-bundled-runtime.mjs [options]

Downloads a released Hermes-CN-Core runtime zip + signed manifest and stages
it under static/bundled-runtime/ so Tauri bundles it into the installer.

Options:
  --repo <owner/repo>      Runtime release repo (default: Eynzof/Hermes-CN-Core)
  --tag <tag|latest>      Runtime release tag, or latest (default: latest)
  --channel <name>        Manifest channel name (default: stable)
  --platform <name>       Runtime platform (default: win32)
  --arch <name>           Runtime arch (default: x64)
  --out <dir>             Output dir (default: static/bundled-runtime)
  --local-manifest <file> Signed local manifest (HERMES_RUNTIME_LOCAL_MANIFEST)
  --local-artifact <file> Matching local zip (HERMES_RUNTIME_LOCAL_ARTIFACT)
                          Uses the shell identity keys unless overridden by
                          HERMES_RUNTIME_UPDATE_PUBLIC_KEY_PEM or _FILE.
                          PEM overrides may contain multiple Ed25519 keys.
  --expand-artifact       Extract the zip into a runtime tree and do not stage the zip
  --keep-existing         Do not delete old staged runtime files first
`);
}

function argValue(flag, fallback) {
  const index = process.argv.indexOf(flag);
  if (index === -1) return fallback;
  const value = process.argv[index + 1];
  if (!value || value.startsWith("--")) {
    throw new Error(`${flag} requires a value`);
  }
  return value;
}

function hasFlag(flag) {
  return process.argv.includes(flag);
}

if (hasFlag("--help") || hasFlag("-h")) {
  usage();
  process.exit(0);
}

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repo = argValue("--repo", process.env.HERMES_RUNTIME_REPO ?? "Eynzof/Hermes-CN-Core");
const tag = argValue("--tag", process.env.HERMES_RUNTIME_TAG ?? "latest");
const channel = argValue("--channel", process.env.HERMES_RUNTIME_CHANNEL ?? "stable");
const platform = argValue("--platform", process.env.HERMES_RUNTIME_PLATFORM ?? "win32");
const arch = argValue("--arch", process.env.HERMES_RUNTIME_ARCH ?? "x64");
const outDir = resolve(repoRoot, argValue("--out", "static/bundled-runtime"));
const expandArtifact = hasFlag("--expand-artifact");
const keepExisting = hasFlag("--keep-existing");

const localManifest = argValue("--local-manifest", process.env.HERMES_RUNTIME_LOCAL_MANIFEST);
const localArtifact = argValue("--local-artifact", process.env.HERMES_RUNTIME_LOCAL_ARTIFACT);
if (Boolean(localManifest) !== Boolean(localArtifact)) {
  throw new Error("local staging requires both a manifest and an artifact");
}

const runtimeName = `hermes-agent-cn-runtime-${platform}-${arch}`;
const manifestName = `${channel}-${platform}-${arch}.json`;
// The bundled loader has a fixed filename, independent of the signed update
// channel. Preserve the manifest bytes so canary signatures remain valid.
const bundledManifestName = `stable-${platform}-${arch}.json`;
const zipName = `${runtimeName}.zip`;
const baseUrl = tag === "latest"
  ? `https://github.com/${repo}/releases/latest/download`
  : `https://github.com/${repo}/releases/download/${encodeURIComponent(tag)}`;

async function sleep(ms) {
  await new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}

function downloadWithCurl(url, timeoutMs) {
  const tmpDownloadDir = mkdtempSync(join(tmpdir(), "hermes-runtime-download-"));
  const tmpDownloadPath = join(tmpDownloadDir, "download");
  try {
    const result = spawnSync("curl", [
      "-L",
      "--fail",
      "--connect-timeout",
      "15",
      "--max-time",
      String(Math.ceil(timeoutMs / 1000)),
      "-H",
      "User-Agent: hermes-agent-cn-desktop-runtime-stager",
      "-o",
      tmpDownloadPath,
      url,
    ], {
      encoding: "utf8",
    });
    if (result.status !== 0) {
      throw new Error(`curl failed with exit code ${result.status}: ${result.stderr || result.stdout}`);
    }
    return readFileSync(tmpDownloadPath);
  } finally {
    rmSync(tmpDownloadDir, { recursive: true, force: true });
  }
}

async function download(url, timeoutMs, attempts = 3) {
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    console.log(`download: ${url}${attempt > 1 ? ` (attempt ${attempt}/${attempts})` : ""}`);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    let response;
    try {
      response = await fetch(url, {
        headers: {
          "User-Agent": "hermes-agent-cn-desktop-runtime-stager",
        },
        signal: controller.signal,
      });
      if (!response.ok) {
        throw new Error(`${url} -> HTTP ${response.status}`);
      }
      return Buffer.from(await response.arrayBuffer());
    } catch (error) {
      if (error?.name === "AbortError") {
        lastError = new Error(`${url} -> timed out after ${Math.round(timeoutMs / 1000)}s`);
      } else {
        lastError = error;
      }
    } finally {
      clearTimeout(timeout);
    }
    if (attempt < attempts) {
      await sleep(1000 * attempt);
    }
  }
  console.warn(`fetch failed after ${attempts} attempt(s), falling back to curl: ${lastError?.message ?? lastError}`);
  return downloadWithCurl(url, timeoutMs);
}

function sha256(data) {
  return createHash("sha256").update(data).digest("hex");
}

function cleanOutputDir() {
  mkdirSync(outDir, { recursive: true });
  if (keepExisting) return;
  for (const name of readdirSync(outDir)) {
    if (name === ".gitkeep") continue;
    rmSync(join(outDir, name), { recursive: true, force: true });
  }
}

function expandRuntimeZip(zipBytes) {
  const tmpZipPath = join(outDir, `.${zipName}.download`);
  const expandedRuntimeDir = join(outDir, runtimeName);
  rmSync(expandedRuntimeDir, { recursive: true, force: true });
  writeFileSync(tmpZipPath, zipBytes);
  try {
    const result = spawnSync("unzip", ["-q", tmpZipPath, "-d", outDir], {
      cwd: repoRoot,
      encoding: "utf8",
    });
    if (result.status !== 0) {
      throw new Error(
        `unzip failed with exit code ${result.status}: ${result.stderr || result.stdout}`,
      );
    }
  } finally {
    rmSync(tmpZipPath, { force: true });
  }
  if (!existsSync(expandedRuntimeDir)) {
    throw new Error(`expanded runtime root was not created: ${expandedRuntimeDir}`);
  }
  return expandedRuntimeDir;
}

function localRuntimeKeys() {
  const direct = process.env.HERMES_RUNTIME_UPDATE_PUBLIC_KEY_PEM;
  const file = process.env.HERMES_RUNTIME_UPDATE_PUBLIC_KEY_FILE;
  let pem;
  if (direct !== undefined) {
    pem = direct;
  } else if (file !== undefined) {
    pem = readFileSync(file, "utf8");
  } else {
    const app = resolveAppIdentity();
    pem = [app.runtime_public_key_pem, app.runtime_legacy_public_key_pem].join("\n");
  }
  // createPublicKey alone reads just the first block and accepts private keys.
  const blocks = pem.replaceAll("\\n", "\n").replaceAll("\r\n", "\n").trim().split(/(?=-----BEGIN PUBLIC KEY-----)/);
  return blocks.map((block) => {
    const text = block.trim();
    if (!/^-----BEGIN PUBLIC KEY-----\n[A-Za-z0-9+/=\n]+\n-----END PUBLIC KEY-----$/.test(text)) {
      throw new Error("invalid local runtime public key PEM");
    }
    const key = createPublicKey(text);
    if (key.asymmetricKeyType !== "ed25519") throw new Error("expected Ed25519 runtime public key");
    return key;
  });
}

// Match the schema-v2 payload in Core's sign_runtime_manifest.py and the
// desktop runtime verifier. The installed app verifies these same bytes again.
function verifyLocalManifest(manifest) {
  const keys = localRuntimeKeys();
  const fields = [
    "schemaVersion", "channel", "runtimeVersion", "kernelVersion", "runtimeFlavor",
    "runtimeRevision", "platform", "arch", "artifactUrl", "sha256", "sourceRepo", "sourceCommit",
  ];
  const payload = Buffer.from(fields.map((name) => manifest[name]).join("\n"));
  const signature = Buffer.from(manifest.signature, "base64");
  if (signature.toString("base64") !== manifest.signature
      || !keys.some((key) => verify(null, payload, key, signature))) {
    throw new Error("invalid local runtime signature");
  }
  if (manifest.sourceRepo !== repo || (tag !== "latest" && tag !== `runtime-v${manifest.runtimeVersion}`)) {
    throw new Error("local runtime manifest does not match the requested repository or tag");
  }
}

const manifestBytes = localManifest ? readFileSync(localManifest) : await download(`${baseUrl}/${manifestName}`, 120_000);
const manifest = JSON.parse(manifestBytes.toString("utf8"));

if (manifest.schemaVersion !== 2) {
  throw new Error(`unexpected schemaVersion ${manifest.schemaVersion}`);
}
if (manifest.platform !== platform || manifest.arch !== arch) {
  throw new Error(`manifest is for ${manifest.platform}-${manifest.arch}, expected ${platform}-${arch}`);
}
if (manifest.channel !== channel) {
  throw new Error(`manifest channel is ${manifest.channel}, expected ${channel}`);
}

if (localManifest) verifyLocalManifest(manifest);
const zipBytes = localArtifact ? readFileSync(localArtifact) : await download(`${baseUrl}/${zipName}`, 15 * 60_000);
const actualSha = sha256(zipBytes);
if (actualSha !== String(manifest.sha256).toLowerCase()) {
  throw new Error(`sha256 mismatch for ${zipName}: expected ${manifest.sha256}, got ${actualSha}`);
}

cleanOutputDir();
writeFileSync(join(outDir, bundledManifestName), manifestBytes);
const artifactPath = expandArtifact
  ? expandRuntimeZip(zipBytes)
  : join(outDir, zipName);
if (!expandArtifact) {
  writeFileSync(artifactPath, zipBytes);
}
writeFileSync(join(outDir, "README.generated.txt"), [
  "Generated by scripts/stage-bundled-runtime.mjs.",
  `repo=${repo}`,
  `tag=${tag}`,
  `stagingMode=${expandArtifact ? "expanded" : "zip"}`,
  `macosFrameworkLayout=${expandArtifact && platform === "darwin" ? "signed-native" : "native"}`,
  `runtimeVersion=${manifest.runtimeVersion}`,
  `kernelVersion=${manifest.kernelVersion}`,
  `runtimeFlavor=${manifest.runtimeFlavor}`,
  `runtimeRevision=${manifest.runtimeRevision}`,
  `manifestChannel=${manifest.channel}`,
  `sourceRepo=${manifest.sourceRepo}`,
  `sourceCommit=${manifest.sourceCommit}`,
  `sha256=${manifest.sha256}`,
  "",
].join("\n"));

console.log(`staged bundled runtime ${manifest.runtimeVersion} at ${outDir}`);
console.log(`artifact: ${artifactPath}`);
console.log(`manifest: ${join(outDir, bundledManifestName)}`);
