//! Bounded process probes. Neither diagnostics nor arbitrary protocol payloads
//! are returned to the renderer: a CLI failure can include credentials.
use super::Profile;
use crate::win_console::HideConsoleWindow;
use serde::Serialize;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::{Duration, Instant};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;
use tokio::time::timeout;

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalCheckResult {
    pub(super) ok: bool,
    pub(super) latency_ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    mode: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    tools: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) status_code: Option<u16>,
    pub(super) detail: Option<&'static str>,
    pub(super) error: Option<&'static str>,
}

impl ExternalCheckResult {
    pub(super) fn finish(start: Instant, outcome: Result<&'static str, &'static str>) -> Self {
        Self {
            ok: outcome.is_ok(),
            latency_ms: start.elapsed().as_millis() as u64,
            detail: outcome.ok(),
            error: outcome.err(),
            ..Default::default()
        }
    }
}

type Check<T> = Result<T, &'static str>;
const LAUNCH_FAILED: &str = "无法运行内置内核，请检查内核安装。";
const UNSUPPORTED: &str = "当前内置内核未通过 MCP Server 自检，请确认已升级至 v1.1.0 内核。";
const RPC_ERROR: &str = "MCP Server 未返回有效的协议响应。";

fn command(binary: &Path, home: &Path) -> Command {
    let mut cmd = Command::new(binary);
    cmd.hide_console_window()
        .kill_on_drop(true)
        .env("HERMES_HOME", home)
        .env("HERMES_DESKTOP_MANAGED", "1")
        .env_remove("HERMES_PROFILE")
        .env_remove("HERMES_PROFILE_NAME")
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .stdout(Stdio::piped());
    cmd
}

fn profile_command(binary: &Path, profile: &Profile, args: &[&str]) -> Command {
    let mut cmd = command(binary, &profile.home);
    cmd.args(args);
    // Shared default must override active_profile too. An isolated home is
    // already the exact target and must never be resolved against a parent.
    if profile.shared {
        cmd.args(["--profile", &profile.name]);
    }
    cmd
}

async fn capture(cmd: &mut Command, failed: &'static str) -> Check<Vec<u8>> {
    const MAX: u64 = 64 * 1024;
    let mut child = cmd.spawn().map_err(|_| LAUNCH_FAILED)?;
    let mut output = Vec::new();
    child
        .stdout
        .take()
        .ok_or(failed)?
        .take(MAX + 1)
        .read_to_end(&mut output)
        .await
        .map_err(|_| failed)?;
    if output.len() as u64 > MAX || !child.wait().await.is_ok_and(|s| s.success()) {
        return Err(failed);
    }
    Ok(output)
}

pub(super) async fn verify(path: &Path, home: &Path) -> Check<String> {
    let mut cmd = command(path, home);
    let bytes = timeout(
        Duration::from_secs(5),
        capture(cmd.arg("--version"), "命令版本检查失败。"),
    )
    .await
    .map_err(|_| "命令版本检查超时。")??;
    Ok(String::from_utf8_lossy(&bytes)
        .trim()
        .lines()
        .next()
        .unwrap_or_default()
        .chars()
        .take(256)
        .collect())
}

async fn rpc_response(
    lines: &mut tokio::io::Lines<impl tokio::io::AsyncBufRead + Unpin>,
    id: u64,
) -> Check<Value> {
    while let Some(line) = lines.next_line().await.map_err(|_| RPC_ERROR)? {
        let msg: Value = serde_json::from_str(&line).map_err(|_| RPC_ERROR)?;
        if msg["jsonrpc"] != "2.0" {
            return Err(RPC_ERROR);
        }
        if msg.get("id").is_none() && msg["method"].is_string() {
            continue; // Server notification (e.g. logging).
        }
        if msg["id"] != id || msg.get("error").is_some() || !msg["result"].is_object() {
            return Err(RPC_ERROR);
        }
        return Ok(msg["result"].clone());
    }
    Err(RPC_ERROR)
}

async fn list_tools(cmd: &mut Command) -> Check<Vec<String>> {
    let mut server = cmd
        .stdin(Stdio::piped())
        .spawn()
        .map_err(|_| LAUNCH_FAILED)?;
    let mut input = server.stdin.take().ok_or(RPC_ERROR)?;
    let mut lines =
        BufReader::new(server.stdout.take().ok_or(RPC_ERROR)?.take(1024 * 1024)).lines();
    let init = json!({
        "jsonrpc":"2.0", "id":1, "method":"initialize",
        "params":{"protocolVersion":"2025-06-18", "capabilities":{},
                  "clientInfo":{"name":"hermes-cn-desktop","version":env!("CARGO_PKG_VERSION")}}
    });
    input
        .write_all(format!("{init}\n").as_bytes())
        .await
        .map_err(|_| RPC_ERROR)?;
    let initialized = rpc_response(&mut lines, 1).await?;
    if !initialized["protocolVersion"].is_string() || !initialized["capabilities"].is_object() {
        return Err(RPC_ERROR);
    }
    input
        .write_all(
            concat!(
                "{\"jsonrpc\":\"2.0\",\"method\":\"notifications/initialized\"}\n",
                "{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"tools/list\",\"params\":{}}\n"
            )
            .as_bytes(),
        )
        .await
        .map_err(|_| RPC_ERROR)?;
    let listed = rpc_response(&mut lines, 2).await?;
    drop(input);
    let _ = server.kill().await;
    listed["tools"]
        .as_array()
        .ok_or(RPC_ERROR)?
        .iter()
        .map(|tool| {
            tool["name"]
                .as_str()
                .filter(|name| !name.is_empty())
                .map(String::from)
                .ok_or(RPC_ERROR)
        })
        .collect()
}

async fn mcp(binary: &Path, profile: &Profile, mode: &str) -> Check<Vec<String>> {
    let mut cmd = profile_command(binary, profile, &["mcp", "serve"]);
    cmd.arg(if mode == "allow_ask" {
        "--allow-ask"
    } else {
        "--read-only"
    });
    let mut check = command(binary, &profile.home);
    check.args(cmd.as_std().get_args()).arg("--check");
    let output = capture(&mut check, UNSUPPORTED).await?;
    let info: Value = serde_json::from_slice(&output).map_err(|_| UNSUPPORTED)?;
    if !info.is_object() || info["ok"] == false {
        return Err(UNSUPPORTED);
    }
    if info.get("mode").is_some_and(|v| v != mode)
        || info.get("profile").is_some_and(|v| v != &profile.name)
    {
        return Err("MCP 自检返回的档案或权限与请求不一致。");
    }
    let tools = list_tools(&mut cmd).await?;
    if mode == "read_only" && tools.iter().any(|name| name == "hermes_ask") {
        return Err("MCP 只读模式意外开放了提问工具。");
    }
    Ok(tools)
}

pub(super) async fn test(
    binary: Option<PathBuf>,
    profile: Profile,
    allow_ask: Option<bool>,
) -> ExternalCheckResult {
    let start = Instant::now();
    let mode = allow_ask.map(|ask| if ask { "allow_ask" } else { "read_only" });
    let mut tools = None;
    let outcome = timeout(Duration::from_secs(8), async {
        let binary = binary.ok_or("内置内核尚未就绪。")?;
        if let Some(mode) = mode {
            tools = Some(mcp(&binary, &profile, mode).await?);
            Ok("MCP Server 已完成初始化并返回工具列表。")
        } else {
            capture(
                profile_command(&binary, &profile, &["acp"]).arg("--check"),
                "ACP 自检失败，请检查内核版本。",
            )
            .await?;
            Ok("ACP 自检通过。")
        }
    })
    .await
    .unwrap_or(Err("内核检查超时。"));
    ExternalCheckResult {
        mode,
        tools,
        ..ExternalCheckResult::finish(start, outcome)
    }
}

#[cfg(test)]
mod tests {
    #[cfg(unix)]
    use super::*;

    #[cfg(unix)]
    #[tokio::test]
    async fn shared_default_is_pinned_over_sticky_work_and_isolated_home_is_not_rebased() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let work = root.join("profiles/work");
        std::fs::create_dir_all(&work).unwrap();
        std::fs::write(work.join("config.yaml"), "").unwrap();
        std::fs::write(root.join("active_profile"), "work").unwrap();
        let binary = root.join("fake-core");
        std::fs::write(&binary, r#"#!/bin/sh
set -eu
[ "$HERMES_HOME" = "${0%/*}" ] && [ "$HERMES_DESKTOP_MANAGED" = 1 ] || exit 7
[ "$(cat "$HERMES_HOME/active_profile")" = work ] || exit 8
if [ -e "$HERMES_HOME/isolated" ]; then
    case "$*" in
        "acp --check") exit 0 ;;
        "mcp serve --read-only --check") echo '{"ok":true,"profile":"default"}'; exit 0 ;;
        "mcp serve --read-only") ;;
        *) exit 9 ;;
    esac
else
    case "$*" in
        "acp --profile default --check") exit 0 ;;
        "mcp serve --profile default --read-only --check") echo '{"ok":true,"profile":"default"}'; exit 0 ;;
        "mcp serve --profile default --read-only") ;;
        *) exit 10 ;;
    esac
fi
read -r init
echo '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-06-18","capabilities":{}}}'
read -r ready
read -r list
echo '{"jsonrpc":"2.0","id":2,"result":{"tools":[]}}'
"#).unwrap();
        std::fs::set_permissions(&binary, std::fs::Permissions::from_mode(0o755)).unwrap();
        for shared in [true, false] {
            if !shared {
                std::fs::write(root.join("isolated"), "").unwrap();
            }
            for mode in [None, Some(false)] {
                let profile = Profile::at(root.into(), shared, None).unwrap();
                let result = test(Some(binary.clone()), profile, mode).await;
                assert!(result.ok, "{:?}", result.error);
            }
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn checks_use_selected_home_and_require_a_real_stdio_exchange() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().join("profiles/work");
        std::fs::create_dir_all(&home).unwrap();
        std::fs::write(home.join("config.yaml"), "").unwrap();
        let binary = dir.path().join("fake kernel");
        let fixture = r#"#!/bin/sh
[ -f "$HERMES_HOME/config.yaml" ] || exit 9
[ "$HERMES_DESKTOP_MANAGED" = 1 ] || exit 8
case "$*" in
    "acp --profile work --check") echo 'Hermes ACP check OK'; exit 0 ;;
    "mcp serve --profile work --allow-ask --check")
        echo '{"ok":true,"mode":"allow_ask","profile":"work"}'; exit 0 ;;
    "mcp serve --profile work --read-only --check")
        echo '{"ok":true,"mode":"read_only","profile":"work"}'; exit 0 ;;
    "mcp serve --profile work --read-only"|"mcp serve --profile work --allow-ask") ;;
    *) exit 2 ;;
esac
read -r init
case "$init" in *'"method":"initialize"'*) ;; *) exit 3;; esac
echo '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-06-18","capabilities":{"tools":{}}}}'
read -r ready
case "$ready" in *'notifications/initialized'*) ;; *) exit 4;; esac
read -r list
case "$list" in *'tools/list'*) ;; *) exit 5;; esac
echo '{"jsonrpc":"2.0","method":"notifications/message","params":{}}'
echo '{"jsonrpc":"2.0","id":2,"result":{"tools":[{"name":"lookup"}]}}'
"#;
        std::fs::write(&binary, fixture).unwrap();
        std::fs::set_permissions(&binary, std::fs::Permissions::from_mode(0o755)).unwrap();
        let run = |mode| {
            test(
                Some(binary.clone()),
                Profile::at(dir.path().into(), true, Some("work")).unwrap(),
                mode,
            )
        };
        assert!(run(None).await.ok);
        let result = run(Some(true)).await;
        assert!(result.ok, "{:?}", result.error);
        assert_eq!(result.tools.unwrap(), ["lookup"]);
        assert_eq!(result.mode, Some("allow_ask"));
        let readonly = run(Some(false)).await;
        assert!(readonly.ok && readonly.mode == Some("read_only"));
        std::fs::write(&binary, fixture.replace("lookup", "hermes_ask")).unwrap();
        assert!(!run(Some(false)).await.ok);
        std::fs::write(&binary, fixture.replace("\"id\":2", "\"id\":9")).unwrap();
        assert_eq!(run(Some(false)).await.error, Some(RPC_ERROR));
        std::fs::write(&binary, "#!/bin/sh\necho private-diagnostic >&2\nexit 2\n").unwrap();
        assert_eq!(run(Some(false)).await.error, Some(UNSUPPORTED));
    }
}
