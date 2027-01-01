#!/usr/bin/env node
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";

// Tauri's DMG bundler embeds plain-text license files as classic TEXT resources.
// macOS decodes those bytes as a legacy Mac encoding in the SLA dialog, which
// turns raw UTF-8 Chinese into mojibake. Keep the source EULA as UTF-8 text, but
// generate an ASCII-only RTF file that stores every non-ASCII character through
// RTF Unicode escapes so both hdiutil and the DMG license dialog can render it.
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const sourcePath = resolve(repoRoot, "legal/EULA.zh-CN.txt");
const outputPath = resolve(repoRoot, "legal/EULA.zh-CN.rtf");

const REQUIRED_BUNDLED_LEGAL_FILES = [
  "legal/agency-agents.MIT.txt",
  "legal/hermes-agent.MIT.txt",
  "legal/HarmonyOS_Sans_LICENSE.txt",
  "legal/THIRD_PARTY_NOTICES.txt",
];

function toSigned16(codeUnit) {
  return codeUnit > 0x7fff ? codeUnit - 0x10000 : codeUnit;
}

function escapeRtfChar(char) {
  switch (char) {
    case "\\":
      return "\\\\";
    case "{":
      return "\\{";
    case "}":
      return "\\}";
    case "\t":
      return "\\tab ";
    case "\r":
      return "";
    case "\n":
      return "\\par\n";
    default:
      break;
  }

  const codePoint = char.codePointAt(0);
  if (codePoint >= 0x20 && codePoint <= 0x7e) {
    return char;
  }

  const codeUnits = [];
  if (codePoint <= 0xffff) {
    codeUnits.push(codePoint);
  } else {
    const value = codePoint - 0x10000;
    codeUnits.push(0xd800 + (value >> 10));
    codeUnits.push(0xdc00 + (value & 0x3ff));
  }

  return codeUnits.map((unit) => `\\u${toSigned16(unit)}?`).join("");
}

export function toRtf(text) {
  const body = Array.from(text, escapeRtfChar).join("");
  return [
    "{\\rtf1\\ansi\\ansicpg936\\deff0\\nouicompat",
    "{\\fonttbl{\\f0\\fnil\\fcharset134 PingFang SC;}}",
    "\\viewkind4\\uc1\\pard\\f0\\fs24\\lang2052 ",
    body,
    "\\par}\n",
  ].join("");
}

/**
 * Validates every `legal/*.txt` file is non-empty, valid UTF-8, and free of NUL
 * bytes (guarding against zero-padded vendor archives such as HarmonyOS Sans),
 * and checks that `tauri.conf.json` bundles all required license notices.
 */
export function validateLegalAssets(rootDir = repoRoot) {
  const legalDir = resolve(rootDir, "legal");
  const txtFiles = readdirSync(legalDir)
    .filter((name) => name.endsWith(".txt"))
    .sort();
  const errors = [];

  if (txtFiles.length === 0) {
    errors.push("legal/ contains no .txt license files");
  }

  const decoder = new TextDecoder("utf-8", { fatal: true });
  for (const name of txtFiles) {
    const fullPath = join(legalDir, name);
    const bytes = readFileSync(fullPath);
    if (bytes.length === 0) {
      errors.push(`legal/${name} is empty`);
      continue;
    }
    const firstNull = bytes.indexOf(0);
    if (firstNull !== -1) {
      errors.push(
        `legal/${name} contains NUL byte(s) starting at offset ${firstNull} (corrupted/padded text file)`,
      );
      continue;
    }
    try {
      const decoded = decoder.decode(bytes);
      if (decoded.trim().length === 0) {
        errors.push(`legal/${name} contains only whitespace`);
      }
    } catch {
      errors.push(`legal/${name} is not valid UTF-8`);
    }
  }

  const tauriConfPath = resolve(rootDir, "tauri.conf.json");
  let resources = {};
  try {
    const conf = JSON.parse(readFileSync(tauriConfPath, "utf8"));
    resources = conf?.bundle?.resources ?? {};
  } catch (err) {
    errors.push(`failed to read tauri.conf.json: ${err instanceof Error ? err.message : String(err)}`);
  }

  for (const reqFile of REQUIRED_BUNDLED_LEGAL_FILES) {
    if (!Object.prototype.hasOwnProperty.call(resources, reqFile)) {
      errors.push(`tauri.conf.json bundle.resources is missing required legal file: ${reqFile}`);
    }
  }

  return { ok: errors.length === 0, checked: txtFiles, errors };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const checkOnly = process.argv.includes("--check");
  const source = readFileSync(sourcePath, "utf8");
  const generated = toRtf(source);

  if (checkOnly) {
    let current = "";
    try {
      current = readFileSync(outputPath, "utf8");
    } catch {
      // handled below
    }
    if (current !== generated) {
      console.error(
        "legal/EULA.zh-CN.rtf is out of date. Run `pnpm run license:sync`.",
      );
      process.exit(1);
    }
    const legalResult = validateLegalAssets(repoRoot);
    if (!legalResult.ok) {
      for (const err of legalResult.errors) {
        console.error(err);
      }
      process.exit(1);
    }
    console.log(`license RTF & ${legalResult.checked.length} legal text files are up to date`);
  } else {
    let current = "";
    try {
      current = readFileSync(outputPath, "utf8");
    } catch {
      // created below
    }
    if (current !== generated) {
      writeFileSync(outputPath, generated, "utf8");
      console.log(`generated ${outputPath}`);
    } else {
      console.log(`license RTF already up to date at ${outputPath}`);
    }
  }
}
