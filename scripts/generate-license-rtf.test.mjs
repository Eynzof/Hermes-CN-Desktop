import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { validateLegalAssets } from "./generate-license-rtf.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

test("repository legal/*.txt files are clean UTF-8 without NUL bytes and bundled in tauri.conf.json", () => {
  const result = validateLegalAssets(repoRoot);
  assert.equal(result.ok, true, result.errors.join("\n"));
  assert.ok(result.checked.includes("HarmonyOS_Sans_LICENSE.txt"));
  assert.ok(result.checked.includes("THIRD_PARTY_NOTICES.txt"));

  const harmonyRaw = readFileSync(join(repoRoot, "legal/HarmonyOS_Sans_LICENSE.txt"));
  assert.equal(harmonyRaw.indexOf(0), -1, "HarmonyOS_Sans_LICENSE.txt must not contain NUL padding");
  const harmonyText = harmonyRaw.toString("utf8");
  assert.ok(harmonyText.includes("HarmonyOS Sans Fonts License Agreement"));
  assert.ok(harmonyText.includes("5.NO LIABILITY"));
  assert.ok(harmonyText.includes("REPAIR OR CORRECTION."));

  const noticesText = readFileSync(join(repoRoot, "legal/THIRD_PARTY_NOTICES.txt"), "utf8");
  for (const required of [
    "HarmonyOS_Sans_LICENSE.txt",
    "python-telegram-bot",
    "LGPL-3.0-only",
    "overrides/python/telegram/",
    "edge-tts",
    "overrides/python/edge_tts/",
    "node/LICENSE",
    "gsap@3.15.0",
    "WanderMemory",
  ]) {
    assert.ok(noticesText.includes(required), `THIRD_PARTY_NOTICES.txt missing ${required}`);
  }
  assert.equal(noticesText.includes("Wander Memory"), false, "brand must be WanderMemory without space");
  assert.equal(noticesText.includes("wanderminds.ai"), false, "domain must be wanderminds.cn");
});

test("validateLegalAssets rejects NUL-padded license files and missing tauri.conf.json entries", () => {
  const dir = mkdtempSync(join(tmpdir(), "hermes-legal-check-"));
  try {
    mkdirSync(join(dir, "legal"), { recursive: true });
    writeFileSync(
      join(dir, "legal/HarmonyOS_Sans_LICENSE.txt"),
      Buffer.concat([Buffer.from("License Notice\n", "utf8"), Buffer.alloc(64, 0)]),
    );
    writeFileSync(join(dir, "legal/THIRD_PARTY_NOTICES.txt"), "ok\n", "utf8");
    writeFileSync(
      join(dir, "tauri.conf.json"),
      JSON.stringify({ bundle: { resources: { "legal/HarmonyOS_Sans_LICENSE.txt": "HarmonyOS_Sans_LICENSE.txt" } } }),
      "utf8",
    );

    const result = validateLegalAssets(dir);
    assert.equal(result.ok, false);
    assert.ok(
      result.errors.some((e) => e.includes("NUL byte(s)")),
      `expected NUL-byte error, got: ${result.errors.join("; ")}`,
    );
    assert.ok(
      result.errors.some((e) => e.includes("legal/THIRD_PARTY_NOTICES.txt")),
      `expected missing resource error, got: ${result.errors.join("; ")}`,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
