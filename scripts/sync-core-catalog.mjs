#!/usr/bin/env node
/**
 * Extract deterministic Core localization catalog key manifests from a Hermes-CN-Core checkout
 * and report translation coverage against Desktop's overlay tables.
 *
 * Usage:
 *   node scripts/sync-core-catalog.mjs --core-dir ../Hermes-CN-Core --report
 *   node scripts/sync-core-catalog.mjs --core-dir ../Hermes-CN-Core --out compatibility/core-l10n-manifest.json
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Mirrors Core `hermes_cli/plugins_cmd.py::_discover_all_plugins` skip list.
export const HIDDEN_BUNDLED_PLUGIN_DIRS = new Set([
  "memory",
  "context_engine",
  "computer_use",
  "model-providers",
  "config_backends",
]);

function walkSkillNames(baseDir) {
  if (!fs.existsSync(baseDir)) return [];
  const names = [];
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile() && entry.name === "SKILL.md") {
        const head = fs.readFileSync(full, "utf8").slice(0, 1000);
        const m = head.match(/^name:\s*(.+)$/m);
        const fallback = path.basename(path.dirname(full));
        names.push((m ? m[1].trim().replace(/^["']|["']$/g, "") : fallback) || fallback);
      }
    }
  }
  walk(baseDir);
  return Array.from(new Set(names)).sort();
}

export function extractVisibleBundledPlugins(coreDir) {
  const pluginsRoot = path.join(coreDir, "plugins");
  if (!fs.existsSync(pluginsRoot)) return [];
  const found = [];
  function walk(dir, depth) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      if (depth === 0 && HIDDEN_BUNDLED_PLUGIN_DIRS.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      const manifestPath = path.join(full, "plugin.yaml");
      if (fs.existsSync(manifestPath)) {
        const content = fs.readFileSync(manifestPath, "utf8").slice(0, 1000);
        const m = content.match(/^name:\s*(.+)$/m);
        const name = (m ? m[1].trim().replace(/^["']|["']$/g, "") : entry.name) || entry.name;
        const relDir = path.relative(pluginsRoot, full).split(path.sep);
        const key = relDir.length > 1 ? `${relDir[0]}/${name}` : name;
        found.push(key);
      } else {
        walk(full, depth + 1);
      }
    }
  }
  walk(pluginsRoot, 0);
  return Array.from(new Set(found)).sort();
}

export function extractOptionalEnvVars(coreDir) {
  const filePath = path.join(coreDir, "hermes_cli", "config_defaults.py");
  if (!fs.existsSync(filePath)) return [];
  const src = fs.readFileSync(filePath, "utf8");
  const start = src.search(/^OPTIONAL_ENV_VARS\s*=/m);
  if (start === -1) return [];
  const end = src.indexOf("\n})", start);
  const slice = end !== -1 ? src.slice(start, end + 3) : src.slice(start);
  const keys = new Set();
  for (const m of slice.matchAll(/^\s{4}["']([A-Z][A-Z0-9_]{2,})["']\s*:/gm)) {
    keys.add(m[1]);
  }
  return Array.from(keys).sort();
}

export function extractCoreCatalog(coreDir) {
  return {
    bundledSkills: walkSkillNames(path.join(coreDir, "skills")),
    optionalSkills: walkSkillNames(path.join(coreDir, "optional-skills")),
    visiblePlugins: extractVisibleBundledPlugins(coreDir),
    envVars: extractOptionalEnvVars(coreDir),
  };
}

export function extractDesktopTranslatedSkills(desktopDir) {
  const filePath = path.join(desktopDir, "web", "src", "lib", "skill-translations.ts");
  if (!fs.existsSync(filePath)) return new Set();
  const src = fs.readFileSync(filePath, "utf8");
  const keys = new Set();
  for (const m of src.matchAll(/^\s*(?:"([a-z0-9_-]+)"|([a-z0-9_-]+)):\s*\{\s*$/gm)) {
    keys.add(m[1] || m[2]);
  }
  return keys;
}

export function extractDesktopTranslatedEnvVars(desktopDir) {
  const filePath = path.join(desktopDir, "web", "src", "lib", "env-translations.ts");
  if (!fs.existsSync(filePath)) return new Set();
  const src = fs.readFileSync(filePath, "utf8");
  const keys = new Set();
  for (const m of src.matchAll(/^\s*(?:"([A-Z0-9_]+)"|([A-Z0-9_]+)):\s*\{/gm)) {
    keys.add(m[1] || m[2]);
  }
  return keys;
}

export function computeCoverageReport(coreCatalog, desktopDir) {
  const translatedSkills = extractDesktopTranslatedSkills(desktopDir);
  const translatedEnvVars = extractDesktopTranslatedEnvVars(desktopDir);
  return {
    bundledSkills: {
      total: coreCatalog.bundledSkills.length,
      missing: coreCatalog.bundledSkills.filter((k) => !translatedSkills.has(k)),
    },
    optionalSkills: {
      total: coreCatalog.optionalSkills.length,
      missing: coreCatalog.optionalSkills.filter((k) => !translatedSkills.has(k)),
    },
    visiblePlugins: {
      total: coreCatalog.visiblePlugins.length,
    },
    envVars: {
      total: coreCatalog.envVars.length,
      missing: coreCatalog.envVars.filter((k) => !translatedEnvVars.has(k)),
    },
  };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const desktopDir = process.cwd();
  const coreFlagIdx = process.argv.indexOf("--core-dir");
  const coreDir =
    coreFlagIdx !== -1 && process.argv[coreFlagIdx + 1]
      ? path.resolve(desktopDir, process.argv[coreFlagIdx + 1])
      : path.resolve(desktopDir, "..", "Hermes-CN-Core");

  if (!fs.existsSync(coreDir)) {
    console.error(`Core directory not found: ${coreDir}`);
    process.exit(1);
  }
  const catalog = extractCoreCatalog(coreDir);
  const outIdx = process.argv.indexOf("--out");
  if (outIdx !== -1 && process.argv[outIdx + 1]) {
    const outPath = path.resolve(desktopDir, process.argv[outIdx + 1]);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, `${JSON.stringify(catalog, null, 2)}\n`, "utf8");
    console.log(`Wrote Core catalog manifest to ${outPath}`);
  }
  if (process.argv.includes("--report") || outIdx === -1) {
    const report = computeCoverageReport(catalog, desktopDir);
    console.log(
      JSON.stringify(
        {
          bundledSkills: {
            total: report.bundledSkills.total,
            missingCount: report.bundledSkills.missing.length,
            missing: report.bundledSkills.missing,
          },
          optionalSkills: {
            total: report.optionalSkills.total,
            missingCount: report.optionalSkills.missing.length,
          },
          visiblePlugins: report.visiblePlugins,
          envVars: {
            total: report.envVars.total,
            missingCount: report.envVars.missing.length,
          },
        },
        null,
        2,
      ),
    );
  }
}
