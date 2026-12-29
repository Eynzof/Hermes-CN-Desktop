use super::{paths, scan, Result};
use crate::win_console::HideConsoleWindow;
use std::{
    ffi::OsStr,
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::Command,
};

const LIMIT: usize = 8192;
const CONFIG_LIMIT: usize = 65536;
const CONFIG_BLOCKED: &str = "仓库包含自定义过滤器、外部配置或命令，已跳过交接";
const INVALID: &str = "请选择包含 .git 的本机工作区目录";
const FAILED: &str = "无法安全读取 Git 变更，请检查仓库状态和 Git 安装";

/// Only invoked from the explicit handoff action. Do not allow repository
/// filters to spawn helpers on what should be a read-only status or diff.
fn repository(workspace: &Path) -> Result<(PathBuf, Vec<Vec<u8>>)> {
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
    let mut configs = vec![gitdir.join("config"), gitdir.join("config.worktree")];
    if paths::check(&common)?.is_some() {
        let data = paths::read(&gitdir, &common, 4096)?;
        let value = std::str::from_utf8(&data).map_err(|_| INVALID)?.trim();
        // git worktree stores "../.." relative to .git/worktrees/<name>.
        let parent: PathBuf =
            if value == "../.." && gitdir.parent().is_some_and(|p| p.ends_with("worktrees")) {
                gitdir.ancestors().nth(2).ok_or(INVALID)?.into()
            } else {
                gitdir.join(value)
            };
        configs.push(parent.join("config"));
    }
    let mut contents = Vec::new();
    for path in configs {
        if paths::check(&path)?.is_some() {
            let bytes = paths::read(path.parent().ok_or(INVALID)?, &path, CONFIG_LIMIT + 1)?;
            if bytes.len() > CONFIG_LIMIT {
                return Err(FAILED);
            }
            contents.push(bytes);
        }
    }
    Ok((gitdir, contents))
}

fn git_command(path: &OsStr) -> Command {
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
    cmd.env("PATH", path)
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env(
            "GIT_CONFIG_GLOBAL",
            if cfg!(windows) { "NUL" } else { "/dev/null" },
        )
        .env("GIT_NO_LAZY_FETCH", "1")
        .env("LC_ALL", "C")
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .arg("--no-pager");
    cmd
}

// Parse the bounded, checked file via stdin so Git cannot reopen a different
// path or follow includes. NUL separates keys even for quoted subsections.
async fn check_config(path: &OsStr, config: Vec<u8>) -> Result<()> {
    let mut child = git_command(path)
        .args([
            "config",
            "--file",
            "-",
            "--no-includes",
            "--name-only",
            "--null",
            "--list",
        ])
        .stdin(Stdio::piped())
        .spawn()
        .map_err(|_| FAILED)?;
    let mut stdin = child.stdin.take().ok_or(FAILED)?;
    let stdout = child.stdout.take().ok_or(FAILED)?;
    let mut keys = Vec::new();
    let (_, len) = tokio::try_join!(async move { stdin.write_all(&config).await }, async {
        stdout
            .take(CONFIG_LIMIT as u64 + 1)
            .read_to_end(&mut keys)
            .await
    },)
    .map_err(|_| FAILED)?;
    if len > CONFIG_LIMIT || !child.wait().await.map_err(|_| FAILED)?.success() {
        return Err(FAILED);
    }
    keys.make_ascii_lowercase();
    for key in std::str::from_utf8(&keys)
        .map_err(|_| FAILED)?
        .split_terminator('\0')
    {
        if key.starts_with("filter.")
            || key.starts_with("include.")
            || key.starts_with("includeif.")
            || matches!(key, "core.fsmonitor" | "diff.external")
            || key.starts_with("diff.") && key.ends_with(".textconv")
        {
            return Err(CONFIG_BLOCKED);
        }
    }
    Ok(())
}

async fn run(
    path: &OsStr,
    workspace: &Path,
    gitdir: &Path,
    args: &[&str],
) -> Result<(Vec<u8>, bool)> {
    // Pin both paths so Git cannot fall back to an enclosing repository
    // or honor a local core.worktree redirection.
    let mut cmd = git_command(path);
    cmd.env("GIT_DIR", gitdir)
        .env("GIT_WORK_TREE", workspace)
        .arg("-C")
        .arg(workspace)
        .args([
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
        .stdin(Stdio::null());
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
    // The first GUI PATH resolution can involve a login shell.
    let path = tokio::task::spawn_blocking(crate::path_resolver::effective_path_os)
        .await
        .map_err(|_| FAILED)?;
    let dir = workspace.to_owned();
    tokio::time::timeout(Duration::from_secs(2), async {
        let (gitdir, configs) = tokio::task::spawn_blocking(move || repository(&dir))
            .await
            .map_err(|_| FAILED)??;
        for config in configs {
            check_config(&path, config).await?;
        }
        let ((status, cut1), (stat, cut2)) = tokio::try_join!(
            run(
                &path,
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
                &path,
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
