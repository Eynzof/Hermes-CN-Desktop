// Runtime management commands exposed to the frontend.
//
// Thin wrappers around crate::process::runtime that handle AppState access
// and managed gateway restart logic.

use crate::process::lifecycle::LifecycleLock;
use crate::process::managed_env::LaunchEnv;
use serde::{Deserialize, Serialize};
use tauri::{Emitter, Manager, State};

use crate::commands::restart;
use crate::connection::ConnectionMode;
use crate::desktop_control::{self, GuideState, ManagedRuntimeDesiredState};
use crate::error::AppError;

use crate::process::runtime;
use crate::process::runtime_uninstall::uninstall_runtime_payload;
use crate::state::AppState;
use std::path::Path;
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
    let (last_error, last_exit_code, process, managed_running) = {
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
                owns_process: handle.is_managed(),
                pid: handle.attached_pid,
                command_program: handle.command_program.clone(),
                command_args: handle.command_args.clone(),
                command_line,
                gateway_runtime_dir: handle.gateway_runtime_dir.clone(),
                gateway_lock_dir: handle.gateway_lock_dir.clone(),
                ownership_marker_path: handle.ownership_marker_path.clone(),
                ownership_state: handle.ownership_state.clone(),
                session_token_present: inner.session_token.is_some(),
                gateway_ws_relay_active: inner.gateway_links.is_live(),
            }
        });
        let managed_running = inner.connection_mode == ConnectionMode::Managed
            && inner
                .dashboard_handle
                .as_ref()
                .is_some_and(|handle| handle.is_managed());
        let exit_code = inner.runtime_exit_code();
        (
            inner.last_runtime_error.clone(),
            exit_code,
            process,
            managed_running,
        )
    };

    let mut info = task::spawn_blocking(move || runtime::get_runtime_info(last_error))
        .await
        .map_err(|err| AppError::Internal("无法获取内核信息，请重试".into()).with_raw(err))?;
    info.process = process;
    info.supervisor_paused = crate::supervisor::is_paused();
    info.auto_restart_count = crate::supervisor::auto_restart_count();
    info.last_exit_code = last_exit_code;
    let view = desktop_control::observe_runtime(info.current.is_some(), managed_running);
    info.managed_runtime_lifecycle_state = view.lifecycle.into();
    info.guide_state = view.control.guide_state.as_str().into();
    info.managed_runtime_desired_state = view.control.managed_runtime_desired_state.as_str().into();
    info.last_error = view.error.or(info.last_error);
    Ok(info)
}

#[tauri::command]
pub async fn runtime_clear_quarantined_version(
    state: State<'_, AppState>,
    version: String,
) -> Result<(), AppError> {
    crate::connection::require_managed_mode(state.inner.lock()?.connection_mode, "解除内核隔离")?;
    if version.trim().is_empty() {
        return Err(AppError::InvalidRequest(
            "请指定要解除隔离的内核版本".into(),
        ));
    }
    let _lock = LifecycleLock::acquire().await?;
    task::spawn_blocking(move || {
        runtime::clear_quarantined_version(&version)
            .map_err(|_| AppError::Internal("无法清除内核隔离记录".into()))?;
        crate::supervisor::reset_pause_state();
        Ok(())
    })
    .await
    .map_err(|_| AppError::Internal("解除内核隔离失败".into()))?
}

fn runtime_control_snapshot(
    state: &State<'_, AppState>,
    error: Option<String>,
) -> Result<RuntimeControlResult, AppError> {
    let installed = runtime::read_current_record().is_some();
    let (running, backend_ready) = {
        let inner = state.inner.lock()?;
        (
            inner.connection_mode == ConnectionMode::Managed
                && inner
                    .dashboard_handle
                    .as_ref()
                    .is_some_and(|handle| handle.is_managed()),
            inner.dashboard_handle.is_some() && !inner.api_base_url.trim().is_empty(),
        )
    };
    let view = desktop_control::observe_runtime(installed, running);
    let control = view.control;
    let error = error.or(view.error);
    Ok(RuntimeControlResult {
        ok: error.is_none(),
        guide_state: control.guide_state.as_str().to_string(),
        desired_state: control.managed_runtime_desired_state.as_str().to_string(),
        lifecycle_state: view.lifecycle.into(),
        installed,
        running: view.running,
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
                "未知的引导状态：{}",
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

const STANDALONE_RUNTIME_CHECK_DISABLED_ERROR: &str =
    "内置内核随桌面应用安装包同步更新，已停用独立内核升级";
const STANDALONE_RUNTIME_INSTALL_DISABLED_ERROR: &str =
    "内置内核随桌面应用安装包同步更新，请通过软件更新升级桌面端，或在故障恢复中重新解压当前内置内核";
const MISSING_BUNDLED_RUNTIME_ERROR: &str =
    "当前安装包未包含内置内核文件，请重新下载完整桌面安装包修复。";

#[tauri::command]
pub async fn runtime_check_update() -> Result<runtime::RuntimeUpdateCheckResult, AppError> {
    Ok(runtime::RuntimeUpdateCheckResult {
        ok: false,
        update_available: false,
        current_runtime_version: runtime::read_current_record().map(|r| r.runtime_version),
        manifest: None,
        error: Some(STANDALONE_RUNTIME_CHECK_DISABLED_ERROR.into()),
    })
}

/// Standalone runtime updates are disabled; bundled runtimes ship in lockstep
/// with the desktop installer.
#[tauri::command]
pub async fn runtime_install_update(
    _app: tauri::AppHandle,
    _state: State<'_, AppState>,
) -> Result<runtime::RuntimeInstallUpdateResult, AppError> {
    Ok(runtime::RuntimeInstallUpdateResult::failed(
        STANDALONE_RUNTIME_INSTALL_DISABLED_ERROR.into(),
    ))
}

pub(crate) async fn install_update(
    _state: &AppState,
    _resources: Option<&Path>,
) -> Result<runtime::RuntimeInstallUpdateResult, AppError> {
    Ok(runtime::RuntimeInstallUpdateResult::failed(
        STANDALONE_RUNTIME_INSTALL_DISABLED_ERROR.into(),
    ))
}

/// The payload, the previous version, and dev venv each have a different
/// staging strategy. Only publication and re-ensuring the service are shared.
pub(crate) enum Replacement {
    Install(runtime::StagedRuntime),
    LocalSource(runtime::RuntimeInstallRecord),
    Rollback(runtime::RuntimeInstallRecord),
}

pub(crate) async fn replace_runtime(
    state: &AppState,
    lock: &LifecycleLock,
    candidate: Replacement,
    start: bool,
) -> Result<runtime::RuntimeInstallUpdateResult, AppError> {
    let preparing = LaunchEnv::acquire()?;
    replace_runtime_with(state, lock, candidate, start, &preparing).await
}

pub(crate) async fn replace_runtime_with(
    state: &AppState,
    lock: &LifecycleLock,
    candidate: Replacement,
    start: bool,
    preparing: &std::sync::Arc<LaunchEnv>,
) -> Result<runtime::RuntimeInstallUpdateResult, AppError> {
    preparing.validate()?;
    // Check every candidate before drain or publication, even for an
    // offline install. A failed rollback must leave the live owner intact.
    match &candidate {
        Replacement::Install(staged) => preparing.stage(staged.validate_gateway()).await?,
        Replacement::LocalSource(record) | Replacement::Rollback(record) => {
            crate::process::managed_gateway::check_release(&record.runtime_version)?;
            crate::process::managed_gateway::probe_with(
                Path::new(&record.executable_path),
                preparing,
            )
            .await?;
        }
    }
    let running = state
        .inner
        .lock()?
        .dashboard_handle
        .as_ref()
        .is_some_and(|h| h.is_managed());
    preparing.validate()?;
    stop_managed_backend(state, lock).await?;
    preparing.validate()?;
    // A started blocking task outlives cancellation of its caller. Retain
    // the lifecycle and policy leases until publication has finished.
    let publication_lock = lock.clone();
    let policy = preparing.clone();
    let mut result = runtime::publish_blocking(move || {
        // Validate in the calling task, where the launch context is scoped.
        let _leases = (publication_lock, policy);
        match candidate {
            Replacement::Install(staged) => staged.publish(),
            Replacement::LocalSource(record) | Replacement::Rollback(record) => {
                runtime::publish_record(record)
            }
        }
    })
    .await;
    if (result.ok && start) || (!result.ok && running) {
        if let Err(err) = resume_after_install(state, lock, preparing).await {
            result.ok = false;
            result.error = Some(restart_failure(result.error.as_deref(), &err));
        }
    }
    state
        .inner
        .lock()?
        .last_runtime_error
        .clone_from(&result.error);
    Ok(result)
}

async fn stop_managed_backend(state: &AppState, lock: &LifecycleLock) -> Result<(), AppError> {
    restart::drain_detached(state, lock).await?;
    if state.inner.lock()?.connection_mode == ConnectionMode::Managed {
        restart::detach_dashboard(state)?;
    }
    Ok(())
}

async fn install_runtime_payload(
    resource_dir: Option<&Path>,
) -> runtime::RuntimeInstallUpdateResult {
    match managed_runtime_install_source(runtime::bundled_runtime_available(resource_dir)) {
        ManagedRuntimeInstallSource::Bundled => {
            runtime::install_bundled_runtime_if_needed(resource_dir).await
        }
        ManagedRuntimeInstallSource::Unavailable => {
            runtime::RuntimeInstallUpdateResult::failed(MISSING_BUNDLED_RUNTIME_ERROR.into())
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ManagedRuntimeInstallSource {
    Bundled,
    Unavailable,
}

fn managed_runtime_install_source(bundled_available: bool) -> ManagedRuntimeInstallSource {
    if bundled_available {
        ManagedRuntimeInstallSource::Bundled
    } else {
        ManagedRuntimeInstallSource::Unavailable
    }
}

async fn prepare_bundled_reinstall(
    resources: Option<&Path>,
    preflight: &std::sync::Arc<LaunchEnv>,
) -> Result<runtime::StagedRuntime, String> {
    if !runtime::bundled_runtime_available(resources) {
        return Err(MISSING_BUNDLED_RUNTIME_ERROR.to_string());
    }
    preflight.stage(runtime::stage_bundled(resources)).await
}

async fn reinstall_bundled_runtime_with(
    state: &AppState,
    lock: &LifecycleLock,
    resources: Option<&Path>,
    start: bool,
    preflight: &std::sync::Arc<LaunchEnv>,
) -> Result<runtime::RuntimeInstallUpdateResult, AppError> {
    let staged = match prepare_bundled_reinstall(resources, preflight).await {
        Ok(staged) => staged,
        Err(error) => return Ok(runtime::RuntimeInstallUpdateResult::failed(error)),
    };
    let result =
        replace_runtime_with(state, lock, Replacement::Install(staged), start, preflight).await?;
    if result.ok {
        let bundled_version = runtime::bundled_runtime_version(resources);
        if let Some(version) = result
            .installed
            .as_ref()
            .map(|record| record.runtime_version.as_str())
            .or(bundled_version.as_deref())
        {
            if let Err(err) = runtime::clear_quarantined_version(version) {
                log::warn!(
                    "Failed to clear quarantined bundled runtime {version} after reinstall: {err}"
                );
            }
        }
        crate::supervisor::reset_pause_state();
    }
    Ok(result)
}

#[tauri::command]
pub async fn managed_runtime_install(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<RuntimeControlResult, AppError> {
    let Some(_guard) = restart::RestartGuard::try_begin(&state)? else {
        return runtime_control_snapshot(
            &state,
            Some("内核操作正在进行中，请稍后重试".to_string()),
        );
    };
    let lock = LifecycleLock::acquire().await?;
    let _preflight = LaunchEnv::acquire()?;
    // A duplicate install can race a successful boot. Preserve its running
    // intent and leave the live tree untouched.
    if runtime::read_current_record().is_some() {
        let error = crate::process::managed_gateway::validate_current()
            .await
            .err();
        return runtime_control_snapshot(&state, error.map(|e| e.to_string()));
    }
    lock.confirm_stopped().await?;
    let install = install_runtime_payload(app.path().resource_dir().ok().as_deref()).await;
    if !install.ok || runtime::read_current_record().is_none() {
        let error = install
            .error
            .unwrap_or_else(|| MISSING_BUNDLED_RUNTIME_ERROR.to_string());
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
    let lock = LifecycleLock::acquire().await?;
    let result = stop_managed_backend(&state, &lock).await;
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
            Some("当前正在使用外部内核，请使用“启动并切换到内置内核”".to_string()),
        );
    }
    let Some(_guard) = restart::RestartGuard::try_begin(&state)? else {
        return runtime_control_snapshot(
            &state,
            Some("内核操作正在进行中，请稍后重试".to_string()),
        );
    };
    crate::state::set_runtime_exit_code(None);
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

/// Acquire `RestartGuard` BEFORE persisting `desired_state = Running` so a
/// rejected concurrent restart never races `managed_runtime_stop` /
/// `managed_runtime_uninstall` and overwrites `Stopped` / `Uninstalled` (#16).
async fn begin_guarded_managed_restart(
    state: &AppState,
) -> Result<Option<Result<(), AppError>>, AppError> {
    let Some(_guard) = restart::RestartGuard::try_begin(state)? else {
        return Ok(None);
    };
    {
        let inner = state.inner.lock()?;
        crate::connection::require_managed_mode(inner.connection_mode, "内核重启")?;
        if inner.app_update_in_flight {
            return Err(AppError::ProfileSwitchInFlight);
        }
    }
    crate::state::set_runtime_exit_code(None);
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
            Some("当前正在使用外部内核，不支持重启内置内核".to_string()),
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
            crate::app::seed_managed_homes(
                &app,
                crate::process::managed_env::PolicySnapshot::capture()?.gateway_home(),
            );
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
    let lock = LifecycleLock::acquire().await?;
    if let Err(error) = stop_managed_backend(&state, &lock).await {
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
    let lock = LifecycleLock::acquire().await?;
    let preflight = LaunchEnv::acquire()?;
    let resources = app.path().resource_dir().ok();
    let result = reinstall_bundled_runtime_with(
        &state,
        &lock,
        resources.as_deref(),
        was_managed,
        &preflight,
    )
    .await?;
    if result.ok {
        desktop_control::set_managed_runtime_desired_state(if was_managed {
            ManagedRuntimeDesiredState::Running
        } else {
            ManagedRuntimeDesiredState::Stopped
        })?;
        if was_managed {
            crate::supervisor::ensure_managed_background_tasks_started(&app);
            crate::app::seed_managed_homes(
                &app,
                crate::process::managed_env::PolicySnapshot::capture()?.gateway_home(),
            );
            crate::tray::sync_menu_from_runtime(&app);
        }
    }
    runtime_control_snapshot(&state, result.error)
}

fn restart_failure(previous: Option<&str>, err: &AppError) -> String {
    match previous.filter(|message| !message.trim().is_empty()) {
        Some(message) => format!("{message}；内核启动失败：{err}"),
        None => format!("内核已替换，但启动失败：{err}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use pretty_assertions::assert_eq;
    use serial_test::serial;
    use tempfile::TempDir;

    #[tokio::test]
    #[serial]
    async fn runtime_clear_quarantined_version_only_resumes_after_valid_request() {
        use tauri::test::{mock_builder, mock_context, noop_assets};
        let root = TempDir::new().unwrap();
        let previous = std::env::var_os(runtime::RUNTIME_ROOT_ENV);
        std::env::set_var(runtime::RUNTIME_ROOT_ENV, root.path());
        let app = mock_builder()
            .manage(AppState::new())
            .build(mock_context(noop_assets()))
            .unwrap();
        for version in ["1.2.3", "1.2.4"] {
            runtime::quarantine_runtime_version(version, "crash").unwrap();
        }
        crate::supervisor::pause_for_test();
        assert!(runtime_clear_quarantined_version(app.state(), " ".into())
            .await
            .is_err());
        assert!(crate::supervisor::is_paused());
        runtime_clear_quarantined_version(app.state(), "1.2.3".into())
            .await
            .unwrap();
        assert!(!crate::supervisor::is_paused());
        assert!(!runtime::is_version_quarantined("1.2.3"));
        assert!(runtime::is_version_quarantined("1.2.4"));
        match previous {
            Some(path) => std::env::set_var(runtime::RUNTIME_ROOT_ENV, path),
            None => std::env::remove_var(runtime::RUNTIME_ROOT_ENV),
        }
    }

    #[test]
    fn restart_error_only_uses_a_separator_after_an_existing_error() {
        let error = AppError::Internal("服务未响应".into());
        for previous in [None, Some("  ")] {
            assert_eq!(
                restart_failure(previous, &error),
                "内核已替换，但启动失败：服务未响应"
            );
        }
        assert_eq!(
            restart_failure(Some("安装失败"), &error),
            "安装失败；内核启动失败：服务未响应"
        );
    }

    #[test]
    fn reinstall_only_uses_bundled_runtime_and_fails_closed_when_missing() {
        assert_eq!(
            managed_runtime_install_source(true),
            ManagedRuntimeInstallSource::Bundled
        );
        assert_eq!(
            managed_runtime_install_source(false),
            ManagedRuntimeInstallSource::Unavailable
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
        std::env::set_var(runtime::RUNTIME_ROOT_ENV, dir.path());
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
        std::env::remove_var(runtime::RUNTIME_ROOT_ENV);
    }

    #[tokio::test]
    #[serial]
    async fn h318_runtime_check_and_install_update_fail_closed_without_network() {
        let root = TempDir::new().unwrap();
        let _env = crate::update_config::UpdateTestEnv::set(runtime::RUNTIME_ROOT_ENV, root.path());
        let check = runtime_check_update().await.unwrap();
        assert!(!check.ok);
        assert!(!check.update_available);
        assert!(check.manifest.is_none());
        assert!(
            check
                .error
                .as_deref()
                .unwrap_or("")
                .contains("已停用独立内核升级"),
            "unexpected check error: {:?}",
            check.error
        );

        let state = AppState::new();
        let install = install_update(&state, None).await.unwrap();
        assert!(!install.ok);
        assert!(
            install
                .error
                .as_deref()
                .unwrap_or("")
                .contains("随桌面应用安装包同步更新"),
            "unexpected install error: {:?}",
            install.error
        );

        let missing_install = install_runtime_payload(None).await;
        assert!(!missing_install.ok);
        assert_eq!(
            missing_install.error.as_deref(),
            Some(MISSING_BUNDLED_RUNTIME_ERROR)
        );
    }

    #[tokio::test]
    #[serial]
    async fn h318_prepare_bundled_reinstall_rejects_online_fallback_and_clears_bundled_quarantine()
    {
        let root = TempDir::new().unwrap();
        let _env = crate::update_config::UpdateTestEnv::set(runtime::RUNTIME_ROOT_ENV, root.path());
        let preflight = LaunchEnv::acquire().unwrap();

        // Missing bundled payload fails closed without hitting any remote update URL.
        runtime::quarantine_runtime_version("1.0.3-cn.15", "manual-rollback").unwrap();
        let err = match prepare_bundled_reinstall(None, &preflight).await {
            Ok(_) => panic!("missing bundled runtime must fail closed"),
            Err(err) => err,
        };
        assert_eq!(err, MISSING_BUNDLED_RUNTIME_ERROR);
        assert!(
            runtime::is_version_quarantined("1.0.3-cn.15"),
            "failed missing-bundle reinstall must not mutate quarantine"
        );

        // When bundled runtime is present, staging succeeds locally and does NOT
        // clear quarantine prematurely before replace_runtime_with succeeds.
        #[cfg(unix)]
        {
            let resources = TempDir::new().unwrap();
            let (_manifest, pem) = runtime::write_test_bundle(
                resources.path(),
                b"#!/bin/sh\nif [ \"$1\" = \"--help\" ]; then echo ok; exit 0; fi\nexit 0\n",
            );
            let _key = crate::update_config::UpdateTestEnv::set(
                "HERMES_RUNTIME_UPDATE_PUBLIC_KEY_PEM",
                pem,
            );
            runtime::quarantine_runtime_version("1.0.3-cn.14", "other-crash").unwrap();
            let staged = prepare_bundled_reinstall(Some(resources.path()), &preflight)
                .await
                .expect("bundled reinstall should stage locally");
            assert!(staged.executable().is_file());
            assert!(
                runtime::is_version_quarantined("1.0.3-cn.15"),
                "staging alone must not clear quarantine before publish succeeds"
            );
            assert!(
                runtime::is_version_quarantined("1.0.3-cn.14"),
                "unrelated quarantined versions must remain untouched"
            );
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    #[serial]
    async fn h318_p1_failed_reinstall_keeps_quarantine_until_replace_succeeds() {
        use crate::process::gateway_control::{
            REQUIRED_MANAGED_CAPABILITIES, REQUIRED_TICKET_PURPOSES,
        };

        let root = TempDir::new().unwrap();
        let _env = crate::update_config::UpdateTestEnv::set(runtime::RUNTIME_ROOT_ENV, root.path());
        let state = AppState::new();
        let lock = LifecycleLock::acquire().await.unwrap();
        let preflight = LaunchEnv::acquire().unwrap();
        runtime::quarantine_runtime_version("1.0.3-cn.15", "crash-loop").unwrap();
        runtime::quarantine_runtime_version("1.0.3-cn.14", "other-crash").unwrap();
        crate::supervisor::pause_for_test();

        // 1. Failing smoke check during stage_bundled must preserve quarantine.
        let bad_smoke_resources = TempDir::new().unwrap();
        let (_manifest, pem) =
            runtime::write_test_bundle(bad_smoke_resources.path(), b"#!/bin/sh\nexit 1\n");
        {
            let _key = crate::update_config::UpdateTestEnv::set(
                "HERMES_RUNTIME_UPDATE_PUBLIC_KEY_PEM",
                pem,
            );
            let res = reinstall_bundled_runtime_with(
                &state,
                &lock,
                Some(bad_smoke_resources.path()),
                false,
                &preflight,
            )
            .await
            .unwrap();
            assert!(!res.ok, "broken bundled payload must fail staging");
            assert!(
                runtime::is_version_quarantined("1.0.3-cn.15"),
                "failed bundled reinstall must preserve quarantine marker"
            );
            assert!(crate::supervisor::is_paused());
        }

        // 2. Passing smoke check (stage_bundled succeeds) but failing gateway
        // capability probe inside replace_runtime_with must STILL preserve quarantine.
        let bad_probe_resources = TempDir::new().unwrap();
        let (_manifest, pem) = runtime::write_test_bundle(
            bad_probe_resources.path(),
            b"#!/bin/sh\necho '{}'\nexit 0\n",
        );
        {
            let _key = crate::update_config::UpdateTestEnv::set(
                "HERMES_RUNTIME_UPDATE_PUBLIC_KEY_PEM",
                pem,
            );
            let err = reinstall_bundled_runtime_with(
                &state,
                &lock,
                Some(bad_probe_resources.path()),
                false,
                &preflight,
            )
            .await;
            assert!(err.is_err(), "failing gateway probe must abort reinstall");
            assert!(
                runtime::is_version_quarantined("1.0.3-cn.15"),
                "failed gateway validation must preserve quarantine marker"
            );
            assert!(crate::supervisor::is_paused());
        }

        // 3. Only after replace_runtime_with succeeds is the bundled version's
        // quarantine cleared (and unrelated quarantined versions remain intact).
        let probe = serde_json::json!({
            "protocol": 1,
            "purposes": REQUIRED_TICKET_PURPOSES,
            "managed_lifecycle_revision": 1,
            "managed_capabilities": REQUIRED_MANAGED_CAPABILITIES,
        });
        let good_resources = TempDir::new().unwrap();
        let (_manifest, pem) = runtime::write_test_bundle(
            good_resources.path(),
            format!("#!/bin/sh\necho '{probe}'\n").as_bytes(),
        );
        let _key =
            crate::update_config::UpdateTestEnv::set("HERMES_RUNTIME_UPDATE_PUBLIC_KEY_PEM", pem);
        let ok = reinstall_bundled_runtime_with(
            &state,
            &lock,
            Some(good_resources.path()),
            false,
            &preflight,
        )
        .await
        .unwrap();
        assert!(
            ok.ok,
            "valid bundled reinstall should succeed: {:?}",
            ok.error
        );
        assert!(
            !runtime::is_version_quarantined("1.0.3-cn.15"),
            "successful reinstall must clear bundled version quarantine"
        );
        assert!(
            runtime::is_version_quarantined("1.0.3-cn.14"),
            "unrelated quarantined versions must remain untouched"
        );
        assert!(!crate::supervisor::is_paused());
    }
}

/// Rollback runtime and restart the managed gateway.
#[tauri::command]
pub async fn runtime_rollback(
    state: State<'_, AppState>,
) -> Result<runtime::RuntimeInstallUpdateResult, AppError> {
    let _operation =
        crate::update_operation::UpdateOperation::begin().map_err(AppError::RuntimeUnavailable)?;
    {
        let inner = state.inner.lock()?;
        crate::connection::require_managed_mode(inner.connection_mode, "内核回退")?;
    }
    let Some(_guard) = restart::RestartGuard::try_begin(&state)? else {
        return Err(AppError::RuntimeUnavailable(
            "内核正在重启或切换中，请稍后再试".to_string(),
        ));
    };
    let lock = LifecycleLock::acquire().await?;
    let preflight = LaunchEnv::acquire()?;
    let offline = state.inner.lock()?.dashboard_handle.is_none();
    let target = match preflight
        .stage(runtime::stage_manual_rollback(offline))
        .await
    {
        Ok(target) => target,
        Err(error) => return Ok(runtime::RuntimeInstallUpdateResult::failed(error)),
    };
    let result = replace_runtime_with(
        &state,
        &lock,
        Replacement::Rollback(target),
        true,
        &preflight,
    )
    .await?;
    if result.ok {
        if let (Some(previous), Some(installed)) = (&result.previous, &result.installed) {
            if previous.source != "local-source"
                && previous.runtime_version != installed.runtime_version
            {
                if let Err(err) = runtime::quarantine_runtime_version(
                    &previous.runtime_version,
                    "manual-rollback",
                ) {
                    log::warn!(
                        "Failed to persist quarantined runtime version {} after manual rollback: {err}",
                        previous.runtime_version
                    );
                }
            }
        }
        desktop_control::set_managed_runtime_desired_state(ManagedRuntimeDesiredState::Running)?;
    }
    Ok(result)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct AutoRollbackOutcome {
    pub crashing_version: String,
    pub restored_version: String,
}

/// Automatically roll back from a crash-looping runtime to the verified LKG
/// runtime under the caller's active restart guard (`dashboard_restart_in_flight`).
///
/// Strictly preserves U4-c single-profile isolation, `LifecycleLock` ownership,
/// and `LaunchEnv` policy validation before draining, publishing, or launching.
pub(crate) async fn auto_rollback_to_verified_lkg(
    state: &AppState,
) -> Result<AutoRollbackOutcome, AppError> {
    let _operation =
        crate::update_operation::UpdateOperation::begin().map_err(AppError::RuntimeUnavailable)?;
    {
        let inner = state.inner.lock()?;
        crate::connection::require_managed_mode(inner.connection_mode, "内核自动回退")?;
    }
    let pre_lock_control = desktop_control::control_for_start()?;
    if pre_lock_control.managed_runtime_desired_state != ManagedRuntimeDesiredState::Running {
        return Err(AppError::RuntimeUnavailable(
            "内置内核已停止，跳过自动回退".to_string(),
        ));
    }
    let lock = LifecycleLock::acquire().await?;
    // Re-check desktop control state AFTER acquiring LifecycleLock to eliminate
    // cross-process TOCTOU against explicit stop or host recovery markers.
    let control = desktop_control::control_for_start()?;
    if control.managed_runtime_desired_state != ManagedRuntimeDesiredState::Running {
        return Err(AppError::RuntimeUnavailable(
            "内置内核已停止，跳过自动回退".to_string(),
        ));
    }
    let preflight = LaunchEnv::acquire()?;
    preflight.validate()?;
    let (current, target) = preflight
        .stage(runtime::stage_lkg_rollback())
        .await
        .map_err(AppError::RuntimeUnavailable)?;
    let crashing_version = current.runtime_version.clone();
    let restored_version = target.runtime_version.clone();
    let result = replace_runtime_with(
        state,
        &lock,
        Replacement::Rollback(target),
        true,
        &preflight,
    )
    .await?;
    if !result.ok {
        return Err(AppError::RuntimeUnavailable(
            result
                .error
                .unwrap_or_else(|| "自动回退至上一稳定内核失败".to_string()),
        ));
    }
    // Persist quarantine only AFTER replace_runtime_with cleanly publishes the
    // rollback, so a failed preflight or drain never dirties runtime-bad-versions.json.
    if let Err(err) =
        runtime::quarantine_runtime_version(&crashing_version, "crash-loop auto-rollback")
    {
        log::warn!("Failed to persist quarantined runtime version {crashing_version}: {err}");
    }
    Ok(AutoRollbackOutcome {
        crashing_version,
        restored_version,
    })
}

/// Validate the installed runtime before restarting the managed gateway.
///
/// Fails closed if another lifecycle operation already holds the restart guard
/// so two restarts (or an uninstall + restart) can never race on the backend.
pub(crate) async fn restart_dashboard(state: &AppState) -> Result<(), AppError> {
    begin_guarded_managed_restart(state).await?.ok_or_else(|| {
        AppError::RuntimeUnavailable("内核正在重启或切换中，请稍后再试".to_string())
    })?
}

pub(crate) async fn restart_dashboard_guarded(state: &AppState) -> Result<(), AppError> {
    crate::state::set_runtime_exit_code(None);
    let lock = LifecycleLock::acquire().await?;
    crate::connection::require_managed_mode(state.inner.lock()?.connection_mode, "内核重启")?;
    let env = LaunchEnv::acquire()?;
    crate::process::managed_gateway::validate_current_with(&env).await?;
    restart::stop_current_dashboard(state, &lock).await?;
    let home = state.inner.lock()?.hermes_home.clone();
    restart::spawn_and_adopt_with(state, &lock, &home, &env)
        .await
        .map(|_| ())
}

async fn resume_after_install(
    state: &AppState,
    lock: &LifecycleLock,
    preparing: &LaunchEnv,
) -> Result<(), AppError> {
    crate::state::set_runtime_exit_code(None);
    let env = preparing.after_install()?;
    let home = state.inner.lock()?.hermes_home.clone();
    restart::spawn_and_adopt_with(state, lock, &home, &env)
        .await
        .map(|_| ())
}

pub(crate) async fn resume_current(state: &AppState, lock: &LifecycleLock) -> Result<(), AppError> {
    let home = state.inner.lock()?.hermes_home.clone();
    restart::spawn_and_adopt(state, lock, &home)
        .await
        .map(|_| ())
}
