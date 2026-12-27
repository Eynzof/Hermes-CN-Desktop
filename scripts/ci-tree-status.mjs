#!/usr/bin/env node
// Record and verify GitHub commit statuses keyed by Git tree SHA so `push: main`
// can skip redundant CI jobs when the exact merged tree already passed on a PR
// or via verified local E2E (`pnpm verify --e2e --record-status`).
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";

const API_BASE = "https://api.github.com";

function parseArgs(argv) {
  const [cmd, ...rest] = argv;
  const opts = {};
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (arg.startsWith("--")) {
      const key = arg.slice(2);
      const next = rest[i + 1];
      if (!next || next.startsWith("--")) {
        opts[key] = true;
      } else {
        opts[key] = next;
        i += 1;
      }
    }
  }
  return { cmd, opts };
}

function gitTreeSha(ref = "HEAD") {
  return execFileSync("git", ["rev-parse", `${ref}^{tree}`], {
    encoding: "utf8",
  }).trim();
}

function gitCommitSha(ref = "HEAD") {
  return execFileSync("git", ["rev-parse", ref], {
    encoding: "utf8",
  }).trim();
}

async function ghJson(path, token, init = {}) {
  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "User-Agent": "hermes-ci-tree-status",
      "X-GitHub-Api-Version": "2022-11-28",
      ...(init.headers || {}),
    },
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`GitHub API ${res.status} on ${path}: ${body.slice(0, 200)}`);
  }
  return res.json();
}

async function hasMatchingStatus(repo, sha, context, expectedDesc, token) {
  const data = await ghJson(`/repos/${repo}/commits/${sha}/status`, token);
  const statuses = Array.isArray(data?.statuses) ? data.statuses : [];
  return statuses.some(
    (s) =>
      s.context === context &&
      s.state === "success" &&
      typeof s.description === "string" &&
      s.description.startsWith(expectedDesc),
  );
}

function writeOutput(key, value) {
  const out = process.env.GITHUB_OUTPUT;
  if (out) {
    appendFileSync(out, `${key}=${value}\n`, "utf8");
  }
}

async function handleCheck(opts) {
  const context = opts.context;
  const repo = opts.repo || process.env.GITHUB_REPOSITORY;
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
  const sha = opts.sha || process.env.GITHUB_SHA || gitCommitSha("HEAD");
  if (!context || !repo || !token) {
    console.log("[tree-status] Missing context/repo/token; not skipping.");
    writeOutput("skip", "false");
    return;
  }

  const treeSha = gitTreeSha("HEAD");
  const expectedDesc = `tree:${treeSha}`;

  try {
    // 1. Direct status on this commit (covers direct push or local record on HEAD)
    if (await hasMatchingStatus(repo, sha, context, expectedDesc, token)) {
      console.log(`[tree-status] Matched ${context} (${expectedDesc}) directly on ${sha.slice(0, 8)}.`);
      writeOutput("skip", "true");
      return;
    }

    // 2. Associated merged PR head SHA (squash-merge creates a new commit SHA
    //    whose tree SHA often matches the PR head that already passed CI/local E2E).
    const pulls = await ghJson(`/repos/${repo}/commits/${sha}/pulls`, token);
    if (Array.isArray(pulls)) {
      for (const pr of pulls) {
        const prHeadSha = pr?.head?.sha;
        const prRepo = pr?.head?.repo?.full_name;
        if (!prHeadSha || prRepo !== repo) continue;
        if (await hasMatchingStatus(repo, prHeadSha, context, expectedDesc, token)) {
          console.log(
            `[tree-status] Matched ${context} (${expectedDesc}) on merged PR #${pr.number} head ${prHeadSha.slice(0, 8)}.`,
          );
          writeOutput("skip", "true");
          return;
        }
      }
    }
  } catch (err) {
    // Fail open: never skip CI when the GitHub API is degraded.
    console.warn(`[tree-status] Check failed open: ${err.message}`);
  }

  console.log(`[tree-status] No matching ${context} for ${expectedDesc}; running checks.`);
  writeOutput("skip", "false");
}

async function handleRecord(opts) {
  const context = opts.context;
  const repo = opts.repo || process.env.GITHUB_REPOSITORY;
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
  const sha = opts.sha || process.env.GITHUB_SHA || gitCommitSha("HEAD");
  if (!context || !repo || !token) {
    console.log("[tree-status] Missing context/repo/token; skipping status record.");
    return;
  }

  const treeSha = gitTreeSha("HEAD");
  const description = `tree:${treeSha}`;
  const targetUrl =
    opts["target-url"] ||
    (process.env.GITHUB_SERVER_URL && process.env.GITHUB_RUN_ID
      ? `${process.env.GITHUB_SERVER_URL}/${repo}/actions/runs/${process.env.GITHUB_RUN_ID}`
      : undefined);

  try {
    await ghJson(`/repos/${repo}/statuses/${sha}`, token, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        state: "success",
        context,
        description,
        ...(targetUrl ? { target_url: targetUrl } : {}),
      }),
    });
    console.log(`[tree-status] Recorded ${context}=${description} on ${sha.slice(0, 8)}.`);
  } catch (err) {
    // Fork PRs have read-only GITHUB_TOKEN; never fail a green job on status write.
    console.warn(`[tree-status] Could not record ${context}: ${err.message}`);
  }
}

const { cmd, opts } = parseArgs(process.argv.slice(2));
if (cmd === "check") {
  await handleCheck(opts);
} else if (cmd === "record") {
  await handleRecord(opts);
} else {
  console.error("Usage: node scripts/ci-tree-status.mjs <check|record> --context <name> [--sha <sha>] [--repo <owner/repo>]");
  process.exit(2);
}
