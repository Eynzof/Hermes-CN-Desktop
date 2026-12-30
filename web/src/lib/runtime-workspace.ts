// Right-rail rich preview (issue #233). Mirrors the Rust commands in
// src/commands/preview.rs and the upstream Electron preload API.
export interface ReadWorkspaceFileInput {
  /**
   * Absolute path, or relative to `root`. Must resolve inside `root` (or,
   * when `root` is empty/stale, inside the user's home subtree).
   */
  path: string;
  /**
   * Session workspace root; reads are confined to this directory. When it
   * cannot be resolved, reads are confined to the home subtree instead.
   */
  root: string;
}

export interface FilePreview {
  /** UTF-8 text content, when the file is textual. */
  text?: string;
  /** `data:<mime>;base64,...` for previewable images. */
  dataUrl?: string;
  /** Full size on disk in bytes. */
  byteSize: number;
  /** True when the content is binary (no text preview). */
  binary: boolean;
  /** True when `text` was cut at the 512 KB cap. */
  truncated: boolean;
  /**
   * True when the on-disk bytes were not valid UTF-8 and `text` is a lossy
   * (�-substituted) rendering — display-only, never editable (writing it back
   * as UTF-8 would corrupt the original encoding). Optional so older bridges
   * that don't report it stay compatible.
   */
  lossyUtf8?: boolean;
}

export interface WriteWorkspaceFileInput {
  /** Absolute path, or relative to `root`. Must resolve inside `root`. */
  path: string;
  /** Session workspace root; writes are confined to this directory. */
  root: string;
  /** New UTF-8 file content. */
  content: string;
}

export interface WriteWorkspaceFileResult {
  /** Canonical path actually written. */
  path: string;
}

export interface WatchPreviewFileResult {
  watchId: string;
}

export interface PreviewFileChangedPayload {
  watchId: string;
  path: string;
}

export interface DesktopFileDropPayload {
  phase: "enter" | "over" | "drop" | "leave";
  paths: string[];
  position?: {
    x: number;
    y: number;
  };
}

// ── Git review pane (issue #328 / H284a-H284b) ───────────────────────────────

export type ReviewScope = "uncommitted" | "branch" | "lastTurn";

export interface ReviewFile {
  path: string;
  added: number;
  removed: number;
  /** Single-letter git status (`M`/`A`/`D`/`R`/`?` …). */
  status: string;
  staged: boolean;
  /** True when index has staged changes (`staged === hasStaged`). */
  hasStaged?: boolean;
  /** True when worktree has unstaged or untracked changes. */
  hasUnstaged?: boolean;
  /** True when both staged and unstaged changes exist on the same file. */
  hasBothZones?: boolean;
  /** Backend filename heuristic indicating a potentially sensitive file. */
  sensitive?: boolean;
}

export interface ReviewList {
  files: ReviewFile[];
  /** merge-base for `branch` scope, `baseRef` for `lastTurn`, else null. */
  base: string | null;
  /** Whether the path is inside a git work tree (backend `rev-parse` verdict). */
  isRepo: boolean;
  /** Paths inside `files` matched by backend sensitive-filename rules. */
  sensitiveFiles?: string[];
}

export type ReviewDiffTruncationReason = "lockfile" | "size" | null;

export interface ReviewDiffPreview {
  diff: string;
  truncated: boolean;
  truncationReason: ReviewDiffTruncationReason;
  totalLines: number;
  totalBytes: number;
}

export type ReviewDiffResult = string | ReviewDiffPreview;

export interface ReviewCommitResult {
  ok: boolean;
  excludedSensitiveFiles?: string[];
}

export interface ReviewPrInfo {
  url: string;
  state: string;
  number: number;
}

export interface ReviewCommitSummary {
  sha: string;
  message: string;
  relativeTime: string;
}

export interface ReviewCiFailedItem {
  name: string;
  detail: string;
}

export interface ReviewCiChecks {
  status: "pass" | "fail" | "pending" | "none";
  passed: number;
  failed: number;
  pending: number;
  failedItems: ReviewCiFailedItem[];
}

export interface ReviewShipInfo {
  /** gh is installed AND authenticated (the PR action can run). */
  ghReady: boolean;
  /** Optional `gh` auth/PR lookup error summary. */
  ghError?: string;
  pr: ReviewPrInfo | null;
  /** Current branch name, or null on detached HEAD / unborn repo. */
  branch?: string | null;
  /** Local commits ahead of upstream (or not contained by any remote-tracking ref). */
  aheadCount?: number;
  lastCommitSummary?: ReviewCommitSummary | null;
  ciChecks?: ReviewCiChecks | null;
}

export interface ReviewCommitContext {
  diff: string;
  recent: string;
}

/** Bridge to the Rust git commands backing the review pane. Reads degrade to
 *  empty/null on a non-repo / missing tool; mutations reject so the UI can toast. */
export interface HermesGitReviewBridge {
  list(input: { repoPath: string; scope: ReviewScope; baseRef?: string | null }): Promise<ReviewList>;
  diff(input: {
    repoPath: string;
    filePath: string;
    scope: ReviewScope;
    baseRef?: string | null;
    staged?: boolean;
    full?: boolean | null;
  }): Promise<ReviewDiffResult>;
  stage(input: { repoPath: string; filePath?: string | null }): Promise<{ ok: boolean }>;
  unstage(input: { repoPath: string; filePath?: string | null }): Promise<{ ok: boolean }>;
  revert(input: { repoPath: string; filePath?: string | null }): Promise<{ ok: boolean }>;
  revParse(input: { repoPath: string; ref?: string | null }): Promise<string | null>;
  commit(input: { repoPath: string; message: string; push?: boolean }): Promise<ReviewCommitResult>;
  commitContext(input: { repoPath: string }): Promise<ReviewCommitContext>;
  push(input: { repoPath: string }): Promise<{ ok: boolean }>;
  shipInfo(input: { repoPath: string }): Promise<ReviewShipInfo>;
  createPr(input: { repoPath: string }): Promise<{ url: string }>;
}

// ── Worktree / branch / status (issue #327) ──────────────────────────────────

export interface Worktree {
  path: string;
  branch: string | null;
  isMain: boolean;
  detached: boolean;
  locked: boolean;
}

export interface WorktreeAddResult {
  path: string;
  branch: string;
  repoRoot: string;
}

export interface GitBranch {
  name: string;
  checkedOut: boolean;
  isDefault: boolean;
  worktreePath: string | null;
}

export interface RepoStatus {
  branch: string | null;
  defaultBranch: string | null;
  detached: boolean;
  ahead: number;
  behind: number;
  staged: number;
  unstaged: number;
  untracked: number;
  conflicted: number;
  changed: number;
  added: number;
  removed: number;
}

export interface HermesGitWorktreeBridge {
  list(input: { repoPath: string }): Promise<Worktree[]>;
  add(input: {
    repoPath: string;
    name?: string | null;
    branch?: string | null;
    base?: string | null;
    existingBranch?: string | null;
  }): Promise<WorktreeAddResult>;
  remove(input: { repoPath: string; worktreePath: string; force?: boolean }): Promise<{
    removed: string;
  }>;
}

export interface HermesGitBranchBridge {
  list(input: { repoPath: string }): Promise<GitBranch[]>;
  switch(input: { repoPath: string; branch: string }): Promise<{ branch: string }>;
}

export interface HermesGitBridge {
  review: HermesGitReviewBridge;
  worktree: HermesGitWorktreeBridge;
  branch: HermesGitBranchBridge;
  repoStatus(input: { repoPath: string }): Promise<RepoStatus | null>;
}
