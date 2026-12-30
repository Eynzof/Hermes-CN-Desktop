use super::*;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitResult {
    pub ok: bool,
    pub excluded_sensitive_files: Vec<String>,
}

fn auto_stage(cwd: &Path) -> AppResult<Vec<String>> {
    let mut excluded = Vec::new();
    let mut paths = Vec::new();
    for entry in status_entries(cwd)? {
        let path = entry.path;
        if sensitive(&path) {
            excluded.push(path);
        } else if cwd.join(&path).is_dir() && !cwd.join(&path).is_symlink() {
            // A file replaced by a directory must not expand into unreviewed
            // descendants, even when its old name was safe.
            return Err(AppError::Git(format!("请手动暂存目录变更：{path}")));
        } else {
            paths.push(path);
        }
    }
    if paths.is_empty() {
        let message = if excluded.is_empty() {
            "没有可提交的改动。"
        } else {
            "改动中只有敏感文件，已取消自动暂存。请检查后手动暂存需要提交的文件。"
        };
        return Err(AppError::Git(message.into()));
    }
    // One atomic add, no shell expansion, globbing, option parsing or argv
    // size limitation. The list is outside the checkout and deleted on drop.
    use std::io::Write;
    let file_error = |e| AppError::FileError(format!("无法写入待暂存文件列表：{e}"));
    let mut list = tempfile::NamedTempFile::new().map_err(file_error)?;
    for path in paths {
        write!(list, "{path}\0").map_err(file_error)?;
    }
    let source = list
        .path()
        .to_str()
        .ok_or_else(|| AppError::Git("无效的临时路径".into()))?;
    run_git(
        cwd,
        &[
            "add",
            "--pathspec-file-nul",
            &format!("--pathspec-from-file={source}"),
        ],
    )?;
    // Fail closed if the worktree/index changed during the scan.
    if staged_paths(cwd)?.split_terminator('\0').any(sensitive) {
        return Err(AppError::Git(
            "暂存区出现敏感文件，已停止自动提交，请检查暂存区。".into(),
        ));
    }
    excluded.sort();
    excluded.dedup();
    Ok(excluded)
}

pub(super) fn staged_paths(cwd: &Path) -> AppResult<String> {
    run_git(
        cwd,
        &[
            "diff",
            "--cached",
            "--name-only",
            "--no-renames",
            "-z",
            "--",
        ],
    )
}

pub(super) fn review_commit_impl(
    repo_path: &str,
    message: &str,
    push: bool,
) -> AppResult<CommitResult> {
    let cwd = review_root(repo_path)?;
    let excluded_sensitive_files = if staged_paths(&cwd)?.is_empty() {
        auto_stage(&cwd)?
    } else {
        Vec::new()
    };
    run_git(&cwd, &["commit", "-m", message])?;
    if push {
        push_current(&cwd)?;
    }
    Ok(CommitResult {
        ok: true,
        excluded_sensitive_files,
    })
}

pub(super) fn review_revert_impl(repo_path: &str, file_path: Option<&str>) -> AppResult<OkFlag> {
    // A single path comes from the root-relative review list. Revert-all
    // retains the original checkout/clean scope of the opened directory.
    let cwd = if file_path.is_some() {
        review_root(repo_path)?
    } else {
        resolve_repo_dir(repo_path)?
    };
    let scan = || changes::status_for(&cwd, file_path.is_none().then_some("."));
    let entries = scan()?;
    let selected: Vec<_> = entries
        .iter()
        .filter(|e| file_path.is_none_or(|p| e.path == p))
        .collect();
    if selected.is_empty() && file_path.is_some() {
        return Err(AppError::Git("找不到要还原的改动，请刷新文件列表。".into()));
    }

    let mut clean = selected.iter().any(|e| e.untracked());
    let target = file_path.unwrap_or(".");
    if selected.iter().any(|e| !e.untracked()) {
        // Detect an unborn branch explicitly. A failed HEAD lookup must never
        // be interpreted as permission to remove a tracked file.
        let status = run_git(
            &cwd,
            &["status", "--porcelain=v2", "--branch", "-z", "-uno"],
        )?;
        if status.starts_with("# branch.oid (initial)\0") {
            if selected
                .iter()
                .any(|e| !e.untracked() && (e.x != 'A' || e.y != ' '))
            {
                return Err(AppError::Git(
                    "仓库尚无首次提交，暂存内容与工作区不同。请先手动确认要保留的版本。".into(),
                ));
            }
            run_git(&cwd, &["rm", "-r", "--cached", "--", target])?;
            clean = true;
        } else {
            let mut args = vec![
                "restore",
                "--source=HEAD",
                "--staged",
                "--worktree",
                "--",
                target,
            ];
            if file_path.is_some() {
                for entry in &selected {
                    if entry.x == 'R' {
                        args.extend(entry.original.as_deref());
                    }
                }
            }
            run_git(&cwd, &args)?;
        }
    }
    if clean {
        run_git(&cwd, &["clean", "-fd", "--", target])?;
    }
    if scan()?
        .iter()
        .any(|e| file_path.is_none_or(|p| e.path == p))
    {
        return Err(AppError::Git("仍有改动未能还原，请检查文件状态。".into()));
    }
    Ok(OkFlag { ok: true })
}
