// Runtime management commands exposed to the frontend.
//
// Thin wrappers around crate::process::runtime that handle AppState access
// and dashboard restart logic.

use serde::{Deserialize, Serialize};
use tauri::{Emitter, Manager, State};

use crate::commands::restart;
use crate::connection::ConnectionMode;
use crate::desktop_control::{self, GuideState, ManagedRuntimeDesiredState};
use crate::error::AppError;

use crate::process::dashboard;
use crate::process::runtime;
use crate::state::AppState;
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::time::{SystemTime, UNIX_EPOCH};
use tokio::task;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeControlResult {
    pub ok: bool,
    pub guide_state: String,
    pub desired_state: String,
    pub lifecycle_state: String,
    pub installed: bool,
    pub running: bool,
    pub backend_ready: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetGuideStateInput {
    pub guide_state: String,
}

#[tauri::command]
pub async fn runtime_info(state: State<'_, AppState>) -> Result<runtime::RuntimeInfo, AppError> {
    let (last_error, process, managed_running) = {
        let inner = state.inner.lock()?;
        let dashboard = inner.dashboard_handle.as_ref();
        let process = dashboard.map(|handle| {
            let command_line = handle.command_program.as_ref().map(|program| {
                std::iter::once(program.as_str())
                    .chain(handle.command_args.iter().map(|arg| arg.as_str()))
                    .map(shell_quote)
                    .collect::<Vec<_>>()
                    .join(" ")
            });
            runtime::RuntimeProcessInfo {
                api_base_url: inner.api_base_url.clone(),
                gateway_url: inner.gateway_url.clone(),
                hermes_home: inner.hermes_home.clone(),
                hermes_home_base: inner.hermes_home_base.clone(),
                current_profile: inner.current_profile.clone(),
                owns_process: handle.owns_process,
                pid: handle
                    .child
                    .as_ref()
                    .map(|child| child.id())
                    .or(handle.attached_pid),
                command_program: handle.command_program.clone(),
                command_args: handle.command_args.clone(),
                command_line,
                gateway_runtime_dir: handle.gateway_runtime_dir.clone(),
                gateway_lock_dir: handle.gateway_lock_dir.clone(),
                ownership_marker_path: handle.ownership_marker_path.clone(),
                ownership_state: handle.ownership_state.clone(),
                session_token_present: inner.session_token.is_some(),
                gateway_ws_relay_active: inner
                    .gateway_ws
                    .as_ref()
                    .map(|relay| !relay.abort.load(Ordering::Relaxed))
                    .unwrap_or(false),
            }
        });
        let managed_running = inner.connection_mode == ConnectionMode::Managed
            && inner
                .dashboard_handle
                .as_ref()
                .is_some_and(|handle| handle.owns_process);
        (inner.last_runtime_error.clone(), process, managed_running)
    };

    let mut info = task::spawn_blocking(move || runtime::get_runtime_info(last_error))
        .await
        .map_err(|err| AppError::Internal(format!("runtime info task failed: {}", err)))?;
    info.process = process;
    if managed_running {
        info.managed_runtime_lifecycle_state = "running".to_string();
    }
    Ok(info)
}

fn runtime_control_snapshot(
    state: &State<'_, AppState>,
    error: Option<String>,
) -> Result<RuntimeControlResult, AppError> {
    let control = desktop_control::read();
    let installed = runtime::read_current_record().is_some();
    let (running, backend_ready) = {
        let inner = state.inner.lock()?;
        (
            inner.connection_mode == ConnectionMode::Managed
                && inner
                    .dashboard_handle
                    .as_ref()
                    .is_some_and(|handle| handle.owns_process),
            inner.dashboard_handle.is_some() && !inner.api_base_url.trim().is_empty(),
        )
    };
    let lifecycle_state = desktop_control::managed_runtime_lifecycle_state(installed, running);
    Ok(RuntimeControlResult {
        ok: error.is_none(),
        guide_state: control.guide_state.as_str().to_string(),
        desired_state: control.managed_runtime_desired_state.as_str().to_string(),
        lifecycle_state: lifecycle_state.to_string(),
        installed,
        running,
        backend_ready,
        error,
    })
}

#[tauri::command]
pub fn get_desktop_control_state(
    state: State<'_, AppState>,
) -> Result<RuntimeControlResult, AppError> {
    runtime_control_snapshot(&state, None)
}

#[tauri::command]
pub fn set_guide_state(
    input: SetGuideStateInput,
    state: State<'_, AppState>,
) -> Result<RuntimeControlResult, AppError> {
    let guide_state = match input.guide_state.as_str() {
        "pending" => GuideState::Pending,
        "deferred" => GuideState::Deferred,
        "completed" => GuideState::Completed,
        other => {
            return Err(AppError::InvalidRequest(format!(
                "未知的引导状态: {}",
                other
            )))
        }
    };
    desktop_control::set_guide_state(guide_state)?;
    runtime_control_snapshot(&state, None)
}

fn shell_quote(value: &str) -> String {
    if value.is_empty() {
        return "''".to_string();
    }
    if value
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '/' | '.' | '_' | '-' | ':' | '='))
    {
        return value.to_string();
    }
    format!("'{}'", value.replace('\'', "'\\''"))
}

#[tauri::command]
pub async fn runtime_check_update() -> Result<runtime::RuntimeUpdateCheckResult, AppError> {
    Ok(runtime::check_runtime_update().await)
}

/// Install a runtime update and restart the dashboard.
#[tauri::command]
pub async fn runtime_install_update(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<runtime::RuntimeInstallUpdateResult, AppError> {
    let _operation =
        crate::update_operation::UpdateOperation::begin().map_err(AppError::RuntimeUnavailable)?;
    let _maintenance = super::software_update::maintenance(&state)?;
    {
        let inner = state.inner.lock()?;
        crate::connection::require_managed_mode(inner.connection_mode, "Runtime 更新")?;
    }
    let mut result = runtime::install_runtime_update(None).await;
    if result.ok {
        let resource_dir = app.path().resource_dir().ok();
        if let Err(error) = runtime::sync_runtime_resources_if_available(resource_dir.as_deref()) {
            result.ok = false;
            result.error = Some(format!("内核已安装，但同步内置资源失败：{error}"));
        }
    }
    if !result.ok {
        let mut inner = state.inner.lock()?;
        inner.last_runtime_error = result.error.clone();
        return Ok(result);
    }

    // Restart dashboard after successful install
    if let Err(e) = restart_dashboard(&state).await {
        let mut inner = state.inner.lock()?;
        inner.last_runtime_error = Some(e.to_string());
        return Ok(runtime::RuntimeInstallUpdateResult {
            ok: false,
            installed: result.installed,
            previous: result.previous,
            error: Some(format!("内核已安装，但重启服务失败：{}", e)),
        });
    }

    {
        let mut inner = state.inner.lock()?;
        inner.last_runtime_error = None;
    }
    Ok(result)
}

fn validate_current_runtime_containment(root: &Path) -> Result<(), AppError> {
    let current_path = root.join("current.json");
    if !current_path.exists() {
        return Ok(());
    }
    let record = runtime::read_current_record().ok_or_else(|| {
        AppError::RuntimeUnavailable(
            "current.json 无法解析或指向无效内核，已拒绝自动删除".to_string(),
        )
    })?;
    let versions = root.join("versions");
    let canonical_versions = versions
        .canonicalize()
        .map_err(|e| AppError::FileError(format!("无法校验 runtime versions 目录: {}", e)))?;
    let canonical_runtime = PathBuf::from(&record.path)
        .canonicalize()
        .map_err(|e| AppError::FileError(format!("无法校验当前 runtime 目录: {}", e)))?;
    let canonical_executable = PathBuf::from(&record.executable_path)
        .canonicalize()
        .map_err(|e| AppError::FileError(format!("无法校验 runtime 可执行文件: {}", e)))?;
    if !canonical_runtime.starts_with(&canonical_versions)
        || !canonical_executable.starts_with(&canonical_runtime)
    {
        return Err(AppError::OriginViolation(format!(
            "runtime 路径不在受管目录内: {}",
            canonical_runtime.display()
        )));
    }
    Ok(())
}

#[derive(Debug)]
struct UninstallPayloadOutcome {
    cleanup_error: Option<String>,
}

fn uninstall_runtime_payload(root: &Path) -> Result<UninstallPayloadOutcome, AppError> {
    uninstall_runtime_payload_with(root, |path| std::fs::remove_dir_all(path))
}

fn uninstall_runtime_payload_with(
    root: &Path,
    remove_versions: impl FnOnce(&Path) -> std::io::Result<()>,
) -> Result<UninstallPayloadOutcome, AppError> {
    validate_current_runtime_containment(root)?;
    let versions = root.join("versions");
    let current = root.join("current.json");
    let current_contents = std::fs::read(&current).ok();
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();
    let quarantine = root.join(format!("versions.uninstalling-{}", stamp));

    if versions.exists() {
        std::fs::rename(&versions, &quarantine).map_err(|e| {
            AppError::FileError(format!("无法隔离 runtime 目录（内核可能仍在运行）: {}", e))
        })?;
    }
    if current.exists() {
        if let Err(error) = std::fs::remove_file(&current) {
            if quarantine.exists() {
                let _ = std::fs::rename(&quarantine, &versions);
            }
            return Err(AppError::FileError(format!(
                "无法删除 current.json，已回滚 runtime 目录: {}",
                error
            )));
        }
    }

    if quarantine.exists() {
        if let Err(error) = remove_versions(&quarantine) {
            let rollback_dir = std::fs::rename(&quarantine, &versions);
            let rollback_record = current_contents
                .as_ref()
                .map(|contents| std::fs::write(&current, contents))
                .transpose();
            let rolled_back = rollback_dir.is_ok() && rollback_record.is_ok();
            return Err(AppError::FileError(format!(
                "无法删除 runtime 版本目录: {}；{}",
                error,
                if rolled_back {
                    "已回滚到卸载前状态"
                } else {
                    "回滚未完整，请保留现场并检查文件占用"
                }
            )));
        }
    }

    let mut cleanup_errors = Vec::new();
    for path in [
        root.join("downloads"),
        runtime::gateway_runtime_dir(),
        root.join("gateway-locks"),
    ] {
        if path.exists() {
            if let Err(error) = std::fs::remove_dir_all(&path) {
                cleanup_errors.push(format!("{}: {}", path.display(), error));
            }
        }
    }
    Ok(UninstallPayloadOutcome {
        cleanup_error: (!cleanup_errors.is_empty()).then(|| {
            format!(
                "内核已卸载，但部分缓存未清理：{}",
                cleanup_errors.join("；")
            )
        }),
    })
}

async fn stop_managed_backend(state: &AppState) -> Result<(), AppError> {
    let (relay, dashboard_handle, native_gateway, token, hermes_home) = {
        let mut inner = state.inner.lock()?;
        if inner.connection_mode != ConnectionMode::Managed {
            return Ok(());
        }
        (
            inner.gateway_ws.take(),
            inner.dashboard_handle.take(),
            inner.native_gateway.take(),
            inner.session_token.clone(),
            inner.hermes_home.clone(),
        )
    };
    if let Some(relay) = relay {
        relay.abort.store(true, Ordering::Relaxed);
        relay.notify.notify_waiters();
    }
    crate::commands::kanban_events::shutdown();
    if let Some(mut handle) = dashboard_handle {
        if handle.owns_process {
            // As the app's exit stops it: the gateway (and the bots it runs) is
            // detached from the dashboard, on a named profile run from the root,
            // so stopping the dashboard misses it; and with the handle dropped
            // below, the exit cleanup would not reach it either.
            let (stopped, handle) = tauri::async_runtime::spawn_blocking(move || {
                let stopped = handle.stop_for_app_exit(token.as_deref(), &hermes_home);
                (stopped, handle)
            })
            .await
            .map_err(|err| {
                AppError::RuntimeUnavailable(format!("未能确认内置内核进程已经退出：{err}"))
            })?;
            if !stopped {
                if let Ok(mut inner) = state.inner.lock() {
                    if inner.dashboard_handle.is_none() {
                        inner.dashboard_handle = Some(handle);
                    }
                    if inner.native_gateway.is_none() {
                        inner.native_gateway = native_gateway;
                    }
                }
                return Err(AppError::RuntimeUnavailable(
                    "未能确认内置内核进程已经退出".to_string(),
                ));
            }
        }
    }
    {
        let mut inner = state.inner.lock()?;
        inner.dashboard_handle = None;
        inner.native_gateway = None;
        inner.api_base_url.clear();
        inner.gateway_url.clear();
        inner.session_token = None;
        inner.oauth_session = None;
    }
    Ok(())
}

async fn install_runtime_payload(app: &tauri::AppHandle) -> runtime::RuntimeInstallUpdateResult {
    let resource_dir = app.path().resource_dir().ok();
    if managed_runtime_install_source(runtime::bundled_runtime_available(resource_dir.as_deref()))
        == ManagedRuntimeInstallSource::Bundled
    {
        runtime::install_bundled_runtime_if_needed(resource_dir.as_deref()).await
    } else {
        runtime::install_runtime_update(None).await
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ManagedRuntimeInstallSource {
    Bundled,
    SignedUpdateChannel,
}

fn managed_runtime_install_source(bundled_available: bool) -> ManagedRuntimeInstallSource {
    if bundled_available {
        ManagedRuntimeInstallSource::Bundled
    } else {
        ManagedRuntimeInstallSource::SignedUpdateChannel
    }
}

#[tauri::command]
pub async fn managed_runtime_install(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<RuntimeControlResult, AppError> {
    if runtime::read_current_record().is_some() {
        desktop_control::set_managed_runtime_desired_state(ManagedRuntimeDesiredState::Stopped)?;
        return runtime_control_snapshot(&state, None);
    }
    let Some(_guard) = restart::RestartGuard::try_begin(&state)? else {
        return runtime_control_snapshot(
            &state,
            Some("内核操作正在进行中，请稍后重试".to_string()),
        );
    };
    let install = install_runtime_payload(&app).await;
    if !install.ok || runtime::read_current_record().is_none() {
        let error = install
            .error
            .unwrap_or_else(|| "没有可用的内置或在线 runtime 安装源".to_string());
        return runtime_control_snapshot(&state, Some(error));
    }
    desktop_control::set_managed_runtime_desired_state(ManagedRuntimeDesiredState::Stopped)?;
    drop(_guard);
    runtime_control_snapshot(&state, None)
}

#[tauri::command]
pub async fn managed_runtime_stop(
    state: State<'_, AppState>,
) -> Result<RuntimeControlResult, AppError> {
    let Some(_guard) = restart::RestartGuard::try_begin(&state)? else {
        return runtime_control_snapshot(
            &state,
            Some("内核操作正在进行中，请稍后重试".to_string()),
        );
    };
    let result = stop_managed_backend(&state).await;
    match result {
        Ok(()) => {
            desktop_control::set_managed_runtime_desired_state(
                ManagedRuntimeDesiredState::Stopped,
            )?;
            drop(_guard);
            runtime_control_snapshot(&state, None)
        }
        Err(error) => {
            drop(_guard);
            runtime_control_snapshot(&state, Some(error.to_string()))
        }
    }
}

#[tauri::command]
pub async fn managed_runtime_start(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<RuntimeControlResult, AppError> {
    let is_managed = {
        let inner = state.inner.lock()?;
        inner.connection_mode == ConnectionMode::Managed
    };
    if !is_managed {
        return runtime_control_snapshot(
            &state,
            Some("当前正在使用外部 Hermes，请使用“启动并切换到内置内核”".to_string()),
        );
    }
    let Some(_guard) = restart::RestartGuard::try_begin(&state)? else {
        return runtime_control_snapshot(
            &state,
            Some("内核操作正在进行中，请稍后重试".to_string()),
        );
    };
    desktop_control::set_managed_runtime_desired_state(ManagedRuntimeDesiredState::Running)?;
    let result = super::connection::apply_managed(&app, &state).await;
    match result {
        Ok(applied) if applied.ok => {
            drop(_guard);
            crate::supervisor::ensure_managed_background_tasks_started(&app);
            crate::supervisor::resume_after_manual_restart();
            runtime_control_snapshot(&state, None)
        }
        Ok(applied) => {
            let desired_result = desktop_control::set_managed_runtime_desired_state(
                ManagedRuntimeDesiredState::Stopped,
            );
            drop(_guard);
            desired_result?;
            runtime_control_snapshot(
                &state,
                Some(
                    applied
                        .error
                        .unwrap_or_else(|| "内置内核启动失败".to_string()),
                ),
            )
        }
        Err(error) => {
            let desired_result = desktop_control::set_managed_runtime_desired_state(
                ManagedRuntimeDesiredState::Stopped,
            );
            drop(_guard);
            desired_result?;
            runtime_control_snapshot(&state, Some(error.to_string()))
        }
    }
}

/// Reinstall and uninstall stop the backend and delete the runtime files. Take
/// the same maintenance window updates use first, so a gateway still answering a
/// message channel is not cut off mid-reply (#662).
fn runtime_files_guard(
    state: &State<'_, AppState>,
    action: &str,
) -> Result<Option<crate::update_activity::MaintenanceGuard>, String> {
    super::software_update::maintenance(state).map_err(|error| {
        let detail = error.to_string();
        if detail.contains("仍有任务正在运行") {
            format!("仍有对话或定时任务正在运行，请等任务结束后再{action}内核")
        } else {
            format!("暂时不能{action}内核：{detail}")
        }
    })
}

/// Acquire `RestartGuard` BEFORE persisting `desired_state = Running` so a
/// rejected concurrent restart never races `managed_runtime_stop` /
/// `managed_runtime_uninstall` and overwrites `Stopped` / `Uninstalled` (#16).
async fn begin_guarded_managed_restart(
    state: &AppState,
) -> Result<Option<Result<(), AppError>>, AppError> {
    let Some(_guard) = restart::RestartGuard::try_begin(state)? else {
        return Ok(None);
    };
    desktop_control::set_managed_runtime_desired_state(ManagedRuntimeDesiredState::Running)?;
    let outcome = restart_dashboard_guarded(state).await;
    drop(_guard);
    Ok(Some(outcome))
}

#[tauri::command]
pub async fn managed_runtime_restart(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<RuntimeControlResult, AppError> {
    let is_managed = {
        let inner = state.inner.lock()?;
        inner.connection_mode == ConnectionMode::Managed
    };
    if !is_managed {
        return runtime_control_snapshot(
            &state,
            Some("当前正在使用外部 Hermes，不支持重启内置内核".to_string()),
        );
    }
    let Some(outcome) = begin_guarded_managed_restart(&state).await? else {
        return runtime_control_snapshot(
            &state,
            Some("内核操作正在进行中，请稍后重试".to_string()),
        );
    };
    match outcome {
        Ok(()) => {
            let _ = app.emit("managed-runtime-changed", ());
            crate::tray::sync_menu_from_runtime(&app);
            runtime_control_snapshot(&state, None)
        }
        Err(error) => {
            if let Ok(mut inner) = state.inner.lock() {
                inner.last_runtime_error = Some(error.to_string());
            }
            crate::tray::sync_menu_from_runtime(&app);
            runtime_control_snapshot(&state, Some(error.to_string()))
        }
    }
}

#[tauri::command]
pub async fn managed_runtime_uninstall(
    state: State<'_, AppState>,
) -> Result<RuntimeControlResult, AppError> {
    let Some(_guard) = restart::RestartGuard::try_begin(&state)? else {
        return runtime_control_snapshot(
            &state,
            Some("内核操作正在进行中，请稍后重试".to_string()),
        );
    };
    let _maintenance = match runtime_files_guard(&state, "卸载") {
        Ok(guard) => guard,
        Err(error) => {
            drop(_guard);
            return runtime_control_snapshot(&state, Some(error));
        }
    };
    if let Err(error) = stop_managed_backend(&state).await {
        drop(_guard);
        return runtime_control_snapshot(&state, Some(error.to_string()));
    }
    let outcome = uninstall_runtime_payload(&runtime::runtime_root());
    match outcome {
        Ok(outcome) => {
            let desired_result = desktop_control::set_managed_runtime_desired_state(
                ManagedRuntimeDesiredState::Uninstalled,
            );
            drop(_guard);
            desired_result?;
            runtime_control_snapshot(&state, outcome.cleanup_error)
        }
        Err(error) => {
            let desired_result = desktop_control::set_managed_runtime_desired_state(
                ManagedRuntimeDesiredState::Stopped,
            );
            drop(_guard);
            desired_result?;
            runtime_control_snapshot(&state, Some(error.to_string()))
        }
    }
}

#[tauri::command]
pub async fn managed_runtime_reinstall(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<RuntimeControlResult, AppError> {
    let Some(_guard) = restart::RestartGuard::try_begin(&state)? else {
        return runtime_control_snapshot(
            &state,
            Some("内核操作正在进行中，请稍后重试".to_string()),
        );
    };
    let was_managed = {
        let inner = state.inner.lock()?;
        inner.connection_mode == ConnectionMode::Managed
    };
    let _maintenance = match runtime_files_guard(&state, "重装") {
        Ok(guard) => guard,
        Err(error) => {
            drop(_guard);
            return runtime_control_snapshot(&state, Some(error));
        }
    };
    if let Err(error) = stop_managed_backend(&state).await {
        drop(_guard);
        return runtime_control_snapshot(&state, Some(error.to_string()));
    }
    if let Err(error) = uninstall_runtime_payload(&runtime::runtime_root()) {
        let desired_result =
            desktop_control::set_managed_runtime_desired_state(ManagedRuntimeDesiredState::Stopped);
        drop(_guard);
        desired_result?;
        return runtime_control_snapshot(&state, Some(error.to_string()));
    }
    let install = install_runtime_payload(&app).await;
    if !install.ok || runtime::read_current_record().is_none() {
        let desired_result = desktop_control::set_managed_runtime_desired_state(
            ManagedRuntimeDesiredState::Uninstalled,
        );
        drop(_guard);
        desired_result?;
        return runtime_control_snapshot(
            &state,
            Some(
                install
                    .error
                    .unwrap_or_else(|| "没有可用的 runtime 重装源".to_string()),
            ),
        );
    }
    desktop_control::set_managed_runtime_desired_state(if was_managed {
        ManagedRuntimeDesiredState::Running
    } else {
        ManagedRuntimeDesiredState::Stopped
    })?;
    let start_result = if was_managed {
        Some(super::connection::apply_managed(&app, &state).await)
    } else {
        None
    };
    drop(_guard);
    match start_result {
        Some(Ok(applied)) if !applied.ok => runtime_control_snapshot(
            &state,
            Some(
                applied
                    .error
                    .unwrap_or_else(|| "重装后启动失败".to_string()),
            ),
        ),
        Some(Err(error)) => runtime_control_snapshot(&state, Some(error.to_string())),
        _ => runtime_control_snapshot(&state, None),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serial_test::serial;
    use tempfile::TempDir;

    /// 停止内核 stops the gateway the app started, not only the dashboard: it
    /// runs detached (on a named profile, from the root), and once the handle
    /// is gone the app's exit cleanup would not find it.
    #[cfg(unix)]
    #[tokio::test]
    #[serial]
    async fn stopping_the_kernel_stops_the_gateway_too() {
        use std::os::unix::process::CommandExt;
        let dir = TempDir::new().expect("tempdir");
        let root = dir.path().join("hermes-home");
        let alice = root.join("profiles").join("alice");
        std::fs::create_dir_all(&alice).unwrap();
        std::env::set_var("HERMES_DESKTOP_RUNTIME_ROOT", dir.path());

        let mut gateway = std::process::Command::new("/bin/sh")
            .args(["-c", "sleep 30; true", "gateway", "run", "--replace"])
            .env("HERMES_HOME", &root)
            .env("HERMES_DESKTOP_MANAGED", "1")
            .process_group(0)
            .spawn()
            .unwrap();
        let pid = gateway.id();
        std::thread::sleep(std::time::Duration::from_millis(200));
        std::fs::write(
            root.join("gateway.pid"),
            serde_json::json!({"pid": pid, "kind": "hermes-gateway",
                "argv": ["hermes", "gateway", "run", "--replace"]})
            .to_string(),
        )
        .unwrap();

        let state = AppState::new();
        {
            let mut inner = state.inner.lock().unwrap();
            inner.hermes_home = alice.to_string_lossy().to_string();
            inner.dashboard_handle = Some(crate::state::DashboardHandle {
                api_base_url: String::new(),
                session_token: None,
                owns_process: true,
                command_program: None,
                command_args: vec![],
                gateway_runtime_dir: None,
                gateway_lock_dir: None,
                ownership_marker_path: None,
                ownership_state: Some("owned".to_string()),
                job_handle: None,
                attached_pid: None,
                child: None,
                port_locks: None,
                managed_gateway: None,
                drop_stop_suppressed: false,
            });
        }
        let stopped = stop_managed_backend(&state).await;

        let mut exited = false;
        for _ in 0..30 {
            if gateway.try_wait().unwrap().is_some() {
                exited = true;
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
        unsafe { libc::killpg(pid as i32, libc::SIGKILL) };
        let _ = gateway.wait();
        std::env::remove_var("HERMES_DESKTOP_RUNTIME_ROOT");
        assert!(stopped.is_ok());
        assert!(exited, "the gateway should stop with the kernel");
        assert!(state.inner.lock().unwrap().dashboard_handle.is_none());
    }

    fn with_runtime_root<T>(f: impl FnOnce(&std::path::Path) -> T) -> T {
        let dir = TempDir::new().expect("tempdir");
        std::env::set_var("HERMES_DESKTOP_RUNTIME_ROOT", dir.path());
        let out = f(dir.path());
        std::env::remove_var("HERMES_DESKTOP_RUNTIME_ROOT");
        out
    }

    /// Write a minimal current.json so read_current_record() returns Some.
    fn write_current_record(root: &std::path::Path, version: &str, exe: &std::path::Path) {
        let versions_dir = root.join("versions").join(version);
        std::fs::create_dir_all(&versions_dir).unwrap();
        // Touch the executable file so version_dir.exists() is true.
        std::fs::write(exe, "fake").unwrap();
        // read_current_record validates platform/arch match current_platform() /
        // current_arch() (private fns). current_platform() returns "win32" on
        // Windows, "darwin" on macOS, "linux" on Linux.
        let platform = if cfg!(target_os = "windows") {
            "win32"
        } else if cfg!(target_os = "macos") {
            "darwin"
        } else {
            "linux"
        };
        let arch = if cfg!(target_arch = "aarch64") {
            "arm64"
        } else {
            "x64"
        };
        let record = serde_json::json!({
            "schemaVersion": 2,
            "runtimeVersion": version,
            "kernelVersion": "1.0.0",
            "runtimeFlavor": "standard",
            "runtimeRevision": 1,
            "platform": platform,
            "arch": arch,
            "path": versions_dir.to_string_lossy(),
            "executablePath": exe.to_string_lossy(),
            "source": "bundled",
            "installedAt": "2026-01-01T00:00:00.000Z",
            "sourceRepo": "/repo/hermes-agent-cn",
            "sourceCommit": "abc123",
            "localDirtyHash": null,
            "artifactSha256": null,
            "previousRuntimeVersion": null,
        });
        let current_json = root.join("current.json");
        std::fs::write(&current_json, serde_json::to_string(&record).unwrap()).unwrap();
    }

    #[test]
    #[serial]
    fn uninstall_removes_version_dir_and_current_json() {
        with_runtime_root(|root| {
            let exe_path = root.join("versions").join("1.0.0").join(if cfg!(windows) {
                "hermes.exe"
            } else {
                "hermes"
            });
            write_current_record(root, "1.0.0", &exe_path);

            // Pre-conditions
            assert!(exe_path.exists());
            assert!(root.join("current.json").exists());

            // Verify read_current_record returns Some
            let record = runtime::read_current_record();
            assert!(record.is_some(), "read_current_record must return Some");

            uninstall_runtime_payload(root).unwrap();

            // Post-conditions: version dir gone, current.json gone
            assert!(!exe_path.exists(), "version executable should be removed");
            assert!(
                !root.join("current.json").exists(),
                "current.json should be removed"
            );
            assert!(
                !root.join("versions").join("1.0.0").exists(),
                "1.0.0 subdirectory should be removed"
            );
        });
    }

    #[test]
    #[serial]
    fn uninstall_noop_when_no_current_record() {
        with_runtime_root(|root| {
            std::fs::create_dir_all(root).unwrap();
            std::fs::create_dir_all(root.join("downloads/cache")).unwrap();
            std::fs::write(root.join("downloads/cache/runtime.zip"), "cached").unwrap();
            uninstall_runtime_payload(root).unwrap();
            assert!(!root.join("downloads").exists());
        });
    }

    #[test]
    #[serial]
    fn uninstall_rejects_invalid_current_record() {
        with_runtime_root(|root| {
            // current.json exists but the version directory doesn't
            let platform = if cfg!(target_os = "windows") {
                "win32"
            } else if cfg!(target_os = "macos") {
                "darwin"
            } else {
                "linux"
            };
            let arch = if cfg!(target_arch = "aarch64") {
                "arm64"
            } else {
                "x64"
            };
            let record = serde_json::json!({
                "schemaVersion": 2,
                "runtimeVersion": "2.0.0",
                "kernelVersion": "2.0.0",
                "runtimeFlavor": "standard",
                "runtimeRevision": 1,
                "platform": platform,
                "arch": arch,
                "path": root.join("versions").join("2.0.0").to_string_lossy(),
                "executablePath": "",
                "source": "bundled",
                "installedAt": "2026-01-01T00:00:00.000Z",
                "sourceRepo": "/repo/hermes-agent-cn",
                "sourceCommit": "abc123",
                "localDirtyHash": null,
                "artifactSha256": null,
                "previousRuntimeVersion": null,
            });
            std::fs::write(
                root.join("current.json"),
                serde_json::to_string(&record).unwrap(),
            )
            .unwrap();

            let error = uninstall_runtime_payload(root).expect_err("must reject invalid record");
            assert!(error.to_string().contains("current.json"));
            assert!(root.join("current.json").exists());
        });
    }

    #[test]
    #[serial]
    fn uninstall_rejects_runtime_path_outside_versions_root() {
        with_runtime_root(|root| {
            let outside = TempDir::new().expect("outside tempdir");
            let exe = outside.path().join(if cfg!(windows) {
                "hermes.exe"
            } else {
                "hermes"
            });
            std::fs::write(&exe, "fake").unwrap();
            std::fs::create_dir_all(root.join("versions")).unwrap();
            write_current_record(root, "1.0.0", &exe);
            // write_current_record creates the normal version directory but the
            // executable field points outside it, which must fail containment.
            let error = uninstall_runtime_payload(root).expect_err("must reject escape");
            assert!(error.to_string().contains("受管目录"));
            assert!(root.join("current.json").exists());
            assert!(exe.exists());
        });
    }

    #[test]
    #[serial]
    fn uninstall_preserves_hermes_home_and_desktop_control() {
        with_runtime_root(|root| {
            let exe = root.join("versions/1.0.0").join(if cfg!(windows) {
                "hermes.exe"
            } else {
                "hermes"
            });
            write_current_record(root, "1.0.0", &exe);
            std::fs::create_dir_all(root.join("hermes-home")).unwrap();
            std::fs::write(root.join("hermes-home/config.yaml"), "model: test").unwrap();
            std::fs::write(root.join("desktop-control.json"), "{}").unwrap();

            uninstall_runtime_payload(root).unwrap();

            assert!(root.join("hermes-home/config.yaml").exists());
            assert!(root.join("desktop-control.json").exists());
        });
    }

    #[test]
    #[serial]
    fn uninstall_rolls_back_when_version_delete_fails() {
        with_runtime_root(|root| {
            let exe = root.join("versions/1.0.0").join(if cfg!(windows) {
                "hermes.exe"
            } else {
                "hermes"
            });
            write_current_record(root, "1.0.0", &exe);
            let original = std::fs::read(root.join("current.json")).unwrap();

            let error = uninstall_runtime_payload_with(root, |_| {
                Err(std::io::Error::other("simulated file lock"))
            })
            .unwrap_err();

            assert!(error.to_string().contains("已回滚"));
            assert!(root.join("versions/1.0.0").exists());
            assert_eq!(std::fs::read(root.join("current.json")).unwrap(), original);
        });
    }

    #[test]
    fn reinstall_prefers_bundled_runtime_then_falls_back_to_signed_channel() {
        assert_eq!(
            managed_runtime_install_source(true),
            ManagedRuntimeInstallSource::Bundled
        );
        assert_eq!(
            managed_runtime_install_source(false),
            ManagedRuntimeInstallSource::SignedUpdateChannel
        );
    }

    #[tokio::test]
    async fn restart_dashboard_rejects_when_restart_already_in_flight() {
        let state = AppState::default();
        assert!(restart::try_begin_restart(&state).unwrap());
        let err = restart_dashboard(&state)
            .await
            .expect_err("concurrent restart_dashboard must fail closed");
        assert!(
            err.to_string().contains("重启"),
            "unexpected error message: {err}"
        );
        // Must not have cleared the caller's in-flight restart guard.
        assert!(state.inner.lock().unwrap().dashboard_restart_in_flight);
        restart::end_restart(&state);
    }

    #[tokio::test]
    #[serial]
    async fn rejected_managed_restart_does_not_overwrite_stopped_desired_state() {
        let dir = TempDir::new().expect("tempdir");
        std::env::set_var("HERMES_DESKTOP_RUNTIME_ROOT", dir.path());
        desktop_control::set_managed_runtime_desired_state(ManagedRuntimeDesiredState::Stopped)
            .unwrap();

        let state = AppState::default();
        assert!(restart::try_begin_restart(&state).unwrap());
        let outcome = begin_guarded_managed_restart(&state).await.unwrap();
        assert!(
            outcome.is_none(),
            "busy restart must be rejected before mutating desired_state"
        );
        assert_eq!(
            desktop_control::read().managed_runtime_desired_state,
            ManagedRuntimeDesiredState::Stopped,
            "rejected restart must not flip Stopped desired_state back to Running"
        );

        restart::end_restart(&state);
        std::env::remove_var("HERMES_DESKTOP_RUNTIME_ROOT");
    }
}

/// Rollback runtime and restart the dashboard.
#[tauri::command]
pub async fn runtime_rollback(
    state: State<'_, AppState>,
) -> Result<runtime::RuntimeInstallUpdateResult, AppError> {
    let _operation =
        crate::update_operation::UpdateOperation::begin().map_err(AppError::RuntimeUnavailable)?;
    let _maintenance = super::software_update::maintenance(&state)?;
    {
        let inner = state.inner.lock()?;
        crate::connection::require_managed_mode(inner.connection_mode, "Runtime 回滚")?;
    }
    let Some(_guard) = restart::RestartGuard::try_begin(&state)? else {
        return Err(AppError::RuntimeUnavailable(
            "内核正在重启或切换中，请稍后再试".to_string(),
        ));
    };
    let result = runtime::rollback_runtime();
    if !result.ok {
        let mut inner = state.inner.lock()?;
        inner.last_runtime_error = result.error.clone();
        return Ok(result);
    }

    desktop_control::set_managed_runtime_desired_state(ManagedRuntimeDesiredState::Running)?;
    if let Err(e) = restart_dashboard_guarded(&state).await {
        let mut inner = state.inner.lock()?;
        inner.last_runtime_error = Some(e.to_string());
        return Ok(runtime::RuntimeInstallUpdateResult {
            ok: false,
            installed: result.installed,
            previous: result.previous,
            error: Some(format!("内核已回滚，但重启服务失败：{}", e)),
        });
    }

    {
        let mut inner = state.inner.lock()?;
        inner.last_runtime_error = None;
    }
    Ok(result)
}

/// Stop the current dashboard and spawn a new one.
///
/// Fails closed if another lifecycle operation already holds the restart guard
/// so two restarts (or an uninstall + restart) can never race on the backend.
pub(crate) async fn restart_dashboard(state: &AppState) -> Result<(), AppError> {
    let Some(_guard) = restart::RestartGuard::try_begin(state)? else {
        return Err(AppError::RuntimeUnavailable(
            "内核正在重启或切换中，请稍后再试".to_string(),
        ));
    };
    restart_dashboard_guarded(state).await
}

pub(crate) async fn restart_dashboard_guarded(state: &AppState) -> Result<(), AppError> {
    let (host, port, hermes_home) = {
        let inner = state.inner.lock()?;
        crate::connection::require_managed_mode(inner.connection_mode, "内核重启")?;
        let (host, port) = restart::host_and_port();
        (host, port, inner.hermes_home.clone())
    };
    restart::stop_current_dashboard(state, "未能确认旧内核进程已退出，已取消 Runtime 重启").await?;

    tokio::time::sleep(std::time::Duration::from_millis(800)).await;

    let backend = match crate::process::managed_gateway::ensure_managed_backend(
        dashboard::EnsureDashboardOptions {
            host,
            port,
            hermes_home: hermes_home.clone(),
            allow_external_agent: dashboard::external_agent_allowed(),
            allow_port_fallback: true,
            connection_mode: crate::connection::ConnectionMode::Managed,
            remote_base_url: None,
        },
    )
    .await
    {
        Ok(backend) => backend,
        Err(err) => {
            if let Ok(mut inner) = state.inner.lock() {
                inner.last_runtime_error = Some(err.to_string());
            }
            return Err(err);
        }
    };
    let handle = backend.handle;
    let native_gateway = backend.native_gateway;

    let token = if native_gateway.is_some() {
        None
    } else {
        match handle.session_token.clone() {
            Some(token) => Some(token),
            None => match std::env::var("HERMES_DESKTOP_SESSION_TOKEN")
                .ok()
                .or_else(|| std::env::var("HERMES_DASHBOARD_SESSION_TOKEN").ok())
            {
                Some(token) => Some(token),
                None => dashboard::fetch_session_token(&handle.api_base_url).await,
            },
        }
    };

    let gateway_url = dashboard::build_gateway_url(&handle.api_base_url, token.as_deref());
    let (yolo_effective, sandbox_offline) = restart::read_profile_runtime_flags(&hermes_home);

    {
        let mut inner = state.inner.lock()?;
        inner.api_base_url = handle.api_base_url.clone();
        inner.gateway_url = gateway_url;
        inner.session_token = token;
        inner.native_gateway = native_gateway;
        restart::apply_profile_runtime_flags(&mut inner, yolo_effective, sandbox_offline);
        inner.last_runtime_error = None;
        inner.dashboard_handle = Some(handle);
    }
    crate::supervisor::resume_after_manual_restart();

    Ok(())
}
