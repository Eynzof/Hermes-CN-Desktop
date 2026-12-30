mod external;
mod output;
mod session;

use std::collections::BTreeMap;
use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, LazyLock};
use std::time::{SystemTime, UNIX_EPOCH};

pub use output::{SessionInfo, TerminalAttachResult};
use portable_pty::{CommandBuilder, PtySize};
use serde::{Deserialize, Serialize};
use session::TerminalManager;
use tauri::{AppHandle, Emitter, State};

use crate::process::runtime;
use crate::state::AppState;

const TERMINAL_EVENT: &str = "terminal-output";
const DEFAULT_COLS: u16 = 100;
const DEFAULT_ROWS: u16 = 30;
const MAX_COLS: u16 = 300;
const MAX_ROWS: u16 = 120;

static TERMINALS: LazyLock<Arc<TerminalManager>> = LazyLock::new(Arc::default);

pub(crate) fn shutdown() {
    TERMINALS.shutdown();
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalAttachInput {
    pub terminal_id: String,
    pub after_seq: Option<u64>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalStartInput {
    pub purpose: Option<String>,
    pub cwd: Option<String>,
    pub cols: Option<u16>,
    pub rows: Option<u16>,
    pub initial_input: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalStartResult {
    pub terminal_id: String,
    pub cwd: String,
    pub shell: String,
    pub profile: String,
    pub hermes_home: String,
    pub managed_runtime: Option<ManagedRuntimeSummary>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ManagedRuntimeSummary {
    pub runtime_version: String,
    pub executable_path: String,
    pub shim_dir: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalWriteInput {
    pub terminal_id: String,
    pub data: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalResizeInput {
    pub terminal_id: String,
    pub cols: u16,
    pub rows: u16,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalCloseInput {
    pub terminal_id: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalOpenExternalInput {
    pub purpose: Option<String>,
    pub cwd: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalOpenExternalResult {
    pub ok: bool,
    pub terminal: String,
    pub cwd: String,
    pub command: String,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct TerminalEventPayload {
    pub seq: u64,
    pub terminal_id: String,
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub data: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub exit_code: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

#[derive(Debug, Clone)]
struct TerminalContext {
    hermes_home: String,
    hermes_home_base: String,
    profile: String,
    api_base_url: String,
}

#[tauri::command]
pub async fn terminal_start(
    app: AppHandle,
    state: State<'_, AppState>,
    input: TerminalStartInput,
) -> Result<TerminalStartResult, String> {
    let context = {
        let inner = state.inner.lock().map_err(|e| e.to_string())?;
        crate::connection::require_local_filesystem(inner.connection_mode, "本机终端")
            .map_err(|e| e.to_string())?;
        TerminalContext {
            hermes_home: inner.hermes_home.clone(),
            hermes_home_base: inner.hermes_home_base.clone(),
            profile: inner.current_profile.clone(),
            api_base_url: inner.api_base_url.clone(),
        }
    };

    tauri::async_runtime::spawn_blocking(move || terminal_start_impl(app, context, input))
        .await
        .map_err(|e| format!("终端启动任务失败：{e}"))?
}

fn terminal_start_impl(
    app: AppHandle,
    context: TerminalContext,
    input: TerminalStartInput,
) -> Result<TerminalStartResult, String> {
    let cols = normalize_size(input.cols, DEFAULT_COLS, MAX_COLS);
    let rows = normalize_size(input.rows, DEFAULT_ROWS, MAX_ROWS);
    let cwd = resolve_cwd(input.cwd.as_deref(), &context)?;
    let shell = default_shell_program();
    let runtime_summary = prepare_managed_runtime_shim().transpose()?;
    let mut cmd = CommandBuilder::new(&shell);
    #[cfg(windows)]
    cmd.args(windows_shell_args(&shell));
    cmd.cwd(&cwd);
    apply_terminal_env(&mut cmd, &context, runtime_summary.as_ref(), &shell);

    let initial = initial_input_for(input.purpose.as_deref(), input.initial_input.as_deref());
    let result = TerminalStartResult {
        terminal_id: new_terminal_id(),
        cwd: cwd.to_string_lossy().to_string(),
        shell,
        profile: context.profile,
        hermes_home: context.hermes_home,
        managed_runtime: runtime_summary,
    };
    TERMINALS.start(
        cmd,
        PtySize {
            rows,
            cols,
            ..Default::default()
        },
        &result,
        initial,
        move |event| {
            let _ = app.emit(TERMINAL_EVENT, event);
        },
    )?;
    Ok(result)
}

fn require_local_terminal(state: &AppState) -> Result<(), String> {
    let mode = state
        .inner
        .lock()
        .map_err(|e| e.to_string())?
        .connection_mode;
    crate::connection::require_local_filesystem(mode, "本机终端").map_err(|e| e.to_string())
}

#[tauri::command]
pub fn terminal_list(state: State<'_, AppState>) -> Result<Vec<SessionInfo>, String> {
    require_local_terminal(&state)?;
    Ok(TERMINALS.list())
}

#[tauri::command]
pub fn terminal_attach(
    state: State<'_, AppState>,
    input: TerminalAttachInput,
) -> Result<TerminalAttachResult, String> {
    require_local_terminal(&state)?;
    TERMINALS.attach(&input.terminal_id, input.after_seq.unwrap_or_default())
}

#[tauri::command]
pub async fn terminal_open_external(
    state: State<'_, AppState>,
    input: TerminalOpenExternalInput,
) -> Result<TerminalOpenExternalResult, String> {
    let context = {
        let inner = state.inner.lock().map_err(|e| e.to_string())?;
        crate::connection::require_local_filesystem(inner.connection_mode, "本机外部终端")
            .map_err(|e| e.to_string())?;
        TerminalContext {
            hermes_home: inner.hermes_home.clone(),
            hermes_home_base: inner.hermes_home_base.clone(),
            profile: inner.current_profile.clone(),
            api_base_url: inner.api_base_url.clone(),
        }
    };

    tauri::async_runtime::spawn_blocking(move || external::open(context, input))
        .await
        .map_err(|e| format!("外部终端启动任务失败：{e}"))?
}

#[tauri::command]
pub async fn terminal_write(input: TerminalWriteInput) -> Result<bool, String> {
    TERMINALS.write_input(input.terminal_id, input.data).await?;
    Ok(true)
}

#[tauri::command]
pub fn terminal_resize(input: TerminalResizeInput) -> Result<bool, String> {
    TERMINALS.resize(
        &input.terminal_id,
        PtySize {
            cols: normalize_size(Some(input.cols), DEFAULT_COLS, MAX_COLS),
            rows: normalize_size(Some(input.rows), DEFAULT_ROWS, MAX_ROWS),
            ..Default::default()
        },
    )?;
    Ok(true)
}

#[tauri::command]
pub async fn terminal_close(input: TerminalCloseInput) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || TERMINALS.close(&input.terminal_id))
        .await
        .map_err(|e| format!("关闭终端任务失败：{e}"))?;
    Ok(true)
}

fn normalize_size(value: Option<u16>, fallback: u16, max: u16) -> u16 {
    value.unwrap_or(fallback).clamp(10, max)
}

#[cfg(any(windows, test))]
fn windows_shell(mut find: impl FnMut(&str) -> Option<PathBuf>) -> PathBuf {
    ["pwsh.exe", "powershell.exe", "cmd.exe"]
        .into_iter()
        .find_map(&mut find)
        .unwrap_or_else(|| PathBuf::from("cmd.exe"))
}

#[cfg(any(windows, test))]
const POWERSHELL_UTF8: &str = "[Console]::InputEncoding = [Console]::OutputEncoding = $OutputEncoding = [System.Text.UTF8Encoding]::new($false)";

#[cfg(any(windows, test))]
fn windows_shell_args(shell: &str) -> &'static [&'static str] {
    if Path::new(shell)
        .file_name()
        .is_some_and(|file| file.eq_ignore_ascii_case("cmd.exe"))
    {
        &["/D", "/K", "chcp 65001 >nul"]
    } else {
        &["-NoLogo", "-NoExit", "-Command", POWERSHELL_UTF8]
    }
}

#[cfg(windows)]
fn default_shell_program() -> String {
    windows_shell(crate::environment::find_on_path)
        .to_string_lossy()
        .into_owned()
}

#[cfg(not(windows))]
fn default_shell_program() -> String {
    env::var("SHELL")
        .ok()
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| {
            ["/bin/zsh", "/bin/bash"]
                .into_iter()
                .find(|path| Path::new(path).is_file())
                .unwrap_or("/bin/sh")
                .into()
        })
}

fn resolve_cwd(requested: Option<&str>, context: &TerminalContext) -> Result<PathBuf, String> {
    if let Some(value) = requested.map(str::trim).filter(|v| !v.is_empty()) {
        let path = PathBuf::from(value);
        if path.is_dir() {
            return Ok(path);
        }
        return Err(format!("目录不存在：{value}"));
    }

    if let Some(home) =
        crate::process::managed_env::isolated_home().map_err(|err| err.to_string())?
    {
        return Ok(home);
    }
    let candidates = [
        PathBuf::from(&context.hermes_home),
        PathBuf::from(&context.hermes_home_base),
        crate::process::managed_env::fallback_home().map_err(|err| err.to_string())?,
    ];

    for path in candidates {
        if path.as_os_str().is_empty() {
            continue;
        }
        if fs::create_dir_all(&path).is_ok() && path.is_dir() {
            return Ok(path);
        }
    }

    dirs::home_dir().ok_or_else(|| "无法确定终端工作目录。".to_string())
}

fn prepare_managed_runtime_shim() -> Option<Result<ManagedRuntimeSummary, String>> {
    let (record, cli) = runtime::current_runtime_with_cli()?;
    Some(cli.map(|_| {
        ManagedRuntimeSummary {
            runtime_version: record.runtime_version,
            executable_path: record.executable_path,
            shim_dir: runtime::runtime_root()
                .join("desktop-bin")
                .to_string_lossy()
                .to_string(),
        }
    }))
}

fn hermes_shim_path(summary: &ManagedRuntimeSummary) -> PathBuf {
    #[cfg(target_os = "windows")]
    {
        PathBuf::from(&summary.shim_dir).join("hermes.cmd")
    }

    #[cfg(not(target_os = "windows"))]
    {
        PathBuf::from(&summary.shim_dir).join("hermes")
    }
}

fn apply_terminal_env(
    cmd: &mut CommandBuilder,
    context: &TerminalContext,
    runtime_summary: Option<&ManagedRuntimeSummary>,
    shell: &str,
) {
    // CommandBuilder starts with all inherited variables. Apply a real
    // allowlist, including on Windows where it also imports registry values.
    cmd.env_clear();
    let vars = build_terminal_env(context, runtime_summary, shell);
    for (key, value) in vars {
        cmd.env(&key, &value);
    }
}

fn build_terminal_env(
    context: &TerminalContext,
    runtime_summary: Option<&ManagedRuntimeSummary>,
    shell: &str,
) -> BTreeMap<String, String> {
    let mut vars = BTreeMap::new();

    for (key, value) in env::vars_os() {
        if let (Ok(key), Ok(value)) = (key.into_string(), value.into_string()) {
            if should_forward_env(&key) {
                vars.insert(key, value);
            }
        }
    }
    ensure_terminal_encoding(&mut vars, cfg!(windows));
    apply_managed_policy(
        &mut vars,
        crate::process::managed_env::current_managed_policy_dir(),
    );

    vars.insert(
        "TERM".to_string(),
        env::var("TERM").unwrap_or_else(|_| "xterm-256color".to_string()),
    );
    vars.insert("COLORTERM".to_string(), "truecolor".to_string());
    vars.insert("CLICOLOR".to_string(), "1".to_string());
    vars.insert("CLICOLOR_FORCE".to_string(), "1".to_string());
    vars.insert("FORCE_COLOR".to_string(), "1".to_string());
    vars.insert("TERM_PROGRAM".to_string(), "Hermes Console".to_string());
    vars.insert("LSCOLORS".to_string(), "GxFxCxDxBxegedabagaced".to_string());
    vars.insert(
        "GREP_COLORS".to_string(),
        "mt=01;38;5;214:ms=01;38;5;214:mc=01;38;5;214:sl=:cx=:fn=38;5;81:ln=38;5;244:bn=38;5;144:se=38;5;244"
            .to_string(),
    );
    apply_color_prompt_env(&mut vars, shell);
    vars.insert("HERMES_DESKTOP_TERMINAL".to_string(), "1".to_string());
    vars.insert("HERMES_HOME".to_string(), context.hermes_home.clone());
    vars.insert("HERMES_PROFILE".to_string(), context.profile.clone());
    vars.insert(
        runtime::RUNTIME_ROOT_ENV.to_string(),
        runtime::runtime_root().to_string_lossy().to_string(),
    );
    vars.insert(
        "HERMES_GATEWAY_RUNTIME_DIR".to_string(),
        runtime::gateway_runtime_dir().to_string_lossy().to_string(),
    );
    vars.insert(
        "HERMES_GATEWAY_LOCK_DIR".to_string(),
        runtime::gateway_lock_dir().to_string_lossy().to_string(),
    );
    if !context.api_base_url.is_empty() {
        vars.insert(
            "HERMES_DASHBOARD_URL".to_string(),
            context.api_base_url.clone(),
        );
    }
    if let Some(webapp_dist) = crate::process::webapp_dist::current_webapp_dist_dir() {
        vars.insert(
            "HERMES_WEBAPP_DIST".to_string(),
            webapp_dist.to_string_lossy().to_string(),
        );
    }
    if let Some(web_dist) = runtime::current_dashboard_web_dist_dir() {
        vars.insert(
            "HERMES_WEB_DIST".to_string(),
            web_dist.to_string_lossy().to_string(),
        );
    }
    if let Some(skills_dir) = runtime::current_bundled_skills_dir() {
        vars.insert(
            "HERMES_BUNDLED_SKILLS".to_string(),
            skills_dir.to_string_lossy().to_string(),
        );
    }
    if let Some(plugins_dir) = runtime::current_bundled_plugins_dir() {
        vars.insert(
            "HERMES_BUNDLED_PLUGINS".to_string(),
            plugins_dir.to_string_lossy().to_string(),
        );
    }

    // Effective PATH so the in-app terminal matches the user's real one.
    // The shell is spawned non-login (no `-l`), so it will not rebuild PATH
    // from .zprofile itself — inject it even without a managed runtime,
    // overriding the GUI-truncated process PATH forwarded above.
    let effective = crate::path_resolver::effective_path_os()
        .to_string_lossy()
        .to_string();
    // Prepend the bundled node bin dir (P-032) so `hermes --tui`, `npx`, and
    // node-based MCP/lint tools resolve node/npm/npx in the in-app + external
    // terminal without a host Node install. HERMES_NODE/HERMES_TUI_DIR make
    // the TUI launcher deterministic and source-checkout-free.
    let mut path = effective;
    if let Some(node_bin) = runtime::current_node_bin_dir() {
        let node_bin = node_bin.to_string_lossy().into_owned();
        path = prepend_path(&node_bin, &path);
    }
    if let Some(node) = runtime::current_node_binary() {
        vars.insert(
            "HERMES_NODE".to_string(),
            node.to_string_lossy().into_owned(),
        );
    }
    if let Some(tui_dir) = runtime::current_tui_dir() {
        vars.insert(
            "HERMES_TUI_DIR".to_string(),
            tui_dir.to_string_lossy().into_owned(),
        );
    }
    vars.insert("PATH".to_string(), path.clone());

    if let Some(summary) = runtime_summary {
        vars.insert("PATH".to_string(), prepend_path(&summary.shim_dir, &path));
        vars.insert(
            "HERMES_MANAGED_RUNTIME".to_string(),
            summary.executable_path.clone(),
        );
    }

    vars
}

fn apply_color_prompt_env(vars: &mut BTreeMap<String, String>, shell: &str) {
    let shell_name = Path::new(shell)
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or(shell)
        .to_ascii_lowercase();

    if cfg!(target_os = "windows") {
        vars.insert("PROMPT".to_string(), "$E[38;5;214m$P$E[0m$G ".to_string());
    } else if shell_name.contains("zsh") {
        vars.insert(
            "PROMPT".to_string(),
            "%F{244}%n@%m%f %F{214}%1~%f %# ".to_string(),
        );
    } else if shell_name.contains("fish") {
        vars.insert("fish_color_cwd".to_string(), "yellow".to_string());
        vars.insert("fish_color_command".to_string(), "cyan".to_string());
        vars.insert("fish_color_param".to_string(), "normal".to_string());
    } else {
        vars.insert(
            "PS1".to_string(),
            "\\[\x1b[38;5;244m\\]\\u@\\h\\[\x1b[0m\\] \\[\x1b[38;5;214m\\]\\W\\[\x1b[0m\\] \\\\$ "
                .to_string(),
        );
    }
}

fn apply_managed_policy(vars: &mut BTreeMap<String, String>, registered: Option<PathBuf>) {
    if let Some(path) = registered {
        vars.insert(
            "HERMES_MANAGED_DIR".into(),
            path.to_string_lossy().into_owned(),
        );
    }
}

fn ensure_terminal_encoding(vars: &mut BTreeMap<String, String>, windows: bool) {
    let locale = ["LC_ALL", "LC_CTYPE", "LANG"]
        .into_iter()
        .filter_map(|key| vars.get(key))
        .find(|value| !value.trim().is_empty());
    if !locale.is_some_and(|value| value.to_ascii_lowercase().replace('-', "").contains("utf8")) {
        vars.insert("LC_CTYPE".into(), "UTF-8".into());
    }
    if windows {
        vars.insert("PYTHONUTF8".into(), "1".into());
        vars.insert("PYTHONIOENCODING".into(), "utf-8".into());
    }
}

fn should_forward_env(key: &str) -> bool {
    matches!(
        key,
        "PATH"
            | "HOME"
            | "USER"
            | "USERNAME"
            | "LOGNAME"
            | "SHELL"
            | "LANG"
            | "TMPDIR"
            | "TEMP"
            | "TMP"
            | "SystemRoot"
            | "USERPROFILE"
            | "APPDATA"
            | "LOCALAPPDATA"
            | "ComSpec"
            | "PATHEXT"
            | "SSH_AUTH_SOCK"
            | "EDITOR"
            | "VISUAL"
            | "ZDOTDIR"
            | "XDG_CONFIG_HOME"
            | "XDG_DATA_HOME"
            | "XDG_CACHE_HOME"
            | "SSL_CERT_FILE"
            | "SSL_CERT_DIR"
            | "REQUESTS_CA_BUNDLE"
            | "HERMES_MANAGED_DIR"
    ) || key.starts_with("LC_")
        || matches!(
            key.to_ascii_uppercase().as_str(),
            "HTTP_PROXY" | "HTTPS_PROXY" | "ALL_PROXY" | "NO_PROXY" | "DDGS_PROXY" | "PRIMP_PROXY"
        )
        || (cfg!(windows)
            && matches!(
                key.to_ascii_uppercase().as_str(),
                "SYSTEMROOT"
                    | "COMSPEC"
                    | "WINDIR"
                    | "PROGRAMDATA"
                    | "PROGRAMFILES"
                    | "PROGRAMFILES(X86)"
                    | "PROGRAMW6432"
                    | "HOMEDRIVE"
                    | "HOMEPATH"
                    | "PSMODULEPATH"
                    | "PROCESSOR_ARCHITECTURE"
                    | "NUMBER_OF_PROCESSORS"
                    | "OS"
                    | "USERDOMAIN"
            ))
}

fn prepend_path(dir: &str, existing: &str) -> String {
    let sep = if cfg!(target_os = "windows") {
        ";"
    } else {
        ":"
    };
    if existing.trim().is_empty() {
        dir.to_string()
    } else {
        format!("{dir}{sep}{existing}")
    }
}

fn initial_input_for(purpose: Option<&str>, explicit: Option<&str>) -> Option<String> {
    if let Some(value) = explicit.filter(|v| !v.is_empty()) {
        return Some(value.to_string());
    }

    match purpose {
        Some("gatewaySetup") | Some("gateway_setup") => Some("hermes gateway setup\r".to_string()),
        Some("gatewayStatus") | Some("gateway_status") => {
            Some("hermes gateway status\r".to_string())
        }
        _ => None,
    }
}

/// Decode as much valid UTF-8 as possible from `pending`, leaving only an
/// incomplete trailing multi-byte sequence (at most 3 bytes) in the buffer for
/// the next read to complete. Genuinely invalid bytes are replaced with the
/// Unicode replacement character so the stream can't stall.
fn drain_utf8(pending: &mut Vec<u8>) -> String {
    let mut out = String::new();
    loop {
        match std::str::from_utf8(pending) {
            Ok(valid) => {
                out.push_str(valid);
                pending.clear();
                return out;
            }
            Err(err) => {
                let valid_up_to = err.valid_up_to();
                // Bytes before `valid_up_to` are guaranteed valid UTF-8.
                out.push_str(
                    std::str::from_utf8(&pending[..valid_up_to])
                        .expect("prefix up to valid_up_to is valid UTF-8"),
                );
                match err.error_len() {
                    // Incomplete sequence at the end — keep it for the next read.
                    None => {
                        pending.drain(..valid_up_to);
                        return out;
                    }
                    // Genuinely invalid bytes — emit a replacement char, skip
                    // them, and keep decoding the remainder.
                    Some(bad_len) => {
                        out.push('\u{FFFD}');
                        pending.drain(..valid_up_to + bad_len);
                    }
                }
            }
        }
    }
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or_default()
}

fn new_terminal_id() -> String {
    static SEQ: AtomicU64 = AtomicU64::new(0);
    let millis = now_ms();
    // A monotonic counter keeps IDs unique even when two terminals start in the
    // same millisecond; otherwise the HashMap insert would silently overwrite
    // (and leak) the earlier session's PTY/child.
    let seq = SEQ.fetch_add(1, Ordering::Relaxed);
    format!("term-{millis}-{}-{seq}", std::process::id())
}

#[cfg(test)]
mod tests {
    use super::*;
    use pretty_assertions::assert_eq;

    #[cfg(unix)]
    use super::session::tests::test_terminal;

    #[cfg(unix)]
    #[tokio::test]
    #[serial_test::serial]
    async fn switching_backend_preserves_terminal_and_sleep_policy_until_exit() {
        use crate::prevent_sleep::{self, SleepPolicy};
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path().to_str().unwrap();
        let state = AppState::new();
        state.inner.lock().unwrap().hermes_home = home.to_owned();
        let conn = rusqlite::Connection::open(crate::ui_store::db_path(home)).unwrap();
        conn.execute_batch("PRAGMA journal_mode=WAL; CREATE TABLE example(id INTEGER);")
            .unwrap();
        let wal = format!("{}-wal", crate::ui_store::db_path(home).display());
        assert!(fs::metadata(&wal).unwrap().len() > 0);
        let pid = test_terminal("switch-test");
        prevent_sleep::apply_policy(SleepPolicy::default());
        let _lease = prevent_sleep::Guard::new("switch-test").unwrap();
        let before = prevent_sleep::status();
        assert!(before.active_work_leases > 0);
        crate::commands::connection::detach_current_backend(&state)
            .await
            .unwrap();
        assert_eq!(fs::metadata(wal).unwrap().len(), 0);
        assert!(TERMINALS
            .list()
            .iter()
            .any(|s| s.terminal_id == "switch-test"));
        assert!(!crate::process::process_util::pid_has_exited(pid));
        assert_eq!(prevent_sleep::status(), before);
        state.detach_for_exit();
        assert_eq!(prevent_sleep::status().active_work_leases, 0);
        assert!(crate::process::process_util::wait_for_pid_exit(
            pid,
            std::time::Duration::from_secs(2)
        ));
    }

    #[cfg(unix)]
    #[test]
    #[serial_test::serial]
    fn poisoned_shutdown_still_checkpoints_wal_and_closes_terminal_sessions() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().to_str().unwrap();
        let db = crate::ui_store::db_path(home);
        let conn = rusqlite::Connection::open(&db).unwrap();
        conn.execute_batch("PRAGMA journal_mode=WAL; CREATE TABLE sample(k INTEGER); INSERT INTO sample VALUES(1);").unwrap();
        let wal = format!("{}-wal", db.display());
        assert!(fs::metadata(&wal).unwrap().len() > 0);

        let pid = test_terminal("shutdown-test");
        let state = AppState::new();
        state.inner.lock().unwrap().hermes_home = home.to_string();
        let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _guard = state.inner.lock().unwrap();
            panic!("simulated command panic");
        }));
        assert!(state.inner.is_poisoned());
        state.detach_for_exit();
        assert!(TERMINALS.list().is_empty());
        assert_eq!(fs::metadata(&wal).unwrap().len(), 0);
        assert!(crate::process::process_util::wait_for_pid_exit(
            pid,
            std::time::Duration::from_secs(2)
        ));
    }

    #[test]
    fn shell_preference_and_encoding_are_host_independent() {
        let choose = |available: &[&str]| {
            windows_shell(|name| available.contains(&name).then(|| PathBuf::from(name)))
        };
        assert_eq!(
            choose(&["powershell.exe", "pwsh.exe"]),
            PathBuf::from("pwsh.exe")
        );
        assert_eq!(choose(&["powershell.exe"]), PathBuf::from("powershell.exe"));
        assert_eq!(choose(&[]), PathBuf::from("cmd.exe"));
        assert!(windows_shell_args("cmd.exe").join(" ").contains("65001"));
        for exe in ["pwsh.exe", "powershell.exe"] {
            let args = windows_shell_args(exe).join(" ");
            assert!(args.contains("UTF8Encoding") && args.contains("-NoExit"));
        }
        let mut vars = BTreeMap::from([("LANG".into(), "C".into())]);
        ensure_terminal_encoding(&mut vars, true);
        assert_eq!(vars["LC_CTYPE"], "UTF-8");
        assert_eq!(vars["PYTHONUTF8"], "1");
        assert_eq!(vars["PYTHONIOENCODING"], "utf-8");
        vars.clear();
        vars.insert("LANG".into(), "zh_CN.utf8".into());
        ensure_terminal_encoding(&mut vars, false);
        assert!(!vars.contains_key("LC_CTYPE"));
        assert!(!vars.contains_key("PYTHONUTF8"));
    }

    #[test]
    #[serial_test::serial]
    fn pty_builder_drops_unlisted_environment_and_prefers_registered_policy() {
        let context = TerminalContext {
            hermes_home: "home".into(),
            hermes_home_base: "base".into(),
            profile: "sample".into(),
            api_base_url: String::new(),
        };
        let mut cmd = CommandBuilder::new("shell");
        cmd.env("UNLISTED_TEST_VALUE", "sentinel");
        apply_terminal_env(&mut cmd, &context, None, "shell");
        assert!(cmd.get_env("UNLISTED_TEST_VALUE").is_none());
        assert_eq!(cmd.get_env("HERMES_PROFILE").unwrap(), "sample");
        let mut vars = BTreeMap::from([("HERMES_MANAGED_DIR".into(), "parent".into())]);
        apply_managed_policy(&mut vars, Some(PathBuf::from("registered")));
        assert_eq!(vars["HERMES_MANAGED_DIR"], "registered");
    }

    #[test]
    fn terminal_input_camel_case_and_legacy_commands() {
        let input: TerminalAttachInput =
            serde_json::from_value(serde_json::json!({"terminalId":"t"})).unwrap();
        assert_eq!(input.after_seq, None);
        let input: TerminalAttachInput =
            serde_json::from_value(serde_json::json!({"terminalId":"t","afterSeq":42})).unwrap();
        assert_eq!(input.after_seq, Some(42));
        assert_eq!(initial_input_for(Some("shell"), None), None);
        assert_eq!(
            initial_input_for(Some("gatewaySetup"), None).as_deref(),
            Some("hermes gateway setup\r")
        );
        assert_eq!(
            initial_input_for(Some("gatewayStatus"), Some("custom")).as_deref(),
            Some("custom")
        );
    }

    #[test]
    fn forwards_only_terminal_tooling_and_proxy_variables() {
        for name in [
            "HTTP_PROXY",
            "HTTPS_PROXY",
            "ALL_PROXY",
            "NO_PROXY",
            "DDGS_PROXY",
            "PRIMP_PROXY",
        ] {
            assert!(should_forward_env(name), "{name}");
            assert!(should_forward_env(&name.to_ascii_lowercase()), "{name}");
        }
        for name in [
            "SSH_AUTH_SOCK",
            "EDITOR",
            "VISUAL",
            "XDG_CONFIG_HOME",
            "XDG_DATA_HOME",
            "XDG_CACHE_HOME",
            "SSL_CERT_FILE",
            "SSL_CERT_DIR",
            "REQUESTS_CA_BUNDLE",
            "ZDOTDIR",
            "HERMES_MANAGED_DIR",
        ] {
            assert!(should_forward_env(name), "{name}");
        }
        for name in [
            "HERMES_GATEWAY_TOKEN",
            "OTHER_PROXY",
            "SSH_PRIVATE_KEY",
            "PATH_EXTRA",
        ] {
            assert!(!should_forward_env(name), "{name}");
        }
    }

    #[test]
    fn drain_utf8_passes_through_ascii() {
        let mut pending = b"hello".to_vec();
        assert_eq!(drain_utf8(&mut pending), "hello");
        assert!(pending.is_empty());
    }

    #[test]
    fn drain_utf8_keeps_incomplete_trailing_sequence() {
        // "中" is 0xE4 0xB8 0xAD. Feed only the first two bytes.
        let full = "中".as_bytes();
        let mut pending = full[..2].to_vec();
        // Nothing decodable yet; both bytes are retained for the next read.
        assert_eq!(drain_utf8(&mut pending), "");
        assert_eq!(pending, full[..2].to_vec());

        // Supply the final byte: the full character now decodes.
        pending.push(full[2]);
        assert_eq!(drain_utf8(&mut pending), "中");
        assert!(pending.is_empty());
    }

    #[test]
    fn drain_utf8_splits_multibyte_across_chunk_boundary() {
        // A chunk that ends mid-character must not corrupt it.
        let text = "héllo世界";
        let bytes = text.as_bytes();
        let mut decoded = String::new();
        let mut pending = Vec::new();
        // Feed one byte at a time — the worst-case split.
        for &b in bytes {
            pending.push(b);
            decoded.push_str(&drain_utf8(&mut pending));
        }
        assert_eq!(decoded, text);
        assert!(pending.is_empty());
    }

    #[test]
    fn drain_utf8_replaces_invalid_bytes_without_stalling() {
        // 0xFF is never valid UTF-8; it must be replaced, not retained forever.
        let mut pending = vec![b'a', 0xFF, b'b'];
        assert_eq!(drain_utf8(&mut pending), "a\u{FFFD}b");
        assert!(pending.is_empty());
    }

    #[test]
    fn new_terminal_id_is_unique_within_same_millisecond() {
        let ids: Vec<String> = (0..1000).map(|_| new_terminal_id()).collect();
        let mut sorted = ids.clone();
        sorted.sort();
        sorted.dedup();
        assert_eq!(sorted.len(), ids.len(), "terminal ids must be unique");
    }

    #[test]
    #[serial_test::serial]
    fn build_terminal_env_contains_managed_runtime_context() {
        let context = TerminalContext {
            hermes_home: "/tmp/hermes-home/default".to_string(),
            hermes_home_base: "/tmp/hermes-home".to_string(),
            profile: "default".to_string(),
            api_base_url: "http://127.0.0.1:9120".to_string(),
        };
        let runtime = ManagedRuntimeSummary {
            runtime_version: "1.2.3".to_string(),
            executable_path: "/runtime/hermes".to_string(),
            shim_dir: "/runtime/desktop-bin".to_string(),
        };

        let env_vars = build_terminal_env(&context, Some(&runtime), "/bin/zsh");

        assert_eq!(
            env_vars.get(runtime::RUNTIME_ROOT_ENV).map(String::as_str),
            Some(runtime::runtime_root().to_string_lossy().as_ref())
        );
        assert_eq!(
            env_vars.get("HERMES_HOME").map(String::as_str),
            Some("/tmp/hermes-home/default")
        );
        assert_eq!(
            env_vars.get("HERMES_PROFILE").map(String::as_str),
            Some("default")
        );
        assert_eq!(
            env_vars.get("HERMES_DASHBOARD_URL").map(String::as_str),
            Some("http://127.0.0.1:9120")
        );
        assert_eq!(
            env_vars.get("HERMES_MANAGED_RUNTIME").map(String::as_str),
            Some("/runtime/hermes")
        );
        assert!(
            env_vars
                .get("PATH")
                .is_some_and(|path| path.starts_with("/runtime/desktop-bin")),
            "PATH should start with managed runtime shim dir"
        );
    }

    // 没有 managed runtime 时终端同样要拿到有效 PATH：shell 以非登录方式
    // 启动，不会自己重建 PATH，缺了注入就只剩 GUI 精简 PATH。
    #[test]
    #[serial_test::serial]
    fn build_terminal_env_sets_effective_path_without_managed_runtime() {
        let context = TerminalContext {
            hermes_home: "/tmp/hermes-home/default".to_string(),
            hermes_home_base: "/tmp/hermes-home".to_string(),
            profile: "default".to_string(),
            api_base_url: String::new(),
        };

        let env_vars = build_terminal_env(&context, None, "/bin/zsh");

        let expected = crate::path_resolver::effective_path_os()
            .to_string_lossy()
            .to_string();
        assert_eq!(env_vars.get("PATH"), Some(&expected));
        assert!(!env_vars.contains_key("HERMES_MANAGED_RUNTIME"));
    }
}
