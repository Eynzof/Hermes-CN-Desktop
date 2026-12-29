use super::{paths, scan, Result};
use crate::win_console::HideConsoleWindow;
use std::{
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tokio::{io::AsyncReadExt, process::Command};

const LIMIT: usize = 8192;
const INVALID: &str = "请选择包含 .git 的本机工作区目录";
const FAILED: &str = "无法安全读取 Git 变更，请检查仓库状态和 Git 安装";

/// Only invoked from the explicit handoff action. Do not allow repository
/// filters to spawn helpers on what should be a read-only status or diff.
fn repository(workspace: &Path) -> Result<PathBuf> {
    paths::directory(workspace)?;
    let dot = workspace.join(".git");
    let meta = paths::check(&dot)?.ok_or(INVALID)?;
    let gitdir = if meta.is_dir() {
        dot
    } else {
        let data = paths::read(workspace, &dot, 4096)?;
        let dir = std::str::from_utf8(&data)
            .map_err(|_| INVALID)?
            .trim()
            .strip_prefix("gitdir: ")
            .ok_or(INVALID)?;
        let dir = workspace.join(dir);
        paths::directory(&dir)?;
        dir
    };
    if !paths::check(&gitdir.join("HEAD"))?.is_some_and(|meta| meta.is_file()) {
        return Err(INVALID);
    }
    let common = gitdir.join("commondir");
    let config = if paths::check(&common)?.is_some() {
        let data = paths::read(&gitdir, &common, 4096)?;
        let value = std::str::from_utf8(&data).map_err(|_| INVALID)?.trim();
        // git worktree stores "../.." relative to .git/worktrees/<name>.
        let parent: PathBuf =
            if value == "../.." && gitdir.parent().is_some_and(|p| p.ends_with("worktrees")) {
                gitdir.ancestors().nth(2).ok_or(INVALID)?.into()
            } else {
                gitdir.join(value)
            };
        parent.join("config")
    } else {
        gitdir.join("config")
    };
    for path in [config, gitdir.join("config.worktree")] {
        if let Some(meta) = paths::check(&path)? {
            if meta.len() > 65536 {
                return Err(FAILED);
            }
            let bytes = paths::read(path.parent().ok_or(INVALID)?, &path, 65536)?;
            let text = std::str::from_utf8(&bytes)
                .map_err(|_| FAILED)?
                .to_ascii_lowercase();
            if text.trim_start_matches('\u{feff}').lines().any(|line| {
                line.trim_start().strip_prefix('[').is_some_and(|key| {
                    key.trim_start().starts_with("filter")
                        || key.trim_start().starts_with("include")
                })
            }) {
                return Err("仓库包含自定义过滤器或外部配置，已跳过交接");
            }
        }
    }
    Ok(gitdir)
}

async fn run(workspace: &Path, gitdir: &Path, args: &[&str]) -> Result<(Vec<u8>, bool)> {
    let mut cmd = Command::new("git");
    cmd.hide_console_window().kill_on_drop(true);
    for (name, _) in std::env::vars_os() {
        if name
            .to_string_lossy()
            .to_ascii_uppercase()
            .starts_with("GIT_")
        {
            cmd.env_remove(name);
        }
    }
    // Pin both paths so Git cannot fall back to an enclosing repository
    // or honor a local core.worktree redirection.
    cmd.env("GIT_DIR", gitdir)
        .env("GIT_WORK_TREE", workspace)
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env(
            "GIT_CONFIG_GLOBAL",
            if cfg!(windows) { "NUL" } else { "/dev/null" },
        )
        .env("GIT_NO_LAZY_FETCH", "1")
        .env("LC_ALL", "C")
        .arg("-C")
        .arg(workspace)
        .args([
            "--no-pager",
            "-c",
            "core.fsmonitor=false",
            "-c",
            "core.quotepath=false",
            "-c",
            "core.untrackedCache=false",
            "-c",
            "core.hooksPath=",
            "-c",
            "color.ui=false",
        ])
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    let mut child = cmd.spawn().map_err(|_| FAILED)?;
    let mut stdout = child.stdout.take().ok_or(FAILED)?;
    let mut data = Vec::new();
    let mut buf = [0; 4096];
    loop {
        let count = stdout.read(&mut buf).await.map_err(|_| FAILED)?;
        if count == 0 {
            break;
        }
        data.extend_from_slice(&buf[..count]);
        if data.len() > LIMIT {
            // Never retain half a credential or a partial UTF-8 filename.
            data.truncate(data[..LIMIT].iter().rposition(|b| *b == b'\n').unwrap_or(0));
            return Ok((data, true));
        }
    }
    if !child.wait().await.map_err(|_| FAILED)?.success() {
        return Err(FAILED);
    }
    Ok((data, false))
}

pub async fn inspect_workspace_git_handoff(workspace: &Path) -> Result<String> {
    let dir = workspace.to_owned();
    tokio::time::timeout(Duration::from_secs(2), async {
        let gitdir = tokio::task::spawn_blocking(move || repository(&dir))
            .await
            .map_err(|_| FAILED)??;
        let ((status, cut1), (stat, cut2)) = tokio::try_join!(
            run(
                workspace,
                &gitdir,
                &[
                    "status",
                    "--porcelain",
                    "--ignore-submodules=all",
                    "--no-renames"
                ]
            ),
            run(
                workspace,
                &gitdir,
                &[
                    "diff",
                    "--stat",
                    "--stat-width=10000",
                    "--no-ext-diff",
                    "--no-textconv",
                    "--ignore-submodules=all",
                    "--no-renames"
                ]
            )
        )?;
        if !cut1 && !cut2 && status.is_empty() && stat.is_empty() {
            return Ok("工作区没有未提交变更。".into());
        }
        let bytes = [
            b"git status --porcelain\n".as_slice(),
            &status,
            b"\ngit diff --stat\n",
            &stat,
        ]
        .concat();
        scan::bounded(&bytes, LIMIT, cut1 || cut2)
    })
    .await
    .map_err(|_| "读取 Git 变更超时，已停止")?
}
