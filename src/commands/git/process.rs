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
        .map_err(|err| AppError::Git(format!("无法检查 Git 过滤器：{err}")))?;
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

pub(super) fn run_git(cwd: &Path, args: &[&str]) -> AppResult<String> {
    let output = output_with_timeout(git_command(cwd, args)?, CHILD_TIMEOUT)
        .map_err(|err| AppError::Git(format!("无法执行 Git 命令：{err}")))?;
    if output.status.success() {
        Ok(String::from_utf8_lossy(&output.stdout).into_owned())
    } else {
        let detail = String::from_utf8_lossy(&output.stderr);
        let detail = if detail.trim().is_empty() {
            String::from_utf8_lossy(&output.stdout)
        } else {
            detail
        };
        Err(AppError::Git(format!(
            "git {} 失败（{}） {}",
            args.first().unwrap_or(&""),
            output.status,
            detail.trim()
        )))
    }
}
