// Deterministic commit-message generator backed by `git_review_commit_context`
// (`{ diff, recent }`, with sensitive files already excluded on the Rust side).

import type { ReviewCommitContext, ReviewFile } from "./runtime";

function baseFileName(filePath: string): string {
  const parts = filePath.split("/").filter(Boolean);
  return parts[parts.length - 1] ?? filePath;
}

function commonArea(paths: readonly string[]): string | null {
  if (paths.length === 0) return null;
  const segmentsList = paths.map((p) => p.split("/").filter(Boolean));
  const first = segmentsList[0] ?? [];
  if (first.length <= 1) return null;

  // Prefer the most specific meaningful directory segment shared by all files.
  let shared: string[] = [];
  for (let i = 0; i < first.length - 1; i += 1) {
    const seg = first[i]!;
    if (segmentsList.every((parts) => parts.length > i + 1 && parts[i] === seg)) {
      shared.push(seg);
    } else {
      break;
    }
  }
  const meaningful = shared.filter((s) => !["src", "web", "lib", "packages"].includes(s));
  return meaningful[meaningful.length - 1] ?? null;
}

function usesConventionalCommits(recent: string): boolean {
  const lines = recent
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 6);
  if (lines.length === 0) return false;
  const matched = lines.filter((line) =>
    /^(feat|fix|chore|refactor|docs|test|style|perf|build|ci)(\([^)]+\))?!?:/.test(line),
  ).length;
  return matched >= Math.ceil(lines.length / 2);
}

function inferChangeType(files: readonly ReviewFile[], diff: string): "feat" | "fix" | "test" | "docs" | "chore" {
  const paths = files.map((f) => f.path.toLowerCase());
  if (paths.length > 0 && paths.every((p) => p.endsWith(".md") || p.startsWith("docs/"))) {
    return "docs";
  }
  if (paths.length > 0 && paths.every((p) => /\.(test|spec)\.[cm]?[jt]sx?$/.test(p) || p.startsWith("tests/"))) {
    return "test";
  }
  if (/\b(fix|bug|error|fallback|guard|timeout|retry)\b/i.test(diff)) {
    return "fix";
  }
  if (files.some((f) => f.status === "A" || f.status === "?")) {
    return "feat";
  }
  if (paths.length > 0 && paths.every((p) => /(lock|config|package\.json|cargo\.toml)$/i.test(p))) {
    return "chore";
  }
  return "feat";
}

function extractDiffPaths(diff: string): string[] {
  const paths: string[] = [];
  for (const line of diff.split("\n")) {
    const gitMatch = line.match(/^diff --git a\/.+ b\/(.+)$/);
    if (gitMatch?.[1]) {
      paths.push(gitMatch[1].trim());
      continue;
    }
    const untrackedMatch = line.match(/^#\s{3}(\S.+)$/);
    if (untrackedMatch?.[1] && !untrackedMatch[1].startsWith("...")) {
      paths.push(untrackedMatch[1].trim());
    }
  }
  return [...new Set(paths)];
}

/**
 * Build a concise, editable commit message from `git_review_commit_context`
 * and non-sensitive changed files.
 */
export function buildSuggestedCommitMessage(
  context: ReviewCommitContext,
  files: readonly ReviewFile[],
): string {
  const safeFiles = files.filter((file) => !file.sensitive);
  const paths =
    safeFiles.length > 0
      ? safeFiles.map((file) => file.path)
      : extractDiffPaths(context.diff);

  if (paths.length === 0) return "";

  const conventional = usesConventionalCommits(context.recent);
  const area = commonArea(paths);
  const addedOnly = safeFiles.length > 0 && safeFiles.every((f) => f.status === "A" || f.status === "?");
  const deletedOnly = safeFiles.length > 0 && safeFiles.every((f) => f.status === "D");
  const verbCn = addedOnly ? "新增" : deletedOnly ? "移除" : "更新";
  const verbEn = addedOnly ? "add" : deletedOnly ? "remove" : "update";

  const targetSummary =
    paths.length === 1
      ? baseFileName(paths[0]!)
      : paths.length === 2
        ? `${baseFileName(paths[0]!)} 和 ${baseFileName(paths[1]!)}`
        : area
          ? `${area} 等 ${paths.length} 个文件`
          : `${baseFileName(paths[0]!)} 等 ${paths.length} 个文件`;

  if (conventional) {
    const kind = inferChangeType(safeFiles, context.diff);
    const scope = area ? `(${area})` : "";
    const enTarget =
      paths.length === 1
        ? baseFileName(paths[0]!)
        : paths.length === 2
          ? `${baseFileName(paths[0]!)} and ${baseFileName(paths[1]!)}`
          : `${paths.length} files`;
    return `${kind}${scope}: ${verbEn} ${enTarget}`;
  }

  return `${verbCn} ${targetSummary}`;
}
