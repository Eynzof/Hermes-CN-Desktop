use super::*;

const SOFT_BYTES: usize = 120 * 1024;
const SOFT_LINES: usize = 600;
const HARD_BYTES: usize = 2 * 1024 * 1024;
const LOCK_LINES: usize = 80;

#[derive(Debug, Serialize)]
#[serde(untagged)]
pub enum ReviewDiff {
    // Existing callers require Promise<string>. Supplying full (even false)
    // opts into the structured result without a second Tauri command.
    Legacy(String),
    Detailed(DiffPreview),
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffPreview {
    pub diff: String,
    pub truncated: bool,
    pub truncation_reason: Option<&'static str>,
    pub total_lines: usize,
    pub total_bytes: usize,
}

pub(super) fn review_diff_impl(input: &ReviewDiffInput) -> ReviewDiff {
    let preview = diff_preview(input).unwrap_or_default();
    if input.full.is_some() {
        ReviewDiff::Detailed(preview)
    } else {
        ReviewDiff::Legacy(preview.diff)
    }
}

// A path-limited status sees only the destination of a staged move (A or
// AM). Look up rename pairs in the index only for that case. Limit expensive
// inexact matching and never enumerate unrelated untracked directories.
fn staged_rename_source(cwd: &Path, path: &str) -> Option<String> {
    let raw = run_git(
        cwd,
        &[
            "diff",
            "--cached",
            "--find-renames",
            "-l1000",
            "--diff-filter=R",
            "--name-status",
            "-z",
            "--",
        ],
    )
    .ok()?;
    let mut fields = raw.split_terminator('\0');
    while let Some(code) = fields.next() {
        if !code.starts_with('R') {
            return None;
        }
        let old = fields.next()?;
        if fields.next()? == path {
            return Some(old.to_owned());
        }
    }
    None
}

fn diff_preview(input: &ReviewDiffInput) -> Option<DiffPreview> {
    let cwd = review_root(&input.repo_path).ok()?;
    let path = input.file_path.as_str();
    if path.is_empty() || input.scope == "lastTurn" && input.base_ref.is_none() {
        return None;
    }
    let full = input.full.unwrap_or_default();
    let lock = !full
        && matches!(
            path.rsplit('/').next()?,
            "pnpm-lock.yaml"
                | "package-lock.json"
                | "yarn.lock"
                | "Cargo.lock"
                | "uv.lock"
                | "poetry.lock"
        );
    let limit = if full {
        HARD_BYTES
    } else if lock {
        16 * 1024
    } else {
        SOFT_BYTES
    };
    let capture = |args: &[&str]| {
        let cmd = git_command(&cwd, args).ok()?;
        let (output, totals) = process::capture(cmd, CHILD_TIMEOUT, limit).ok()?;
        (output.status.success()
            || (args.contains(&"--no-index") && output.status.code() == Some(1)))
        .then_some((output.stdout, totals))
    };

    let (mut bytes, totals) = if input.scope == "branch" {
        capture(&[
            "diff",
            &format!("{}...HEAD", branch_base(&cwd)?),
            "--",
            path,
        ])?
    } else {
        // Ask only about this path. Expanding every untracked directory on
        // every file click would defeat the preview budget on large trees.
        let entries = changes::status_for(&cwd, Some(path)).ok()?;
        let entry = entries.iter().find(|entry| entry.path == path);
        let untracked = entries.iter().any(|e| e.path == path && e.untracked());
        let unborn =
            input.scope != "lastTurn" && run_git(&cwd, &["rev-parse", "--verify", "HEAD"]).is_err();
        if untracked || (unborn && entry.is_some() && cwd.join(path).symlink_metadata().is_ok()) {
            // Only allow paths reported by Git. A null stdin is an empty file
            // on every platform, and ./ disambiguates a file named "-".
            let meta = cwd.join(path).symlink_metadata().ok()?;
            if !meta.is_file() && !meta.is_symlink() {
                return None;
            }
            capture(&["diff", "--no-index", "--", "-", &format!("./{path}")])?
        } else if unborn {
            // A staged file may already have been removed from the worktree.
            entry?;
            capture(&["diff", "--cached", "--", path])?
        } else {
            // Both legacy staged values select the same HEAD -> worktree view.
            let base = if input.scope == "lastTurn" {
                input.base_ref.as_deref()?
            } else {
                "HEAD"
            };
            let original = entry.and_then(|e| match e.x {
                'A' => staged_rename_source(&cwd, path),
                'R' => e.original.clone(),
                _ => None,
            });
            let mut args = vec![
                "diff",
                "--find-renames",
                "--end-of-options",
                base,
                "--",
                path,
            ];
            args.extend(original.as_deref());
            capture(&args)?
        }
    };

    let lines = if lock && totals.lines <= LOCK_LINES {
        // Keep a short lockfile collapsed too, with the patch header visible.
        totals.lines.saturating_sub(1).clamp(1, 4)
    } else if lock {
        LOCK_LINES
    } else if full {
        usize::MAX
    } else {
        SOFT_LINES
    };
    if totals.lines > lines {
        if let Some((end, _)) = bytes
            .iter()
            .enumerate()
            .filter(|(_, b)| **b == b'\n')
            .nth(lines - 1)
        {
            bytes.truncate(end + 1);
        }
    }
    if bytes.len() < totals.bytes {
        if let Err(err) = std::str::from_utf8(&bytes) {
            if err.error_len().is_none() {
                bytes.truncate(err.valid_up_to());
            }
        }
    }
    let mut diff = String::from_utf8_lossy(&bytes).into_owned();
    let truncated = bytes.len() < totals.bytes || diff.len() > limit;
    diff.truncate(diff.floor_char_boundary(limit));
    Some(DiffPreview {
        diff,
        truncated,
        truncation_reason: truncated.then_some(if lock { "lockfile" } else { "size" }),
        total_lines: totals.lines,
        total_bytes: totals.bytes,
    })
}
