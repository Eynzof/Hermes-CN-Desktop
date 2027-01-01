import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

test("DMG downloads use the requested release version and architecture, local paths skip curl", (t) => {
  const root = mkdtempSync(join(tmpdir(), "hermes-dmg-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const script = fileURLToPath(new URL("./install-release-dmg.mjs", import.meta.url));
  const hook = join(root, "mock.mjs");
  writeFileSync(hook, `
    import os from "node:os";
    import child from "node:child_process";
    import { syncBuiltinESMExports } from "node:module";
    os.platform = () => "darwin";
    os.arch = () => process.env.TEST_CPU;
    child.spawnSync = (cmd, args) => {
      if (cmd === "curl" && args.at(-1).startsWith("https://api.github.com/")) {
        return { status: 0, stdout: JSON.stringify({ assets: [{ name: "Legacy_x64.dmg" }] }) };
      }
      throw new Error("stopped before " + cmd);
    };
    syncBuiltinESMExports();
  `);
  const run = (cpu, ...args) => spawnSync(process.execPath, ["--import", hook, script, ...args], {
    encoding: "utf8", env: { ...process.env, TMPDIR: root, TEST_CPU: cpu },
  });
  for (const [cpu, label, version] of [["arm64", "aarch64", "1.2.3"], ["x64", "x64", "2.0.0-beta.4"]]) {
    const result = run(cpu, "--tag", `v${version}`);
    assert.equal(result.stdout.trim(), `download: https://github.com/Eynzof/Hermes-CN-Desktop/releases/download/v${version}/Hermes_Agent_CN_Desktop_${version}_${label}.dmg`);
    assert.match(result.stderr, /stopped before curl/);
  }
  assert.match(run("x64").stdout, /\/Legacy_x64\.dmg/);
  assert.match(run("arm64", "--tag", "latest").stderr, /Invalid desktop release tag/);
  const local = run("x64", "--dmg", join(root, "missing.dmg"));
  assert.match(local.stderr, /DMG not found/);
  assert.equal(local.stdout, "");
});
