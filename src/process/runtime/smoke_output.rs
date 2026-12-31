use std::collections::VecDeque;
use std::sync::{LazyLock, Mutex};
use std::time::Duration;

use regex::Regex;
use tokio::io::AsyncReadExt;
use tokio::process::{Child, ChildStderr, ChildStdout};

use crate::commands::debug_bundle::redact_text;

const TAIL_BYTES: usize = 8192;
const SUMMARY_CHARS: usize = 300;
static LAST_FAILURE: Mutex<String> = Mutex::new(String::new());
static SECRET_ASSIGNMENT: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?i)\b(?:[a-z0-9_.-]*_(?:key|token|secret|password)|authorization|api[_-]?key|token|password|secret)["']?\s*[:=]"#)
        .expect("valid smoke diagnostic redaction pattern")
});

pub(super) fn clear_last_failure() {
    LAST_FAILURE.lock().expect("smoke diagnostic lock").clear();
}

pub(crate) fn last_failure_output() -> String {
    LAST_FAILURE.lock().expect("smoke diagnostic lock").clone()
}

#[derive(Default)]
struct PartialLine {
    bytes: Vec<u8>,
    oversized: bool,
}

#[derive(Default)]
struct Output {
    pending: [PartialLine; 2],
    first: [Option<String>; 2],
    quoted_secret: [Option<char>; 2],
    lines: VecDeque<String>,
    size: usize,
}

impl Output {
    fn append(&mut self, stream: usize, bytes: &[u8]) {
        for part in bytes.split_inclusive(|&byte| byte == b'\n') {
            let complete = part.ends_with(b"\n");
            let text = part.strip_suffix(b"\n").unwrap_or(part);
            let line = &mut self.pending[stream];
            if line.bytes.len() + text.len() > TAIL_BYTES {
                // A partial value might have lost its credential name. Omit the entire line.
                line.oversized = true;
            }
            if !line.oversized {
                line.bytes.extend_from_slice(text);
            }
            if complete {
                self.end_line(stream);
            }
        }
    }

    fn end_line(&mut self, stream: usize) {
        let line = std::mem::take(&mut self.pending[stream]);
        let raw = String::from_utf8_lossy(&line.bytes);
        let clean: String = raw.trim().chars().filter(|c| !c.is_control()).collect();
        if clean.is_empty() && !line.oversized {
            return;
        }
        if let Some(quote) = self.quoted_secret[stream] {
            if clean.contains(quote) {
                self.quoted_secret[stream] = None;
            }
            return;
        }
        let secret = SECRET_ASSIGNMENT.find(&clean);
        if let Some(m) = secret {
            let value = clean[m.end()..].trim_start();
            if let Some(quote) = value.chars().next().filter(|c| matches!(c, '\'' | '"')) {
                if !value[quote.len_utf8()..].contains(quote) {
                    self.quoted_secret[stream] = Some(quote);
                }
            }
        }
        let text = if line.oversized {
            "[单行输出过长，已省略]".to_owned()
        } else if let Some(secret) = secret {
            // A quoted value or an Authorization header can contain whitespace.
            redact_text(&format!("{} ***", &clean[..secret.end()]))
        } else {
            redact_text(&clean)
        };
        if self.first[stream].is_none() && !line.oversized && !text.contains("***") {
            self.first[stream] = Some(text.chars().take(SUMMARY_CHARS).collect());
        }
        let mut text = text;
        while text.len() + 1 > TAIL_BYTES {
            text.pop();
        }
        while self.size + text.len() + 1 > TAIL_BYTES {
            if let Some(old) = self.lines.pop_front() {
                self.size -= old.len() + 1;
            }
        }
        self.size += text.len() + 1;
        self.lines.push_back(text);
    }

    async fn collect(&mut self, mut stderr: ChildStderr, mut stdout: ChildStdout) {
        let mut errors = [0; 2048];
        let mut messages = [0; 2048];
        let (mut errors_open, mut messages_open) = (true, true);
        while errors_open || messages_open {
            tokio::select! {
                read = stderr.read(&mut errors), if errors_open => match read {
                    Ok(n) if n > 0 => self.append(0, &errors[..n]),
                    _ => { self.end_line(0); errors_open = false; }
                },
                read = stdout.read(&mut messages), if messages_open => match read {
                    Ok(n) if n > 0 => self.append(1, &messages[..n]),
                    _ => { self.end_line(1); messages_open = false; }
                },
            }
        }
    }
}

/// Share the bounded line buffer and redaction rules with runtime probes.
/// Plugin failures stay out of the installer-wide last failure record.
pub(super) async fn wait_for_plugin(mut child: Child, limit: Duration) -> std::io::Result<()> {
    let mut stderr = child.stderr.take().expect("bootstrap stderr is piped");
    let mut output = Output::default();
    let status = {
        let drain = async {
            let mut buffer = [0; 2048];
            while let Ok(n @ 1..) = stderr.read(&mut buffer).await {
                output.append(0, &buffer[..n]);
            }
        };
        let wait = tokio::time::timeout(limit, child.wait());
        tokio::pin!(wait, drain);
        tokio::select! {
            result = &mut wait => {
                // A descendant might have inherited the write end.
                if matches!(&result, Ok(Ok(s)) if !s.success()) {
                    let _ = tokio::time::timeout(Duration::from_millis(100), drain).await;
                }
                result
            }
            () = &mut drain => wait.await,
        }
    };
    let error = match status {
        Ok(Ok(status)) if status.success() => return Ok(()),
        Ok(Ok(status)) => std::io::Error::other(format!("bootstrap exited with {status}")),
        Ok(Err(e)) => e,
        Err(_) => {
            let _ = child.kill().await;
            std::io::Error::new(std::io::ErrorKind::TimedOut, "bootstrap timed out")
        }
    };
    output.end_line(0);
    let mut tail = output.lines.into_iter().collect::<Vec<_>>().join("\n");
    if tail.len() > 4096 {
        tail.drain(..tail.ceil_char_boundary(tail.len() - 4096));
    }
    Err(std::io::Error::new(
        error.kind(),
        format!("{error}: {tail}"),
    ))
}

pub(super) async fn wait(mut child: Child, limit: Duration) -> Result<(), String> {
    let stderr = child.stderr.take().expect("smoke stderr is piped");
    let stdout = child.stdout.take().expect("smoke stdout is piped");
    let mut output = Output::default();
    let status = {
        let collect = output.collect(stderr, stdout);
        let wait = super::wait_for_smoke_child(child, limit);
        tokio::pin!(collect, wait);
        tokio::select! {
            result = &mut wait => {
                if result.is_err() {
                    // A descendant can keep a pipe open after the checked process has exited.
                    let _ = tokio::time::timeout(Duration::from_millis(250), collect).await;
                }
                result
            }
            () = &mut collect => wait.await,
        }
    };
    let mut saved = LAST_FAILURE.lock().expect("smoke diagnostic lock");
    saved.clear();
    status.map_err(|reason| {
        output.end_line(0);
        output.end_line(1);
        *saved = output.lines.into_iter().collect::<Vec<_>>().join("\n");
        if let Some(detail) = output.first.into_iter().flatten().next() {
            log::warn!("{reason}：{detail}");
        }
        reason
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    #[serial_test::serial]
    async fn staged_user_plugins_drain_stderr_and_bound_redacted_diagnostics() {
        let python = if cfg!(windows) { "python" } else { "python3" };
        let child = tokio::process::Command::new(python)
            .args([
                "-I",
                "-c",
                r#"import sys
for _ in range(10000):
    print('diagnostic data for bootstrap', file=sys.stderr)
print('password=private-value', file=sys.stderr)
print('installer failed', file=sys.stderr)
sys.exit(9)"#,
            ])
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::piped())
            .kill_on_drop(true)
            .spawn()
            .unwrap();
        let err = wait_for_plugin(child, Duration::from_secs(10))
            .await
            .unwrap_err()
            .to_string();
        assert!(err.contains("installer failed"), "{err}");
        assert!(!err.contains("private-value"));
        assert!(err.len() <= 4096 + 128);
    }

    #[test]
    fn keeps_a_bounded_tail_and_the_first_error() {
        let mut out = Output::default();
        out.append(1, b"preparing\n");
        out.append(0, b"loader: missing libc\n");
        for _ in 0..400 {
            out.append(1, b"a later progress line for the smoke check\n");
        }
        assert!(out.size <= TAIL_BYTES);
        assert_eq!(out.first[0].as_deref(), Some("loader: missing libc"));
        assert_eq!(
            out.lines.back().unwrap(),
            "a later progress line for the smoke check"
        );
        assert!(!out.lines.iter().any(|s| s.contains("missing libc")));
    }

    #[cfg(unix)]
    #[tokio::test]
    #[serial_test::serial]
    async fn timeout_keeps_child_output_out_of_the_message_even_with_an_open_pipe() {
        let child = tokio::process::Command::new("sh")
            .args(["-c", "printf '启动超时原因' >&2; sleep 2 & wait"])
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .spawn()
            .unwrap();
        let result = tokio::time::timeout(
            Duration::from_secs(1),
            wait(child, Duration::from_millis(100)),
        )
        .await
        .unwrap()
        .unwrap_err();
        assert!(
            result.contains("启动验证超时") && !result.contains("启动超时原因"),
            "{result}"
        );
        assert!(last_failure_output().contains("启动超时原因"));
        clear_last_failure();
    }

    #[test]
    fn redacts_split_credentials_and_discards_oversized_lines() {
        let mut out = Output::default();
        out.append(0, b"PROVIDER_KEY=\"private ");
        out.append(1, b"Authorization: Basic private value\n");
        out.append(0, b"value\"\nAPP_TOKEN=private\n");
        out.append(1, b"OTHER_KEY='private\nprivate value'\n");
        out.append(0, &vec![b'x'; TAIL_BYTES + 7]);
        out.append(0, b"private\nreal failure");
        out.end_line(0);
        assert_eq!(out.first[0].as_deref(), Some("real failure"));
        assert!(out.lines.iter().any(|s| s.contains("***")));
        assert!(!out
            .lines
            .iter()
            .any(|s| s.contains("private") || s.contains("value")));
    }
}
