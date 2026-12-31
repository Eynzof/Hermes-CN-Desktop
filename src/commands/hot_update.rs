//! Dev-source backend hot update — one click pulls the latest Hermes-CN-Core
//! source, re-installs it into the desktop dev-runtime, and restarts the
//! managed gateway.
//!
//! This is the retained dev-only path from the original hot-update plan
//! (`.kimix_cache/plan_d0283135dc3a0644.md`): it is gated to `local-source`
//! dev runtimes and is NOT part of the unified download-based self-update flow
//! (`commands/app_update.rs`). The button only shows for local-source kernels.

use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, State};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command;

use crate::error::AppError;
use crate::process::runtime;
use crate::state::{AppState, AppStateInner};

pub const HOT_UPDATE_PROGRESS_EVENT: &str = "hot-update-progress";

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HotUpdateBackendInput {
    pub source_root: Option<String>,
    pub skip_git: Option<bool>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HotUpdateBackendResult {
    pub ok: bool,
    pub source_root: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub commit: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HotUpdateProgressPayload {
    pub phase: String,
    pub message: String,
}

fn emit_progress(app: &AppHandle, phase: &str, message: impl Into<String>) {
    let _ = app.emit(
        HOT_UPDATE_PROGRESS_EVENT,
        HotUpdateProgressPayload {
            phase: phase.to_string(),
            message: message.into(),
        },
    );
}

/// Locate the desktop repo root (where `scripts/install-local-runtime.mjs`
/// lives). In dev the cwd IS the repo; in packaged builds this returns `None`
/// and the command fails cleanly (the feature is dev-only anyway).
fn repo_root() -> Option<PathBuf> {
    if let Ok(root) = std::env::var("HERMES_DESKTOP_REPO_ROOT") {
        let trimmed = root.trim();
        if !trimmed.is_empty() {
            let p = PathBuf::from(trimmed);
            if p.join("scripts")
                .join("install-local-runtime.mjs")
                .is_file()
            {
                return Some(p);
            }
        }
    }
    let cwd = std::env::current_dir().ok()?;
    for ancestor in cwd.ancestors() {
        if ancestor
            .join("scripts")
            .join("install-local-runtime.mjs")
            .is_file()
        {
            return Some(ancestor.to_path_buf());
        }
    }
    None
}

/// Mirror of the script's `defaultSourceRoot()`: `../Hermes-CN-Core` then
/// `../hermes-agent-cn` relative to the repo root.
fn default_source_root() -> Option<PathBuf> {
    let repo = repo_root()?;
    for candidate in [
        repo.join("..").join("Hermes-CN-Core"),
        repo.join("..").join("hermes-agent-cn"),
    ] {
        let p = candidate.canonicalize().unwrap_or(candidate);
        if p.join("pyproject.toml").is_file() {
            return Some(p);
        }
    }
    None
}

/// Source-root resolution priority: `input` > current record's `source_repo`
/// (local-source only) > `HERMES_AGENT_CN_SOURCE` env > script default.
fn resolve_source_root(input: Option<String>) -> Option<String> {
    if let Some(p) = input
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
    {
        return Some(p);
    }
    if let Some(record) = runtime::read_current_record() {
        if record.source == "local-source" {
            if let Some(repo) = record
                .source_repo
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                return Some(repo.to_string());
            }
        }
    }
    if let Ok(p) = std::env::var("HERMES_AGENT_CN_SOURCE") {
        let trimmed = p.trim().to_string();
        if !trimmed.is_empty() {
            return Some(trimmed);
        }
    }
    default_source_root().map(|p| p.to_string_lossy().to_string())
}

/// Pure guard checks shared by the command and its tests. Returns an error
/// message when the hot update must not proceed.
fn guard_error(inner: &AppStateInner) -> Option<String> {
    if let Err(e) = crate::connection::require_managed_mode(inner.connection_mode, "后端热更新")
    {
        return Some(e.to_string());
    }
    match runtime::read_current_record() {
        None => Some("当前没有 managed runtime 记录".to_string()),
        Some(record) if record.source != "local-source" => {
            Some("当前内核不是本地源码安装（local-source），热更新仅限开发环境".to_string())
        }
        _ => None,
    }
}

#[tauri::command]
pub async fn hot_update_backend(
    app: AppHandle,
    state: State<'_, AppState>,
    input: HotUpdateBackendInput,
) -> Result<HotUpdateBackendResult, AppError> {
    let _operation =
        crate::update_operation::UpdateOperation::begin().map_err(AppError::RuntimeUnavailable)?;
    // Guard 1 — managed mode + local-source runtime.
    {
        let inner = state.inner.lock()?;
        if let Some(error) = guard_error(&inner) {
            return Ok(HotUpdateBackendResult {
                ok: false,
                source_root: String::new(),
                commit: None,
                error: Some(error),
            });
        }
    }
    let _guard =
        super::restart::RestartGuard::try_begin(&state)?.ok_or(AppError::ProfileSwitchInFlight)?;
    let lock = crate::process::lifecycle::LifecycleLock::acquire().await?;
    let stage = tempfile::tempdir()?;
    Ok(run_hot_update(
        &app,
        &state,
        input,
        &lock,
        &stage.path().join("candidate.json"),
    )
    .await)
}

async fn run_hot_update(
    app: &AppHandle,
    state: &State<'_, AppState>,
    input: HotUpdateBackendInput,
    lock: &crate::process::lifecycle::LifecycleLock,
    record: &std::path::Path,
) -> HotUpdateBackendResult {
    let repo = match repo_root() {
        Some(repo) => repo,
        None => {
            return HotUpdateBackendResult {
                ok: false,
                source_root: String::new(),
                commit: None,
                error: Some("未找到桌面端仓库（dev-only 功能，打包版不可用）".to_string()),
            }
        }
    };
    let source_root = match resolve_source_root(input.source_root.clone()) {
        Some(p) => p,
        None => {
            return HotUpdateBackendResult {
                ok: false,
                source_root: String::new(),
                commit: None,
                error: Some("无法解析 Hermes-CN-Core 源码路径".to_string()),
            }
        }
    };
    let script = repo.join("scripts").join("hot-update-backend.mjs");

    emit_progress(app, "prepare", format!("源码目录：{}", source_root));

    let mut cmd = Command::new("node");
    cmd.arg(&script)
        .env("HERMES_DESKTOP_STAGE_RECORD", record)
        .kill_on_drop(true);
    configure_hot_update_identity_env(
        &mut cmd,
        &crate::identity::APP_IDENTITY,
        &runtime::runtime_root(),
    );
    cmd.arg("--source").arg(&source_root);
    if input.skip_git.unwrap_or(false) {
        cmd.arg("--skip-git");
    }
    cmd.current_dir(&repo);
    cmd.stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());
    #[cfg(target_os = "windows")]
    {
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = match cmd.spawn() {
        Ok(child) => child,
        Err(e) => {
            return HotUpdateBackendResult {
                ok: false,
                source_root,
                commit: None,
                error: Some(format!("无法启动热更新脚本：{}", e)),
            }
        }
    };

    // Drain stderr so the child never blocks on a full pipe.
    if let Some(stderr) = child.stderr.take() {
        tokio::spawn(async move {
            let mut reader = BufReader::new(stderr).lines();
            while let Ok(Some(_line)) = reader.next_line().await {}
        });
    }

    // Stream stdout as progress; keep the last `commit: <sha>` line.
    let stdout = child.stdout.take().expect("stdout piped");
    let mut lines = BufReader::new(stdout).lines();
    let mut commit: Option<String> = None;
    while let Ok(Some(line)) = lines.next_line().await {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("commit:") {
            commit = Some(rest.trim().to_string());
        }
        let phase = if trimmed.starts_with("[git]") {
            "git"
        } else if trimmed.starts_with("[install]") {
            "install"
        } else if trimmed.starts_with("[frontend]") {
            "frontend"
        } else {
            "hot-update"
        };
        emit_progress(app, phase, trimmed.to_string());
    }

    let status = match child.wait().await {
        Ok(status) => status,
        Err(e) => {
            return HotUpdateBackendResult {
                ok: false,
                source_root,
                commit,
                error: Some(format!("热更新进程等待失败：{}", e)),
            }
        }
    };
    if !status.success() {
        return HotUpdateBackendResult {
            ok: false,
            source_root,
            commit,
            error: Some(format!("热更新脚本失败：{}", status)),
        };
    }

    emit_progress(app, "restart", "正在重启内核…");
    let update = async {
        let bytes = std::fs::read(record).map_err(|e| e.to_string())?;
        let candidate: runtime::RuntimeInstallRecord =
            serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
        let root = runtime::runtime_root()
            .join("versions")
            .join(runtime::safe_version_segment(&candidate.runtime_version)?);
        if candidate.source != "local-source"
            || !PathBuf::from(&candidate.executable_path).starts_with(&root)
            || !PathBuf::from(&candidate.executable_path).is_file()
        {
            return Err("本地候选内核路径无效".to_string());
        }
        let result = super::runtime_manager::replace_runtime(
            state,
            lock,
            super::runtime_manager::Replacement::LocalSource(candidate),
            true,
        )
        .await
        .map_err(|e| e.to_string())?;
        if !result.ok {
            return Err(result.error.unwrap_or_default());
        }
        Ok(())
    }
    .await;
    HotUpdateBackendResult {
        ok: update.is_ok(),
        source_root,
        commit,
        error: update.err(),
    }
}

/// Pin the Node installer subprocess to this binary's compiled identity and
/// runtime root so stray host `HERMES_DESKTOP_*` variables cannot redirect or
/// break `scripts/dev-runtime-root.mjs`.
fn configure_hot_update_identity_env(
    cmd: &mut Command,
    identity: &crate::identity::AppIdentity,
    runtime_root: &std::path::Path,
) {
    for key in crate::identity::IDENTITY_ENV_KEYS {
        cmd.env_remove(key);
    }
    if identity.app_identifier != crate::identity::COMMUNITY_APP_IDENTIFIER {
        cmd.env("HERMES_DESKTOP_APP_IDENTIFIER", identity.app_identifier);
    }
    if identity.runtime_root_env != crate::identity::COMMUNITY_RUNTIME_ROOT_ENV {
        cmd.env("HERMES_DESKTOP_RUNTIME_ROOT_ENV", identity.runtime_root_env);
    }
    cmd.env(identity.runtime_root_env, runtime_root);
}

#[cfg(test)]
mod tests {
    use super::*;
    use pretty_assertions::assert_eq;
    use serial_test::serial;
    use tempfile::TempDir;

    /// Point the runtime root at an empty temp dir so `read_current_record()`
    /// returns `None` and env-based resolution is deterministic.
    fn isolate_runtime_root() -> TempDir {
        let dir = TempDir::new().unwrap();
        std::env::set_var(runtime::RUNTIME_ROOT_ENV, dir.path());
        dir
    }

    #[test]
    fn resolve_source_priority_input_beats_record_and_env() {
        // Input must win regardless of any local-source record.
        let resolved = resolve_source_root(Some("D:/custom-core".to_string()));
        assert_eq!(resolved.as_deref(), Some("D:/custom-core"));
    }

    #[test]
    #[serial]
    fn resolve_source_falls_back_to_env() {
        let _guard = isolate_runtime_root();
        std::env::set_var("HERMES_AGENT_CN_SOURCE", "D:/env-core");
        let resolved = resolve_source_root(None);
        std::env::remove_var("HERMES_AGENT_CN_SOURCE");
        std::env::remove_var(runtime::RUNTIME_ROOT_ENV);
        assert_eq!(resolved.as_deref(), Some("D:/env-core"));
    }

    #[test]
    #[serial]
    fn resolve_source_ignores_blank_input() {
        let _guard = isolate_runtime_root();
        std::env::set_var("HERMES_AGENT_CN_SOURCE", "D:/env-core");
        let resolved = resolve_source_root(Some("   ".to_string()));
        std::env::remove_var("HERMES_AGENT_CN_SOURCE");
        std::env::remove_var(runtime::RUNTIME_ROOT_ENV);
        assert_eq!(resolved.as_deref(), Some("D:/env-core"));
    }

    #[test]
    #[serial]
    fn guard_rejects_attached_local_mode() {
        // Attached local backend: not managed — hot update must be refused.
        let _guard = isolate_runtime_root();
        let inner = AppStateInner {
            connection_mode: crate::connection::ConnectionMode::Local,
            ..test_inner()
        };
        let error = guard_error(&inner).unwrap();
        assert!(error.contains("外部内核"), "{}", error);
        std::env::remove_var(runtime::RUNTIME_ROOT_ENV);
    }

    #[test]
    #[serial]
    fn guard_rejects_remote_mode() {
        let _guard = isolate_runtime_root();
        let inner = AppStateInner {
            connection_mode: crate::connection::ConnectionMode::Remote,
            ..test_inner()
        };
        let error = guard_error(&inner).unwrap();
        assert!(error.contains("外部内核"), "{}", error);
        std::env::remove_var(runtime::RUNTIME_ROOT_ENV);
    }

    #[test]
    fn configure_hot_update_identity_env_pins_derived_and_default_roots() {
        use std::collections::HashMap;
        use std::ffi::OsStr;

        let root = PathBuf::from("/tmp/example-dev-runtime");

        // 1. Default Community identity removes override vars and sets Community root env.
        let community = crate::identity::AppIdentity {
            app_identifier: crate::identity::COMMUNITY_APP_IDENTIFIER,
            runtime_root_env: crate::identity::COMMUNITY_RUNTIME_ROOT_ENV,
            ..crate::identity::APP_IDENTITY
        };
        let mut community_cmd = Command::new("node");
        configure_hot_update_identity_env(&mut community_cmd, &community, &root);
        let community_envs: HashMap<_, _> = community_cmd.as_std().get_envs().collect();
        assert_eq!(
            community_envs.get(OsStr::new("HERMES_DESKTOP_APP_IDENTIFIER")),
            Some(&None)
        );
        assert_eq!(
            community_envs.get(OsStr::new("HERMES_DESKTOP_RUNTIME_ROOT_ENV")),
            Some(&None)
        );
        assert_eq!(
            community_envs.get(OsStr::new("HERMES_DESKTOP_PRODUCT_NAME")),
            Some(&None)
        );
        assert_eq!(
            community_envs.get(OsStr::new("HERMES_DESKTOP_RUNTIME_ROOT")),
            Some(&Some(root.as_os_str()))
        );

        // 2. Custom bundle ID with derived runtime_root_env pins both vars even
        //    when HERMES_DESKTOP_RUNTIME_ROOT_ENV was not explicitly set at compile time.
        let derived = crate::identity::AppIdentity {
            app_identifier: "org.example.reader",
            runtime_root_env: "DESKTOP_DEADBEEF01234567_RUNTIME_ROOT",
            ..crate::identity::APP_IDENTITY
        };
        let mut custom_cmd = Command::new("node");
        configure_hot_update_identity_env(&mut custom_cmd, &derived, &root);
        let custom_envs: HashMap<_, _> = custom_cmd.as_std().get_envs().collect();
        assert_eq!(
            custom_envs.get(OsStr::new("HERMES_DESKTOP_APP_IDENTIFIER")),
            Some(&Some(OsStr::new("org.example.reader")))
        );
        assert_eq!(
            custom_envs.get(OsStr::new("HERMES_DESKTOP_RUNTIME_ROOT_ENV")),
            Some(&Some(OsStr::new("DESKTOP_DEADBEEF01234567_RUNTIME_ROOT")))
        );
        assert_eq!(
            custom_envs.get(OsStr::new("DESKTOP_DEADBEEF01234567_RUNTIME_ROOT")),
            Some(&Some(root.as_os_str()))
        );
        assert_eq!(
            custom_envs.get(OsStr::new("HERMES_DESKTOP_PRODUCT_NAME")),
            Some(&None)
        );
    }

    fn test_inner() -> AppStateInner {
        AppStateInner {
            api_base_url: String::new(),
            gateway_url: String::new(),
            hermes_home: String::new(),
            hermes_home_base: String::new(),
            session_token: None,
            current_profile: "default".to_string(),
            dashboard_handle: None,
            native_gateway: None,
            backend_generation: 0,
            profile_generation: 0,
            gateway_links: Default::default(),
            browser_companion: None,
            preview_sandbox: None,
            dashboard_restart_in_flight: false,
            last_runtime_error: None,
            last_runtime_exit_code: &crate::state::LAST_RUNTIME_EXIT_CODE,
            yolo_mode: false,
            connection_mode: crate::connection::ConnectionMode::Managed,
            oauth_session: None,
            last_auth_expired_emit: None,
            app_update_in_flight: false,
            ui_update_in_flight: false,
        }
    }
}
