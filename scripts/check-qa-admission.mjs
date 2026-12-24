#!/usr/bin/env node

// Checks the QA admission record before a release is published or promoted.
//
// This repository and its Actions logs are public, the record is not. Print
// field names and short hashes only: never the record, an error message that
// quotes it, or the repository it came from.

import { createHash } from "node:crypto";
import { appendFileSync, createReadStream, existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SHA256 = /^[a-f0-9]{64}$/;
const COMMIT = /^[a-f0-9]{40}$/;
const ASSET_NAME = /^[0-9A-Za-z][0-9A-Za-z._-]*$/;

async function hashFile(file) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

const short = (value, pattern) => (typeof value === "string" && pattern.test(value) ? value.slice(0, 8) : "无效");
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

/** Compare a record with the downloaded candidate. Returns printable problems; empty means admitted. */
export async function checkAdmission(record, { version, channel, candidateSha256, root }) {
  if (!isObject(record)) return ["记录格式无效"];
  const problems = [];
  const compare = (field, actual, expected, pattern) => {
    if (!pattern.test(expected ?? "") || actual !== expected) {
      problems.push(`${field} 对不上（记录 ${short(actual, pattern)}，候选 ${short(expected, pattern)}）`);
    }
  };

  if (record.version !== version) problems.push("version 对不上");
  if (record.admit !== true) problems.push("admit 不是 true");
  const occasions = channel === "stable" ? ["release"] : ["release", "qa"];
  if (!occasions.includes(record.occasion)) problems.push(`occasion 不满足 ${channel} 渠道的要求`);

  const release = JSON.parse(readFileSync(path.join(root, "release-record.json"), "utf8"));
  compare("desktop_sha", record.desktop_sha, release.desktopSha, COMMIT);

  const checksums = await hashFile(path.join(root, "checksums.txt"));
  compare("candidate_checksums_sha256 与输入的 candidate_sha256", record.candidate_checksums_sha256, candidateSha256, SHA256);
  compare("candidate_checksums_sha256 与 checksums.txt", record.candidate_checksums_sha256, checksums, SHA256);

  const assets = isObject(record.assets) ? Object.entries(record.assets) : [];
  if (assets.length === 0) problems.push("assets 为空");
  for (const [name, expected] of assets) {
    // Only names that are already public release assets may be printed.
    if (!ASSET_NAME.test(name) || !existsSync(path.join(root, name))) {
      problems.push("assets 里有候选包没有的文件");
      continue;
    }
    compare(`assets ${name}`, expected, await hashFile(path.join(root, name)), SHA256);
  }
  return [...new Set(problems)];
}

async function fetchRecord({ token, repo, version, apiUrl, fetchImpl }) {
  if (!token) return { problem: "缺少 QA_ADMISSION_TOKEN" };
  if (!repo) return { problem: "缺少 QA_ADMISSION_REPO" };
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) return { problem: "QA_ADMISSION_REPO 格式无效" };
  let text;
  try {
    const url = `${apiUrl}/repos/${repo}/contents/admission/${encodeURIComponent(version)}.json?ref=main`;
    const response = await fetchImpl(url, {
      headers: { Accept: "application/vnd.github.raw+json", Authorization: `Bearer ${token}`, "User-Agent": "release-desktop" },
      signal: AbortSignal.timeout(30_000),
    });
    if (response.status === 404) return { problem: "没有这个版本的准入记录，或凭据读不到（HTTP 404）" };
    if (!response.ok) return { problem: `读取准入记录失败（HTTP ${response.status}）` };
    text = await response.text();
  } catch {
    return { problem: "读取准入记录失败（网络错误或超时）" };
  }
  try {
    return { record: JSON.parse(text) };
  } catch {
    // JSON.parse errors quote the input.
    return { problem: "准入记录不是有效的 JSON" };
  }
}

/** The override reason comes from the event payload: a step `env:` would print it in the log. */
export function overrideReason(eventPath) {
  if (!eventPath || !existsSync(eventPath)) return "";
  const value = JSON.parse(readFileSync(eventPath, "utf8")).inputs?.qa_admission_override;
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
}

/** Returns the exit code. Without QA_ADMISSION_ENFORCE=1 every problem is only a warning. */
export async function run(env, root, { fetchImpl = fetch, log = console.log } = {}) {
  const enforce = env.QA_ADMISSION_ENFORCE === "1";
  const summary = (lines) => {
    if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `### QA 准入核对\n\n${lines.join("\n")}\n\n`);
  };
  const version = (env.RELEASE_TAG ?? "").replace(/^v/, "");
  let problems;
  let desktopSha = "";
  try {
    const reason = overrideReason(env.GITHUB_EVENT_PATH);
    if (reason) {
      log("::warning::QA 准入核对已由 qa_admission_override 跳过，原因见 step summary");
      const text = reason.replace(/[&<>]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[char]);
      summary([`**已紧急放行，没有核对** \`${version}\` 的准入记录。`, "", `原因：<code>${text}</code>`]);
      return 0;
    }
    const { record, problem } = await fetchRecord({
      token: env.QA_ADMISSION_TOKEN, repo: env.QA_ADMISSION_REPO, version,
      apiUrl: env.GITHUB_API_URL || "https://api.github.com", fetchImpl,
    });
    problems = problem
      ? [problem]
      : await checkAdmission(record, { version, channel: env.INPUT_CHANNEL, candidateSha256: env.CANDIDATE_SHA256, root });
    desktopSha = short(record?.desktop_sha, COMMIT);
  } catch {
    problems = ["核对脚本内部错误"];
  }

  if (problems.length === 0) {
    const line = `QA 准入记录核对通过：${version}，desktopSha ${desktopSha}`;
    log(line);
    summary([line]);
    return 0;
  }
  log(`::${enforce ? "error" : "warning"}::QA 准入核对未通过：${problems.join("；")}`);
  summary([
    enforce ? "**未通过，已停止发布。**" : "**未通过，目前只告警，不影响发布。**",
    "",
    ...problems.map((item) => `- ${item}`),
  ]);
  return enforce ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await run(process.env, process.argv[2] ?? "release-assets");
}
