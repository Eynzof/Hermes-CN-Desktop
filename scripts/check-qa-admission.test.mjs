import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { checkAdmission, run } from "./check-qa-admission.mjs";

const hash = (value) => createHash("sha256").update(value).digest("hex");
const REPO = "example-owner/private-qa";
const TOKEN = "test-token";

function candidate(t) {
  const root = mkdtempSync(path.join(tmpdir(), "hermes-qa-admission-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const write = (name, value) => writeFileSync(path.join(root, name), value);
  const desktopSha = "a".repeat(40);
  write("installer.exe", "installer bytes");
  write("release-record.json", JSON.stringify({ desktopSha }));
  const checksums = `${hash("installer bytes")}  installer.exe\n`;
  write("checksums.txt", checksums);
  const record = {
    version: "1.0.2", occasion: "release", admit: true, desktop_sha: desktopSha,
    candidate_checksums_sha256: hash(checksums),
    assets: { "installer.exe": hash("installer bytes") },
    report: "runs/SECRET-report", waivers: [{ case: "X", reason: "SECRET-waiver" }],
  };
  const expected = { version: "1.0.2", channel: "stable", candidateSha256: hash(checksums), root };
  const summaryPath = path.join(root, "..", `${path.basename(root)}-summary.md`);
  const eventPath = path.join(root, "..", `${path.basename(root)}-event.json`);
  t.after(() => { rmSync(summaryPath, { force: true }); rmSync(eventPath, { force: true }); });
  writeFileSync(summaryPath, "");
  const env = {
    RELEASE_TAG: "v1.0.2", INPUT_CHANNEL: "stable", CANDIDATE_SHA256: hash(checksums),
    QA_ADMISSION_TOKEN: TOKEN, QA_ADMISSION_REPO: REPO, GITHUB_STEP_SUMMARY: summaryPath,
    GITHUB_EVENT_PATH: eventPath,
  };
  const input = (value) => writeFileSync(eventPath, JSON.stringify({ inputs: { qa_admission_override: value } }));
  input("");
  const execute = async (extra, body = JSON.stringify(record), status = 200) => {
    const requests = [];
    const lines = [];
    const fetchImpl = async (url, options) => {
      requests.push({ url, options });
      if (body instanceof Error) throw body;
      return new Response(body, { status });
    };
    writeFileSync(summaryPath, "");
    const code = await run({ ...env, ...extra }, root, { fetchImpl, log: (line) => lines.push(line) });
    return { code, log: lines.join("\n"), lines, summary: readFileSync(summaryPath, "utf8"), requests };
  };
  return { root, record, expected, execute, input, write };
}

test("a matching record is admitted with one log line", async (t) => {
  const { record, expected, execute } = candidate(t);
  assert.deepEqual(await checkAdmission(record, expected), []);
  const result = await execute({ QA_ADMISSION_ENFORCE: "1" });
  assert.equal(result.code, 0);
  assert.deepEqual(result.lines, ["QA 准入记录核对通过：1.0.2，desktopSha aaaaaaaa"]);
  assert.equal(result.requests[0].url, `https://api.github.com/repos/${REPO}/contents/admission/1.0.2.json?ref=main`);
  assert.equal(result.requests[0].options.headers.Authorization, `Bearer ${TOKEN}`);
});

test("each field is compared with the candidate", async (t) => {
  const { record, expected } = candidate(t);
  const other = "b".repeat(64);
  for (const [change, pattern] of [
    [{ version: "1.0.1" }, /^version/],
    [{ admit: "true" }, /^admit/],
    [{ occasion: "qa" }, /^occasion/],
    [{ desktop_sha: "b".repeat(40) }, /^desktop_sha .*记录 bbbbbbbb，候选 aaaaaaaa/],
    [{ assets: { "installer.exe": other } }, /^assets installer\.exe .*记录 bbbbbbbb/],
    [{ assets: { "../outside": other } }, /^assets 里有候选包没有的文件$/],
    [{ assets: {} }, /^assets 为空$/],
    [{ assets: undefined }, /^assets 为空$/],
  ]) {
    const problems = await checkAdmission({ ...record, ...change }, expected);
    assert.equal(problems.length, 1, JSON.stringify(change));
    assert.match(problems[0], pattern);
  }
  for (const invalid of [null, [], "text"]) assert.deepEqual(await checkAdmission(invalid, expected), ["记录格式无效"]);
});

test("the checksums fingerprint must match both the input and the downloaded file", async (t) => {
  const { record, expected, write } = candidate(t);
  const both = await checkAdmission({ ...record, candidate_checksums_sha256: "b".repeat(64) }, expected);
  assert.equal(both.length, 2);
  const input = await checkAdmission(record, { ...expected, candidateSha256: "c".repeat(64) });
  assert.equal(input.length, 1);
  assert.match(input[0], /输入的 candidate_sha256/);
  assert.equal((await checkAdmission(record, { ...expected, candidateSha256: "" })).length, 1);
  write("checksums.txt", "replaced");
  const file = await checkAdmission(record, expected);
  assert.equal(file.length, 1);
  assert.match(file[0], /checksums\.txt/);
});

test("a missing value on both sides is not a match", async (t) => {
  const { record, expected, write } = candidate(t);
  write("release-record.json", "{}");
  const problems = await checkAdmission({ ...record, desktop_sha: undefined }, expected);
  assert.deepEqual(problems, ["desktop_sha 对不上（记录 无效，候选 无效）"]);
});

test("stable needs a release admission, other channels also accept qa", async (t) => {
  const { record, expected } = candidate(t);
  for (const channel of ["beta", "canary"]) {
    assert.deepEqual(await checkAdmission({ ...record, occasion: "qa" }, { ...expected, channel }), []);
    assert.deepEqual(await checkAdmission(record, { ...expected, channel }), []);
    assert.equal((await checkAdmission({ ...record, occasion: "dev" }, { ...expected, channel })).length, 1);
  }
});

test("every problem only warns until QA_ADMISSION_ENFORCE is 1", async (t) => {
  const { record, execute } = candidate(t);
  for (const [extra, body, status, pattern] of [
    [{ QA_ADMISSION_TOKEN: "" }, undefined, 200, /缺少 QA_ADMISSION_TOKEN/],
    [{ QA_ADMISSION_REPO: "" }, undefined, 200, /缺少 QA_ADMISSION_REPO/],
    [{ QA_ADMISSION_REPO: "bad" }, undefined, 200, /格式无效/],
    [{}, "{}", 404, /HTTP 404/],
    [{}, "{}", 403, /HTTP 403/],
    [{}, new Error(`connect ${REPO}`), 200, /网络错误/],
    [{}, "SECRET-not-json", 200, /有效的 JSON/],
    [{}, JSON.stringify({ ...record, admit: false }), 200, /admit/],
  ]) {
    const warned = await execute(extra, body, status);
    assert.equal(warned.code, 0);
    assert.match(warned.log, /^::warning::/);
    assert.match(warned.log, pattern);
    assert.match(warned.summary, pattern);
    const blocked = await execute({ ...extra, QA_ADMISSION_ENFORCE: "1" }, body, status);
    assert.equal(blocked.code, 1);
    assert.match(blocked.log, /^::error::/);
    for (const text of [warned.log, warned.summary, blocked.log, blocked.summary]) {
      assert(!text.includes("SECRET") && !text.includes(REPO) && !text.includes(TOKEN), text);
    }
  }
});

test("an unreadable candidate is reported, not thrown", async (t) => {
  const { root, execute } = candidate(t);
  rmSync(path.join(root, "release-record.json"));
  assert.equal((await execute({})).code, 0);
  assert.equal((await execute({ QA_ADMISSION_ENFORCE: "1" })).code, 1);
});

test("an override skips the check and is recorded only in the summary", async (t) => {
  const { execute, input } = candidate(t);
  input("hotfix\n::error::<b>x</b>");
  const result = await execute({ QA_ADMISSION_ENFORCE: "1" }, "{}", 404);
  assert.equal(result.code, 0);
  assert.equal(result.requests.length, 0);
  assert(!result.log.includes("hotfix"));
  assert.match(result.summary, /hotfix ::error::&lt;b&gt;x/);
  input("  \n ");
  assert.equal((await execute({ QA_ADMISSION_ENFORCE: "1" }, "{}", 404)).code, 1);
});

test("the release job checks admission after verifying the candidate and before publishing", () => {
  const workflow = readFileSync(new URL("../.github/workflows/release-desktop.yml", import.meta.url), "utf8");
  const steps = ["Verify the exact accepted candidate", "Check the QA admission record", "Publish accepted assets", "Promote the verified stable release"]
    .map((name) => workflow.indexOf(`- name: ${name}`));
  assert(steps.every((index) => index > 0));
  assert.deepEqual(steps, [...steps].sort((a, b) => a - b));
});
