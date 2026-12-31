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
    /// Negotiated once, when the PTY starts. Older callers omit this field.
    #[serde(default)]
    pub appearance: Option<String>,
    /// Optional explicit owner profile (e.g. session preview rail). Defaults to active profile.
    #[serde(default)]
    pub profile: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalStartResult {
    pub terminal_id: String,
    pub cwd: String,
    pub shell: String,
    pub profile: String,
    pub hermes_home: String,
    /// The managed CLI entrypoint on PATH, not the underlying kernel binary.
    pub hermes_bin: Option<String>,
    pub hermes_ready: bool,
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
    /// Optional explicit owner profile (e.g. session preview rail). Defaults to active profile.
    #[serde(default)]
    pub profile: Option<String>,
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

fn resolve_terminal_context(
    state: &AppState,
    feature: &str,
    requested_profile: Option<&str>,
) -> Result<TerminalContext, String> {
    let requested = requested_profile.map(str::trim).filter(|p| !p.is_empty());
    let inner = state
        .inner
        .lock()
        .map_err(|e| crate::error::AppError::from(e).to_string())?;
    crate::connection::require_local_filesystem(inner.connection_mode, feature)
        .map_err(|e| e.to_string())?;
    let (profile, hermes_home) = match requested {
        None => (inner.current_profile.clone(), inner.hermes_home.clone()),
        Some(profile) if profile == inner.current_profile => {
            (inner.current_profile.clone(), inner.hermes_home.clone())
        }
        Some(profile) => {
            if !crate::profile_name::is_valid_profile_name(profile) {
                return Err(format!("档案名称无效：{profile}"));
            }
            super::profiles::require_profile(&inner, profile).map_err(|e| e.to_string())?;
            if inner.hermes_home_base.trim().is_empty() {
                return Err(format!("尚未设置数据目录，无法打开档案「{profile}」的终端"));
            }
            let target = super::profiles::profile_hermes_home(&inner.hermes_home_base, profile);
            if profile != "default" && !target.is_dir() {
                return Err(format!("找不到档案目录：{}", target.display()));
            }
            (profile.to_string(), target.to_string_lossy().into_owned())
        }
    };
    Ok(TerminalContext {
        hermes_home,
        hermes_home_base: inner.hermes_home_base.clone(),
        profile,
        api_base_url: inner.api_base_url.clone(),
    })
}

#[tauri::command]
pub async fn terminal_start(
    app: AppHandle,
    state: State<'_, AppState>,
    input: TerminalStartInput,
) -> Result<TerminalStartResult, String> {
    let context = resolve_terminal_context(&state, "本机终端", input.profile.as_deref())?;

    tauri::async_runtime::spawn_blocking(move || terminal_start_impl(app, context, input))
        .await
        .map_err(|e| crate::error::logged_error("终端启动任务失败，请重试", e))?
}

fn terminal_start_impl(
    app: AppHandle,
    context: TerminalContext,
    input: TerminalStartInput,
) -> Result<TerminalStartResult, String> {
    let cols = normalize_size(input.cols, DEFAULT_COLS, MAX_COLS);
    let rows = normalize_size(input.rows, DEFAULT_ROWS, MAX_ROWS);
    let (cmd, result) = prepare_start(
        context,
        &input,
        default_shell_program(),
        prepare_managed_runtime_shim()?,
    )?;
    let initial = initial_input_for(input.purpose.as_deref(), input.initial_input.as_deref());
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

fn prepare_start(
    context: TerminalContext,
    input: &TerminalStartInput,
    shell: String,
    runtime_summary: Option<ManagedRuntimeSummary>,
) -> Result<(CommandBuilder, TerminalStartResult), String> {
    let (context, cwd) = context.resolve_paths(input.cwd.as_deref())?;
    let mut cmd = CommandBuilder::new(&shell);
    #[cfg(windows)]
    cmd.args(windows_shell_args(&shell));
    cmd.cwd(&cwd);
    apply_terminal_env(&mut cmd, &context, runtime_summary.as_ref(), &shell)?;
    match input.appearance.as_deref() {
        Some("light") => cmd.env("COLORFGBG", "0;15"),
        Some("dark") => cmd.env("COLORFGBG", "15;0"),
        _ => {}
    }
    let hermes_bin = runtime_summary
        .as_ref()
        .map(|summary| hermes_shim_path(summary).to_string_lossy().into_owned());
    let result = TerminalStartResult {
        terminal_id: new_terminal_id(),
        cwd: cwd.to_string_lossy().to_string(),
        shell,
        profile: context.profile,
        hermes_home: context.hermes_home,
        hermes_ready: hermes_bin.is_some(),
        hermes_bin,
        managed_runtime: runtime_summary,
    };
    Ok((cmd, result))
}

fn require_local_terminal(state: &AppState) -> Result<(), String> {
    let mode = state
        .inner
        .lock()
        .map_err(|e| crate::error::AppError::from(e).to_string())?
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
    let context = resolve_terminal_context(&state, "本机外部终端", input.profile.as_deref())?;

    tauri::async_runtime::spawn_blocking(move || external::open(context, input))
        .await
        .map_err(|e| crate::error::logged_error("外部终端启动任务失败，请重试", e))?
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
        .map_err(|e| crate::error::logged_error("关闭终端任务失败，请重试", e))?;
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
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(|| {
            ["/bin/zsh", "/bin/bash"]
                .into_iter()
                .find(|path| Path::new(path).is_file())
                .unwrap_or("/bin/sh")
                .into()
        })
}

impl TerminalContext {
    // Resolve home even for explicit working directories. The child and all
    // session snapshots must agree, including during early/offline startup.
    fn resolve_paths(mut self, requested: Option<&str>) -> Result<(Self, PathBuf), String> {
        let absolute =
            |path: &Path| std::path::absolute(path).map_err(|e| format!("无法解析终端目录：{e}"));
        let cwd = if let Some(value) = requested.filter(|v| !v.trim().is_empty()) {
            // Prefer the exact tab path. Trailing spaces are legal on Unix.
            let path = [Path::new(value), Path::new(value.trim())]
                .into_iter()
                .find(|path| path.is_dir())
                .ok_or_else(|| format!("目录不存在：{value}"))?;
            Some(absolute(path)?)
        } else {
            None
        };

        let home = match crate::process::managed_env::isolated_home().map_err(|e| e.to_string())? {
            Some(registered) => registered,
            None => {
                let home = [&self.hermes_home, &self.hermes_home_base]
                    .into_iter()
                    .find(|path| !path.trim().is_empty())
                    .map_or_else(runtime::hermes_home_dir, PathBuf::from);
                fs::create_dir_all(&home)
                    .map_err(|e| format!("无法打开 Hermes 目录 {}：{e}", home.display()))?;
                home
            }
        };
        let home = absolute(&home)?;
        self.hermes_home = home.to_string_lossy().into_owned();
        Ok((self, cwd.unwrap_or(home)))
    }
}

fn prepare_managed_runtime_shim() -> Result<Option<ManagedRuntimeSummary>, String> {
    let Some((record, cli)) = runtime::current_runtime_with_cli() else {
        return Ok(None);
    };
    cli?;
    let shim_dir = std::path::absolute(runtime::desktop_cli_dir())
        .map_err(|e| format!("无法解析 Hermes 命令目录：{e}"))?;
    Ok(Some(ManagedRuntimeSummary {
        runtime_version: record.runtime_version,
        executable_path: record.executable_path,
        shim_dir: shim_dir.to_string_lossy().into_owned(),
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
) -> Result<(), String> {
    // CommandBuilder starts with all inherited variables. Apply a real
    // allowlist, including on Windows where it also imports registry values.
    cmd.env_clear();
    let vars = build_terminal_env(context, runtime_summary, shell)?;
    for (key, value) in vars {
        cmd.env(&key, &value);
    }
    Ok(())
}

fn build_terminal_env(
    context: &TerminalContext,
    runtime_summary: Option<&ManagedRuntimeSummary>,
    shell: &str,
) -> Result<BTreeMap<String, String>, String> {
    let mut vars = BTreeMap::new();

    for (key, value) in env::vars_os() {
        if let (Ok(key), Ok(value)) = (key.into_string(), value.into_string()) {
            // Windows names are case-insensitive. Fold them before applying
            // defaults so e.g. "Prompt" and "PROMPT" cannot compete.
            let key = if cfg!(windows) {
                key.to_ascii_uppercase()
            } else {
                key
            };
            if should_forward_env(&key) && !value.trim().is_empty() {
                vars.insert(key, value);
            }
        }
    }
    ensure_terminal_encoding(&mut vars, cfg!(windows));
    apply_managed_policy(
        &mut vars,
        crate::process::managed_env::current_managed_policy_dir(),
    );

    vars.entry("TERM".into())
        .or_insert_with(|| "xterm-256color".into());
    vars.insert("TERM_PROGRAM".to_string(), "Hermes Console".to_string());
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
    let mut path = crate::path_resolver::effective_entries();
    path.retain(|dir| dir.is_absolute());
    // Prepend the bundled node bin dir (P-032) so `hermes --tui`, `npx`, and
    // node-based MCP/lint tools resolve node/npm/npx in the in-app + external
    // terminal without a host Node install. HERMES_NODE/HERMES_TUI_DIR make
    // the TUI launcher deterministic and source-checkout-free.
    if let Some(node_bin) = runtime::current_node_bin_dir() {
        path.retain(|dir| dir != &node_bin);
        path.insert(0, node_bin);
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
    if let Some(summary) = runtime_summary {
        let shim = PathBuf::from(&summary.shim_dir);
        path.retain(|dir| dir != &shim);
        path.insert(0, shim);
        vars.insert(
            "HERMES_MANAGED_RUNTIME".to_string(),
            summary.executable_path.clone(),
        );
    }

    // Use platform PATH quoting, and never split a managed directory with
    // a literal ':' on Unix into two unintended search locations.
    let path = env::join_paths(path).map_err(|e| format!("无法设置终端 PATH：{e}"))?;
    vars.insert("PATH".into(), path.to_string_lossy().into_owned());
    vars.retain(|_, value| !value.trim().is_empty());
    Ok(vars)
}

fn apply_color_prompt_env(vars: &mut BTreeMap<String, String>, shell: &str) {
    if vars.contains_key("NO_COLOR")
        || ["CLICOLOR", "FORCE_COLOR"]
            .iter()
            .any(|key| vars.get(*key).is_some_and(|value| value == "0"))
    {
        return;
    }
    let has_ps1 = vars.contains_key("PS1");
    let mut default = |key: &str, value: &str| {
        vars.entry(key.into()).or_insert_with(|| value.into());
    };
    default("COLORTERM", "truecolor");
    default("CLICOLOR", "1");
    default("CLICOLOR_FORCE", "1");
    default("FORCE_COLOR", "1");
    default("LSCOLORS", "GxFxCxDxBxegedabagaced");
    default(
        "GREP_COLORS",
        "mt=01;33:ms=01;33:mc=01;33:sl=:cx=:fn=36:ln=34:bn=34:se=0",
    );
    let shell_name = Path::new(shell)
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or(shell)
        .to_ascii_lowercase();

    if matches!(
        shell_name.as_str(),
        "cmd.exe" | "powershell.exe" | "pwsh.exe"
    ) {
        default("PROMPT", "$E[36m$P$E[0m$G ");
    } else if shell_name.contains("zsh") {
        if !has_ps1 {
            default("PROMPT", "%F{cyan}%n@%m%f %F{blue}%1~%f %# ");
        }
    } else if shell_name.contains("fish") {
        default("fish_color_cwd", "yellow");
        default("fish_color_command", "cyan");
        default("fish_color_param", "normal");
    } else {
        default(
            "PS1",
            "\\[\x1b[36m\\]\\u@\\h\\[\x1b[0m\\] \\[\x1b[34m\\]\\W\\[\x1b[0m\\] \\$ ",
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
        vars.entry("LC_CTYPE".into())
            .or_insert_with(|| "UTF-8".into());
    }
    if windows {
        vars.entry("PYTHONUTF8".into())
            .or_insert_with(|| "1".into());
        vars.entry("PYTHONIOENCODING".into())
            .or_insert_with(|| "utf-8".into());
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
            | "TERM"
            | "COLORTERM"
            | "COLORFGBG"
            | "CLICOLOR"
            | "CLICOLOR_FORCE"
            | "FORCE_COLOR"
            | "NO_COLOR"
            | "LSCOLORS"
            | "LS_COLORS"
            | "GREP_COLORS"
            | "PS1"
            | "PROMPT"
            | "fish_color_cwd"
            | "fish_color_command"
            | "fish_color_param"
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
    ) || (key.starts_with("LC_") && key.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_'))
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
                    | "PYTHONUTF8"
                    | "PYTHONIOENCODING"
                    | "PROCESSOR_ARCHITECTURE"
                    | "NUMBER_OF_PROCESSORS"
                    | "OS"
                    | "USERDOMAIN"
            ))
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

    fn test_context(root: &Path) -> TerminalContext {
        let home = root.join("hermes-home").display().to_string();
        TerminalContext {
            hermes_home: home.clone(),
            hermes_home_base: home,
            profile: "default".into(),
            api_base_url: String::new(),
        }
    }

    #[test]
    #[serial_test::serial]
    fn start_negotiates_only_known_appearances_on_the_pty() {
        let dir = tempfile::tempdir().unwrap();
        let context = test_context(dir.path());
        let inherited = env::var("COLORFGBG").ok().filter(|v| !v.trim().is_empty());
        for (json, expected) in [
            (serde_json::json!({"appearance":"light"}), Some("0;15")),
            (serde_json::json!({"appearance":"dark"}), Some("15;0")),
            (serde_json::json!({}), inherited.as_deref()),
            (
                serde_json::json!({"appearance":"light; echo x"}),
                inherited.as_deref(),
            ),
        ] {
            let input = serde_json::from_value(json).unwrap();
            let (cmd, _) = prepare_start(context.clone(), &input, "bash".into(), None).unwrap();
            assert_eq!(cmd.get_env("COLORFGBG").and_then(|v| v.to_str()), expected);
        }
    }

    #[test]
    fn default_grep_and_prompts_use_the_terminal_palette() {
        for (shell, key, foreground, reset) in [
            ("cmd.exe", "PROMPT", "$E[36m", "$E[0m"),
            ("bash", "PS1", "\x1b[36m", "\x1b[0m"),
            ("zsh", "PROMPT", "%F{cyan}", "%f"),
        ] {
            let mut vars = BTreeMap::new();
            apply_color_prompt_env(&mut vars, shell);
            assert!(!vars["GREP_COLORS"].contains("38;5;"));
            assert!(vars["GREP_COLORS"].contains("mt=01;33"));
            let prompt = &vars[key];
            assert!(
                prompt.contains(foreground) && prompt.contains(reset),
                "{prompt}"
            );
            assert!(
                !prompt.contains("38;5;") && !prompt.contains("214") && !prompt.contains("244")
            );
        }
    }

    #[test]
    fn color_defaults_respect_custom_prompts() {
        for (shell, key) in [
            ("cmd.exe", "PROMPT"),
            ("bash", "PS1"),
            ("zsh", "PROMPT"),
            ("fish", "fish_color_cwd"),
        ] {
            let mut vars = BTreeMap::from([
                (key.to_string(), "custom".into()),
                ("GREP_COLORS".into(), "mt=32".into()),
                ("COLORFGBG".into(), "2;7".into()),
            ]);
            apply_color_prompt_env(&mut vars, shell);
            assert_eq!(vars[key], "custom");
            assert_eq!(vars["GREP_COLORS"], "mt=32");
            assert_eq!(vars["COLORFGBG"], "2;7");
        }
        for (key, value) in [("NO_COLOR", "1"), ("CLICOLOR", "0"), ("FORCE_COLOR", "0")] {
            let mut vars = BTreeMap::from([(key.to_string(), value.to_string())]);
            apply_color_prompt_env(&mut vars, "bash");
            assert_eq!(vars.len(), 1);
            assert_eq!(vars[key], value);
        }
    }

    pub(super) fn test_cli(root: &Path) -> ManagedRuntimeSummary {
        let bin = root.join("User's CLI; $HOME").join("desktop-bin");
        fs::create_dir_all(&bin).unwrap();
        let runtime = ManagedRuntimeSummary {
            runtime_version: "1.2.3".into(),
            executable_path: root.join("kernel").display().to_string(),
            shim_dir: bin.display().to_string(),
        };
        let shim = hermes_shim_path(&runtime);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::write(
                &shim,
                "#!/bin/sh\nprintf '%s|%s' \"$PWD\" \"$HERMES_HOME\"\n",
            )
            .unwrap();
            fs::set_permissions(&shim, fs::Permissions::from_mode(0o700)).unwrap();
        }
        #[cfg(windows)]
        fs::write(&shim, "@echo off\r\n").unwrap();
        runtime
    }

    #[test]
    #[serial_test::serial]
    fn start_reports_the_cli_on_path_and_the_home_used_by_the_shell() {
        let dir = tempfile::tempdir().unwrap();
        let context = test_context(dir.path());
        let input = serde_json::from_value(serde_json::json!({})).unwrap();
        let runtime = test_cli(dir.path());
        let bin = PathBuf::from(&runtime.shim_dir);
        let shim = bin.join(if cfg!(windows) {
            "hermes.cmd"
        } else {
            "hermes"
        });
        let (cmd, result) =
            prepare_start(context.clone(), &input, "sh".into(), Some(runtime)).unwrap();
        let json = serde_json::to_value(&result).unwrap();
        assert_eq!(json["cwd"], context.hermes_home);
        assert_eq!(json["hermesHome"], context.hermes_home);
        assert_eq!(
            cmd.get_env("HERMES_HOME").unwrap(),
            context.hermes_home.as_str()
        );
        assert_eq!(
            env::split_paths(cmd.get_env("PATH").unwrap()).next(),
            Some(bin)
        );
        assert_eq!(json["hermesBin"], serde_json::json!(shim));
        assert_eq!(json["hermesReady"], true);
        assert_eq!(json["managedRuntime"]["runtimeVersion"], "1.2.3");
        let (_, result) = prepare_start(context, &input, "sh".into(), None).unwrap();
        let json = serde_json::to_value(result).unwrap();
        assert_eq!(json.get("hermesBin"), Some(&serde_json::Value::Null));
        assert_eq!(json["hermesReady"], false);
    }

    #[cfg(unix)]
    #[test]
    #[serial_test::serial]
    fn real_pty_runs_the_managed_cli_and_replays_its_launch_metadata() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let mut context = test_context(&root);
        context.profile = "work".into();
        let home = root.join("hermes-home/profiles/work");
        context.hermes_home = home.display().to_string();
        let input = serde_json::from_value(serde_json::json!({"appearance":"dark"})).unwrap();
        let (mut cmd, start) =
            prepare_start(context, &input, "/bin/sh".into(), Some(test_cli(&root))).unwrap();
        cmd.args([
            "-c",
            r#"printf '%s|%s|' "$COLORFGBG" "$HERMES_PROFILE"; hermes"#,
        ]);
        let manager = Arc::new(TerminalManager::default());
        let (tx, rx) = std::sync::mpsc::channel();
        manager
            .start(cmd, PtySize::default(), &start, None, move |event| {
                if event.kind == "exit" {
                    let _ = tx.send(event.exit_code);
                }
            })
            .unwrap();
        assert_eq!(
            rx.recv_timeout(std::time::Duration::from_secs(5)).unwrap(),
            Some(0)
        );
        let replay = manager.attach(&start.terminal_id, 0).unwrap();
        let data: String = replay
            .chunks
            .iter()
            .filter_map(|c| c.data.as_deref())
            .collect();
        assert_eq!(
            data,
            format!("15;0|work|{}|{}", home.display(), home.display())
        );
        let start = serde_json::to_value(start).unwrap();
        for info in [
            serde_json::to_value(&manager.list()[0]).unwrap(),
            serde_json::to_value(replay).unwrap(),
        ] {
            for key in ["hermesHome", "hermesBin", "hermesReady"] {
                assert_eq!(&info[key], &start[key]);
            }
            assert_eq!(info["alive"], false);
        }
    }

    #[cfg(unix)]
    #[test]
    #[serial_test::serial]
    fn a_colon_in_the_unix_shim_directory_cannot_add_a_search_path() {
        let dir = tempfile::tempdir().unwrap();
        let runtime = test_cli(&dir.path().join("two:paths"));
        let context = test_context(dir.path());
        assert!(build_terminal_env(&context, Some(&runtime), "bash").is_err());
    }

    #[test]
    #[serial_test::serial]
    fn empty_home_falls_back_consistently_even_with_an_explicit_cwd() {
        let dir = tempfile::tempdir().unwrap();
        let mut context = test_context(dir.path());
        context.hermes_home.clear();
        context.profile.clear();
        let home = Path::new(&context.hermes_home_base);
        for cwd in [None, Some(dir.path())] {
            let input = serde_json::from_value(serde_json::json!({"cwd":cwd})).unwrap();
            let (cmd, result) = prepare_start(context.clone(), &input, "sh".into(), None).unwrap();
            assert_eq!(Path::new(&result.cwd), cwd.unwrap_or(home));
            assert!(home.is_dir());
            assert_eq!(Path::new(&result.hermes_home), home);
            assert_eq!(cmd.get_env("HERMES_HOME"), Some(home.as_os_str()));
            assert!(cmd.get_env("HERMES_PROFILE").is_none());
            assert!(cmd
                .iter_full_env_as_str()
                .all(|(_, v)| !v.trim().is_empty()));
        }
    }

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
        apply_terminal_env(&mut cmd, &context, None, "shell").unwrap();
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
            "COLORFGBG",
            "GREP_COLORS",
            "PS1",
            "PROMPT",
            "NO_COLOR",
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
            "LC_NAME; echo bad",
            "PROMPT_COMMAND",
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

        let env_vars = build_terminal_env(&context, Some(&runtime), "/bin/zsh").unwrap();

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

        let env_vars = build_terminal_env(&context, None, "/bin/zsh").unwrap();

        let expected = crate::path_resolver::effective_path_os()
            .to_string_lossy()
            .to_string();
        assert_eq!(env_vars.get("PATH"), Some(&expected));
        assert!(!env_vars.contains_key("HERMES_MANAGED_RUNTIME"));
    }

    #[test]
    #[serial_test::serial]
    fn resolve_terminal_context_respects_explicit_owner_profile_and_rejects_invalid() {
        let dir = tempfile::tempdir().unwrap();
        let base = dir.path().to_string_lossy().to_string();
        let master = dir.path().join("profiles").join("master");
        let work = dir.path().join("profiles").join("work");
        fs::create_dir_all(&master).unwrap();
        fs::create_dir_all(&work).unwrap();

        let state = AppState::new();
        {
            let mut inner = state.inner.lock().unwrap();
            inner.connection_mode = crate::connection::ConnectionMode::Managed;
            inner.hermes_home_base = base.clone();
            inner.hermes_home = master.to_string_lossy().to_string();
            inner.current_profile = "master".to_string();
            inner.api_base_url = "http://127.0.0.1:9120".to_string();
        }

        // Omitted profile falls back to active profile ("master").
        let fallback = resolve_terminal_context(&state, "本机终端", None).unwrap();
        assert_eq!(fallback.profile, "master");
        assert_eq!(fallback.hermes_home, master.to_string_lossy());

        // Explicit default profile resolves root hermes_home and HERMES_PROFILE=default.
        let default_ctx = resolve_terminal_context(&state, "本机终端", Some("default")).unwrap();
        assert_eq!(default_ctx.profile, "default");
        assert_eq!(default_ctx.hermes_home, base);
        let default_env = build_terminal_env(&default_ctx, None, "/bin/zsh").unwrap();
        assert_eq!(
            default_env.get("HERMES_PROFILE").map(String::as_str),
            Some("default")
        );
        assert_eq!(
            default_env.get("HERMES_HOME").map(String::as_str),
            Some(base.as_str())
        );

        // Explicit sibling named profile resolves profiles/<name>.
        let work_ctx = resolve_terminal_context(&state, "本机外部终端", Some("work")).unwrap();
        assert_eq!(work_ctx.profile, "work");
        assert_eq!(work_ctx.hermes_home, work.to_string_lossy());
        let work_env = build_terminal_env(&work_ctx, None, "/bin/zsh").unwrap();
        assert_eq!(
            work_env.get("HERMES_PROFILE").map(String::as_str),
            Some("work")
        );
        assert_eq!(
            work_env.get("HERMES_HOME").map(String::as_str),
            Some(work.to_string_lossy().as_ref())
        );

        // Traversal or nonexistent profile fails closed.
        assert!(resolve_terminal_context(&state, "本机终端", Some("../escape")).is_err());
        assert!(resolve_terminal_context(&state, "本机终端", Some("ghost")).is_err());
    }
}
