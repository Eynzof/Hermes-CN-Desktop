//! Restart guard and shared backend adoption. Explicit changes drain under
//! the lifecycle lock. Mode changes and supervisor recovery only detach.

use std::time::Duration;

use crate::error::AppError;
use crate::process::{
    dashboard,
    lifecycle::{self, LifecycleLock},
    managed_gateway,
};
use crate::state::AppState;

/// Read profile-scoped runtime flags (`yolo_mode_effective`, `artifact_sandbox_offline`)
/// outside the `AppState` mutex so filesystem/SQLite I/O never runs under the lock.
pub(crate) fn read_profile_runtime_flags(hermes_home: &str) -> (bool, bool) {
    (
        dashboard::yolo_mode_effective(hermes_home),
        crate::ui_store::artifact_sandbox_offline(hermes_home),
    )
}

/// Synchronize `inner.yolo_mode` and `inner.preview_sandbox` with the active
/// `hermes_home`. Unified multiplexed managed Gateways and non-managed
/// connections never run with process-global `HERMES_YOLO_MODE`, so their
/// effective `yolo_mode` is always `false`.
pub(crate) fn apply_profile_runtime_flags(
    inner: &mut crate::state::AppStateInner,
    yolo_effective: bool,
    sandbox_offline: bool,
) {
    inner.yolo_mode = if inner.native_gateway.is_some()
        || inner.connection_mode != crate::connection::ConnectionMode::Managed
    {
        false
    } else {
        yolo_effective
    };
    if let Some(ref sandbox) = inner.preview_sandbox {
        sandbox.set_pure_offline(sandbox_offline);
    }
}

/// Default host/port the desktop binds its managed dashboard to. Honors the
/// `HERMES_DESKTOP_API_HOST` / `HERMES_DESKTOP_API_PORT` overrides.
pub fn host_and_port() -> (String, u16) {
    let host = std::env::var("HERMES_DESKTOP_API_HOST").unwrap_or_else(|_| "127.0.0.1".to_string());
    let port = std::env::var("HERMES_DESKTOP_API_PORT")
        .ok()
        .and_then(|p| p.parse().ok())
        .unwrap_or(dashboard::DEFAULT_DESKTOP_DASHBOARD_PORT);
    (host, port)
}

/// Atomically claim the dashboard-restart guard. Returns `true` if the caller
/// now owns the restart and must call [`end_restart`] when done; `false` if a
/// restart is already in flight. The check-and-set happens under a single lock,
/// so two concurrent callers cannot both win.
pub fn try_begin_restart(state: &AppState) -> Result<bool, AppError> {
    let mut inner = state.inner.lock()?;
    if inner.dashboard_restart_in_flight {
        return Ok(false);
    }
    inner.dashboard_restart_in_flight = true;
    Ok(true)
}

/// RAII guard for [`try_begin_restart`] / [`end_restart`] so early returns and
/// state-persistence errors can never leak `dashboard_restart_in_flight = true`.
pub struct RestartGuard<'a> {
    state: &'a AppState,
}

impl<'a> RestartGuard<'a> {
    pub fn try_begin(state: &'a AppState) -> Result<Option<Self>, AppError> {
        if try_begin_restart(state)? {
            Ok(Some(Self { state }))
        } else {
            Ok(None)
        }
    }
}

impl Drop for RestartGuard<'_> {
    fn drop(&mut self) {
        end_restart(self.state);
    }
}

/// Drain before invalidating GatewayLink: outstanding work and approval
/// prompts remain reachable during the cancellable idle wait. A mode switch
/// may have dropped the UI handle while the managed gateway stayed alive.
pub(crate) async fn drain_detached(
    state: &AppState,
    lock: &LifecycleLock,
) -> Result<bool, AppError> {
    let meta = {
        let inner = state.inner.lock()?;
        let handle = inner.dashboard_handle.as_ref();
        if handle.is_some_and(|h| h.ownership == crate::state::BackendOwnership::LegacyOwnedChild) {
            return Ok(false);
        }
        handle.and_then(|h| h.managed_gateway.clone())
    };
    let meta = match meta {
        Some(meta) => Some(meta),
        None => managed_gateway::attach_existing(lock)
            .await?
            .and_then(|b| b.handle.managed_gateway.clone()),
    };
    if let Some(meta) = meta {
        let was_alive = !meta.peer.exited();
        lifecycle::drain(lock, &meta, state.desktop.get()).await?;
        return Ok(was_alive);
    }
    Ok(false)
}

pub(crate) async fn stop_current_dashboard(
    state: &AppState,
    lock: &LifecycleLock,
) -> Result<(), AppError> {
    drain_detached(state, lock).await?;
    detach_dashboard(state, "未能确认旧内核进程已退出，已取消重启").await
}

/// Stop the dashboard the app is about to replace or leave, and forget it; one
/// it does not own is only forgotten. Fails with `not_stopped` when an owned one
/// keeps running. On Windows its gateways shut down first, within
/// `gateway_watchdog::GATEWAY_EXIT_WAIT`.
pub(crate) async fn detach_dashboard(state: &AppState, not_stopped: &str) -> Result<(), AppError> {
    let gateways_of = {
        let inner = state.inner.lock().unwrap_or_else(|e| e.into_inner());
        inner
            .dashboard_handle
            .as_ref()
            .filter(|handle| {
                cfg!(windows)
                    && handle.ownership == crate::state::BackendOwnership::LegacyOwnedChild
            })
            .map(|_| inner.hermes_home.clone())
    };
    if let Some(hermes_home) = gateways_of {
        // Seconds, so neither under the state lock nor on an async thread.
        let stopped = tokio::task::spawn_blocking(move || {
            crate::gateway_watchdog::stop_app_gateways_for_restart(&hermes_home)
        })
        .await;
        if let Err(err) = stopped {
            log::warn!("stopping the gateway before the dashboard failed: {err}");
        }
    }

    let (dashboard_handle, native_gateway, session_token) = {
        let mut inner = state.inner.lock().unwrap_or_else(|e| e.into_inner());
        inner.invalidate_backend();
        (
            inner.dashboard_handle.take(),
            inner.native_gateway.take(),
            inner.session_token.clone(),
        )
    };
    crate::commands::kanban_events::shutdown();
    let Some(mut handle) = dashboard_handle else {
        return Ok(());
    };
    if handle.ownership != crate::state::BackendOwnership::LegacyOwnedChild {
        return Ok(());
    }
    let (stopped, handle) = tauri::async_runtime::spawn_blocking(move || {
        let stopped = handle.stop_with_token(session_token.as_deref());
        (stopped, handle)
    })
    .await
    .map_err(|err| AppError::RuntimeUnavailable(format!("{not_stopped}: {err}")))?;
    if !stopped {
        if let Ok(mut inner) = state.inner.lock() {
            if inner.dashboard_handle.is_none() {
                inner.dashboard_handle = Some(handle);
            }
            if inner.native_gateway.is_none() {
                inner.native_gateway = native_gateway;
            }
        }
        return Err(AppError::RuntimeUnavailable(not_stopped.to_string()));
    }
    Ok(())
}

/// Release the dashboard-restart guard claimed by [`try_begin_restart`].
pub fn end_restart(state: &AppState) {
    if let Ok(mut inner) = state.inner.lock() {
        inner.dashboard_restart_in_flight = false;
    }
}

/// What a respawn ended up doing.
pub enum RespawnOutcome {
    /// `target_home` is now running.
    Spawned,
    /// `target_home` failed to boot; `recovery_home` is running instead.
    Recovered { error: String },
    /// Both `target_home` and `recovery_home` failed — no dashboard is running.
    Down {
        error: String,
        recovery_error: String,
    },
}

/// Result of [`respawn_managed_dashboard`]: the outcome plus the live
/// connection details for whichever dashboard is now running (all `None` when
/// `Down`).
pub struct RespawnResult {
    pub outcome: RespawnOutcome,
    pub api_base_url: Option<String>,
    pub gateway_url: Option<String>,
    pub session_token: Option<String>,
}

/// Stop the desktop-owned dashboard and respawn it.
///
/// Tries `target_home` first; if that fails to boot, falls back to
/// `recovery_home` (pass the same value to simply retry the target). On a
/// successful (re)spawn this updates the shared AppState connection fields —
/// `api_base_url`, `gateway_url`, `session_token`, `hermes_home`,
/// `dashboard_handle`, `yolo_mode`, `preview_sandbox` — for whichever home
/// came up. The caller owns `current_profile` / sticky file and must hold the
/// [`try_begin_restart`] / [`RestartGuard`] guard for the duration.
pub async fn respawn_managed_dashboard(
    state: &AppState,
    host: &str,
    port: u16,
    target_home: &str,
    recovery_home: &str,
) -> Result<RespawnResult, AppError> {
    let lock = LifecycleLock::acquire().await?;
    stop_current_dashboard(state, &lock).await?;
    resume_locked(state, &lock, host, port, target_home, recovery_home).await
}

/// Used after a staged update/restore and for supervisor recovery. Never
/// drain a new owner which won a concurrent Core-initiated restart.
pub(crate) async fn resume_locked(
    state: &AppState,
    lock: &LifecycleLock,
    host: &str,
    port: u16,
    target_home: &str,
    recovery_home: &str,
) -> Result<RespawnResult, AppError> {
    tokio::time::sleep(Duration::from_millis(800)).await;

    // 2. Spawn the target; on failure fall back to recovery.
    let target_error = match spawn_and_adopt(state, lock, host, port, target_home).await {
        Ok((api_base_url, gateway_url, session_token)) => {
            return Ok(RespawnResult {
                outcome: RespawnOutcome::Spawned,
                api_base_url: Some(api_base_url),
                gateway_url: Some(gateway_url),
                session_token,
            });
        }
        Err(e @ AppError::GatewayOwnerRefused(_)) => return Err(e),
        Err(e) => e.to_string(),
    };

    log::error!(
        "Dashboard failed to start for {}: {}; attempting recovery onto {}",
        target_home,
        target_error,
        recovery_home
    );

    match spawn_and_adopt(state, lock, host, port, recovery_home).await {
        Ok((api_base_url, gateway_url, session_token)) => Ok(RespawnResult {
            outcome: RespawnOutcome::Recovered {
                error: target_error,
            },
            api_base_url: Some(api_base_url),
            gateway_url: Some(gateway_url),
            session_token,
        }),
        Err(re) => {
            let recovery_error = re.to_string();
            if let Ok(mut inner) = state.inner.lock() {
                inner.yolo_mode = false;
                inner.last_runtime_error = Some(format!(
                    "内置内核重启失败（{target_error}），恢复也失败（{recovery_error}）"
                ));
            }
            Ok(RespawnResult {
                outcome: RespawnOutcome::Down {
                    error: target_error,
                    recovery_error,
                },
                api_base_url: None,
                gateway_url: None,
                session_token: None,
            })
        }
    }
}

pub(crate) fn managed_options(
    host: &str,
    port: u16,
    hermes_home: &str,
) -> dashboard::EnsureDashboardOptions {
    dashboard::EnsureDashboardOptions {
        host: host.to_string(),
        port,
        hermes_home: hermes_home.to_string(),
        allow_external_agent: dashboard::external_agent_allowed(),
        allow_port_fallback: true,
        connection_mode: crate::connection::ConnectionMode::Managed,
        remote_base_url: None,
    }
}

/// Spawn a dashboard for `hermes_home`, fetch a fresh session token, and adopt
/// the resulting connection into AppState. Returns the connection tuple on
/// success. The session token is process-local and rotates on every restart.
pub(crate) async fn spawn_and_adopt(
    state: &AppState,
    lock: &LifecycleLock,
    host: &str,
    port: u16,
    hermes_home: &str,
) -> Result<(String, String, Option<String>), AppError> {
    let backend =
        managed_gateway::ensure_locked(lock, managed_options(host, port, hermes_home)).await?;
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
    let api_base_url = handle.api_base_url.clone();
    let (yolo_effective, sandbox_offline) = read_profile_runtime_flags(hermes_home);

    {
        let mut inner = state.inner.lock()?;
        inner.invalidate_backend();
        inner.api_base_url = handle.api_base_url.clone();
        inner.gateway_url = gateway_url.clone();
        inner.session_token = token.clone();
        inner.native_gateway = native_gateway;
        inner.hermes_home = hermes_home.to_string();
        apply_profile_runtime_flags(&mut inner, yolo_effective, sandbox_offline);
        inner.last_runtime_error = None;
        inner.dashboard_handle = Some(handle);
    }
    crate::supervisor::resume_after_manual_restart();

    Ok((api_base_url, gateway_url, token))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::process::gateway_stop::tests::spawn_fake;
    use crate::state::DashboardHandle;
    use serial_test::serial;
    use std::path::PathBuf;
    use std::sync::{Arc, Mutex};
    use std::time::Instant;

    /// A dashboard this app owns with a running gateway, on Windows in the
    /// dashboard's job object as the kernel leaves it. The app counts as
    /// exiting, so that the restarts below stop there and spawn nothing.
    struct Running {
        dir: tempfile::TempDir,
        gateway: Arc<Mutex<std::process::Child>>,
        /// Whether the gateway still ran when the dashboard was shut down.
        at_shutdown: Arc<Mutex<Vec<bool>>>,
        state: AppState,
    }

    impl Running {
        fn new() -> Self {
            let dir = tempfile::tempdir().unwrap();
            std::env::set_var("HERMES_DESKTOP_RUNTIME_ROOT", dir.path());
            dashboard::mark_app_exiting();
            let home = dir.path().join("hermes-home");
            std::fs::create_dir_all(&home).unwrap();
            let gateway = spawn_fake(&home.to_string_lossy(), "answers");
            std::fs::write(
                home.join("gateway.pid"),
                serde_json::json!({ "pid": gateway.id() }).to_string(),
            )
            .unwrap();
            #[cfg(windows)]
            let job = dashboard::create_dashboard_job(&gateway).unwrap();

            let gateway = Arc::new(Mutex::new(gateway));
            let at_shutdown = Arc::new(Mutex::new(Vec::new()));
            let (seen, log) = (gateway.clone(), at_shutdown.clone());
            let (base, _) = crate::kanban_exit::tests::fake_dashboard(move |line| {
                if line.contains("/api/shutdown") {
                    let running = seen.lock().unwrap().try_wait().unwrap().is_none();
                    log.lock().unwrap().push(running);
                }
                (200, "{}".to_string())
            });
            let mut handle = DashboardHandle::local(base, None);
            handle.ownership = crate::state::BackendOwnership::LegacyOwnedChild;
            #[cfg(windows)]
            {
                handle.job_handle = Some(job);
            }
            let state = AppState::new();
            {
                let mut inner = state.inner.lock().unwrap();
                inner.dashboard_handle = Some(handle);
                inner.hermes_home = home.to_string_lossy().into_owned();
                inner.session_token = Some("tok".to_string());
            }
            Self {
                dir,
                gateway,
                at_shutdown,
                state,
            }
        }

        fn home(&self) -> PathBuf {
            self.dir.path().join("hermes-home")
        }

        /// Windows: the gateway shut down by itself, before the dashboard was
        /// stopped. Elsewhere nothing touched it; the preflight before the next
        /// dashboard does that.
        fn assert_gateway_not_killed(&self) {
            let running = self.gateway.lock().unwrap().try_wait().unwrap().is_none();
            let drained = self.home().join("drained").exists();
            assert_eq!((running, drained), (!cfg!(windows), cfg!(windows)));
            assert_eq!(*self.at_shutdown.lock().unwrap(), vec![!cfg!(windows)]);
            assert!(self.state.inner.lock().unwrap().dashboard_handle.is_none());
        }
    }

    impl Drop for Running {
        fn drop(&mut self) {
            dashboard::reset_app_exiting_for_tests();
            std::env::remove_var("HERMES_DESKTOP_RUNTIME_ROOT");
            let mut gateway = self.gateway.lock().unwrap_or_else(|e| e.into_inner());
            let _ = gateway.kill();
            let _ = gateway.wait();
        }
    }

    #[tokio::test]
    #[serial]
    async fn a_kernel_restart_lets_the_gateway_shut_down() {
        let running = Running::new();

        let begun = Instant::now();
        let restarted = crate::commands::runtime_manager::restart_dashboard(&running.state).await;
        println!("kernel restart took {:?}", begun.elapsed());

        assert!(restarted.is_err(), "nothing is spawned here");
        running.assert_gateway_not_killed();
        let guard = running
            .state
            .inner
            .lock()
            .unwrap()
            .dashboard_restart_in_flight;
        assert!(!guard, "the restart guard is released");
    }

    #[tokio::test]
    #[serial]
    async fn a_profile_switch_lets_the_gateway_shut_down() {
        let running = Running::new();
        running.state.inner.lock().unwrap().yolo_mode = true;
        let home = running.home().to_string_lossy().into_owned();
        let target = running.home().join("profiles").join("other");

        let result = respawn_managed_dashboard(
            &running.state,
            "127.0.0.1",
            1,
            &target.to_string_lossy(),
            &home,
        )
        .await
        .unwrap();

        assert!(matches!(result.outcome, RespawnOutcome::Down { .. }));
        assert!(
            !running.state.inner.lock().unwrap().yolo_mode,
            "Down outcome must clear stale yolo_mode"
        );
        running.assert_gateway_not_killed();
    }

    #[test]
    fn apply_profile_runtime_flags_syncs_legacy_and_non_managed_modes() {
        let state = AppState::new();
        let sandbox = crate::preview_sandbox::PreviewSandboxHandle::dummy_for_tests(false);
        {
            let mut inner = state.inner.lock().unwrap();
            inner.preview_sandbox = Some(sandbox.clone());
            inner.connection_mode = crate::connection::ConnectionMode::Managed;
            apply_profile_runtime_flags(&mut inner, true, true);
            assert!(inner.yolo_mode);
            assert!(sandbox.pure_offline());

            apply_profile_runtime_flags(&mut inner, false, false);
            assert!(!inner.yolo_mode);
            assert!(!sandbox.pure_offline());

            // Non-managed mode never runs with process-global HERMES_YOLO_MODE.
            inner.connection_mode = crate::connection::ConnectionMode::Remote;
            apply_profile_runtime_flags(&mut inner, true, true);
            assert!(!inner.yolo_mode);
            assert!(sandbox.pure_offline());
        }
    }

    #[tokio::test]
    #[serial]
    async fn leaving_for_another_connection_lets_the_gateway_shut_down() {
        let running = Running::new();

        crate::commands::connection::detach_current_backend(&running.state)
            .await
            .unwrap();

        running.assert_gateway_not_killed();
    }
}
