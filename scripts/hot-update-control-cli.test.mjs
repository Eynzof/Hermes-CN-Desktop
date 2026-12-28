import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("./hot-update-control.mjs", import.meta.url));
const database = "4742bc7a-340f-4dab-ac72-20336451c059";
const device = ["device", "create", "--ring", "canary", "--id", "test-device"];
// Mock the process boundary in the child, without requiring a live D1 or a shell shim.
const mock = `
  import cp from "node:child_process";
  import { syncBuiltinESMExports } from "node:module";
  cp.spawnSync = (_, args) => ({
    status: Number(process.env.MOCK_STATUS),
    stdout: process.env.MOCK_RESPONSE,
    stderr: "Authorization: Bearer " + process.env.HOT_UPDATE_ADMIN_TOKEN + args.join(" "),
  });
  syncBuiltinESMExports();
`;

function run(args, env = {}) {
  const child = spawnSync(process.execPath, [
    "--import", "data:text/javascript," + encodeURIComponent(mock), cli,
    ...args, "--database", database,
  ], {
    encoding: "utf8",
    env: {
      ...process.env, GITHUB_ACTIONS: "false", HOT_UPDATE_ADMIN_TOKEN: "private-marker",
      MOCK_STATUS: "0", MOCK_RESPONSE: "private-marker", ...env,
    },
  });
  if (child.error) throw child.error;
  assert.doesNotMatch(child.stdout + child.stderr, /Bearer|Authorization|private-marker|INSERT INTO|SELECT |token/i);
  return child;
}

test("public device registration uses only the digest, without invitations or raw output", () => {
  const workflow = readFileSync(new URL("../.github/workflows/hot-update-control.yml", import.meta.url), "utf8");
  assert.doesNotMatch(workflow, /\btee\b|upload-artifact|invitation\.json|--invitation-file/);
  assert.match(workflow, /--token-sha256=/);
  const hash = "f".repeat(64);
  const result = run([...device, "--token-sha256=" + hash], { GITHUB_ACTIONS: "true" });
  assert.equal(result.status, 0);
  assert.equal(result.stdout.includes(hash), false);
  assert.equal(JSON.parse(result.stdout).channel, "canary");
  assert.equal(run([...device, "--token-sha256=private-marker"]).status, 1);
});

test("local creation writes a private, exclusive file and dry-run creates nothing", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "control-cli-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "private.json");
  const args = [...device, "--endpoint", "https://test.invalid/v1/check/private-marker", "--invitation-file", path];
  assert.equal(run([...args, "--dry-run"]).status, 0);
  assert.equal(run(args, { GITHUB_ACTIONS: "true" }).status, 1);
  assert.equal(run(args, { MOCK_STATUS: "1" }).status, 1);
  assert.equal(existsSync(path), false);
  const result = run(args);
  assert.equal(result.status, 0);
  const { token } = JSON.parse(readFileSync(path, "utf8"));
  assert.equal(token.length, 43);
  assert.equal((result.stdout + result.stderr).includes(token), false);
  if (process.platform !== "win32") assert.equal(statSync(path).mode & 0o077, 0);
  assert.equal(run(args).status, 1);
  assert.equal(JSON.parse(readFileSync(path, "utf8")).token, token);
});

test("D1 success, verification mismatch, malformed JSON and process failure never echo child output", () => {
  const args = ["release", "status", "--id", "release-1"];
  const env = { MOCK_RESPONSE: JSON.stringify([{ results: [{
    version: "1.0.8", channel: "stable", status: "published", authorization: "Bearer private-marker",
  }] }]) };
  const result = run(args, env);
  assert.equal(result.status, 0);
  assert.equal(JSON.parse(result.stdout).version, "1.0.8");
  assert.equal(run(["release", "pause", "--id", "release-1"], env).status, 1);
  assert.equal(run(args).status, 1);
  assert.equal(run(args, { MOCK_STATUS: "1" }).status, 1);
});
