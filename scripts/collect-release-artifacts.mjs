#!/usr/bin/env node

import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { safeReleaseAssetName } from "./release-artifact-name.mjs";

function option(name) {
  const index = process.argv.indexOf(`--${name}`);
  if (index < 0 || !process.argv[index + 1]) throw new Error(`缺少 --${name}`);
  return process.argv[index + 1];
}

function filesUnder(root) {
  if (!statSync(root).isDirectory()) return [root];
  return readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) return entry.name.endsWith(".app") ? [] : filesUnder(full);
    return entry.isFile() ? [full] : [];
  });
}

const platform = option("platform");
const arch = option("arch");
const target = option("target");
const runtimeTag = option("runtime-tag");
const desktopSha = option("desktop-sha");
const outputIndex = process.argv.indexOf("--output");
const output = path.resolve(outputIndex >= 0 && process.argv[outputIndex + 1]
  ? process.argv[outputIndex + 1]
  : "release-assets");
const desktopPackage = JSON.parse(readFileSync("package.json", "utf8"));
const runtimeManifest = JSON.parse(
  readFileSync(`static/bundled-runtime/stable-${platform}-${arch}.json`, "utf8"),
);

const suffixes = {
  // Tauri v2 signs and distributes the final NSIS executable itself.
  win32: [".exe", ".exe.sig"],
  darwin: [".dmg", ".app.tar.gz", ".app.tar.gz.sig"],
  // Tauri selects the installer by the running Linux bundle type.
  linux: [".deb", ".deb.sig", ".AppImage", ".AppImage.sig"],
}[platform];
if (!suffixes) throw new Error(`不支持 release platform：${platform}`);

const bundleRoot = path.resolve("target", target, "release", "bundle");
const portableRoot = path.resolve("target", "portable");
// Portable builds emit one top-level ZIP. The unpacked Windows staging
// directory also contains the runtime ZIP, which is not a desktop installer.
const portable = existsSync(portableRoot)
  ? readdirSync(portableRoot, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".zip"))
    .map((entry) => path.join(portableRoot, entry.name))
  : [];
const bundled = filesUnder(bundleRoot);
const releaseSuffixes = [...suffixes, ".zip"];
const candidates = [];
for (const suffix of releaseSuffixes) {
  const matches = suffix === ".zip" ? portable : bundled.filter((file) => file.endsWith(suffix));
  if (matches.length > 1) {
    throw new Error(`发现多个 ${suffix} 发布文件，请清理旧构建产物：${matches.join(", ")}`);
  }
  candidates.push(...matches);
}

const sources = new Map();
for (const source of candidates) {
  const sourceName = path.basename(source);
  // Tauri uses <product>_<version>_<arch>... except for the unversioned
  // <product>.app.tar.gz / .sig pair, which we label for each Mac architecture.
  const macArchive = platform === "darwin" && /\.app\.tar\.gz(\.sig)?$/.test(sourceName);
  const unversioned = macArchive && !/\d+\.\d+\.\d+/.test(sourceName);
  const version = sourceName.split("_").at(-2);
  if (!unversioned && (!version || version !== desktopPackage.version)) {
    throw new Error(`发布文件版本不匹配，期望 ${desktopPackage.version}，请检查：${source}`);
  }
  const releaseName = unversioned
    ? sourceName.replace(/\.app\.tar\.gz(\.sig)?$/, `_${desktopPackage.version}_${arch}.app.tar.gz$1`)
    : sourceName;
  const fileName = safeReleaseAssetName(releaseName);
  if (sources.has(fileName)) throw new Error(`release asset 规范化后重名：${fileName}`);
  if (statSync(source).size <= 0) throw new Error(`release asset 为空：${source}`);
  sources.set(fileName, source);
}

const updaterFormats = {
  win32: [{ suffix: ".exe", target: "windows", bundleType: "nsis" }],
  darwin: [{ suffix: ".app.tar.gz", target: "darwin", bundleType: "app" }],
  linux: [
    { suffix: ".AppImage", target: "linux", bundleType: "appimage" },
    { suffix: ".deb", target: "linux-deb", bundleType: "deb" },
  ],
}[platform];
const updaterArch = arch === "arm64" ? "aarch64" : "x86_64";
const collectedNames = [...sources.keys()];
const assets = updaterFormats.map(({ suffix, target: updaterTarget, bundleType }) => {
  const updater = collectedNames.find((name) => name.endsWith(suffix));
  if (!updater || !sources.has(`${updater}.sig`)) {
    throw new Error(`缺少 ${platform}/${arch} ${bundleType} updater 包或 .sig`);
  }
  return {
    releaseId: `desktop-${desktopPackage.version}-${updaterTarget}-${updaterArch}`,
    target: updaterTarget,
    arch: updaterArch,
    bundleType,
    fileName: updater,
    signatureFile: `${updater}.sig`,
  };
});
// Never let a signature or package left in the output satisfy this run.
mkdirSync(output, { recursive: true });
for (const name of readdirSync(output)) {
  if (!sources.has(name) && releaseSuffixes.some((suffix) => name.endsWith(suffix))) {
    throw new Error(`发布目录中有旧构建产物，请清理：${path.join(output, name)}`);
  }
}
for (const [name, source] of sources) cpSync(source, path.join(output, name));

const fragment = {
  schemaVersion: 1,
  desktopVersion: desktopPackage.version,
  desktopSha,
  coreSha: runtimeManifest.sourceCommit,
  githubReleaseTag: `v${desktopPackage.version}`,
  bundledRuntimeTag: runtimeTag,
  bundledCoreVersion: runtimeManifest.kernelVersion,
  bundledRuntimeVersion: runtimeManifest.runtimeVersion,
  runtimeRevision: runtimeManifest.runtimeRevision,
  runtimeManifestSchemaVersion: runtimeManifest.schemaVersion,
  assets,
};
writeFileSync(
  path.join(output, `release-fragment-${platform}-${arch}.json`),
  `${JSON.stringify(fragment, null, 2)}\n`,
);
