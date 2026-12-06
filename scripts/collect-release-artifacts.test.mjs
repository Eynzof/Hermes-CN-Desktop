import test from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { safeReleaseAssetName } from "./release-artifact-name.mjs";

const collector = fileURLToPath(new URL("./collect-release-artifacts.mjs", import.meta.url));
const finalizer = fileURLToPath(new URL("./finalize-release-record.mjs", import.meta.url));

test("normalises Tauri product names into one safe GitHub path segment", () => {
  assert.equal(
    safeReleaseAssetName("Hermes Agent CN Desktop_0.8.1_x64-setup.exe"),
    "Hermes_Agent_CN_Desktop_0.8.1_x64-setup.exe",
  );
});

test("rejects a name that has no safe asset characters", () => {
  assert.throws(() => safeReleaseAssetName("热更新"), /无法安全规范化/);
});

test("normalises URL-reserved build metadata instead of requiring percent encoding", () => {
  assert.equal(safeReleaseAssetName("Hermes_0.8.1+build.zip"), "Hermes_0.8.1_build.zip");
});

test("collects the signed NSIS executable as the Windows updater asset", () => {
  const root = mkdtempSync(path.join(tmpdir(), "hermes-collect-release-"));
  try {
    const bundle = path.join(root, "target", "x86_64-pc-windows-msvc", "release", "bundle", "nsis");
    const runtime = path.join(root, "static", "bundled-runtime");
    mkdirSync(bundle, { recursive: true });
    mkdirSync(runtime, { recursive: true });
    writeFileSync(path.join(root, "package.json"), JSON.stringify({ version: "0.8.1-prototype.1" }));
    writeFileSync(path.join(bundle, "Hermes Agent CN Desktop_0.8.1_x64-setup.exe"), "signed-nsis");
    writeFileSync(path.join(bundle, "Hermes Agent CN Desktop_0.8.1_x64-setup.exe.sig"), "tauri-signature");
    writeFileSync(path.join(runtime, "stable-win32-x64.json"), JSON.stringify({
      schemaVersion: 2,
      sourceCommit: "core-sha",
      kernelVersion: "0.20.0",
      runtimeVersion: "0.20.0-cn.9",
      runtimeRevision: 9,
    }));

    const result = spawnSync(process.execPath, [
      collector,
      "--platform", "win32",
      "--arch", "x64",
      "--target", "x86_64-pc-windows-msvc",
      "--runtime-tag", "runtime-v0.20.0-cn.9",
      "--desktop-sha", "desktop-sha",
      "--output", "release-assets",
    ], { cwd: root, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);

    const fragment = JSON.parse(readFileSync(
      path.join(root, "release-assets", "release-fragment-win32-x64.json"),
      "utf8",
    ));
    assert.equal(fragment.assets[0].fileName, "Hermes_Agent_CN_Desktop_0.8.1_x64-setup.exe");
    assert.equal(fragment.assets[0].signatureFile, "Hermes_Agent_CN_Desktop_0.8.1_x64-setup.exe.sig");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("collects separate signed AppImage and Debian updater bytes", () => {
  const root = mkdtempSync(path.join(tmpdir(), "hermes-collect-release-linux-"));
  try {
    const target = "x86_64-unknown-linux-gnu";
    const bundle = path.join(root, "target", target, "release", "bundle", "appimage");
    const runtime = path.join(root, "static", "bundled-runtime");
    const output = path.join(root, "release-assets");
    const fileName = "Hermes Agent CN Desktop_0.9.0_amd64.AppImage";
    const debName = "Hermes Agent CN Desktop_0.9.0_amd64.deb";
    mkdirSync(bundle, { recursive: true });
    mkdirSync(runtime, { recursive: true });
    writeFileSync(path.join(root, "package.json"), JSON.stringify({ version: "0.9.0" }));
    writeFileSync(path.join(bundle, fileName), "final-appimage-bytes");
    writeFileSync(path.join(bundle, `${fileName}.sig`), "tauri-appimage-signature");
    writeFileSync(path.join(bundle, debName), "final-deb-bytes");
    writeFileSync(path.join(bundle, `${debName}.sig`), "tauri-deb-signature");
    writeFileSync(path.join(runtime, "stable-linux-x64.json"), JSON.stringify({
      schemaVersion: 2,
      sourceCommit: "core-sha",
      kernelVersion: "0.21.0",
      runtimeVersion: "0.21.0-cn.15",
      runtimeRevision: 15,
    }));
    const args = [collector, "--platform", "linux", "--arch", "x64", "--target", target,
      "--runtime-tag", "runtime-v0.21.0-cn.15", "--desktop-sha", "desktop-sha", "--output", output];
    const result = spawnSync(process.execPath, args, { cwd: root, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    const fragment = JSON.parse(readFileSync(path.join(output, "release-fragment-linux-x64.json"), "utf8"));
    assert.equal(fragment.assets.length, 2);
    const asset = fragment.assets[0];
    assert.equal(asset.target, "linux");
    assert.equal(asset.releaseId, "desktop-0.9.0-linux-x86_64");
    assert.equal(asset.bundleType, "appimage");
    assert.equal(asset.fileName, "Hermes_Agent_CN_Desktop_0.9.0_amd64.AppImage");
    assert.equal(asset.signatureFile, `${asset.fileName}.sig`);
    assert.equal(readFileSync(path.join(output, asset.fileName), "utf8"), "final-appimage-bytes");
    assert.equal(readFileSync(path.join(output, asset.signatureFile), "utf8"), "tauri-appimage-signature");
    const deb = fragment.assets[1];
    assert.equal(deb.target, "linux-deb");
    assert.equal(deb.releaseId, "desktop-0.9.0-linux-deb-x86_64");
    assert.equal(deb.bundleType, "deb");
    assert.equal(deb.fileName, "Hermes_Agent_CN_Desktop_0.9.0_amd64.deb");
    assert.equal(readFileSync(path.join(output, deb.fileName), "utf8"), "final-deb-bytes");
    assert.equal(readFileSync(path.join(output, deb.signatureFile), "utf8"), "tauri-deb-signature");

    for (const name of [fileName, debName]) {
      rmSync(output, { recursive: true });
      const signaturePath = path.join(bundle, `${name}.sig`);
      const signature = readFileSync(signaturePath);
      rmSync(signaturePath);
      const unsigned = spawnSync(process.execPath, args, { cwd: root, encoding: "utf8" });
      assert.notEqual(unsigned.status, 0);
      assert.match(unsigned.stderr, /缺少 linux\/x64 (appimage|deb) updater 包或 \.sig/);
      writeFileSync(signaturePath, signature);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("keeps both signed Mac architectures distinct when merging all four release platforms", () => {
  const root = mkdtempSync(path.join(tmpdir(), "hermes-collect-release-matrix-"));
  try {
    const merged = path.join(root, "merged");
    const macAssets = [];
    for (const [platform, arch, target, updater] of [
      ["darwin", "arm64", "aarch64-apple-darwin", "Hermes Agent CN Desktop.app.tar.gz"],
      ["darwin", "x64", "x86_64-apple-darwin", "Hermes Agent CN Desktop.app.tar.gz"],
      ["win32", "x64", "x86_64-pc-windows-msvc", "Hermes_0.9.0_x64-setup.exe"],
      ["linux", "x64", "x86_64-unknown-linux-gnu", "Hermes_0.9.0_amd64.AppImage"],
    ]) {
      const cwd = path.join(root, `${platform}-${arch}`);
      const bundle = path.join(cwd, "target", target, "release", "bundle");
      const runtime = path.join(cwd, "static", "bundled-runtime");
      mkdirSync(bundle, { recursive: true });
      mkdirSync(runtime, { recursive: true });
      writeFileSync(path.join(cwd, "package.json"), JSON.stringify({ version: "0.9.0" }));
      writeFileSync(path.join(runtime, `stable-${platform}-${arch}.json`), JSON.stringify({
        schemaVersion: 2, sourceCommit: "core-sha", kernelVersion: "0.21.0",
        runtimeVersion: "0.21.0-cn.15", runtimeRevision: 15,
      }));
      const payload = `final-${platform}-${arch}-bytes`;
      const signature = `signed-${platform}-${arch}-bytes`;
      writeFileSync(path.join(bundle, updater), payload);
      writeFileSync(path.join(bundle, `${updater}.sig`), signature);
      if (platform === "linux") {
        writeFileSync(path.join(bundle, "Hermes_0.9.0_amd64.deb"), "final-deb-bytes");
        writeFileSync(path.join(bundle, "Hermes_0.9.0_amd64.deb.sig"), "tauri-deb-signature");
      }
      const result = spawnSync(process.execPath, [collector,
        "--platform", platform, "--arch", arch, "--target", target,
        "--runtime-tag", "runtime-v0.21.0-cn.15", "--desktop-sha", "desktop-sha",
      ], { cwd, encoding: "utf8" });
      assert.equal(result.status, 0, result.stderr);
      const output = path.join(cwd, "release-assets");
      const fragment = JSON.parse(readFileSync(path.join(output, `release-fragment-${platform}-${arch}.json`), "utf8"));
      const asset = fragment.assets[0];
      if (platform === "darwin") {
        assert.equal(asset.fileName, `Hermes_Agent_CN_Desktop_0.9.0_${arch}.app.tar.gz`);
        assert.equal(asset.signatureFile, `${asset.fileName}.sig`);
        macAssets.push(asset);
      }
      assert.equal(readFileSync(path.join(output, asset.fileName), "utf8"), payload);
      assert.equal(readFileSync(path.join(output, asset.signatureFile), "utf8"), signature);
      cpSync(output, merged, { recursive: true });
    }
    assert.notEqual(macAssets[0].fileName, macAssets[1].fileName);
    const finalized = spawnSync(process.execPath, [finalizer, merged], { encoding: "utf8" });
    assert.equal(finalized.status, 0, finalized.stderr);
    const record = JSON.parse(readFileSync(path.join(merged, "release-record.json"), "utf8"));
    assert.equal(record.assets.length, 5);
    assert.equal(new Set(record.assets.map((asset) => asset.fileName)).size, 5);
    assert.ok(record.assets.some((asset) => asset.target === "linux-deb" && asset.bundleType === "deb"));
    for (const arch of ["arm64", "x64"]) {
      assert.equal(readFileSync(path.join(merged, `Hermes_Agent_CN_Desktop_0.9.0_${arch}.app.tar.gz`), "utf8"), `final-darwin-${arch}-bytes`);
    }

    const linuxFragmentPath = path.join(merged, "release-fragment-linux-x64.json");
    const linuxFragment = readFileSync(linuxFragmentPath, "utf8");
    const missingDeb = JSON.parse(linuxFragment);
    missingDeb.assets = missingDeb.assets.filter((asset) => asset.target !== "linux-deb");
    writeFileSync(linuxFragmentPath, JSON.stringify(missingDeb));
    const incomplete = spawnSync(process.execPath, [finalizer, merged], { encoding: "utf8" });
    assert.notEqual(incomplete.status, 0);
    assert.match(incomplete.stderr, /release record 缺少 linux-deb\/x86_64/);
    writeFileSync(linuxFragmentPath, linuxFragment);

    const fragmentPath = path.join(merged, "release-fragment-darwin-x64.json");
    const duplicate = JSON.parse(readFileSync(fragmentPath, "utf8"));
    duplicate.assets[0].fileName = macAssets[0].fileName;
    duplicate.assets[0].signatureFile = macAssets[0].signatureFile;
    writeFileSync(fragmentPath, JSON.stringify(duplicate));
    const rejected = spawnSync(process.execPath, [finalizer, merged], { encoding: "utf8" });
    assert.notEqual(rejected.status, 0);
    assert.match(rejected.stderr, /release asset 文件名重复/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("adds a Windows arm64 shell that may embed the x64 runtime, required only when requested", () => {
  const root = mkdtempSync(path.join(tmpdir(), "hermes-collect-release-winarm64-"));
  try {
    const merged = path.join(root, "merged");
    const builds = [
      ["darwin", "arm64", "arm64", "aarch64-apple-darwin", "Hermes Agent CN Desktop.app.tar.gz"],
      ["darwin", "x64", "x64", "x86_64-apple-darwin", "Hermes Agent CN Desktop.app.tar.gz"],
      ["win32", "x64", "x64", "x86_64-pc-windows-msvc", "Hermes_0.9.0_x64-setup.exe"],
      ["linux", "x64", "x64", "x86_64-unknown-linux-gnu", "Hermes_0.9.0_amd64.AppImage"],
      ["win32", "arm64", "x64", "aarch64-pc-windows-msvc", "Hermes_0.9.0_arm64-setup.exe"],
    ];
    for (const [platform, arch, runtimeArch, target, updater] of builds) {
      const cwd = path.join(root, `${platform}-${arch}`);
      const bundle = path.join(cwd, "target", target, "release", "bundle");
      const runtime = path.join(cwd, "static", "bundled-runtime");
      mkdirSync(bundle, { recursive: true });
      mkdirSync(runtime, { recursive: true });
      writeFileSync(path.join(cwd, "package.json"), JSON.stringify({ version: "0.9.0" }));
      writeFileSync(path.join(runtime, `stable-${platform}-${runtimeArch}.json`), JSON.stringify({
        schemaVersion: 2, sourceCommit: "core-sha", kernelVersion: "0.21.0",
        runtimeVersion: "0.21.0-cn.15", runtimeRevision: 15,
      }));
      writeFileSync(path.join(bundle, updater), `final-${platform}-${arch}`);
      writeFileSync(path.join(bundle, `${updater}.sig`), `signed-${platform}-${arch}`);
      if (platform === "linux") {
        writeFileSync(path.join(bundle, "Hermes_0.9.0_amd64.deb"), "final-deb-bytes");
        writeFileSync(path.join(bundle, "Hermes_0.9.0_amd64.deb.sig"), "tauri-deb-signature");
      }
      const result = spawnSync(process.execPath, [collector,
        "--platform", platform, "--arch", arch, "--runtime-arch", runtimeArch, "--target", target,
        "--runtime-tag", "runtime-v0.21.0-cn.15", "--desktop-sha", "desktop-sha",
      ], { cwd, encoding: "utf8" });
      assert.equal(result.status, 0, result.stderr);
      cpSync(path.join(cwd, "release-assets"), merged, { recursive: true });
    }
    const arm = JSON.parse(readFileSync(path.join(merged, "release-fragment-win32-arm64.json"), "utf8"));
    assert.equal(arm.assets[0].target, "windows");
    assert.equal(arm.assets[0].arch, "aarch64");
    assert.equal(arm.assets[0].releaseId, "desktop-0.9.0-windows-aarch64");
    assert.equal(arm.assets[0].fileName, "Hermes_0.9.0_arm64-setup.exe");

    const undeclared = spawnSync(process.execPath, [finalizer, merged], { encoding: "utf8" });
    assert.notEqual(undeclared.status, 0);
    assert.match(undeclared.stderr, /必须有 4 个平台 release fragment，实际 5/);

    const env = { ...process.env, HERMES_RELEASE_EXTRA_TARGETS: "windows/aarch64" };
    const finalized = spawnSync(process.execPath, [finalizer, merged], { encoding: "utf8", env });
    assert.equal(finalized.status, 0, finalized.stderr);
    const record = JSON.parse(readFileSync(path.join(merged, "release-record.json"), "utf8"));
    assert.equal(record.assets.length, 6);
    assert.ok(record.assets.some((asset) => asset.target === "windows" && asset.arch === "aarch64"));

    rmSync(path.join(merged, "release-fragment-win32-arm64.json"));
    const missing = spawnSync(process.execPath, [finalizer, merged], { encoding: "utf8", env });
    assert.notEqual(missing.status, 0);
    assert.match(missing.stderr, /必须有 5 个平台 release fragment，实际 4/);

    const bogus = spawnSync(process.execPath, [finalizer, merged], {
      encoding: "utf8", env: { ...process.env, HERMES_RELEASE_EXTRA_TARGETS: "linux/aarch64" },
    });
    assert.notEqual(bogus.status, 0);
    assert.match(bogus.stderr, /不支持的额外 release 平台/);

    const mac = path.join(root, "darwin-arm64");
    const mismatch = spawnSync(process.execPath, [collector,
      "--platform", "darwin", "--arch", "arm64", "--runtime-arch", "x64", "--target", "aarch64-apple-darwin",
      "--runtime-tag", "runtime-v0.21.0-cn.15", "--desktop-sha", "desktop-sha",
    ], { cwd: mac, encoding: "utf8" });
    assert.notEqual(mismatch.status, 0);
    assert.match(mismatch.stderr, /不支持 darwin\/arm64 内置 x64 runtime/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
