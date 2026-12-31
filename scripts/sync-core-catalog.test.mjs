import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { computeCoverageReport, extractCoreCatalog } from "./sync-core-catalog.mjs";

test("extractCoreCatalog skips hidden internal plugin categories and reads skills + env vars", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hermes-core-catalog-"));
  try {
    fs.mkdirSync(path.join(tmp, "skills", "gh"), { recursive: true });
    fs.writeFileSync(path.join(tmp, "skills", "gh", "SKILL.md"), "---\nname: gh\n---\n");

    fs.mkdirSync(path.join(tmp, "optional-skills", "finance", "stocks"), { recursive: true });
    fs.writeFileSync(
      path.join(tmp, "optional-skills", "finance", "stocks", "SKILL.md"),
      "---\nname: stocks\n---\n",
    );

    fs.mkdirSync(path.join(tmp, "plugins", "model-providers", "hidden-p"), { recursive: true });
    fs.writeFileSync(
      path.join(tmp, "plugins", "model-providers", "hidden-p", "plugin.yaml"),
      "name: hidden-p\n",
    );
    fs.mkdirSync(path.join(tmp, "plugins", "web", "visible-p"), { recursive: true });
    fs.writeFileSync(
      path.join(tmp, "plugins", "web", "visible-p", "plugin.yaml"),
      "name: visible-p\n",
    );

    fs.mkdirSync(path.join(tmp, "hermes_cli"), { recursive: true });
    fs.writeFileSync(
      path.join(tmp, "hermes_cli", "config_defaults.py"),
      'OPTIONAL_ENV_VARS = {\n    "FOO_API_KEY": {"category": "tool"},\n}\n',
    );

    const catalog = extractCoreCatalog(tmp);
    assert.deepEqual(catalog.bundledSkills, ["gh"]);
    assert.deepEqual(catalog.optionalSkills, ["stocks"]);
    assert.deepEqual(catalog.visiblePlugins, ["web/visible-p"]);
    assert.deepEqual(catalog.envVars, ["FOO_API_KEY"]);

    const report = computeCoverageReport(catalog, process.cwd());
    assert.equal(report.bundledSkills.total, 1);
    assert.equal(report.visiblePlugins.total, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
