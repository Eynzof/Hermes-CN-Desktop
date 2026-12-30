//! Shared, non-interactive subprocess policy for the review and worktree commands.
use super::{command, AppError, AppResult, Command, Duration, Instant, Path, CHILD_TIMEOUT};
use std::io::{self, Read};
use std::process::{Output, Stdio};
use std::sync::mpsc;

fn base_git(cwd: &Path) -> Command {
    let mut cmd = command("git", cwd);
    // An empty hooksPath can resolve relative to the checkout. Use a non-directory.
    let hooks = if cfg!(windows) {
        "core.hooksPath=NUL"
    } else {
        "core.hooksPath=/dev/null"
    };
    for setting in [
        "core.fsmonitor=false",
        hooks,
        "diff.external=",
        "core.quotePath=false",
        "diff.autoRefreshIndex=false",
        "color.ui=false",
    ] {
        cmd.args(["-c", setting]);
    }
    cmd.env("GIT_LITERAL_PATHSPECS", "1")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env_remove("GIT_EXTERNAL_DIFF");
    cmd
}

// --no-textconv does not cover attribute filters. Read keys only (including
// includes), preserve case in driver names, and refuse incomplete discovery.
fn disable_filters(cwd: &Path, cmd: &mut Command, read_only: bool) -> AppResult<()> {
    let mut probe = base_git(cwd);
    probe.args([
        "config",
        "--includes",
        "--null",
        "--name-only",
        "--get-regexp",
        r"^filter\..*\.(clean|smudge|process|required)$",
    ]);
    let (out, totals) = capture(probe, Duration::from_secs(2), 64 * 1024)
        .map_err(|err| AppError::Git("无法检查 Git 过滤器".into()).with_raw(err))?;
    if out.status.code() == Some(1) && out.stdout.is_empty() && out.stderr.is_empty() {
        return Ok(());
    }
    let invalid = || AppError::Git("无法安全读取 Git 过滤器配置".into());
    if !out.status.success() || totals.bytes != out.stdout.len() {
        return Err(invalid());
    }
    let keys = std::str::from_utf8(&out.stdout).map_err(|_| invalid())?;
    for (i, key) in keys.split_terminator('\0').enumerate() {
        if i >= 256 || key.contains(['=', '\n', '\r']) || !key.starts_with("filter.") {
            return Err(invalid());
        }
        if key.ends_with(".required") {
            // Never silently commit raw data in place of a required conversion.
            if read_only {
                cmd.arg("-c").arg(format!("{key}=false"));
            }
        } else {
            cmd.arg("-c").arg(format!("{key}="));
        }
    }
    Ok(())
}

pub(super) fn git_command(cwd: &Path, args: &[&str]) -> AppResult<Command> {
    let mut cmd = base_git(cwd);
    let mut rest = args;
    while let ["-c", _, tail @ ..] = rest {
        rest = tail;
    }
    let verb = rest.first().copied().unwrap_or("");
    disable_filters(
        cwd,
        &mut cmd,
        matches!(verb, "diff" | "status" | "log" | "show" | "ls-files"),
    )?;
    if verb == "diff" {
        cmd.args(&args[..=args.len() - rest.len()])
            .args(["--no-ext-diff", "--no-textconv"])
            .args(&rest[1..]);
    } else {
        cmd.args(args);
    }
    Ok(cmd)
}

#[derive(Default)]
pub(super) struct Totals {
    pub bytes: usize,
    pub lines: usize,
}

// Drain to EOF even after reaching the preview cap. No line-sized allocations:
// a minified single line can be considerably larger than our whole budget.
fn drain(
    mut pipe: impl Read + Send + 'static,
    limit: usize,
) -> mpsc::Receiver<io::Result<(Vec<u8>, Totals)>> {
    let (sender, receiver) = mpsc::channel();
    std::thread::spawn(move || {
        let mut read = || -> io::Result<_> {
            let mut bytes = Vec::new();
            let mut totals = Totals::default();
            let mut block = [0; 32 * 1024];
            let mut final_line = false;
            loop {
                let n = pipe.read(&mut block)?;
                if n == 0 {
                    break;
                }
                totals.bytes += n;
                totals.lines += block[..n].iter().filter(|&&b| b == b'\n').count();
                final_line = block[n - 1] != b'\n';
                bytes.extend_from_slice(&block[..n.min(limit - bytes.len())]);
            }
            totals.lines += usize::from(final_line);
            Ok((bytes, totals))
        };
        let _ = sender.send(read());
    });
    receiver
}

pub(super) fn capture(
    mut cmd: Command,
    timeout: Duration,
    limit: usize,
) -> io::Result<(Output, Totals)> {
    let mut child = cmd
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    let stdout = drain(child.stdout.take().unwrap(), limit);
    let stderr = drain(child.stderr.take().unwrap(), 64 * 1024);
    let deadline = Instant::now() + timeout;
    let remaining = || deadline.saturating_duration_since(Instant::now());
    let timed_out = || io::Error::new(io::ErrorKind::TimedOut, "命令执行超时");
    let status = loop {
        if let Some(status) = child.try_wait()? {
            break status;
        }
        if remaining().is_zero() {
            let _ = child.kill();
            let _ = child.wait();
            return Err(timed_out());
        }
        std::thread::sleep(Duration::from_millis(10).min(remaining()));
    };
    // A child of gh may have inherited a pipe. Never join it past the deadline.
    let (stdout, totals) = stdout
        .recv_timeout(remaining())
        .map_err(|_| timed_out())??;
    let (stderr, _) = stderr
        .recv_timeout(remaining())
        .map_err(|_| timed_out())??;
    Ok((
        Output {
            status,
            stdout,
            stderr,
        },
        totals,
    ))
}

pub(super) fn output_with_timeout(cmd: Command, timeout: Duration) -> io::Result<Output> {
    capture(cmd, timeout, usize::MAX).map(|(output, _)| output)
}

pub(super) fn spawn_error(tool: &str, err: io::Error) -> AppError {
    let message = match err.kind() {
        io::ErrorKind::NotFound => format!("找不到 {tool}，请确认已安装"),
        io::ErrorKind::TimedOut => format!("{tool} 命令执行超时，请稍后再试"),
        _ => format!("无法执行 {tool} 命令，请检查访问权限"),
    };
    AppError::Git(message).with_raw(err)
}

pub(super) fn exit_error(tool: &str, code: Option<i32>, detail: &str) -> AppError {
    let lower = detail.to_ascii_lowercase();
    let message = if lower.contains("not a git repository") {
        "所选目录不属于 Git 仓库"
    } else if lower.contains("nothing to commit") || lower.contains("no changes added to commit") {
        "没有可提交的更改"
    } else if lower.contains("non-fast-forward")
        || lower.contains("[rejected]")
        || lower.contains("failed to push some refs")
    {
        "推送被拒绝，请先同步远程分支并检查推送权限"
    } else if lower.contains("not logged") || lower.contains("gh auth login") {
        "尚未登录 GitHub，请先登录 GitHub CLI"
    } else if lower.contains("authentication failed")
        || lower.contains("could not read username")
        || lower.contains("permission denied")
    {
        "身份验证失败或权限不足，请检查登录状态和仓库权限"
    } else if lower.contains("conflict")
        || lower.contains("unmerged files")
        || lower.contains("resolve your current index")
    {
        "存在合并冲突，请先解决冲突"
    } else if lower.contains("index.lock") {
        "仓库正在被占用，请等待其他 Git 操作完成"
    } else if lower.contains("unable to reach api") || lower.contains("error connecting to") {
        "无法连接到 GitHub，请检查网络或代理设置"
    } else if tool == "gh" {
        "GitHub 操作未完成，请检查登录状态和网络连接"
    } else {
        "命令未能完成，请检查仓库状态"
    };
    let status = match code {
        Some(code) => format!("退出码 {code}"),
        None => "进程被信号终止".to_owned(),
    };
    AppError::Git(format!("{message}（{status}）")).with_raw(detail)
}

pub(super) fn run_git(cwd: &Path, args: &[&str]) -> AppResult<String> {
    let output = output_with_timeout(git_command(cwd, args)?, CHILD_TIMEOUT)
        .map_err(|err| spawn_error("Git", err))?;
    if output.status.success() {
        Ok(String::from_utf8_lossy(&output.stdout).into_owned())
    } else {
        let detail = String::from_utf8_lossy(&output.stderr);
        let detail = if detail.trim().is_empty() {
            String::from_utf8_lossy(&output.stdout)
        } else {
            detail
        };
        Err(exit_error("git", output.status.code(), detail.trim()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use pretty_assertions::assert_eq;

    #[test]
    fn git_errors_keep_c_locale_diagnostics_out_of_the_message() {
        for (raw, phrase) in [
            ("fatal: not a git repository", "不属于 Git 仓库"),
            ("nothing to commit", "没有可提交"),
            ("! [rejected] main -> main (non-fast-forward)", "推送被拒绝"),
            ("Authentication failed", "身份验证失败"),
            ("CONFLICT (content): Merge conflict", "合并冲突"),
            ("You are not logged into any GitHub hosts", "尚未登录"),
        ] {
            let err = exit_error("git", Some(128), raw);
            let json = serde_json::to_value(&err).unwrap();
            assert_eq!(json["details"]["raw"], raw);
            assert!(err.to_string().contains(phrase));
            assert!(err.to_string().ends_with("（退出码 128）"));
            assert!(!err.to_string().contains(raw));
        }
        assert!(exit_error("git", None, "")
            .to_string()
            .contains("进程被信号终止"));
    }
}
